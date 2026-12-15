import * as assert from "assert";
import * as vscode from "vscode";
import { activate, doc, getDocUri, setTestContent } from "./helper";

suite("Document symbols", () => {
  const uri = getDocUri("symbols.fga");
  const symbols = () =>
    vscode.commands.executeCommand<vscode.DocumentSymbol[]>("vscode.executeDocumentSymbolProvider", uri);

  test("Groups relations by type and keeps source ranges while editing", async () => {
    await activate(uri);
    const original = doc.getText();
    const eol = doc.eol;
    try {
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(vscode.EndOfLine.CRLF));
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "# type ignored",
          "type team",
          "  relations",
          "    define member: [team#member]",
          "type org # comment",
          "  relations",
          "    # define ignored: [team]",
          "    define member: [team]",
          "    define ",
        ].join("\r\n"),
      );
      const result = await symbols();
      assert.deepStrictEqual(
        result.map((type) => type.name),
        ["team", "org"],
      );
      for (const [index, type] of result.entries()) {
        assert.strictEqual(doc.getText(type.selectionRange), type.name);
        assert.strictEqual(type.children.length, 1);
        const child = type.children[0];
        assert.strictEqual(doc.getText(child.selectionRange), "member");
        assert.strictEqual(child.selectionRange.start.line, index ? 9 : 5);
        assert.ok(type.range.contains(child.range));
      }
      assert.strictEqual(doc.getText(result[0].children[0].range), "define member: [team#member]");
      await setTestContent(
        [
          "module access",
          "define orphan: [user]",
          "type team",
          "extend type team",
          "  relations",
          "    define extra: [user]",
          "type org",
          "condition ready() { true }",
          "define stray: [team]",
        ].join("\n"),
      );
      const scoped = await symbols();
      assert.deepStrictEqual(
        scoped.map((type) => [type.name, type.children.length]),
        [
          ["team", 0],
          ["team", 1],
          ["org", 0],
        ],
      );
      const extension = scoped[1];
      assert.strictEqual(extension.selectionRange.start.line, 3);
      assert.strictEqual(doc.getText(extension.selectionRange), "team");
      assert.strictEqual(doc.getText(extension.children[0].selectionRange), "extra");
      assert.ok(extension.range.contains(extension.children[0].range));
      await setTestContent("");
      assert.strictEqual((await symbols())?.length ?? 0, 0);
    } finally {
      await setTestContent(original);
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(eol));
    }
  });

  test("Navigates type and scoped relation references", async () => {
    await activate(uri);
    const original = doc.getText();
    const eol = doc.eol;
    try {
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "type user",
          "type team",
          "  relations",
          "    define member: [user]",
          "    define viewer: [user]",
          "type document",
          "  relations",
          "    define member: [team#member]",
          "    define parent: [team]",
          "    define viewer: [user]",
          "    define can_delete: member or viewer",
          "    define can_create: can_delete or viewer from parent",
          "    define conditioned: [user with active]",
          "    # can_delete",
          "condition active(x: int) { x > 0 }",
          "condition matches_template(body: string) {",
          '  body == """',
          "type user",
          '"""',
          "}",
        ].join("\n"),
      );

      async function definition(line: number, word: string, charOffset = 1) {
        const text = doc.lineAt(line).text;
        const index = text.indexOf(word);
        assert.ok(index >= 0);
        return (
          (await vscode.commands.executeCommand<vscode.LocationLink[]>(
            "vscode.executeDefinitionProvider",
            uri,
            new vscode.Position(line, index + charOffset),
          )) ?? []
        );
      }

      async function expectDefinition(
        line: number,
        word: string,
        targetLine: number,
        targetName: string,
        charOffset = 1,
      ) {
        const links = await definition(line, word, charOffset);
        assert.strictEqual(links.length, 1);
        const link = links[0];
        assert.strictEqual(link.targetUri.toString(), uri.toString());
        assert.ok(link.originSelectionRange);
        assert.ok(link.targetSelectionRange);
        assert.ok(link.targetRange.contains(link.targetSelectionRange));
        assert.ok(link.targetRange.isEmpty);
        assert.ok(link.targetSelectionRange.isEmpty);
        assert.strictEqual(link.targetSelectionRange.start.line, targetLine);
        const targetStart = link.targetSelectionRange.start;
        assert.strictEqual(
          doc.getText(new vscode.Range(targetStart, targetStart.translate(0, targetName.length))),
          targetName,
        );
        assert.strictEqual(doc.getText(link.originSelectionRange), targetName);
      }

      assert.strictEqual((await definition(2, "user")).length, 0);
      assert.strictEqual((await definition(5, "member:")).length, 0);
      await expectDefinition(5, "user", 2, "user");
      await expectDefinition(5, "user", 2, "user", "user".length);
      await expectDefinition(9, "team", 3, "team");
      await expectDefinition(9, "member]", 5, "member");
      await expectDefinition(12, "member", 9, "member");
      await expectDefinition(12, "member", 9, "member", "member".length);
      await expectDefinition(12, "viewer", 11, "viewer");
      await expectDefinition(13, ": can_delete", 12, "can_delete", 3);
      await expectDefinition(13, "viewer", 6, "viewer");
      await expectDefinition(13, "parent", 10, "parent");

      // Verify editor navigation jumps cleanly to the target identifier with collapsed targetRange
      const activeEditor = vscode.window.activeTextEditor!;
      const navCol = doc.lineAt(13).text.indexOf("viewer") + 1;
      activeEditor.selection = new vscode.Selection(13, navCol, 13, navCol);
      await vscode.commands.executeCommand("editor.action.revealDefinition");
      assert.strictEqual(activeEditor.selection.active.line, 6);
      assert.strictEqual(activeEditor.selection.active.character, doc.lineAt(6).text.indexOf("viewer"));
      assert.strictEqual((await definition(0, "model")).length, 0);
      assert.strictEqual((await definition(13, "or")).length, 0);
      assert.strictEqual((await definition(14, "active")).length, 0);
      assert.strictEqual((await definition(15, "can_delete")).length, 0);
      assert.strictEqual((await definition(16, "active")).length, 0);

      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(vscode.EndOfLine.CRLF));
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "# A comment with an emoji: \u{1f9ea}",
          "type user-group// trailing comment",
          "type user--group",
          "type user-",
          "type company/team",
          "  relations",
          "    define can.read: [user-group, user--group, user-]",
          "type broken",
          "  relations",
          "    define incomplete:",
          "type my.doc",
          "  relations",
          "    define parent: [company/team]",
          "    define can.write: can.read from parent",
          "    define member: [company/team#can.read]",
          "    define can-delete: member",
          "    define grouped: (can-delete or member)",
          "    define multiline: [",
          "      user-group",
          "    ]",
          "    define incomplete_from: member from ",
          "    define incomplete_wildcard: [company/team:]",
          "    define via_wildcard: can.read from incomplete_wildcard",
          "    define incomplete_userset: [company/team#]",
          "    define via_userset: can.read from incomplete_userset",
        ].join("\n"),
      );
      const wordAt = (line: number, snippet: string, offset: number) => {
        const col = doc.lineAt(line).text.indexOf(snippet) + offset;
        const range = doc.getWordRangeAtPosition(new vscode.Position(line, col));
        return range ? doc.getText(range) : undefined;
      };
      assert.strictEqual(wordAt(8, "user-group", 4), "user-group");
      assert.strictEqual(wordAt(8, "user--group", 5), "user--group");
      assert.strictEqual(wordAt(8, "user-]", 4), "user-");
      assert.strictEqual(wordAt(14, "company/team", 7), "company/team");
      assert.strictEqual(wordAt(16, "#can.read", 4), "can.read");
      assert.strictEqual(wordAt(16, "#can.read", 0), "company/team");

      await expectDefinition(8, "[user-group", 3, "user-group", 5);
      await expectDefinition(8, "user--group", 4, "user--group", 5);
      await expectDefinition(8, "user-]", 5, "user-", 4);
      await expectDefinition(14, "[company/team]", 6, "company/team", 8);
      await expectDefinition(15, ": can.read", 8, "can.read", 5);
      await expectDefinition(15, "from parent", 14, "parent", 6);
      await expectDefinition(16, "#can.read", 8, "can.read", 4);
      await expectDefinition(18, "(can-delete", 17, "can-delete", 4);
      await expectDefinition(20, "user-group", 3, "user-group", 4);
      assert.strictEqual((await definition(22, ": member", 3)).length, 0);
      assert.strictEqual((await definition(24, ": can.read", 3)).length, 0);
      assert.strictEqual((await definition(26, ": can.read", 3)).length, 0);
    } finally {
      await setTestContent(original);
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(eol));
    }
  });

  test("Navigates type and relation references inside .fga.yaml model section", async () => {
    const yamlUri = getDocUri("diagnostics/diagnostics.fga.yaml");
    await activate(yamlUri);
    const original = doc.getText();
    const eol = doc.eol;
    try {
      await setTestContent(
        [
          "---",
          "name: Store Name",
          "model: |",
          "  model",
          "    schema 1.1",
          "  type user",
          "  type team",
          "    relations",
          "      define member: [user]",
          "      define viewer: [user]",
          "  type document",
          "    relations",
          "      define member: [team#member]",
          "      define parent: [team]",
          "      define viewer: [user]",
          "      define can_delete: member or viewer",
          "      define can_create: can_delete or viewer from parent",
          "tuples:",
          "  - user: team:1",
          "    relation: parent",
          "    object: document:1",
          "tests:",
          "  - name: test-1",
          "    check:",
          "      - user: user:anne",
          "        object: document:1",
          "        assertions:",
          "          can_create: true",
        ].join("\n"),
      );

      async function definition(line: number, word: string, charOffset = 1) {
        const text = doc.lineAt(line).text;
        const index = text.indexOf(word);
        assert.ok(index >= 0);
        return (
          (await vscode.commands.executeCommand<vscode.LocationLink[]>(
            "vscode.executeDefinitionProvider",
            yamlUri,
            new vscode.Position(line, index + charOffset),
          )) ?? []
        );
      }

      async function expectDefinition(
        line: number,
        word: string,
        targetLine: number,
        targetName: string,
        charOffset = 1,
      ) {
        const links = await definition(line, word, charOffset);
        assert.strictEqual(links.length, 1);
        const link = links[0];
        assert.strictEqual(link.targetUri.toString(), yamlUri.toString());
        assert.ok(link.originSelectionRange);
        assert.ok(link.targetSelectionRange);
        assert.ok(link.targetRange.contains(link.targetSelectionRange));
        assert.ok(link.targetRange.isEmpty);
        assert.ok(link.targetSelectionRange.isEmpty);
        assert.strictEqual(link.targetSelectionRange.start.line, targetLine);
        const targetStart = link.targetSelectionRange.start;
        assert.strictEqual(
          doc.getText(new vscode.Range(targetStart, targetStart.translate(0, targetName.length))),
          targetName,
        );
        assert.strictEqual(doc.getText(link.originSelectionRange), targetName);
      }

      assert.strictEqual((await definition(5, "user")).length, 0);
      assert.strictEqual((await definition(8, "member:")).length, 0);
      await expectDefinition(8, "user", 5, "user");
      await expectDefinition(8, "user", 5, "user", "user".length);
      await expectDefinition(12, "team", 6, "team");
      await expectDefinition(12, "member]", 8, "member");
      await expectDefinition(15, "member", 12, "member");
      await expectDefinition(15, "viewer", 14, "viewer");
      await expectDefinition(16, ": can_delete", 15, "can_delete", 3);
      await expectDefinition(16, "viewer", 9, "viewer");
      await expectDefinition(16, "parent", 13, "parent");

      const activeEditor = vscode.window.activeTextEditor!;
      const navCol = doc.lineAt(16).text.indexOf("viewer") + 1;
      activeEditor.selection = new vscode.Selection(16, navCol, 16, navCol);
      await vscode.commands.executeCommand("editor.action.revealDefinition");
      assert.strictEqual(activeEditor.selection.active.line, 9);
      assert.strictEqual(activeEditor.selection.active.character, doc.lineAt(9).text.indexOf("viewer"));

      // Positions outside the model block scalar do not resolve
      assert.strictEqual((await definition(2, "model")).length, 0);
      assert.strictEqual((await definition(17, "tuples", 0)).length, 0);
      assert.strictEqual((await definition(18, "team")).length, 0);
      assert.strictEqual((await definition(19, "parent")).length, 0);
      assert.strictEqual((await definition(20, "document")).length, 0);
      assert.strictEqual((await definition(27, "can_create")).length, 0);

      // Custom indentation, chomping indicator, comments, CRLF, extended identifiers, and EOF without newline
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(vscode.EndOfLine.CRLF));
      await setTestContent(
        [
          "name: Custom Indent",
          "model: |- # inline comment",
          "    model",
          "      schema 1.1",
          "    # comment with emoji: \u{1f9ea}",
          "    type user-group// trailing comment",
          "    type company/team",
          "      relations",
          "        define can.read: [user-group]",
          "    type my.doc",
          "      relations",
          "        define parent: [company/team]",
          "        define can.write: can.read from parent",
        ].join("\n"),
      );
      const wordAt = (line: number, snippet: string, offset: number) => {
        const col = doc.lineAt(line).text.indexOf(snippet) + offset;
        const range = doc.getWordRangeAtPosition(new vscode.Position(line, col));
        return range ? doc.getText(range) : undefined;
      };
      assert.strictEqual(wordAt(8, "user-group", 4), "user-group");
      assert.strictEqual(wordAt(11, "company/team", 7), "company/team");
      assert.strictEqual(wordAt(12, "can.read", 3), "can.read");

      await expectDefinition(8, "[user-group", 5, "user-group", 5);
      await expectDefinition(11, "[company/team]", 6, "company/team", 8);
      await expectDefinition(12, ": can.read", 8, "can.read", 5);
      await expectDefinition(12, "from parent", 11, "parent", "from parent".length);
    } finally {
      await setTestContent(original);
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(eol));
    }

    // Files using model_file instead of an inline model block return no definitions
    const modelFileUri = getDocUri("diagnostics/model-file-diagnsotic.openfga.yaml");
    await activate(modelFileUri);
    const modelFileLinks =
      (await vscode.commands.executeCommand<vscode.LocationLink[]>(
        "vscode.executeDefinitionProvider",
        modelFileUri,
        new vscode.Position(14, doc.lineAt(14).text.indexOf("owner") + 1),
      )) ?? [];
    assert.strictEqual(modelFileLinks.length, 0);
  });
});

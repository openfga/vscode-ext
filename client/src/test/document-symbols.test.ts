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
      await expectDefinition(14, "active", 16, "active");
      assert.strictEqual((await definition(15, "can_delete")).length, 0);
      assert.strictEqual((await definition(16, "active")).length, 0);

      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(vscode.EndOfLine.CRLF));
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "# A comment with an emoji: \u{1f9ea} and a name: josé",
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
      assert.strictEqual(wordAt(2, "josé", 2), "josé");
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

  test("Navigates type and relation references inside .fga.yaml files", async () => {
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
          "    object: document:urn:1",
          "tests:",
          "  - name: test-1",
          "    tuples:",
          "      - user: user:anne",
          "        relation: 'member'",
          "        object: team:1",
          "    check:",
          "      - user: user:anne",
          "        object: document:1",
          "        assertions:",
          "          can_create: true",
          '          "can_delete": false',
          "          missing_rel: false",
          "    list_objects:",
          "      - user: user:anne",
          "        type: document",
          "        assertions:",
          "          viewer:",
          "            - document:1",
          "    list_users:",
          "      - object: team:1",
          "        user_filter:",
          "          - type: user",
          "        assertions:",
          "          viewer:",
          "            users:",
          "              - user:anne",
        ].join("\n"),
      );

      async function definition(uri: vscode.Uri, line: number, word: string, charOffset = 1) {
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
        uri: vscode.Uri,
        line: number,
        word: string,
        targetLine: number,
        targetName: string,
        charOffset = 1,
        targetUri: vscode.Uri = uri,
      ) {
        const links = await definition(uri, line, word, charOffset);
        assert.strictEqual(links.length, 1);
        const link = links[0];
        assert.strictEqual(link.targetUri.toString(), targetUri.toString());
        assert.ok(link.originSelectionRange);
        assert.ok(link.targetSelectionRange);
        assert.ok(link.targetRange.contains(link.targetSelectionRange));
        assert.ok(link.targetRange.isEmpty);
        assert.ok(link.targetSelectionRange.isEmpty);
        assert.strictEqual(link.targetSelectionRange.start.line, targetLine);
        const targetDoc =
          targetUri.toString() === uri.toString() ? doc : await vscode.workspace.openTextDocument(targetUri);
        const targetStart = link.targetSelectionRange.start;
        assert.strictEqual(
          targetDoc.getText(new vscode.Range(targetStart, targetStart.translate(0, targetName.length))),
          targetName,
        );
        assert.strictEqual(doc.getText(link.originSelectionRange), targetName);
      }

      // Inside `model:`
      assert.strictEqual((await definition(yamlUri, 5, "user")).length, 0);
      assert.strictEqual((await definition(yamlUri, 8, "member:")).length, 0);
      await expectDefinition(yamlUri, 8, "user", 5, "user");
      await expectDefinition(yamlUri, 8, "user", 5, "user", "user".length);
      await expectDefinition(yamlUri, 12, "team", 6, "team");
      await expectDefinition(yamlUri, 12, "member]", 8, "member");
      await expectDefinition(yamlUri, 15, "member", 12, "member");
      await expectDefinition(yamlUri, 15, "viewer", 14, "viewer");
      await expectDefinition(yamlUri, 16, ": can_delete", 15, "can_delete", 3);
      await expectDefinition(yamlUri, 16, "viewer", 9, "viewer");
      await expectDefinition(yamlUri, 16, "parent", 13, "parent");

      // Tuples and test assertions navigate to the owning type's relation in `model:`
      await expectDefinition(yamlUri, 19, "parent", 13, "parent");
      await expectDefinition(yamlUri, 25, "member", 8, "member");
      await expectDefinition(yamlUri, 31, "can_create", 16, "can_create");
      await expectDefinition(yamlUri, 31, "can_create", 16, "can_create", "can_create".length);
      await expectDefinition(yamlUri, 32, "can_delete", 15, "can_delete");
      assert.strictEqual((await definition(yamlUri, 33, "missing_rel")).length, 0);
      await expectDefinition(yamlUri, 38, "viewer", 14, "viewer");
      await expectDefinition(yamlUri, 45, "viewer", 9, "viewer");

      const activeEditor = vscode.window.activeTextEditor!;
      const navCol = doc.lineAt(31).text.indexOf("can_create") + 1;
      activeEditor.selection = new vscode.Selection(31, navCol, 31, navCol);
      await vscode.commands.executeCommand("editor.action.revealDefinition");
      assert.strictEqual(activeEditor.selection.active.line, 16);
      assert.strictEqual(activeEditor.selection.active.character, doc.lineAt(16).text.indexOf("can_create"));

      // Non-relation YAML positions do not resolve
      assert.strictEqual((await definition(yamlUri, 2, "model")).length, 0);
      assert.strictEqual((await definition(yamlUri, 17, "tuples", 0)).length, 0);
      assert.strictEqual((await definition(yamlUri, 18, "team")).length, 0);
      assert.strictEqual((await definition(yamlUri, 20, "document")).length, 0);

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

      await expectDefinition(yamlUri, 8, "[user-group", 5, "user-group", 5);
      await expectDefinition(yamlUri, 11, "[company/team]", 6, "company/team", 8);
      await expectDefinition(yamlUri, 12, ": can.read", 8, "can.read", 5);
      await expectDefinition(yamlUri, 12, "from parent", 11, "parent", "from parent".length);

      // External modular model via `model_file: ../modular-models/fga.mod`
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(vscode.EndOfLine.LF));
      await setTestContent(
        [
          "model_file: ../modular-models/fga.mod",
          "tuples:",
          "  - user: user:anne",
          "    relation: member",
          "    object: organization:acme",
          "tests:",
          "  - name: modular",
          "    check:",
          "      - user: user:anne",
          "        object: organization:acme",
          "        assertions:",
          "          can_create_page: true",
          "    list_objects:",
          "      - user: user:anne",
          "        type: project",
          "        assertions:",
          "          viewer:",
          "            - project:1",
          "    list_users:",
          "      - object: ticket:1",
          "        user_filter:",
          "          - type: user",
          "        assertions:",
          "          owner:",
          "            users:",
          "              - user:anne",
        ].join("\n"),
      );
      await expectDefinition(yamlUri, 3, "member", 6, "member", 1, getDocUri("modular-models/model/core.fga"));
      await expectDefinition(
        yamlUri,
        11,
        "can_create_page",
        4,
        "can_create_page",
        1,
        getDocUri("modular-models/model/confluence.fga"),
      );
      await expectDefinition(
        yamlUri,
        16,
        "viewer",
        9,
        "viewer",
        1,
        getDocUri("modular-models/model/jira/projects.fga"),
      );
      await expectDefinition(yamlUri, 23, "owner", 5, "owner", 1, getDocUri("modular-models/model/jira/tickets.fga"));

      // External `.json` or missing `model_file` degrades safely
      await setTestContent(
        [
          "model_file: ../modular-models/output.json",
          "tests:",
          "  - check:",
          "      - user: user:anne",
          "        object: organization:acme",
          "        assertions:",
          "          member: true",
        ].join("\n"),
      );
      assert.strictEqual((await definition(yamlUri, 6, "member")).length, 0);
    } finally {
      await setTestContent(original);
      await vscode.window.activeTextEditor!.edit((edit) => edit.setEndOfLine(eol));
    }

    // External single-file `.fga` via `model_file:` resolves tuples and assertions into the target `.fga` file
    const modelFileUri = getDocUri("diagnostics/model-file-diagnsotic.openfga.yaml");
    const targetFgaUri = getDocUri("diagnostics/test-model-file.fga");
    await activate(modelFileUri);
    const externalDef = async (line: number, word: string, targetLine: number, targetName: string) => {
      const col = doc.lineAt(line).text.indexOf(word);
      assert.ok(col >= 0);
      const links =
        (await vscode.commands.executeCommand<vscode.LocationLink[]>(
          "vscode.executeDefinitionProvider",
          modelFileUri,
          new vscode.Position(line, col + 1),
        )) ?? [];
      assert.strictEqual(links.length, 1);
      assert.strictEqual(links[0].targetUri.toString(), targetFgaUri.toString());
      assert.strictEqual(links[0].targetSelectionRange?.start.line, targetLine);
      assert.strictEqual(doc.getText(links[0].originSelectionRange), targetName);
    };
    await externalDef(7, "parent", 6, "parent");
    await externalDef(21, "can_view", 7, "can_view");
    await externalDef(29, "can_view", 7, "can_view");
    const missingLinks =
      (await vscode.commands.executeCommand<vscode.LocationLink[]>(
        "vscode.executeDefinitionProvider",
        modelFileUri,
        new vscode.Position(14, doc.lineAt(14).text.indexOf("owner") + 1),
      )) ?? [];
    assert.strictEqual(missingLinks.length, 0);
  });

  test("Navigates types, relations, and module paths across fga.mod files", async () => {
    const coreUri = getDocUri("modular-models/model/core.fga");
    const confluenceUri = getDocUri("modular-models/model/confluence.fga");
    const projectsUri = getDocUri("modular-models/model/jira/projects.fga");
    const ticketsUri = getDocUri("modular-models/model/jira/tickets.fga");
    const modUri = getDocUri("modular-models/fga.mod");

    const expectCrossFileDef = async (
      uri: vscode.Uri,
      line: number,
      snippet: string,
      targetUri: vscode.Uri,
      targetLine: number,
      expectedOrigin: string,
      offset = 1,
    ) => {
      const col = doc.lineAt(line).text.indexOf(snippet);
      assert.ok(col >= 0);
      const links =
        (await vscode.commands.executeCommand<vscode.LocationLink[]>(
          "vscode.executeDefinitionProvider",
          uri,
          new vscode.Position(line, col + offset),
        )) ?? [];
      assert.strictEqual(links.length, 1);
      assert.strictEqual(links[0].targetUri.toString(), targetUri.toString());
      assert.strictEqual(links[0].targetSelectionRange?.start.line, targetLine);
      assert.strictEqual(doc.getText(links[0].originSelectionRange), expectedOrigin);
    };

    await activate(confluenceUri);
    await expectCrossFileDef(confluenceUri, 2, "organization", coreUri, 4, "organization");
    await expectCrossFileDef(confluenceUri, 4, "member", coreUri, 6, "member");
    await expectCrossFileDef(confluenceUri, 8, "[organization]", coreUri, 4, "organization", 2);
    await expectCrossFileDef(confluenceUri, 9, "member", coreUri, 6, "member");
    await expectCrossFileDef(confluenceUri, 9, "from organization", confluenceUri, 8, "organization", 6);
    await expectCrossFileDef(confluenceUri, 13, "[space]", confluenceUri, 6, "space", 2);
    await expectCrossFileDef(confluenceUri, 14, "user", coreUri, 2, "user");

    await activate(ticketsUri);
    await expectCrossFileDef(ticketsUri, 4, "[project]", projectsUri, 6, "project", 2);
    await expectCrossFileDef(ticketsUri, 5, "user", coreUri, 2, "user");

    await activate(modUri);
    const modPathWord = doc.getWordRangeAtPosition(
      new vscode.Position(4, doc.lineAt(4).text.indexOf("model/jira/tickets.fga") + "model".length),
    );
    assert.strictEqual(modPathWord ? doc.getText(modPathWord) : undefined, "model/jira/tickets.fga");
    const modLinks =
      (await vscode.commands.executeCommand<vscode.DocumentLink[]>("vscode.executeLinkProvider", modUri)) ?? [];
    assert.deepStrictEqual(
      modLinks.map((link) => [doc.getText(link.range), link.target?.toString()]),
      [
        ["model/core.fga", coreUri.toString()],
        ["model/jira/projects.fga", projectsUri.toString()],
        ["model/jira/tickets.fga", ticketsUri.toString()],
        ["model/confluence.fga", confluenceUri.toString()],
      ],
    );
    await expectCrossFileDef(modUri, 2, "model/core.fga", coreUri, 0, "model/core.fga");
    await expectCrossFileDef(modUri, 4, "model/jira/tickets.fga", ticketsUri, 0, "model/jira/tickets.fga");
    const nonPathLinks =
      (await vscode.commands.executeCommand<vscode.LocationLink[]>(
        "vscode.executeDefinitionProvider",
        modUri,
        new vscode.Position(0, 1),
      )) ?? [];
    assert.strictEqual(nonPathLinks.length, 0);

    // Document links and Go to Definition on `model_file` and `tuple_file` in `.fga.yaml`
    const modelFileYamlUri = getDocUri("diagnostics/model-file-diagnsotic.openfga.yaml");
    const testModelFileUri = getDocUri("diagnostics/test-model-file.fga");
    await activate(modelFileYamlUri);
    const yamlLinks =
      (await vscode.commands.executeCommand<vscode.DocumentLink[]>("vscode.executeLinkProvider", modelFileYamlUri)) ??
      [];
    assert.deepStrictEqual(
      yamlLinks.map((link) => [doc.getText(link.range), link.target?.toString()]),
      [["./test-model-file.fga", testModelFileUri.toString()]],
    );
    await expectCrossFileDef(
      modelFileYamlUri,
      4,
      "./test-model-file.fga",
      testModelFileUri,
      0,
      "./test-model-file.fga",
    );

    const yamlUri = getDocUri("diagnostics/diagnostics.fga.yaml");
    await activate(yamlUri);
    const originalYaml = doc.getText();
    try {
      await setTestContent(
        [
          "model_file: ../modular-models/fga.mod",
          'tuple_file: "./tuples.yaml"',
          "tests:",
          "  - name: test-1",
          "    tuple_file: '../modular-models/output.json'",
        ].join("\n"),
      );
      const multiFileLinks =
        (await vscode.commands.executeCommand<vscode.DocumentLink[]>("vscode.executeLinkProvider", yamlUri)) ?? [];
      assert.deepStrictEqual(
        multiFileLinks.map((link) => [doc.getText(link.range), link.target?.toString()]),
        [
          ["../modular-models/fga.mod", modUri.toString()],
          ["./tuples.yaml", getDocUri("diagnostics/tuples.yaml").toString()],
          ["../modular-models/output.json", getDocUri("modular-models/output.json").toString()],
        ],
      );
      await expectCrossFileDef(yamlUri, 0, "../modular-models/fga.mod", modUri, 0, "../modular-models/fga.mod");
      await expectCrossFileDef(
        yamlUri,
        4,
        "../modular-models/output.json",
        getDocUri("modular-models/output.json"),
        0,
        "../modular-models/output.json",
      );

      // Condition names and context parameters in `.fga.yaml` (single- and multi-target)
      await setTestContent(
        [
          "model: |",
          "  model",
          "    schema 1.1",
          "  type user",
          "  type document",
          "    relations",
          "      define viewer: [user with non_expired_grant, user:* with within_hours]",
          "  condition non_expired_grant(",
          "    grant_time: timestamp,",
          "    current_time: timestamp",
          "  ) {",
          "    current_time < grant_time",
          "  }",
          "  condition within_hours(current_time: timestamp, max_hour: int) {",
          "    current_time.getHours() < max_hour",
          "  }",
          "tuples:",
          "  - user: user:anne",
          "    relation: viewer",
          "    object: document:1",
          "    condition:",
          "      name: non_expired_grant",
          "      context:",
          '        grant_time: "2024-01-01T00:00:00Z"',
          "tests:",
          "  - name: cond-test",
          "    tuples:",
          "      - user: user:*",
          "        relation: viewer",
          "        object: document:2",
          "        condition:",
          "          name: within_hours",
          "          context:",
          "            max_hour: 18",
          "    check:",
          "      - user: user:anne",
          "        object: document:1",
          "        context:",
          '          current_time: "2024-01-01T00:05:00Z"',
          "          from: 1",
          "        assertions:",
          "          viewer: true",
          "    list_objects:",
          "      - user: user:anne",
          "        type: document",
          "        context:",
          "          max_hour: 18",
          "        assertions:",
          "          viewer:",
          "            - document:1",
          "    list_users:",
          "      - object: document:1",
          "        user_filter:",
          "          - type: user",
          "        context:",
          '          current_time: "2024-01-01T00:05:00Z"',
          "        assertions:",
          "          viewer:",
          "            users:",
          "              - user:anne",
        ].join("\n"),
      );
      await expectCrossFileDef(yamlUri, 6, "non_expired_grant", yamlUri, 7, "non_expired_grant");
      await expectCrossFileDef(yamlUri, 6, "within_hours", yamlUri, 13, "within_hours");
      await expectCrossFileDef(yamlUri, 21, "non_expired_grant", yamlUri, 7, "non_expired_grant");
      await expectCrossFileDef(yamlUri, 23, "grant_time", yamlUri, 8, "grant_time");
      await expectCrossFileDef(yamlUri, 31, "within_hours", yamlUri, 13, "within_hours");
      await expectCrossFileDef(yamlUri, 33, "max_hour", yamlUri, 13, "max_hour");
      await expectCrossFileDef(yamlUri, 46, "max_hour", yamlUri, 13, "max_hour");

      // Query context parameter shared across two conditions returns both definitions
      for (const line of [38, 55]) {
        const col = doc.lineAt(line).text.indexOf("current_time");
        assert.ok(col >= 0);
        const multiLinks =
          (await vscode.commands.executeCommand<vscode.LocationLink[]>(
            "vscode.executeDefinitionProvider",
            yamlUri,
            new vscode.Position(line, col + 1),
          )) ?? [];
        assert.deepStrictEqual(
          multiLinks.map((link) => link.targetSelectionRange?.start.line),
          [9, 13],
        );
      }

      // Undefined context parameter returns no definitions
      const unknownParamLinks =
        (await vscode.commands.executeCommand<vscode.LocationLink[]>(
          "vscode.executeDefinitionProvider",
          yamlUri,
          new vscode.Position(39, doc.lineAt(39).text.indexOf("from") + 1),
        )) ?? [];
      assert.strictEqual(unknownParamLinks.length, 0);
    } finally {
      await setTestContent(originalYaml);
    }
  });
});

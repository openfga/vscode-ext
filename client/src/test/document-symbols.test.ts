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
});

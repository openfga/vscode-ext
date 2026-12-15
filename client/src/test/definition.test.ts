import * as assert from "assert";
import * as vscode from "vscode";
import { activate, getDocUri } from "./helper";

suite("Go to definition", () => {
  test("Finds DSL definitions", async () => {
    const uri = getDocUri("test.fga");
    await activate(uri);

    const document = await vscode.workspace.openTextDocument(uri);
    const source = document.getText();
    const reference = source.indexOf("[user,") + 1;
    const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      uri,
      document.positionAt(reference),
    );

    assert.strictEqual(definitions.length, 1);
    assert.strictEqual(definitions[0].uri.toString(), uri.toString());
    assert.strictEqual(document.getText(definitions[0].range), "user");
    assert.strictEqual(definitions[0].range.start.line, 2);
  });

  test("Finds definitions in the inline YAML model", async () => {
    const uri = getDocUri("definition.fga.yaml");
    await activate(uri);

    const document = await vscode.workspace.openTextDocument(uri);
    const source = document.getText();
    const reference = source.indexOf("define can_view: owner") + "define can_view: ".length;
    const definitions = await vscode.commands.executeCommand<vscode.Location[]>(
      "vscode.executeDefinitionProvider",
      uri,
      document.positionAt(reference),
    );

    assert.strictEqual(definitions.length, 1);
    assert.strictEqual(definitions[0].uri.toString(), uri.toString());
    assert.strictEqual(document.getText(definitions[0].range), "owner");
    assert.strictEqual(definitions[0].range.start.line, 6);
  });
});

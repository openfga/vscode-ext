import * as vscode from "vscode";
import * as assert from "assert";
import { getDocUri, activate } from "./helper";

suite("Should show hover", () => {
  const docUri = getDocUri("test.fga");

  test("Displays hover text", async () => {
    const markdown = new vscode.MarkdownString("Test");
    const hover = new vscode.Hover(markdown, toRange(1, 2, 1, 8));

    await testHover(docUri, new vscode.Position(1, 6), [hover]);
  });

  test("Links to documentation without extra characters", async () => {
    await activate(docUri);
    const document = await vscode.workspace.openTextDocument(docUri);
    const line = document.lineAt(8).text;
    const position = new vscode.Position(8, line.indexOf("from") + 1);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      docUri,
      position,
    );

    assert.equal(hovers.length, 1);
    assert.equal(hovers[0].contents.length, 1);
    const content = hovers[0].contents[0];
    assert.ok(content instanceof vscode.MarkdownString);
    assert.equal(
      content.value,
      "**from**  \nAllows referencing relations on related objects.  \n" +
        "[Link to documentation](https://openfga.dev/docs/configuration-language#referencing-relations-on-related-objects)",
    );
  });

  test("Omits the documentation link when none is provided", async () => {
    await activate(docUri);
    const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      docUri,
      new vscode.Position(1, 6),
    );

    assert.equal(hovers.length, 1);
    assert.equal(hovers[0].contents.length, 1);
    const content = hovers[0].contents[0];
    assert.ok(content instanceof vscode.MarkdownString);
    assert.ok(/^\*\*schema\*\* {2}\nDefines the schema version/.test(content.value));
    assert.ok(!content.value.includes("[Link to documentation]"));
    assert.ok(!content.value.includes("undefined"));
  });
});

function toRange(sLine: number, sChar: number, eLine: number, eChar: number) {
  const start = new vscode.Position(sLine, sChar);
  const end = new vscode.Position(eLine, eChar);
  return new vscode.Range(start, end);
}

async function testHover(docUri: vscode.Uri, position: vscode.Position, expectedHovers: vscode.Hover[]) {
  await activate(docUri);

  const actualHovers = await vscode.commands.executeCommand<vscode.Hover[]>(
    "vscode.executeHoverProvider",
    docUri,
    position,
  );

  assert.equal(actualHovers.length, expectedHovers.length);

  expectedHovers.forEach((expectedHover, i) => {
    const actualHover = actualHovers[i];
    assert.deepEqual(actualHover.range, expectedHover.range);
    // TODO: figure out why there is missing content.
    // assert.deepEqual(actualHover.contents, expectedHover.contents);
  });
}

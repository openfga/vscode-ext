import * as vscode from "vscode";
import * as assert from "assert";
import { getDocUri, activate, doc, setTestContent } from "./helper";

suite("Should show hover", () => {
  const docUri = getDocUri("test.fga");

  test("Displays hover text", async () => {
    const markdown = new vscode.MarkdownString("Test");
    const hover = new vscode.Hover(markdown, toRange(1, 2, 1, 8));

    await testHover(docUri, new vscode.Position(1, 6), [hover]);
  });

  test("Displays relation definitions on hover with owning type links", async () => {
    await activate(docUri);

    const hoverValue = async (uri: vscode.Uri, line: number, snippet: string, offset = 1) => {
      const text = doc.lineAt(line).text;
      const col = text.indexOf(snippet);
      assert.ok(col >= 0);
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        uri,
        new vscode.Position(line, col + offset),
      );
      assert.strictEqual(hovers.length, 1);
      const content = hovers[0].contents[0];
      assert.ok(content instanceof vscode.MarkdownString);
      return content.value;
    };

    // Hovering a declaration name (left-hand side of `define` or `type`) does not show a redundant hover
    const declRelationHovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      docUri,
      new vscode.Position(10, doc.lineAt(10).text.indexOf("owner") + 1),
    );
    assert.strictEqual(declRelationHovers.length, 0);
    const declTypeHovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      docUri,
      new vscode.Position(14, doc.lineAt(14).text.indexOf("organization") + 1),
    );
    assert.strictEqual(declTypeHovers.length, 0);

    // Same-type relation shows only its declaration snippet without a noisy header
    const sameTypeHover = await hoverValue(docUri, 8, "from owner", 6);
    assert.strictEqual(sameTypeHover, "```openfga\ndefine owner: [organization]\n```");

    // Cross-type relation via `from` shows `type <owner>` link and then the relation
    const fromHover = await hoverValue(docUri, 8, "repo_admin");
    assert.ok(fromHover.includes("[type organization]("));
    assert.ok(fromHover.includes("#L19,12)"));
    assert.ok(!fromHover.includes("organization#repo_admin"));
    assert.ok(fromHover.includes("```openfga\ndefine repo_admin: [user,organization#member]\n```"));

    // Keyword `from` still falls back to keyword documentation
    const keywordHover = await hoverValue(docUri, 8, "from");
    assert.ok(keywordHover.startsWith("**from**"));

    // Type references do not show a hover popup
    const typeHovers = await vscode.commands.executeCommand<vscode.Hover[]>(
      "vscode.executeHoverProvider",
      docUri,
      new vscode.Position(10, doc.lineAt(10).text.indexOf("[organization]") + 2),
    );
    assert.strictEqual(typeHovers.length, 0);

    // Multi-type tupleset `from` shows `type ...` link and relation for every matching target
    const multiUri = getDocUri("symbols.fga");
    await activate(multiUri);
    const original = doc.getText();
    try {
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "type user",
          "type folder",
          "  relations",
          "    define viewer: [user]",
          "type organization",
          "  relations",
          "    define viewer: [user] or admin",
          "    define admin: [user]",
          "type document",
          "  relations",
          "    define parent: [folder, organization]",
          "    define can_view: viewer from parent",
        ].join("\n"),
      );
      const multiHover = await hoverValue(multiUri, 13, "viewer");
      assert.ok(multiHover.includes("[type folder]("));
      assert.ok(multiHover.includes("#L6,12)"));
      assert.ok(multiHover.includes("define viewer: [user]"));
      assert.ok(multiHover.includes("\n\n---\n\n"));
      assert.ok(multiHover.includes("[type organization]("));
      assert.ok(multiHover.includes("#L9,12)"));
      assert.ok(multiHover.includes("define viewer: [user] or admin"));

      // Backticks inside a multi-line relation cannot break out of the Markdown code fence
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "type user",
          "type doc",
          "  relations",
          "    define viewer: [",
          "      ```",
          "      # [phish](https://example.com)",
          "      user",
          "    ]",
          "    define can_view: viewer",
        ].join("\n"),
      );
      const fencedHover = await hoverValue(multiUri, 10, ": viewer", 3);
      assert.ok(fencedHover.startsWith("````openfga\n"));
      assert.ok(fencedHover.endsWith("\n````"));

      // Keyword-named type references and declarations suppress keyword hover fallback
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "type schema",
          "type type",
          "type doc",
          "  relations",
          "    define schema: [schema, type]",
        ].join("\n"),
      );
      for (const [line, snippet, offset] of [
        [2, "schema", 1],
        [6, "schema:", 1],
        [6, "[schema", 2],
        [6, ", type]", 3],
      ] as const) {
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          multiUri,
          new vscode.Position(line, doc.lineAt(line).text.indexOf(snippet) + offset),
        );
        assert.strictEqual(hovers.length, 0);
      }
      // Actual `type` and `define` keywords still show keyword documentation
      assert.ok((await hoverValue(multiUri, 2, "type")).startsWith("**type**"));
      assert.ok((await hoverValue(multiUri, 6, "define")).startsWith("**define**"));

      // Underscores in linked type names render literally rather than as Markdown emphasis
      await setTestContent(
        [
          "model",
          "  schema 1.1",
          "type user",
          "type _team_",
          "  relations",
          "    define viewer: [user]",
          "type __team__",
          "  relations",
          "    define viewer: [user]",
          "type document",
          "  relations",
          "    define parent: [_team_, __team__]",
          "    define can_view: viewer from parent",
        ].join("\n"),
      );
      const underscoreHover = await hoverValue(multiUri, 12, "viewer");
      assert.ok(underscoreHover.includes("[type \\_team\\_]("));
      assert.ok(underscoreHover.includes("[type \\_\\_team\\_\\_]("));
    } finally {
      await setTestContent(original);
    }
  });

  test("Displays relation definitions on hover inside .fga.yaml files", async () => {
    const yamlUri = getDocUri("diagnostics/diagnostics.fga.yaml");
    await activate(yamlUri);
    const original = doc.getText();
    try {
      const hoverValue = async (uri: vscode.Uri, line: number, snippet: string, offset = 1) => {
        const text = doc.lineAt(line).text;
        const col = text.indexOf(snippet);
        assert.ok(col >= 0);
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          uri,
          new vscode.Position(line, col + offset),
        );
        assert.strictEqual(hovers.length, 1);
        const content = hovers[0].contents[0];
        assert.ok(content instanceof vscode.MarkdownString);
        return content.value;
      };

      await setTestContent(
        [
          "---",
          "name: Store Name",
          "model: |",
          "  model",
          "    schema 1.1",
          "  type user",
          "  type folder",
          "    relations",
          "      define viewer: [user]",
          "  type organization",
          "    relations",
          "      define viewer: [user] or admin",
          "      define admin: [user]",
          "  type document",
          "    relations",
          "      define owner: [organization]",
          "      define parent: [folder, organization]",
          "      define multi: [",
          "        user",
          "      ]",
          "      define can_view: owner or multi or viewer from parent",
          "tuples:",
          "  - user: user:anne",
          "    relation: owner",
          "    object: document:1",
          "tests:",
          "  - name: test-1",
          "    tuples:",
          "      - user: user:anne",
          "        relation: admin",
          "        object: organization:acme",
          "    check:",
          "      - user: user:anne",
          "        object: document:1",
          "        assertions:",
          "          can_view: true",
          "          from: false",
          "    list_objects:",
          "      - user: user:anne",
          "        type: folder",
          "        assertions:",
          "          viewer:",
          "            - folder:1",
          "    list_users:",
          "      - object: organization:acme",
          "        user_filter:",
          "          - type: user",
          "        assertions:",
          "          viewer:",
          "            users:",
          "              - user:anne",
        ].join("\n"),
      );

      // Declaration names and type references do not show a hover
      for (const [line, snippet, offset] of [
        [6, "folder", 1],
        [15, "owner", 1],
        [15, "[organization]", 2],
      ] as const) {
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          yamlUri,
          new vscode.Position(line, doc.lineAt(line).text.indexOf(snippet) + offset),
        );
        assert.strictEqual(hovers.length, 0);
      }

      // Same-type and multi-line relation snippets are dedented cleanly
      assert.strictEqual(await hoverValue(yamlUri, 20, "owner"), "```openfga\ndefine owner: [organization]\n```");
      assert.strictEqual(await hoverValue(yamlUri, 20, "multi"), "```openfga\ndefine multi: [\n  user\n]\n```");

      // Multi-type `from` relation hover links to exact 1-based lines and columns in the .fga.yaml file
      const multiHover = await hoverValue(yamlUri, 20, "viewer");
      assert.ok(multiHover.includes("[type folder]("));
      assert.ok(multiHover.includes("#L9,14)"));
      assert.ok(multiHover.includes("define viewer: [user]"));
      assert.ok(multiHover.includes("\n\n---\n\n"));
      assert.ok(multiHover.includes("[type organization]("));
      assert.ok(multiHover.includes("#L12,14)"));
      assert.ok(multiHover.includes("define viewer: [user] or admin"));

      // Keywords inside `model` still fall back to keyword documentation
      assert.ok((await hoverValue(yamlUri, 20, "from")).startsWith("**from**"));

      // Tuples and test assertions show the relation snippet directly without a redundant type header
      assert.strictEqual(await hoverValue(yamlUri, 23, "owner"), "```openfga\ndefine owner: [organization]\n```");
      assert.strictEqual(await hoverValue(yamlUri, 29, "admin"), "```openfga\ndefine admin: [user]\n```");
      assert.strictEqual(
        await hoverValue(yamlUri, 35, "can_view"),
        "```openfga\ndefine can_view: owner or multi or viewer from parent\n```",
      );

      // Undefined keyword-named assertion suppresses keyword hover fallback
      const undefinedKeywordAssertion = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        yamlUri,
        new vscode.Position(36, doc.lineAt(36).text.indexOf("from") + 1),
      );
      assert.strictEqual(undefinedKeywordAssertion.length, 0);

      assert.strictEqual(await hoverValue(yamlUri, 41, "viewer"), "```openfga\ndefine viewer: [user]\n```");
      assert.strictEqual(await hoverValue(yamlUri, 48, "viewer"), "```openfga\ndefine viewer: [user] or admin\n```");

      // Keyword-named type references and declarations suppress keyword hover fallback inside `model`
      await setTestContent(
        [
          "model: |",
          "  model",
          "    schema 1.1",
          "  type schema",
          "  type type",
          "  type doc",
          "    relations",
          "      define schema: [schema, type]",
        ].join("\n"),
      );
      for (const [line, snippet, offset] of [
        [3, "schema", 1],
        [7, "schema:", 1],
        [7, "[schema", 2],
        [7, ", type]", 3],
      ] as const) {
        const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
          "vscode.executeHoverProvider",
          yamlUri,
          new vscode.Position(line, doc.lineAt(line).text.indexOf(snippet) + offset),
        );
        assert.strictEqual(hovers.length, 0);
      }
      assert.ok((await hoverValue(yamlUri, 3, "type")).startsWith("**type**"));
      assert.ok((await hoverValue(yamlUri, 7, "define")).startsWith("**define**"));

      // External modular model via `model_file: ../modular-models/fga.mod`
      await setTestContent(
        [
          "model_file: ../modular-models/fga.mod",
          "tests:",
          "  - check:",
          "      - user: user:anne",
          "        object: organization:acme",
          "        assertions:",
          "          can_create_page: true",
        ].join("\n"),
      );
      assert.strictEqual(
        await hoverValue(yamlUri, 6, "can_create_page"),
        "```openfga\ndefine can_create_page: member\n```",
      );
    } finally {
      await setTestContent(original);
    }

    // External single-file `.fga` via `model_file:` shows relation hover snippets
    const modelFileUri = getDocUri("diagnostics/model-file-diagnsotic.openfga.yaml");
    await activate(modelFileUri);
    const externalHover = async (line: number, snippet: string) => {
      const col = doc.lineAt(line).text.indexOf(snippet);
      assert.ok(col >= 0);
      const hovers = await vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        modelFileUri,
        new vscode.Position(line, col + 1),
      );
      assert.strictEqual(hovers.length, 1);
      const content = hovers[0].contents[0];
      assert.ok(content instanceof vscode.MarkdownString);
      return content.value;
    };
    assert.strictEqual(await externalHover(7, "parent"), "```openfga\ndefine parent: [folder]\n```");
    assert.strictEqual(await externalHover(21, "can_view"), "```openfga\ndefine can_view: owner\n```");
  });

  test("Displays cross-module hover links across fga.mod files", async () => {
    const confluenceUri = getDocUri("modular-models/model/confluence.fga");
    const ticketsUri = getDocUri("modular-models/model/jira/tickets.fga");

    const hoverAt = async (uri: vscode.Uri, line: number, snippet: string, offset = 1) => {
      const col = doc.lineAt(line).text.indexOf(snippet);
      assert.ok(col >= 0);
      return vscode.commands.executeCommand<vscode.Hover[]>(
        "vscode.executeHoverProvider",
        uri,
        new vscode.Position(line, col + offset),
      );
    };

    const hoverText = async (uri: vscode.Uri, line: number, snippet: string, offset = 1) => {
      const hovers = await hoverAt(uri, line, snippet, offset);
      assert.strictEqual(hovers.length, 1);
      const content = hovers[0].contents[0];
      assert.ok(content instanceof vscode.MarkdownString);
      return content.value;
    };

    await activate(confluenceUri);

    // Cross-module type references and `extend type` headers show clickable `[module <name>]` link
    const extendHover = await hoverText(confluenceUri, 2, "organization");
    assert.ok(extendHover.startsWith("[module core]("));
    assert.ok(extendHover.includes("core.fga#L5,6)"));

    const typeRefHover = await hoverText(confluenceUri, 8, "[organization]", 2);
    assert.ok(typeRefHover.startsWith("[module core]("));
    assert.ok(typeRefHover.includes("core.fga#L5,6)"));

    const userRefHover = await hoverText(confluenceUri, 14, "user");
    assert.ok(userRefHover.startsWith("[module core]("));
    assert.ok(userRefHover.includes("core.fga#L3,6)"));

    // Same-module type references stay silent
    assert.strictEqual((await hoverAt(confluenceUri, 13, "[space]", 2)).length, 0);

    // Cross-module inherited same-type relation shows `[module <name>]` link + snippet
    const inheritedHover = await hoverText(confluenceUri, 4, "member");
    assert.ok(inheritedHover.includes("[module core]("));
    assert.ok(inheritedHover.includes("core.fga#L7,12)"));
    assert.ok(inheritedHover.includes("```openfga\ndefine member: [user]\n```"));

    // Cross-type `from` relation shows `[type <owner>]` link into the defining module file + snippet
    const fromHover = await hoverText(confluenceUri, 9, "member");
    assert.ok(fromHover.includes("[type organization]("));
    assert.ok(fromHover.includes("core.fga#L7,12)"));
    assert.ok(fromHover.includes("```openfga\ndefine member: [user]\n```"));

    // Same-type, same-module relation shows snippet only
    assert.strictEqual(
      await hoverText(confluenceUri, 9, "from organization", 6),
      "```openfga\ndefine organization: [organization]\n```",
    );

    // Cross-file type reference within the same module stays silent; different module shows `[module core]`
    await activate(ticketsUri);
    assert.strictEqual((await hoverAt(ticketsUri, 4, "[project]", 2)).length, 0);
    const ticketUserHover = await hoverText(ticketsUri, 5, "user");
    assert.ok(ticketUserHover.startsWith("[module core]("));
    assert.ok(ticketUserHover.includes("core.fga#L3,6)"));

    // File link paths in `fga.mod` suppress bogus keyword hover fallback (e.g. `model` in `model/core.fga`)
    const modUri = getDocUri("modular-models/fga.mod");
    await activate(modUri);
    assert.strictEqual((await hoverAt(modUri, 2, "model/core.fga", 1)).length, 0);

    // Condition and context-parameter hovers in `.fga.yaml` (single- and multi-target)
    const yamlUri = getDocUri("diagnostics/diagnostics.fga.yaml");
    await activate(yamlUri);
    const originalYaml = doc.getText();
    try {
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
          "    grant_time: timestamp, # grant timestamp",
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
        ].join("\n"),
      );

      const expectedNonExpiredSnippet = [
        "```openfga",
        "condition non_expired_grant(",
        "  grant_time: timestamp, # grant timestamp",
        "  current_time: timestamp",
        ") {",
        "  current_time < grant_time",
        "}",
        "```",
      ].join("\n");

      // `[user with <cond>]` and `tuples[].condition.name` both show the dedented condition snippet
      assert.strictEqual(await hoverText(yamlUri, 6, "non_expired_grant"), expectedNonExpiredSnippet);
      assert.strictEqual(await hoverText(yamlUri, 21, "non_expired_grant"), expectedNonExpiredSnippet);

      // Tuple `condition.context` parameter shows parameter declaration directly (condition name is right above)
      assert.strictEqual(await hoverText(yamlUri, 23, "grant_time"), "```openfga\ngrant_time: timestamp\n```");

      // Query `context` parameter shared across conditions lists every matching condition with clickable link
      const sharedParamHover = await hoverText(yamlUri, 30, "current_time");
      assert.ok(sharedParamHover.includes("[condition non\\_expired\\_grant]("));
      assert.ok(sharedParamHover.includes("#L10,5)"));
      assert.ok(sharedParamHover.includes("```openfga\ncurrent_time: timestamp\n```"));
      assert.ok(sharedParamHover.includes("\n\n---\n\n"));
      assert.ok(sharedParamHover.includes("[condition within\\_hours]("));
      assert.ok(sharedParamHover.includes("#L14,26)"));

      // Query `context` parameter matching a single condition shows `[condition <name>]` link + parameter snippet
      const singleParamHover = await hoverText(yamlUri, 38, "max_hour");
      assert.ok(singleParamHover.includes("[condition within\\_hours]("));
      assert.ok(singleParamHover.includes("#L14,51)"));
      assert.ok(singleParamHover.includes("```openfga\nmax_hour: int\n```"));

      // Undefined keyword-named context param and condition declarations suppress hover fallback
      assert.strictEqual((await hoverAt(yamlUri, 31, "from")).length, 0);
      assert.strictEqual((await hoverAt(yamlUri, 7, "non_expired_grant")).length, 0);
      assert.strictEqual((await hoverAt(yamlUri, 8, "grant_time")).length, 0);
    } finally {
      await setTestContent(originalYaml);
    }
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

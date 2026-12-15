import * as antlr from "antlr4";
import OpenFGALexer from "@openfga/syntax-transformer/dist/gen/OpenFGALexer";
import OpenFGAParser from "@openfga/syntax-transformer/dist/gen/OpenFGAParser";
import OpenFGAParserListener from "@openfga/syntax-transformer/dist/gen/OpenFGAParserListener";
import { Hover, LocationLink, MarkupKind, Position, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import { getYamlModelSlice } from "./yaml-utils";

type Span = { start: number; end: number };
type Identifier = Span & { name: string };
type Declaration = {
  kind: "type" | "relation";
  name: string;
  ownerType?: string;
  selection: Span;
  range: Span;
};
type Relation = { declaration: Declaration; directTypes: string[] };
type TypeDefinition = { declaration: Declaration; relations: Relation[] };
type Reference =
  | { kind: "type"; identifier: Identifier }
  | { kind: "relation"; identifier: Identifier; type: string; tupleset?: string };

function identifier(context: antlr.ParserRuleContext | undefined | null, offsetDelta: number): Identifier | undefined {
  if (!context) return;
  const start = context.start?.start;
  const stop = context.stop?.stop;
  if (start === undefined || stop === undefined || start < 1 || stop < start) return;
  return { name: context.getText(), start: start + offsetDelta, end: stop + 1 + offsetDelta };
}

function declarationRange(
  source: string,
  startToken: antlr.Token | undefined,
  stopToken: antlr.Token | undefined,
  selection: Span,
  offsetDelta: number,
): Span {
  const rawStart =
    startToken?.start !== undefined && startToken.start >= 1 ? startToken.start + offsetDelta : selection.start;
  const rawEnd =
    stopToken?.stop !== undefined && stopToken.stop >= 1 ? stopToken.stop + 1 + offsetDelta : selection.end;
  const start = Math.min(rawStart, selection.start);
  let end = Math.max(rawEnd, selection.end);
  while (end > selection.end && /\s/.test(source[end - 1])) end--;
  return { start, end };
}

// Replace OpenFGA `#` comments with equal-length spaces to preserve offsets while leaving CEL comments and string literals intact.
const commentOrStringPattern =
  /\/\/[^\r\n]*|\b[bB]?[rR]"""[\s\S]*?"""|\b[bB]?[rR]'''[\s\S]*?'''|\b[bB]?[rR]"[^"\r\n]*"|\b[bB]?[rR]'[^'\r\n]*'|"""(?:\\[\s\S]|[^\\])*?"""|'''(?:\\[\s\S]|[^\\])*?'''|"(?:\\[^\r\n]|[^"\\\r\n])*"|'(?:\\[^\r\n]|[^'\\\r\n])*'|((?:^|[ \t])#[^\r\n]*)/gm;

function stripComments(source: string): string {
  return source.replace(commentOrStringPattern, (match, comment: string | undefined) =>
    comment ? " ".repeat(comment.length) : match,
  );
}

type TextSlice = { start: number; end: number };

const identifierPattern = "[A-Za-z_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*";
const typeHeaderPattern = new RegExp(`^\\s*(?:extend\\s+)?type\\s+${identifierPattern}(?:\\s*//.*)?$`);
const moduleHeaderPattern = new RegExp(`^\\s*module\\s+${identifierPattern}(?:\\s*//.*)?$`);
const conditionHeaderPattern = /^\s*condition(?:\s|$)/;

// Split into per-type slices so an incomplete `define` in one type does not cause ANTLR to consume the following `type` keyword.
function typeBlocks(source: string): TextSlice[] {
  const blocks: TextSlice[] = [];
  let blockStart: number | undefined;
  let offset = 0;

  for (const line of source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? []) {
    if (!line) break;
    const trimmed = line.trimEnd();
    if (conditionHeaderPattern.test(trimmed)) {
      if (blockStart !== undefined) {
        blocks.push({ start: blockStart, end: offset });
        blockStart = undefined;
      }
      break;
    }
    if (typeHeaderPattern.test(trimmed)) {
      if (blockStart !== undefined) blocks.push({ start: blockStart, end: offset });
      blockStart = offset;
    } else if (blockStart !== undefined && moduleHeaderPattern.test(trimmed)) {
      blocks.push({ start: blockStart, end: offset });
      blockStart = undefined;
    }
    offset += line.length;
  }
  if (blockStart !== undefined) blocks.push({ start: blockStart, end: source.length });
  return blocks;
}

function parseBlock(source: string, block: TextSlice): { types: TypeDefinition[]; references: Reference[] } {
  const offsetDelta = block.start - 1;
  const lexer = new OpenFGALexer(
    new antlr.InputStream(`\n${source.slice(block.start, block.end)}`) as antlr.CharStream,
  );
  lexer.removeErrorListeners();
  const parser = new OpenFGAParser(new antlr.CommonTokenStream(lexer));
  parser.removeErrorListeners();

  const types: TypeDefinition[] = [];
  const references: Reference[] = [];
  let currentType: TypeDefinition | undefined;
  let currentRelation: Relation | undefined;
  const listener = new OpenFGAParserListener();

  listener.enterTypeDef = (context) => {
    const name = identifier(context._typeName, offsetDelta);
    if (!name) {
      currentType = undefined;
      return;
    }
    const selection = { start: name.start, end: name.end };
    currentType = { declaration: { kind: "type", name: name.name, selection, range: selection }, relations: [] };
    types.push(currentType);
  };
  listener.exitTypeDef = () => {
    currentType = undefined;
  };
  listener.enterRelationDeclaration = (context) => {
    const name = identifier(context.relationName(), offsetDelta);
    if (!name || !currentType) {
      currentRelation = undefined;
      return;
    }
    const selection = { start: name.start, end: name.end };
    const range = declarationRange(source, context.DEFINE()?.symbol, context.stop ?? undefined, selection, offsetDelta);
    currentRelation = {
      declaration: { kind: "relation", name: name.name, ownerType: currentType.declaration.name, selection, range },
      directTypes: [],
    };
    currentType.relations.push(currentRelation);
  };
  listener.exitRelationDeclaration = () => {
    currentRelation = undefined;
  };
  listener.enterRelationDefTypeRestrictionBase = (context) => {
    const type = identifier(context._relationDefTypeRestrictionType, offsetDelta);
    const relation = identifier(context._relationDefTypeRestrictionRelation, offsetDelta);
    if (!type) return;
    references.push({ kind: "type", identifier: type });
    if (relation) {
      references.push({ kind: "relation", identifier: relation, type: type.name });
    } else if (!context._relationDefTypeRestrictionWildcard && !context.COLON() && !context.HASH()) {
      currentRelation?.directTypes.push(type.name);
    }
  };
  listener.enterRelationDefRewrite = (context) => {
    if (!currentType) return;
    const relation = identifier(context._rewriteComputedusersetName, offsetDelta);
    const tupleset = identifier(context._rewriteTuplesetName, offsetDelta);
    const hasFrom = Boolean(context.FROM());
    if (relation && (!hasFrom || tupleset)) {
      references.push({
        kind: "relation",
        identifier: relation,
        type: currentType.declaration.name,
        tupleset: tupleset?.name,
      });
    }
    if (tupleset) {
      references.push({ kind: "relation", identifier: tupleset, type: currentType.declaration.name });
    }
  };
  new antlr.ParseTreeWalker().walk(listener, parser.typeDef());
  return { types, references };
}

function toRange(document: TextDocument, span: Span): Range {
  return { start: document.positionAt(span.start), end: document.positionAt(span.end) };
}

type SymbolResolution =
  | { status: "unhandled" }
  | { status: "suppressed" }
  | { status: "resolved"; origin: Span; enclosingType?: string; targets: Declaration[] };

export type SymbolHoverResult = { handled: false } | { handled: true; hover?: Hover };

function spanContains(span: Span, offset: number, inclusiveEnd: boolean): boolean {
  return span.start <= offset && (inclusiveEnd ? offset <= span.end : offset < span.end);
}

const yamlModelSliceCache = new WeakMap<
  TextDocument,
  { version: number; text: string; slice: TextSlice | undefined }
>();

function getModelSlice(document: TextDocument, text: string): TextSlice | undefined {
  if (document.languageId === "openfga") {
    return { start: 0, end: text.length };
  }
  if (document.languageId === "yaml-store-openfga") {
    const cached = yamlModelSliceCache.get(document);
    if (cached && cached.version === document.version && cached.text === text) {
      return cached.slice;
    }
    const slice = getYamlModelSlice(text);
    yamlModelSliceCache.set(document, { version: document.version, text, slice });
    return slice;
  }
  return undefined;
}

function resolveSymbol(
  document: TextDocument,
  position: Position,
  options: { inclusiveEnd: boolean; relationsOnly?: boolean },
): SymbolResolution {
  const text = document.getText();
  const modelSlice = getModelSlice(document, text);
  if (!modelSlice || modelSlice.start === modelSlice.end) return { status: "unhandled" };

  const offset = document.offsetAt(position);
  const inclusiveEndAllowed = options.inclusiveEnd && !/\s/.test(text[modelSlice.end - 1]);
  if (offset < modelSlice.start || (inclusiveEndAllowed ? offset > modelSlice.end : offset >= modelSlice.end)) {
    return { status: "unhandled" };
  }

  const baseOffset = modelSlice.start;
  const relativeOffset = offset - baseOffset;
  const source = stripComments(text.slice(modelSlice.start, modelSlice.end));
  const blocks = typeBlocks(source);
  const activeIndex = blocks.findIndex(
    (block) => block.start <= relativeOffset && (relativeOffset < block.end || block.end === source.length),
  );
  if (activeIndex < 0) return { status: "unhandled" };

  const active = parseBlock(source, blocks[activeIndex]);
  const reference = active.references.find(({ identifier: name }) =>
    spanContains(name, relativeOffset, options.inclusiveEnd),
  );
  if (!reference) {
    if (options.relationsOnly) {
      const onDeclaration = active.types.some(
        (type) =>
          spanContains(type.declaration.selection, relativeOffset, false) ||
          type.relations.some((relation) => spanContains(relation.declaration.selection, relativeOffset, false)),
      );
      if (onDeclaration) return { status: "suppressed" };
    }
    return { status: "unhandled" };
  }
  if (options.relationsOnly && reference.kind !== "relation") return { status: "suppressed" };

  const types: TypeDefinition[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const parsed = i === activeIndex ? active : parseBlock(source, blocks[i]);
    types.push(...parsed.types);
  }

  let targets: Declaration[];
  if (reference.kind === "type") {
    targets = types
      .filter((type) => type.declaration.name === reference.identifier.name)
      .map((type) => type.declaration);
  } else {
    const relations = (type: string, name: string) =>
      types
        .filter((item) => item.declaration.name === type)
        .flatMap((item) => item.relations)
        .filter((item) => item.declaration.name === name);
    const targetTypes = reference.tupleset
      ? relations(reference.type, reference.tupleset).flatMap((relation) => relation.directTypes)
      : [reference.type];
    targets = targetTypes.flatMap((type) => relations(type, reference.identifier.name).map((item) => item.declaration));
  }

  const shiftSpan = (span: Span): Span => ({ start: span.start + baseOffset, end: span.end + baseOffset });
  const unique = new Map<number, Declaration>();
  for (const target of targets) {
    unique.set(target.selection.start, {
      ...target,
      selection: shiftSpan(target.selection),
      range: shiftSpan(target.range),
    });
  }
  return {
    status: "resolved",
    origin: shiftSpan(reference.identifier),
    enclosingType: active.types[0]?.declaration.name,
    targets: [...unique.values()],
  };
}

export function getDefinitionLocations(document: TextDocument, position: Position): LocationLink[] {
  const resolved = resolveSymbol(document, position, { inclusiveEnd: true });
  if (resolved.status !== "resolved") return [];

  const originSelectionRange = toRange(document, resolved.origin);
  return resolved.targets.map((target) => {
    const targetStart = document.positionAt(target.selection.start);
    // Use a collapsed range at the declaration start for both targetRange and targetSelectionRange.
    // VS Code renders any non-empty targetRange as a Ctrl/Cmd-hover code preview, which duplicates
    // relation hovers and shows unwanted previews for types. Collapsing both preserves the LocationLink
    // containment contract (targetRange contains targetSelectionRange) while keeping Ctrl/Cmd-click navigation.
    const collapsedTarget = { start: targetStart, end: targetStart };
    return LocationLink.create(document.uri, collapsedTarget, collapsedTarget, originSelectionRange);
  });
}

const maxHoverSnippetLines = 15;

function formatHoverSnippet(document: TextDocument, range: Range): string {
  const linePrefix = document.getText({
    start: { line: range.start.line, character: 0 },
    end: range.start,
  });
  const indent = /^\s*$/.test(linePrefix) ? linePrefix : "";
  const lines = document
    .getText(range)
    .split(/\r\n|\r|\n/)
    .map((line, index) => (index > 0 && indent && line.startsWith(indent) ? line.slice(indent.length) : line));
  if (lines.length <= maxHoverSnippetLines) return lines.join("\n");
  const remaining = lines.length - maxHoverSnippetLines;
  return [
    ...lines.slice(0, maxHoverSnippetLines),
    `  # ... (${remaining} more ${remaining === 1 ? "line" : "lines"})`,
  ].join("\n");
}

function targetLinkUri(document: TextDocument, target: Declaration): string {
  const pos = document.positionAt(target.selection.start);
  const baseUri = document.uri.split("#")[0].replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `${baseUri}#L${pos.line + 1},${pos.character + 1}`;
}

function markdownCodeBlock(code: string): string {
  const maxBackticks = (code.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, maxBackticks + 1));
  return `${fence}openfga\n${code}\n${fence}`;
}

export function getSymbolHover(document: TextDocument, position: Position): SymbolHoverResult {
  const resolved = resolveSymbol(document, position, { inclusiveEnd: false, relationsOnly: true });
  if (resolved.status === "unhandled") return { handled: false };
  if (resolved.status === "suppressed" || !resolved.targets.length) return { handled: true };

  const showOwnerType =
    resolved.targets.length > 1 || resolved.targets.some((target) => target.ownerType !== resolved.enclosingType);

  const sections = resolved.targets.map((target) => {
    const snippet = markdownCodeBlock(formatHoverSnippet(document, toRange(document, target.range)));
    if (showOwnerType && target.ownerType) {
      const link = targetLinkUri(document, target);
      const ownerType = target.ownerType.replace(/[\\_]/g, "\\$&");
      return `[type ${ownerType}](${link})\n\n${snippet}`;
    }
    return snippet;
  });

  return {
    handled: true,
    hover: {
      contents: {
        kind: MarkupKind.Markdown,
        value: sections.join("\n\n---\n\n"),
      },
      range: toRange(document, resolved.origin),
    },
  };
}

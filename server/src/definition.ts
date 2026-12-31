import * as symbols from "@openfga/frontend-utils/dist/utilities/symbols";
import { DocumentLink, Hover, LocationLink, MarkupKind, Position, Range } from "vscode-languageserver";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI, Utils } from "vscode-uri";
import {
  YamlConditionRef,
  YamlContextParamRef,
  YamlFileRef,
  YamlRelationRef,
  YamlStoreInfo,
  getModFileContents,
  getModFileEntries,
  getYamlStoreInfo,
} from "./yaml-utils";

export type ReadExternalFile = (
  baseUri: URI,
  relativePath: string,
) => Promise<{ uri: URI; document: TextDocument } | undefined>;

type Span = symbols.Span;
type Declaration = symbols.SymbolDeclaration;

/** Model text from a document. `start` is non-zero for the `model` block of a `.fga.yaml` file. */
type ModelSource = { document: TextDocument; start: number; text: string };

function toRange(document: TextDocument, span: Span): Range {
  return { start: document.positionAt(span.start), end: document.positionAt(span.end) };
}

type ResolvedTarget = {
  document: TextDocument;
  declaration: Declaration;
};

type SymbolResolution =
  | { status: "unhandled" }
  | { status: "suppressed" }
  | {
      status: "resolved";
      origin: Span;
      enclosingType?: string;
      enclosingModule?: string;
      targets: ResolvedTarget[];
    };

export type SymbolHoverResult = { handled: false } | { handled: true; hover?: Hover };

function spanContains(span: Span, offset: number, inclusiveEnd: boolean): boolean {
  return span.start <= offset && (inclusiveEnd ? offset <= span.end : offset < span.end);
}

const yamlStoreInfoCache = new WeakMap<TextDocument, { version: number; text: string; info: YamlStoreInfo }>();

function getCachedYamlStoreInfo(document: TextDocument, text: string): YamlStoreInfo {
  const cached = yamlStoreInfoCache.get(document);
  if (cached && cached.version === document.version && cached.text === text) {
    return cached.info;
  }
  const info = getYamlStoreInfo(text);
  yamlStoreInfoCache.set(document, { version: document.version, text, info });
  return info;
}

function shiftSpan(span: Span, baseOffset: number): Span {
  return { start: span.start + baseOffset, end: span.end + baseOffset };
}

function modelSource(document: TextDocument, slice?: Span): ModelSource {
  const text = document.getText();
  return slice
    ? { document, start: slice.start, text: text.slice(slice.start, slice.end) }
    : { document, start: 0, text };
}

function deduplicateTargets(targets: ResolvedTarget[]): ResolvedTarget[] {
  const unique = new Map<string, ResolvedTarget>();
  for (const target of targets) {
    unique.set(`${target.document.uri}#${target.declaration.nameSpan.start}`, target);
  }
  return [...unique.values()];
}

// Resolves a query across model sources, shifting declaration spans to document offsets.
function lookup(sources: ModelSource[], query: symbols.SymbolQuery): { targets: ResolvedTarget[]; complete: boolean } {
  const { matches, complete } = symbols.findDeclarations(
    sources.map(({ text }) => text),
    query,
  );
  const targets = matches.map(({ sourceIndex, declaration }) => {
    const { document, start } = sources[sourceIndex];
    return {
      document,
      declaration: {
        ...declaration,
        nameSpan: shiftSpan(declaration.nameSpan, start),
        span: shiftSpan(declaration.span, start),
      },
    };
  });
  return { targets: deduplicateTargets(targets), complete };
}

async function loadSiblingModuleDocuments(
  document: TextDocument,
  readExternalFile: ReadExternalFile | undefined,
): Promise<TextDocument[]> {
  if (!readExternalFile) return [];
  const fileUri = URI.parse(document.uri);
  if (fileUri.scheme === "untitled") return [];
  const normalizedFileUri = fileUri.toString();

  let dir = Utils.dirname(fileUri);
  for (;;) {
    const loaded = await readExternalFile(Utils.joinPath(dir, "_"), "fga.mod");
    if (loaded) {
      const modulePaths = getModulePaths(loaded.document);
      const isMember = modulePaths.some(
        (modulePath) => Utils.resolvePath(loaded.uri, "..", modulePath).toString() === normalizedFileUri,
      );
      if (isMember) {
        const siblingPaths = modulePaths.filter(
          (modulePath) => Utils.resolvePath(loaded.uri, "..", modulePath).toString() !== normalizedFileUri,
        );
        const siblingFiles = await Promise.all(
          siblingPaths.map((modulePath) => readExternalFile(loaded.uri, modulePath)),
        );
        return siblingFiles
          .filter((file): file is { uri: URI; document: TextDocument } => file !== undefined)
          .map((file) => file.document);
      }
    }
    const parent = Utils.dirname(dir);
    if (parent.toString() === dir.toString()) return [];
    dir = parent;
  }
}

async function resolveInModel(
  source: ModelSource,
  offset: number,
  options: { inclusiveEnd: boolean; relationsOnly?: boolean; allowSiblingModules?: boolean },
  readExternalFile?: ReadExternalFile,
): Promise<SymbolResolution> {
  const relativeOffset = offset - source.start;
  const reference = symbols.getReferenceAt(source.text, relativeOffset, { inclusiveEnd: options.inclusiveEnd });
  if (!reference) {
    // Hovering a declaration name shows nothing instead of falling back to keyword documentation.
    if (options.relationsOnly && symbols.getDeclarationAt(source.text, relativeOffset)) return { status: "suppressed" };
    return { status: "unhandled" };
  }
  if (options.relationsOnly && reference.kind === "type" && !reference.module) {
    return { status: "suppressed" };
  }

  let result = lookup([source], reference);
  if (!result.complete && options.allowSiblingModules && reference.module) {
    const siblings = await loadSiblingModuleDocuments(source.document, readExternalFile);
    result = lookup([source, ...siblings.map((sibling) => modelSource(sibling))], reference);
  }

  return {
    status: "resolved",
    origin: shiftSpan(reference.span, source.start),
    enclosingType: reference.enclosingType,
    enclosingModule: reference.module,
    targets: result.targets,
  };
}

async function loadExternalModelDocuments(
  baseUri: URI,
  modelFile: string,
  readExternalFile: ReadExternalFile | undefined,
): Promise<TextDocument[]> {
  if (!readExternalFile) return [];
  if (/\.json$/i.test(modelFile)) return [];

  const loaded = await readExternalFile(baseUri, normalizeRelativePath(modelFile));
  if (!loaded) return [];

  if (/(?:^|[\\/])fga\.mod$/.test(modelFile) || loaded.uri.path.endsWith("/fga.mod")) {
    const modulePaths = getModulePaths(loaded.document);
    const moduleFiles = await Promise.all(modulePaths.map((modulePath) => readExternalFile(loaded.uri, modulePath)));
    return moduleFiles
      .filter((file): file is { uri: URI; document: TextDocument } => file !== undefined)
      .map((f) => f.document);
  }

  return [loaded.document];
}

async function loadYamlModelSources(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  readExternalFile: ReadExternalFile | undefined,
): Promise<ModelSource[]> {
  if (storeInfo.modelSlice && storeInfo.modelSlice.start < storeInfo.modelSlice.end) {
    return [modelSource(document, storeInfo.modelSlice)];
  }
  if (!storeInfo.modelFile) return [];
  const externalDocs = await loadExternalModelDocuments(URI.parse(document.uri), storeInfo.modelFile, readExternalFile);
  return externalDocs.filter((externalDoc) => externalDoc.getText().length > 0).map((doc) => modelSource(doc));
}

async function resolveYamlRelationRef(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  ref: YamlRelationRef,
  readExternalFile: ReadExternalFile | undefined,
): Promise<SymbolResolution> {
  const sources = await loadYamlModelSources(document, storeInfo, readExternalFile);
  return {
    status: "resolved",
    origin: { start: ref.start, end: ref.end },
    enclosingType: ref.ownerType,
    targets: lookup(sources, { kind: "relation", type: ref.ownerType, name: ref.relation }).targets,
  };
}

async function resolveYamlConditionRef(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  ref: YamlConditionRef,
  readExternalFile: ReadExternalFile | undefined,
): Promise<SymbolResolution> {
  const sources = await loadYamlModelSources(document, storeInfo, readExternalFile);
  return {
    status: "resolved",
    origin: { start: ref.start, end: ref.end },
    targets: lookup(sources, { kind: "condition", name: ref.condition }).targets,
  };
}

async function resolveYamlContextParamRef(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  ref: YamlContextParamRef,
  readExternalFile: ReadExternalFile | undefined,
): Promise<SymbolResolution> {
  const sources = await loadYamlModelSources(document, storeInfo, readExternalFile);
  return {
    status: "resolved",
    origin: { start: ref.start, end: ref.end },
    enclosingType: ref.condition,
    targets: lookup(sources, { kind: "conditionParam", name: ref.param, condition: ref.condition }).targets,
  };
}

function isInsideModelSlice(text: string, modelSlice: Span, offset: number, inclusiveEnd: boolean): boolean {
  if (modelSlice.start === modelSlice.end) return false;
  const inclusiveEndAllowed = inclusiveEnd && !/\s/.test(text[modelSlice.end - 1]);
  return offset >= modelSlice.start && (inclusiveEndAllowed ? offset <= modelSlice.end : offset < modelSlice.end);
}

async function resolveSymbol(
  document: TextDocument,
  position: Position,
  options: { inclusiveEnd: boolean; relationsOnly?: boolean },
  readExternalFile?: ReadExternalFile,
): Promise<SymbolResolution> {
  const text = document.getText();
  const offset = document.offsetAt(position);

  if (document.languageId === "openfga") {
    const slice = { start: 0, end: text.length };
    if (!isInsideModelSlice(text, slice, offset, options.inclusiveEnd)) return { status: "unhandled" };
    return resolveInModel(modelSource(document), offset, { ...options, allowSiblingModules: true }, readExternalFile);
  }

  if (document.languageId === "yaml-store-openfga") {
    const storeInfo = getCachedYamlStoreInfo(document, text);
    if (storeInfo.modelSlice && isInsideModelSlice(text, storeInfo.modelSlice, offset, options.inclusiveEnd)) {
      return resolveInModel(modelSource(document, storeInfo.modelSlice), offset, options, readExternalFile);
    }
    const yamlRef = storeInfo.relationRefs.find((ref) => spanContains(ref, offset, options.inclusiveEnd));
    if (yamlRef) {
      return resolveYamlRelationRef(document, storeInfo, yamlRef, readExternalFile);
    }
    const conditionRef = storeInfo.conditionRefs.find((ref) => spanContains(ref, offset, options.inclusiveEnd));
    if (conditionRef) {
      return resolveYamlConditionRef(document, storeInfo, conditionRef, readExternalFile);
    }
    const contextParamRef = storeInfo.contextParamRefs.find((ref) => spanContains(ref, offset, options.inclusiveEnd));
    if (contextParamRef) {
      return resolveYamlContextParamRef(document, storeInfo, contextParamRef, readExternalFile);
    }
  }

  return { status: "unhandled" };
}

function getDocumentFileRefs(document: TextDocument): YamlFileRef[] {
  if (document.languageId === "yaml-store-openfga") {
    return getCachedYamlStoreInfo(document, document.getText()).fileRefs;
  }
  if (document.languageId === "mod-openfga") {
    return getModFileEntries(document.getText());
  }
  return [];
}

function isLocalFilePath(path: string): boolean {
  return path.trim().length > 0 && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(path) && !/^[a-zA-Z]:[\\/]/.test(path);
}

function normalizeRelativePath(path: string): string {
  return path.replace(/\\/g, "/");
}

// `fga.mod` entries, deduplicated and with forward slashes, so they resolve and compare like document links.
function getModulePaths(fgaMod: TextDocument): string[] {
  return [...new Set(getModFileContents(fgaMod.getText()).map(normalizeRelativePath))];
}

export function getDocumentLinks(document: TextDocument): DocumentLink[] {
  const refs = getDocumentFileRefs(document);
  if (!refs.length) return [];

  const baseUri = URI.parse(document.uri);
  if (baseUri.scheme === "untitled") return [];
  const links: DocumentLink[] = [];
  for (const ref of refs) {
    if (!isLocalFilePath(ref.path)) continue;
    const targetUri = Utils.resolvePath(baseUri, "..", normalizeRelativePath(ref.path)).toString();
    links.push(DocumentLink.create(toRange(document, ref), targetUri));
  }
  return links;
}

export async function getDefinitionLocations(
  document: TextDocument,
  position: Position,
  readExternalFile?: ReadExternalFile,
): Promise<LocationLink[]> {
  const fileRefs = getDocumentFileRefs(document);
  if (fileRefs.length) {
    const offset = document.offsetAt(position);
    const fileRef = fileRefs.find((item) => spanContains(item, offset, true));
    if (fileRef) {
      const baseUri = URI.parse(document.uri);
      if (!readExternalFile || baseUri.scheme === "untitled" || !isLocalFilePath(fileRef.path)) return [];
      const loaded = await readExternalFile(baseUri, normalizeRelativePath(fileRef.path));
      if (!loaded) return [];
      const originSelectionRange = toRange(document, fileRef);
      const startOfFile = { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
      return [LocationLink.create(loaded.uri.toString(), startOfFile, startOfFile, originSelectionRange)];
    }
  }

  const resolved = await resolveSymbol(document, position, { inclusiveEnd: true }, readExternalFile);
  if (resolved.status !== "resolved") return [];

  const originSelectionRange = toRange(document, resolved.origin);
  return resolved.targets.map(({ document: targetDoc, declaration: target }) => {
    const targetStart = targetDoc.positionAt(target.nameSpan.start);
    // Use a collapsed range at the declaration start for both targetRange and targetSelectionRange.
    // VS Code renders any non-empty targetRange as a Ctrl/Cmd-hover code preview, which duplicates
    // relation hovers and shows unwanted previews for types. Collapsing both preserves the LocationLink
    // containment contract (targetRange contains targetSelectionRange) while keeping Ctrl/Cmd-click navigation.
    const collapsedTarget = { start: targetStart, end: targetStart };
    return LocationLink.create(targetDoc.uri, collapsedTarget, collapsedTarget, originSelectionRange);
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
  const pos = document.positionAt(target.nameSpan.start);
  const baseUri = document.uri.split("#")[0].replace(/\(/g, "%28").replace(/\)/g, "%29");
  return `${baseUri}#L${pos.line + 1},${pos.character + 1}`;
}

function markdownCodeBlock(code: string): string {
  const maxBackticks = (code.match(/`+/g) ?? []).reduce((max, run) => Math.max(max, run.length), 0);
  const fence = "`".repeat(Math.max(3, maxBackticks + 1));
  return `${fence}openfga\n${code}\n${fence}`;
}

function escapeMarkdownLabel(label: string): string {
  return label.replace(/[\\_]/g, "\\$&");
}

export async function getSymbolHover(
  document: TextDocument,
  position: Position,
  readExternalFile?: ReadExternalFile,
): Promise<SymbolHoverResult> {
  const fileRefs = getDocumentFileRefs(document);
  if (fileRefs.length) {
    const offset = document.offsetAt(position);
    if (fileRefs.some((item) => spanContains(item, offset, false))) {
      return { handled: true };
    }
  }

  const resolved = await resolveSymbol(
    document,
    position,
    { inclusiveEnd: false, relationsOnly: true },
    readExternalFile,
  );
  if (resolved.status === "unhandled") return { handled: false };
  if (resolved.status === "suppressed" || !resolved.targets.length) return { handled: true };

  if (resolved.targets[0].declaration.kind === "type") {
    const crossModuleTargets = resolved.targets.filter(({ declaration: target }) =>
      Boolean(resolved.enclosingModule && target.module && target.module !== resolved.enclosingModule),
    );
    if (!crossModuleTargets.length) return { handled: true };

    const sections = crossModuleTargets.map(({ document: targetDoc, declaration: target }) => {
      const link = targetLinkUri(targetDoc, target);
      return `[module ${escapeMarkdownLabel(target.module!)}](${link})`;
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

  const targetKind = resolved.targets[0].declaration.kind;
  const showOwnerHeader =
    targetKind !== "condition" &&
    (resolved.targets.length > 1 ||
      resolved.targets.some(({ declaration: target }) => target.owner !== resolved.enclosingType));
  const ownerPrefix = targetKind === "conditionParam" ? "condition" : "type";

  const sections = resolved.targets.map(({ document: targetDoc, declaration: target }) => {
    const snippet = markdownCodeBlock(formatHoverSnippet(targetDoc, toRange(targetDoc, target.span)));
    if (showOwnerHeader && target.owner) {
      const link = targetLinkUri(targetDoc, target);
      return `[${ownerPrefix} ${escapeMarkdownLabel(target.owner)}](${link})\n\n${snippet}`;
    }
    if (resolved.enclosingModule && target.module && target.module !== resolved.enclosingModule) {
      const link = targetLinkUri(targetDoc, target);
      return `[module ${escapeMarkdownLabel(target.module)}](${link})\n\n${snippet}`;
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

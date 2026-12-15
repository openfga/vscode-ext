import * as antlr from "antlr4";
import OpenFGALexer from "@openfga/syntax-transformer/dist/gen/OpenFGALexer";
import OpenFGAParser from "@openfga/syntax-transformer/dist/gen/OpenFGAParser";
import OpenFGAParserListener from "@openfga/syntax-transformer/dist/gen/OpenFGAParserListener";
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

type Span = { start: number; end: number };
type Identifier = Span & { name: string };
type Declaration = {
  kind: "type" | "relation" | "condition" | "conditionParam";
  name: string;
  ownerType?: string;
  moduleName?: string;
  isExtension?: boolean;
  selection: Span;
  range: Span;
};
type Relation = { declaration: Declaration; directTypes: string[] };
type TypeDefinition = { declaration: Declaration; relations: Relation[] };
type ConditionDefinition = { declaration: Declaration; parameters: Declaration[] };
type Reference =
  | { kind: "type"; identifier: Identifier; fromExtension?: boolean }
  | { kind: "relation"; identifier: Identifier; type: string; tupleset?: string }
  | { kind: "condition"; identifier: Identifier };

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

// Mask strings and comments with equal-length spaces (keeping line breaks) for header scanning inside CEL bodies.
function maskStringsAndComments(source: string): string {
  return source.replace(commentOrStringPattern, (match) => match.replace(/[^\r\n]/g, " "));
}

type TextSlice = { start: number; end: number };
type TypeBlock = TextSlice & { typeName: string; isExtension: boolean; moduleName?: string };
type ConditionBlock = TextSlice & { conditionName: string; moduleName?: string };

const identifierPattern = "[A-Za-z_][A-Za-z0-9_-]*(?:[./][A-Za-z0-9_-]+)*";
const typeHeaderPattern = new RegExp(`^\\s*(extend\\s+)?type\\s+(${identifierPattern})(?:\\s*//.*)?$`);
const moduleHeaderPattern = new RegExp(`^\\s*module\\s+(${identifierPattern})(?:\\s*//.*)?$`);
const conditionHeaderPattern = /^\s*condition(?:\s|$)/;
const conditionDeclPattern = new RegExp(`^\\s*condition\\s+(${identifierPattern})(?:\\s*\\(|\\s*$)`);

function conditionBlocks(source: string): ConditionBlock[] {
  const masked = maskStringsAndComments(source);
  const blocks: ConditionBlock[] = [];
  let current: { start: number; conditionName: string; moduleName?: string } | undefined;
  let currentModule: string | undefined;
  let offset = 0;

  for (const line of masked.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? []) {
    if (!line) break;
    const trimmed = line.trimEnd();
    const condMatch = conditionDeclPattern.exec(trimmed);
    if (condMatch) {
      if (current) blocks.push({ ...current, end: offset });
      current = { start: offset, conditionName: condMatch[1], moduleName: currentModule };
    } else if (typeHeaderPattern.test(trimmed)) {
      if (current) {
        blocks.push({ ...current, end: offset });
        current = undefined;
      }
    } else {
      const moduleMatch = moduleHeaderPattern.exec(trimmed);
      if (moduleMatch) {
        if (current) {
          blocks.push({ ...current, end: offset });
          current = undefined;
        }
        currentModule = moduleMatch[1];
      }
    }
    offset += line.length;
  }
  if (current) blocks.push({ ...current, end: source.length });
  return blocks;
}

function parseConditionBlock(source: string, block: ConditionBlock): ConditionDefinition[] {
  const offsetDelta = block.start - 1;
  const lexer = new OpenFGALexer(
    new antlr.InputStream(`\n${source.slice(block.start, block.end)}`) as antlr.CharStream,
  );
  lexer.removeErrorListeners();
  const parser = new OpenFGAParser(new antlr.CommonTokenStream(lexer));
  parser.removeErrorListeners();

  const conditions: ConditionDefinition[] = [];
  let currentCondition: ConditionDefinition | undefined;
  const listener = new OpenFGAParserListener();

  listener.enterCondition = (context) => {
    const name = identifier(context.conditionName(), offsetDelta);
    if (!name) {
      currentCondition = undefined;
      return;
    }
    const selection = { start: name.start, end: name.end };
    const range = declarationRange(
      source,
      context.CONDITION()?.symbol,
      context.stop ?? undefined,
      selection,
      offsetDelta,
    );
    currentCondition = {
      declaration: {
        kind: "condition",
        name: name.name,
        moduleName: block.moduleName,
        selection,
        range,
      },
      parameters: [],
    };
    conditions.push(currentCondition);
  };
  listener.exitCondition = () => {
    currentCondition = undefined;
  };
  listener.enterConditionParameter = (context) => {
    const name = identifier(context.parameterName(), offsetDelta);
    if (!name || !currentCondition) return;
    const selection = { start: name.start, end: name.end };
    const range = declarationRange(source, undefined, context.stop ?? undefined, selection, offsetDelta);
    currentCondition.parameters.push({
      kind: "conditionParam",
      name: name.name,
      ownerType: currentCondition.declaration.name,
      moduleName: block.moduleName,
      selection,
      range,
    });
  };
  new antlr.ParseTreeWalker().walk(listener, parser.condition());
  return conditions;
}

// Split into per-type slices so an incomplete `define` in one type does not cause ANTLR to consume the following `type` keyword.
function typeBlocks(source: string): TypeBlock[] {
  const blocks: TypeBlock[] = [];
  let current: { start: number; typeName: string; isExtension: boolean; moduleName?: string } | undefined;
  let currentModule: string | undefined;
  let offset = 0;

  for (const line of source.match(/[^\r\n]*(?:\r\n|\r|\n|$)/g) ?? []) {
    if (!line) break;
    const trimmed = line.trimEnd();
    if (conditionHeaderPattern.test(trimmed)) {
      if (current) {
        blocks.push({ ...current, end: offset });
        current = undefined;
      }
      break;
    }
    const typeMatch = typeHeaderPattern.exec(trimmed);
    if (typeMatch) {
      if (current) blocks.push({ ...current, end: offset });
      current = {
        start: offset,
        typeName: typeMatch[2],
        isExtension: Boolean(typeMatch[1]),
        moduleName: currentModule,
      };
    } else {
      const moduleMatch = moduleHeaderPattern.exec(trimmed);
      if (moduleMatch) {
        if (current) {
          blocks.push({ ...current, end: offset });
          current = undefined;
        }
        currentModule = moduleMatch[1];
      }
    }
    offset += line.length;
  }
  if (current) blocks.push({ ...current, end: source.length });
  return blocks;
}

function parseBlock(source: string, block: TypeBlock): { types: TypeDefinition[]; references: Reference[] } {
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
    currentType = {
      declaration: {
        kind: "type",
        name: name.name,
        moduleName: block.moduleName,
        isExtension: block.isExtension,
        selection,
        range: selection,
      },
      relations: [],
    };
    types.push(currentType);
    if (block.isExtension) {
      references.push({ kind: "type", identifier: name, fromExtension: true });
    }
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
      declaration: {
        kind: "relation",
        name: name.name,
        ownerType: currentType.declaration.name,
        moduleName: block.moduleName,
        selection,
        range,
      },
      directTypes: [],
    };
    currentType.relations.push(currentRelation);
  };
  listener.exitRelationDeclaration = () => {
    currentRelation = undefined;
  };
  listener.enterRelationDefTypeRestriction = (context) => {
    const condition = identifier(context.conditionName(), offsetDelta);
    if (condition) {
      references.push({ kind: "condition", identifier: condition });
    }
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

function shiftDeclaration(declaration: Declaration, baseOffset: number): Declaration {
  return {
    ...declaration,
    selection: shiftSpan(declaration.selection, baseOffset),
    range: shiftSpan(declaration.range, baseOffset),
  };
}

type ScopedTypeDefinition = {
  document: TextDocument;
  baseOffset: number;
  type: TypeDefinition;
};

type ParsedDslSource = {
  document: TextDocument;
  baseOffset: number;
  source: string;
  blocks: TypeBlock[];
  parsedBlocks: Map<number, TypeDefinition[]>;
  condBlocks?: ConditionBlock[];
  parsedCondBlocks?: Map<number, ConditionDefinition[]>;
};

type ScopedConditionDefinition = {
  document: TextDocument;
  baseOffset: number;
  condition: ConditionDefinition;
};

function getConditionBlocksForSource(item: ParsedDslSource): ConditionBlock[] {
  if (!item.condBlocks) {
    item.condBlocks = conditionBlocks(item.source);
  }
  return item.condBlocks;
}

function getParsedConditions(sources: ParsedDslSource[], conditionName?: string): ScopedConditionDefinition[] {
  const result: ScopedConditionDefinition[] = [];
  for (const item of sources) {
    const condBlocks = getConditionBlocksForSource(item);
    if (!item.parsedCondBlocks) item.parsedCondBlocks = new Map();
    for (let i = 0; i < condBlocks.length; i++) {
      if (conditionName !== undefined && condBlocks[i].conditionName !== conditionName) continue;
      let parsed = item.parsedCondBlocks.get(i);
      if (!parsed) {
        parsed = parseConditionBlock(item.source, condBlocks[i]);
        item.parsedCondBlocks.set(i, parsed);
      }
      for (const condition of parsed) {
        result.push({ document: item.document, baseOffset: item.baseOffset, condition });
      }
    }
  }
  return result;
}

function getParsedTypesForNames(sources: ParsedDslSource[], names: Set<string>): ScopedTypeDefinition[] {
  const result: ScopedTypeDefinition[] = [];
  for (const item of sources) {
    for (let i = 0; i < item.blocks.length; i++) {
      if (!names.has(item.blocks[i].typeName)) continue;
      let parsedTypes = item.parsedBlocks.get(i);
      if (!parsedTypes) {
        parsedTypes = parseBlock(item.source, item.blocks[i]).types;
        item.parsedBlocks.set(i, parsedTypes);
      }
      for (const type of parsedTypes) {
        result.push({ document: item.document, baseOffset: item.baseOffset, type });
      }
    }
  }
  return result;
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
      const modulePaths = [...new Set(getModFileContents(loaded.document.getText()))];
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

async function resolveInDslSlice(
  document: TextDocument,
  text: string,
  modelSlice: TextSlice,
  offset: number,
  options: { inclusiveEnd: boolean; relationsOnly?: boolean; allowSiblingModules?: boolean },
  readExternalFile?: ReadExternalFile,
): Promise<SymbolResolution> {
  const baseOffset = modelSlice.start;
  const relativeOffset = offset - baseOffset;
  const source = stripComments(text.slice(modelSlice.start, modelSlice.end));
  const blocks = typeBlocks(source);
  const activeIndex = blocks.findIndex(
    (block) => block.start <= relativeOffset && (relativeOffset < block.end || block.end === source.length),
  );
  if (activeIndex < 0) {
    if (options.relationsOnly) {
      const condBlocks = conditionBlocks(source);
      const activeCond = condBlocks.find(
        (block) => block.start <= relativeOffset && (relativeOffset < block.end || block.end === source.length),
      );
      if (activeCond) {
        const parsedConds = parseConditionBlock(source, activeCond);
        const onCondDecl = parsedConds.some(
          (cond) =>
            spanContains(cond.declaration.selection, relativeOffset, false) ||
            cond.parameters.some((param) => spanContains(param.selection, relativeOffset, false)),
        );
        if (onCondDecl) return { status: "suppressed" };
      }
    }
    return { status: "unhandled" };
  }

  const activeBlock = blocks[activeIndex];
  const active = parseBlock(source, activeBlock);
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
  if (options.relationsOnly && reference.kind === "type" && !activeBlock.moduleName) {
    return { status: "suppressed" };
  }

  const parsedBlocks = new Map<number, TypeDefinition[]>([[activeIndex, active.types]]);
  const dslSources: ParsedDslSource[] = [{ document, baseOffset, source, blocks, parsedBlocks }];

  const findRelations = (typeNames: Set<string>, relationName: string) =>
    getParsedTypesForNames(dslSources, typeNames).flatMap(
      ({ document: targetDoc, baseOffset: targetBaseOffset, type }) =>
        typeNames.has(type.declaration.name)
          ? type.relations
              .filter((relation) => relation.declaration.name === relationName)
              .map((relation) => ({ document: targetDoc, baseOffset: targetBaseOffset, relation }))
          : [],
    );

  const isResolvedLocally = (() => {
    if (reference.kind === "type") {
      return getParsedTypesForNames(dslSources, new Set([reference.identifier.name])).some(
        ({ type }) => type.declaration.name === reference.identifier.name && !type.declaration.isExtension,
      );
    }
    if (reference.kind === "condition") {
      return getParsedConditions(dslSources, reference.identifier.name).some(
        ({ condition }) => condition.declaration.name === reference.identifier.name,
      );
    }
    if (!reference.tupleset) {
      return findRelations(new Set([reference.type]), reference.identifier.name).length > 0;
    }
    const localTupleset = findRelations(new Set([reference.type]), reference.tupleset);
    if (!localTupleset.length) return false;
    const localTargetTypes = new Set(localTupleset.flatMap(({ relation }) => relation.directTypes));
    for (const targetType of localTargetTypes) {
      if (!findRelations(new Set([targetType]), reference.identifier.name).length) {
        return false;
      }
    }
    return true;
  })();

  const isModularFile = Boolean(options.allowSiblingModules && (activeBlock.moduleName || activeBlock.isExtension));
  if (isModularFile && !isResolvedLocally) {
    const siblingDocs = await loadSiblingModuleDocuments(document, readExternalFile);
    for (const siblingDoc of siblingDocs) {
      const siblingSource = stripComments(siblingDoc.getText());
      dslSources.push({
        document: siblingDoc,
        baseOffset: 0,
        source: siblingSource,
        blocks: typeBlocks(siblingSource),
        parsedBlocks: new Map(),
      });
    }
  }

  let targets: ResolvedTarget[];
  if (reference.kind === "type") {
    const matching = getParsedTypesForNames(dslSources, new Set([reference.identifier.name])).filter(
      ({ type }) => type.declaration.name === reference.identifier.name,
    );
    const baseDeclarations = matching.filter(({ type }) => !type.declaration.isExtension);
    const chosen = baseDeclarations.length || reference.fromExtension ? baseDeclarations : matching;
    targets = chosen.map(({ document: targetDoc, baseOffset: targetBaseOffset, type }) => ({
      document: targetDoc,
      declaration: shiftDeclaration(type.declaration, targetBaseOffset),
    }));
  } else if (reference.kind === "condition") {
    targets = getParsedConditions(dslSources, reference.identifier.name)
      .filter(({ condition }) => condition.declaration.name === reference.identifier.name)
      .map(({ document: targetDoc, baseOffset: targetBaseOffset, condition }) => ({
        document: targetDoc,
        declaration: shiftDeclaration(condition.declaration, targetBaseOffset),
      }));
  } else {
    const targetTypeNames = reference.tupleset
      ? new Set(
          findRelations(new Set([reference.type]), reference.tupleset).flatMap(({ relation }) => relation.directTypes),
        )
      : new Set([reference.type]);
    targets = findRelations(targetTypeNames, reference.identifier.name).map(
      ({ document: targetDoc, baseOffset: targetBaseOffset, relation }) => ({
        document: targetDoc,
        declaration: shiftDeclaration(relation.declaration, targetBaseOffset),
      }),
    );
  }

  return {
    status: "resolved",
    origin: shiftSpan(reference.identifier, baseOffset),
    enclosingType: active.types[0]?.declaration.name,
    enclosingModule: activeBlock.moduleName,
    targets: deduplicateTargets(targets),
  };
}

function findRelationsInSlice(
  document: TextDocument,
  slice: TextSlice,
  ownerType: string,
  relationName: string,
): ResolvedTarget[] {
  const source = stripComments(document.getText().slice(slice.start, slice.end));
  const blocks = typeBlocks(source);
  const targets: ResolvedTarget[] = [];

  for (const block of blocks) {
    if (block.typeName !== ownerType) continue;
    const parsed = parseBlock(source, block);
    for (const type of parsed.types) {
      if (type.declaration.name !== ownerType) continue;
      for (const relation of type.relations) {
        if (relation.declaration.name === relationName) {
          targets.push({
            document,
            declaration: shiftDeclaration(relation.declaration, slice.start),
          });
        }
      }
    }
  }
  return targets;
}

async function loadExternalModelDocuments(
  baseUri: URI,
  modelFile: string,
  readExternalFile: ReadExternalFile | undefined,
): Promise<TextDocument[]> {
  if (!readExternalFile) return [];
  if (/\.json$/i.test(modelFile)) return [];

  const loaded = await readExternalFile(baseUri, modelFile);
  if (!loaded) return [];

  if (/(?:^|[\\/])fga\.mod$/.test(modelFile) || loaded.uri.path.endsWith("/fga.mod")) {
    const modulePaths = [...new Set(getModFileContents(loaded.document.getText()))];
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
): Promise<Array<{ document: TextDocument; slice: TextSlice }>> {
  const sources: Array<{ document: TextDocument; slice: TextSlice }> = [];
  if (storeInfo.modelSlice && storeInfo.modelSlice.start < storeInfo.modelSlice.end) {
    sources.push({ document, slice: storeInfo.modelSlice });
  } else if (storeInfo.modelFile) {
    const externalDocs = await loadExternalModelDocuments(
      URI.parse(document.uri),
      storeInfo.modelFile,
      readExternalFile,
    );
    for (const externalDoc of externalDocs) {
      const length = externalDoc.getText().length;
      if (length > 0) sources.push({ document: externalDoc, slice: { start: 0, end: length } });
    }
  }
  return sources;
}

function deduplicateTargets(targets: ResolvedTarget[]): ResolvedTarget[] {
  const unique = new Map<string, ResolvedTarget>();
  for (const target of targets) {
    unique.set(`${target.document.uri}#${target.declaration.selection.start}`, target);
  }
  return [...unique.values()];
}

async function resolveYamlRelationRef(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  ref: YamlRelationRef,
  readExternalFile: ReadExternalFile | undefined,
): Promise<SymbolResolution> {
  const sources = await loadYamlModelSources(document, storeInfo, readExternalFile);
  const targets = sources.flatMap(({ document: targetDoc, slice }) =>
    findRelationsInSlice(targetDoc, slice, ref.ownerType, ref.relation),
  );
  return {
    status: "resolved",
    origin: { start: ref.start, end: ref.end },
    enclosingType: ref.ownerType,
    targets: deduplicateTargets(targets),
  };
}

function findConditionsInSlice(
  document: TextDocument,
  slice: TextSlice,
  conditionName?: string,
): Array<{ document: TextDocument; baseOffset: number; condition: ConditionDefinition }> {
  const source = stripComments(document.getText().slice(slice.start, slice.end));
  const results: Array<{ document: TextDocument; baseOffset: number; condition: ConditionDefinition }> = [];
  for (const block of conditionBlocks(source)) {
    if (conditionName !== undefined && block.conditionName !== conditionName) continue;
    for (const condition of parseConditionBlock(source, block)) {
      if (conditionName === undefined || condition.declaration.name === conditionName) {
        results.push({ document, baseOffset: slice.start, condition });
      }
    }
  }
  return results;
}

async function resolveYamlConditionRef(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  ref: YamlConditionRef,
  readExternalFile: ReadExternalFile | undefined,
): Promise<SymbolResolution> {
  const sources = await loadYamlModelSources(document, storeInfo, readExternalFile);
  const targets = sources.flatMap(({ document: targetDoc, slice }) =>
    findConditionsInSlice(targetDoc, slice, ref.condition).map(({ baseOffset, condition }) => ({
      document: targetDoc,
      declaration: shiftDeclaration(condition.declaration, baseOffset),
    })),
  );
  return {
    status: "resolved",
    origin: { start: ref.start, end: ref.end },
    targets: deduplicateTargets(targets),
  };
}

async function resolveYamlContextParamRef(
  document: TextDocument,
  storeInfo: YamlStoreInfo,
  ref: YamlContextParamRef,
  readExternalFile: ReadExternalFile | undefined,
): Promise<SymbolResolution> {
  const sources = await loadYamlModelSources(document, storeInfo, readExternalFile);
  const targets = sources.flatMap(({ document: targetDoc, slice }) =>
    findConditionsInSlice(targetDoc, slice, ref.condition).flatMap(({ baseOffset, condition }) =>
      condition.parameters
        .filter((param) => param.name === ref.param)
        .map((param) => ({
          document: targetDoc,
          declaration: shiftDeclaration(param, baseOffset),
        })),
    ),
  );
  return {
    status: "resolved",
    origin: { start: ref.start, end: ref.end },
    enclosingType: ref.condition,
    targets: deduplicateTargets(targets),
  };
}

function isInsideModelSlice(text: string, modelSlice: TextSlice, offset: number, inclusiveEnd: boolean): boolean {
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
    return resolveInDslSlice(
      document,
      text,
      slice,
      offset,
      { ...options, allowSiblingModules: true },
      readExternalFile,
    );
  }

  if (document.languageId === "yaml-store-openfga") {
    const storeInfo = getCachedYamlStoreInfo(document, text);
    if (storeInfo.modelSlice && isInsideModelSlice(text, storeInfo.modelSlice, offset, options.inclusiveEnd)) {
      return resolveInDslSlice(document, text, storeInfo.modelSlice, offset, options, readExternalFile);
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
    const targetStart = targetDoc.positionAt(target.selection.start);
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
  const pos = document.positionAt(target.selection.start);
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
      Boolean(resolved.enclosingModule && target.moduleName && target.moduleName !== resolved.enclosingModule),
    );
    if (!crossModuleTargets.length) return { handled: true };

    const sections = crossModuleTargets.map(({ document: targetDoc, declaration: target }) => {
      const link = targetLinkUri(targetDoc, target);
      return `[module ${escapeMarkdownLabel(target.moduleName!)}](${link})`;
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
      resolved.targets.some(({ declaration: target }) => target.ownerType !== resolved.enclosingType));
  const ownerPrefix = targetKind === "conditionParam" ? "condition" : "type";

  const sections = resolved.targets.map(({ document: targetDoc, declaration: target }) => {
    const snippet = markdownCodeBlock(formatHoverSnippet(targetDoc, toRange(targetDoc, target.range)));
    if (showOwnerHeader && target.ownerType) {
      const link = targetLinkUri(targetDoc, target);
      return `[${ownerPrefix} ${escapeMarkdownLabel(target.ownerType)}](${link})\n\n${snippet}`;
    }
    if (resolved.enclosingModule && target.moduleName && target.moduleName !== resolved.enclosingModule) {
      const link = targetLinkUri(targetDoc, target);
      return `[module ${escapeMarkdownLabel(target.moduleName)}](${link})\n\n${snippet}`;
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

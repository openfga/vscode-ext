import { Position, Range } from "vscode-languageserver";
import { isScalar, parseDocument } from "yaml";

type OffsetRange = { start: number; end: number };
type ModelLine = { start: number; end: number; sourceStart: number; sourceEnd: number };

export function getDefinitionRange(text: string, offset: number): OffsetRange | undefined {
  const typeDefinitions = new Map<string, OffsetRange>();
  const relationDefinitions = new Map<string, Map<string, OffsetRange>>();
  const conditionDefinitions = new Map<string, OffsetRange>();
  const lines = getLines(text);
  let currentType: string | undefined;

  for (const line of lines) {
    const code = line.text.replace(/(^|\s)#.*$/, "");
    const type = /^\s*(?:extend\s+)?type\s+([\w-]+)/.exec(code);
    if (type) {
      currentType = type[1];
      const start = line.start + type.index + type[0].lastIndexOf(type[1]);
      typeDefinitions.set(type[1], { start, end: start + type[1].length });
      continue;
    }

    const condition = /^\s*condition\s+([\w-]+)\s*\(/.exec(code);
    if (condition) {
      const start = line.start + condition.index + condition[0].indexOf(condition[1]);
      conditionDefinitions.set(condition[1], { start, end: start + condition[1].length });
      continue;
    }

    const relation = /^\s*define\s+([\w-]+)\s*:/.exec(code);
    if (relation && currentType) {
      const start = line.start + relation.index + relation[0].indexOf(relation[1]);
      let definitions = relationDefinitions.get(currentType);
      if (!definitions) {
        definitions = new Map();
        relationDefinitions.set(currentType, definitions);
      }
      definitions.set(relation[1], { start, end: start + relation[1].length });
    }
  }

  const line = lines.find((candidate) => offset >= candidate.start && offset <= candidate.end);
  if (!line) return undefined;
  const code = line.text.replace(/(^|\s)#.*$/, "");
  const cursor = Math.min(offset - line.start, code.length);
  let tokenStart = cursor;
  let tokenEnd = cursor;
  if (tokenStart === code.length || !/[\w-]/.test(code[tokenStart] ?? "")) tokenStart--;
  while (tokenStart >= 0 && /[\w-]/.test(code[tokenStart])) tokenStart--;
  while (tokenEnd < code.length && /[\w-]/.test(code[tokenEnd])) tokenEnd++;
  tokenStart++;
  if (tokenStart >= tokenEnd) return undefined;

  const name = code.slice(tokenStart, tokenEnd);
  const tokenRange = { start: line.start + tokenStart, end: line.start + tokenEnd };
  const isDeclaration = (definition: OffsetRange) =>
    definition.start === tokenRange.start && definition.end === tokenRange.end;
  for (const definition of typeDefinitions.values()) {
    if (isDeclaration(definition)) return definition;
  }
  for (const definitions of relationDefinitions.values()) {
    for (const definition of definitions.values()) {
      if (isDeclaration(definition)) return definition;
    }
  }
  for (const definition of conditionDefinitions.values()) {
    if (isDeclaration(definition)) return definition;
  }

  const reference = /([\w-]+)#([\w-]+)/g;
  for (const match of code.matchAll(reference)) {
    const typeStart = match.index!;
    const typeEnd = typeStart + match[1].length;
    const relationStart = typeEnd + 1;
    const relationEnd = relationStart + match[2].length;
    if (tokenStart >= typeStart && tokenEnd <= typeEnd) {
      return typeDefinitions.get(name);
    }
    if (tokenStart >= relationStart && tokenEnd <= relationEnd) {
      return relationDefinitions.get(match[1])?.get(name);
    }
  }

  const before = code.slice(0, tokenStart);
  if (/\[\s*(?:[\w-]+,\s*)*$/.test(before) || /(?:^|\s)with\s+$/.test(before)) {
    return conditionDefinitions.get(name) ?? typeDefinitions.get(name);
  }

  const owner = getCurrentType(lines, line.start);
  const localRelation = owner ? relationDefinitions.get(owner)?.get(name) : undefined;
  if (localRelation) return localRelation;

  const relationMatches = [...relationDefinitions.values()]
    .map((definitions) => definitions.get(name))
    .filter((definition): definition is OffsetRange => definition !== undefined);
  if (relationMatches.length === 1) return relationMatches[0];
  if (typeDefinitions.has(name)) return typeDefinitions.get(name);
  if (conditionDefinitions.has(name)) return conditionDefinitions.get(name);

  return undefined;
}

export function getInlineYamlModelDefinition(text: string, position: Position): Range | undefined {
  const yamlDoc = parseDocument(text, { keepSourceTokens: true });
  const modelNode = yamlDoc.get("model", true);
  if (!isScalar(modelNode)) return undefined;

  const modelText = modelNode.value;
  const modelRange = modelNode.range;
  if (typeof modelText !== "string" || !modelRange) return undefined;

  const indicator = text[modelRange[0]];
  if (indicator !== "|") return undefined;

  const sourceToken = modelNode.srcToken as { source?: string } | undefined;
  if (sourceToken?.source === undefined) return undefined;

  const sourceStart = text.indexOf(sourceToken.source, modelRange[0]);
  if (sourceStart < 0) return undefined;
  const mapping = getModelLineMapping(modelText, sourceToken.source, sourceStart);
  if (!mapping) return undefined;

  const cursorOffset = getDocumentOffset(text, position);
  const modelOffset = toModelOffset(mapping, cursorOffset);
  if (modelOffset === undefined) return undefined;

  const definition = getDefinitionRange(modelText, modelOffset);
  if (!definition) return undefined;
  const start = toSourceOffset(mapping, definition.start);
  const end = toSourceOffset(mapping, definition.end);
  if (start === undefined || end === undefined) return undefined;
  return Range.create(getPosition(text, start), getPosition(text, end));
}

function getCurrentType(lines: ReturnType<typeof getLines>, offset: number): string | undefined {
  let currentType: string | undefined;
  for (const line of lines) {
    if (line.start >= offset) break;
    const type = /^\s*(?:extend\s+)?type\s+([\w-]+)/.exec(line.text.replace(/(^|\s)#.*$/, ""));
    if (type) currentType = type[1];
  }
  return currentType;
}

function getLines(text: string): Array<{ text: string; start: number; end: number }> {
  const lines: Array<{ text: string; start: number; end: number }> = [];
  const expression = /([^\r\n]*)(\r\n|\r|\n|$)/g;
  let match: RegExpExecArray | null;
  while ((match = expression.exec(text))) {
    lines.push({ text: match[1], start: match.index, end: match.index + match[1].length });
    if (!match[2]) break;
  }
  return lines;
}

function getModelLineMapping(model: string, source: string, sourceStart: number): ModelLine[] | undefined {
  const modelLines = getLines(model);
  const sourceLines = getLines(source);
  const nonEmptyLines = sourceLines.filter((line) => line.text.trim().length > 0);
  if (nonEmptyLines.length === 0) return undefined;

  const indent = Math.min(...nonEmptyLines.map((line) => line.text.length - line.text.trimStart().length));
  if (modelLines.length !== sourceLines.length) {
    while (sourceLines.length > modelLines.length && sourceLines[sourceLines.length - 1]?.text === "") {
      sourceLines.pop();
    }
  }
  if (modelLines.length !== sourceLines.length) return undefined;

  const mapping: ModelLine[] = [];
  for (let index = 0; index < modelLines.length; index++) {
    const sourceLine = sourceLines[index];
    const modelLine = modelLines[index];
    const sourceText = sourceLine.text.slice(Math.min(indent, sourceLine.text.length));
    if (sourceText !== modelLine.text) return undefined;
    mapping.push({
      start: modelLine.start,
      end: modelLine.end,
      sourceStart: sourceStart + sourceLine.start + Math.min(indent, sourceLine.text.length),
      sourceEnd: sourceStart + sourceLine.start + Math.min(indent, sourceLine.text.length) + modelLine.text.length,
    });
  }
  return mapping;
}

function toModelOffset(mapping: ModelLine[], sourceOffset: number): number | undefined {
  const line = mapping.find(
    (candidate) => sourceOffset >= candidate.sourceStart && sourceOffset <= candidate.sourceEnd,
  );
  return line ? line.start + Math.min(sourceOffset - line.sourceStart, line.end - line.start) : undefined;
}

function toSourceOffset(mapping: ModelLine[], modelOffset: number): number | undefined {
  const line = mapping.find((candidate) => modelOffset >= candidate.start && modelOffset <= candidate.end);
  return line ? line.sourceStart + Math.min(modelOffset - line.start, line.sourceEnd - line.sourceStart) : undefined;
}

function getDocumentOffset(text: string, position: Position): number {
  const lines = getLines(text);
  const line = lines[position.line];
  return line ? Math.min(line.start + position.character, line.end) : text.length;
}

function getPosition(text: string, offset: number): Position {
  const lines = getLines(text);
  let lineIndex = 0;
  while (lineIndex + 1 < lines.length && lines[lineIndex + 1].start <= offset) lineIndex++;
  return Position.create(lineIndex, Math.min(offset - lines[lineIndex].start, lines[lineIndex].text.length));
}

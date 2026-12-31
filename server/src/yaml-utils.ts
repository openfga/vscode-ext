import { Range, Position, Diagnostic, DiagnosticSeverity } from "vscode-languageserver";

import {
  Document,
  LineCounter,
  Node,
  Range as TokenRange,
  Scalar,
  isMap,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
} from "yaml";
import type { CST } from "yaml";
import { ErrorObject, ValidateFunction } from "ajv";
import { transformer, validator } from "@openfga/syntax-transformer";
import { TextDocument } from "vscode-languageserver-textdocument";
import { URI } from "vscode-uri";

export type YamlStoreValidateResults = {
  diagnostics: Diagnostic[];
  modelUri?: URI;
  modelDiagnostics?: Diagnostic[];
};

export type YamlFileFIeldContents = { contents: string; contentsUri: string; diagnostic?: Diagnostic };

type LinePos = ReturnType<LineCounter["linePos"]>;

export function isStringValue(str: unknown) {
  return typeof str == "string" || str instanceof String;
}

export function rangeFromLinePos(linePos: [LinePos] | [LinePos, LinePos] | undefined): Range {
  if (linePos === undefined) {
    return { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } };
  }
  // TokenRange and linePos are both 1-based
  const start: Position = { line: linePos[0].line - 1, character: linePos[0].col - 1 };
  const end: Position = linePos.length == 2 ? { line: linePos[1].line - 1, character: linePos[1].col - 1 } : start;
  return { start, end };
}

// Only gets the line of 1st depth. This should be deprecated and replaced.
export function getFieldPosition(
  yamlDoc: Document,
  lineCounter: LineCounter,
  field: string,
): { line: number; col: number } {
  let position: { line: number; col: number } = { line: 0, col: 0 };

  // Get the model token and find its position
  (yamlDoc.contents?.srcToken as CST.BlockMap).items.forEach((i) => {
    if (i.key?.offset !== undefined && (i.key as CST.SourceToken).source === field) {
      position = lineCounter.linePos(i.key?.offset);
    }
  });

  return position;
}

export function validateYamlStore(
  model: string,
  yamlDoc: Document,
  textDocument: TextDocument,
  map: YAMLSourceMap,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const schemaValidator: ValidateFunction = validator.YamlStoreValidator();
  const jsonModel = transformer.transformDSLToJSONObject(model);
  let diagnosticRange;

  if (jsonModel && !schemaValidator.call({ jsonModel }, yamlDoc.toJSON())) {
    schemaValidator.errors?.forEach((e: ErrorObject) => {
      let message;
      let severity: DiagnosticSeverity = DiagnosticSeverity.Error;

      if (e.keyword === "valid_store_warning") {
        severity = DiagnosticSeverity.Warning;
        const key = e.instancePath.substring(1).replace(/\//g, ".");
        diagnosticRange = getRangeFromToken(map.nodes.get(key), textDocument);
        message = "warning: " + e.message;
      } else if (e.keyword === "additionalProperties") {
        // If we've got invalid keys, mark them
        let key = e.params["additionalProperty"];
        if (e.instancePath) {
          const path = e.instancePath.substring(1).replace(/\//g, ".");
          key = path.concat(".", key);
        }
        diagnosticRange = getRangeFromToken(map.nodes.get(key), textDocument);
        message = key + " is not a recognized key.";
      } else if (e.keyword === "required" || e.keyword === "valid_tuple") {
        const key = e.instancePath.substring(1).split("/");

        let range;

        if (map.nodes.get(key.join("."))) {
          // If in map, use that range
          range = map.nodes.get(key.join("."));
        } else if (yamlDoc.getIn(key)) {
          // If found in the yaml doc
          range = (yamlDoc.getIn(key) as Node).range;
        } else {
          // If out of options, use parent
          range = map.nodes.get(key.slice(0, -1).join("."));
        }

        diagnosticRange = getRangeFromToken(range, textDocument);
        message = key.join(".") + " " + e.message;
      } else if (e.keyword === "type") {
        const key = e.instancePath.substring(1).split("/");
        diagnosticRange = getRangeFromToken(map.nodes.get(key.join(".")), textDocument);
        message = key.join(".") + " " + e.message;
      } else {
        // All other schema errors
        const key = e.instancePath.substring(1).replace(/\//g, ".");
        diagnosticRange = getRangeFromToken(map.nodes.get(key), textDocument);
        message = key + " " + e.message;
      }
      diagnostics.push({ message: message, range: diagnosticRange, severity, source: "OpenFGAYamlValidationError" });
    });
  }
  return diagnostics;
}

export class YAMLSourceMap {
  public nodes;

  constructor() {
    this.nodes = new Map<string, TokenRange>();
  }

  /* eslint-disable  @typescript-eslint/no-explicit-any */
  public doMap(node: any | null, path: string[] = []) {
    const localPath = [...path];

    if (node === null) {
      return;
    }

    if (isMap(node)) {
      for (const n of node.items) {
        this.doMap(n, localPath);
      }
      return;
    }

    if (isPair(node) && isScalar(node.key) && node.key.source) {
      localPath.push(node.key.source);
      this.doMap(node.key, localPath);

      if (isSeq(node.value)) {
        for (const n in node.value.items) {
          localPath.push(n);
          this.doMap(node.value.items[n], localPath);
          localPath.pop();
        }
      } else if (isMap(node.value)) {
        for (const n of node.value.items) {
          this.doMap(n, localPath);
        }
      }
      return;
    }

    if (isScalar(node) && node.source && node.range) {
      this.nodes.set(localPath.join("."), node.range);
      return;
    }
  }
}

// Exception for too many tuples, notifying validation is disabled
export function getTooManyTuplesException(range: TokenRange, textDocument: TextDocument): Diagnostic {
  return {
    message: "Tuple limit of 1,000 has been reached. Validation is disabled.",
    severity: DiagnosticSeverity.Warning,
    range: getRangeFromToken(range, textDocument),
  };
}

export type YamlFileRef = {
  path: string;
  start: number;
  end: number;
};

export type YamlRelationRef = {
  ownerType: string;
  relation: string;
  start: number;
  end: number;
};

export type YamlConditionRef = {
  condition: string;
  start: number;
  end: number;
};

export type YamlContextParamRef = {
  param: string;
  condition?: string;
  start: number;
  end: number;
};

export type YamlStoreInfo = {
  modelSlice?: { start: number; end: number };
  modelFile?: string;
  fileRefs: YamlFileRef[];
  relationRefs: YamlRelationRef[];
  conditionRefs: YamlConditionRef[];
  contextParamRefs: YamlContextParamRef[];
};

function getScalarSpan(node: unknown, text: string): { value: string; start: number; end: number } | undefined {
  if (!isScalar(node) || typeof node.value !== "string" || !node.value.length || !node.range) return undefined;
  let [start, end] = node.range;
  if (
    (node.type === Scalar.QUOTE_DOUBLE || node.type === Scalar.QUOTE_SINGLE) &&
    end - start >= 2 &&
    text.slice(start + 1, end - 1) === node.value
  ) {
    start += 1;
    end -= 1;
  }
  if (start < 0 || start >= end || end > text.length) return undefined;
  return { value: node.value, start, end };
}

function getStringField(mapNode: unknown, field: string): string | undefined {
  if (!isMap(mapNode)) return undefined;
  const node = mapNode.get(field, true);
  return isScalar(node) && typeof node.value === "string" && node.value.length > 0 ? node.value : undefined;
}

function extractObjectType(objectValue: string | undefined): string | undefined {
  if (!objectValue) return undefined;
  const colon = objectValue.indexOf(":");
  return colon > 0 ? objectValue.slice(0, colon) : undefined;
}

function collectContextParamRefs(
  contextNode: unknown,
  condition: string | undefined,
  text: string,
  refs: YamlContextParamRef[],
): void {
  if (!isMap(contextNode)) return;
  for (const pair of contextNode.items) {
    const key = getScalarSpan(pair.key, text);
    if (!key) continue;
    refs.push({ param: key.value, condition, start: key.start, end: key.end });
  }
}

function collectTupleRefs(
  seqNode: unknown,
  text: string,
  relationRefs: YamlRelationRef[],
  conditionRefs: YamlConditionRef[],
  contextParamRefs: YamlContextParamRef[],
): void {
  if (!isSeq(seqNode)) return;
  for (const item of seqNode.items) {
    if (!isMap(item)) continue;
    const ownerType = extractObjectType(getStringField(item, "object"));
    if (ownerType) {
      const relation = getScalarSpan(item.get("relation", true), text);
      if (relation) {
        relationRefs.push({ ownerType, relation: relation.value, start: relation.start, end: relation.end });
      }
    }
    const conditionNode = item.get("condition", true);
    if (isMap(conditionNode)) {
      const condName = getScalarSpan(conditionNode.get("name", true), text);
      if (condName) {
        conditionRefs.push({ condition: condName.value, start: condName.start, end: condName.end });
        collectContextParamRefs(conditionNode.get("context", true), condName.value, text, contextParamRefs);
      }
    }
  }
}

function collectAssertionRelationRefs(
  assertionsNode: unknown,
  ownerType: string | undefined,
  text: string,
  refs: YamlRelationRef[],
): void {
  if (!ownerType || !isMap(assertionsNode)) return;
  for (const pair of assertionsNode.items) {
    const key = getScalarSpan(pair.key, text);
    if (!key) continue;
    refs.push({ ownerType, relation: key.value, start: key.start, end: key.end });
  }
}

function extractModelSlice(yamlDoc: Document, text: string): { start: number; end: number } | undefined {
  const modelNode = yamlDoc.get("model", true);
  if (!isScalar(modelNode) || modelNode.type !== Scalar.BLOCK_LITERAL) return undefined;

  const srcToken = modelNode.srcToken;
  if (!srcToken || srcToken.type !== "block-scalar" || !modelNode.range) return undefined;

  const end = modelNode.range[1];
  const start = end - srcToken.source.length;
  if (start < 0 || start > end || end > text.length) return undefined;
  if (text.slice(start, end) !== srcToken.source) return undefined;

  return { start, end };
}

function collectFileRef(mapNode: unknown, field: string, text: string, refs: YamlFileRef[]): void {
  if (!isMap(mapNode)) return;
  const span = getScalarSpan(mapNode.get(field, true), text);
  if (span) {
    refs.push({ path: span.value, start: span.start, end: span.end });
  }
}

export function getYamlStoreInfo(text: string): YamlStoreInfo {
  const yamlDoc = parseDocument(text, { keepSourceTokens: true });
  if (!isMap(yamlDoc.contents)) return { fileRefs: [], relationRefs: [], conditionRefs: [], contextParamRefs: [] };

  const modelSlice = extractModelSlice(yamlDoc, text);
  const modelFile = !yamlDoc.has("model") ? getStringField(yamlDoc.contents, "model_file") : undefined;
  const fileRefs: YamlFileRef[] = [];
  const relationRefs: YamlRelationRef[] = [];
  const conditionRefs: YamlConditionRef[] = [];
  const contextParamRefs: YamlContextParamRef[] = [];

  collectFileRef(yamlDoc.contents, "model_file", text, fileRefs);
  collectFileRef(yamlDoc.contents, "tuple_file", text, fileRefs);
  collectTupleRefs(yamlDoc.get("tuples", true), text, relationRefs, conditionRefs, contextParamRefs);

  const testsNode = yamlDoc.get("tests", true);
  if (isSeq(testsNode)) {
    for (const testItem of testsNode.items) {
      if (!isMap(testItem)) continue;

      collectFileRef(testItem, "tuple_file", text, fileRefs);
      collectTupleRefs(testItem.get("tuples", true), text, relationRefs, conditionRefs, contextParamRefs);

      const checks = testItem.get("check", true);
      if (isSeq(checks)) {
        for (const checkItem of checks.items) {
          if (!isMap(checkItem)) continue;
          const ownerType = extractObjectType(getStringField(checkItem, "object"));
          collectAssertionRelationRefs(checkItem.get("assertions", true), ownerType, text, relationRefs);
          collectContextParamRefs(checkItem.get("context", true), undefined, text, contextParamRefs);
        }
      }

      const listObjects = testItem.get("list_objects", true);
      if (isSeq(listObjects)) {
        for (const listObjItem of listObjects.items) {
          if (!isMap(listObjItem)) continue;
          const ownerType = getStringField(listObjItem, "type");
          collectAssertionRelationRefs(listObjItem.get("assertions", true), ownerType, text, relationRefs);
          collectContextParamRefs(listObjItem.get("context", true), undefined, text, contextParamRefs);
        }
      }

      const listUsers = testItem.get("list_users", true);
      if (isSeq(listUsers)) {
        for (const listUserItem of listUsers.items) {
          if (!isMap(listUserItem)) continue;
          const ownerType = extractObjectType(getStringField(listUserItem, "object"));
          collectAssertionRelationRefs(listUserItem.get("assertions", true), ownerType, text, relationRefs);
          collectContextParamRefs(listUserItem.get("context", true), undefined, text, contextParamRefs);
        }
      }
    }
  }

  return { modelSlice, modelFile, fileRefs, relationRefs, conditionRefs, contextParamRefs };
}

export function getModFileEntries(text: string): YamlFileRef[] {
  const modDoc = parseDocument(text);
  if (!isMap(modDoc.contents)) return [];
  const contents = modDoc.get("contents", true);
  if (!isSeq(contents)) return [];
  const entries: YamlFileRef[] = [];
  for (const item of contents.items) {
    const span = getScalarSpan(item, text);
    if (span) {
      entries.push({ path: span.value, start: span.start, end: span.end });
    }
  }
  return entries;
}

export function getModFileContents(text: string): string[] {
  return getModFileEntries(text).map((entry) => entry.path);
}

export function getRangeFromToken(range: TokenRange | undefined | null, textDocument: TextDocument): Range {
  let start = { line: 0, character: 0 };
  let end = { line: 0, character: 0 };
  if (range) {
    start = textDocument.positionAt(range?.[0]);
    end = textDocument.positionAt(range?.[1]);
  }
  return { start, end };
}

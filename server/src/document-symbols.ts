import { DocumentSymbol, Position, Range, SymbolKind } from "vscode-languageserver";

// The transformed model has no source ranges. Read declaration headers so that
// an unfinished expression doesn't hide the rest of the outline during edits.
export function getDocumentSymbols(text: string): DocumentSymbol[] {
  const types: DocumentSymbol[] = [];
  let type: DocumentSymbol | undefined;
  let relation: DocumentSymbol | undefined;

  for (const [line, source] of text.split(/\r\n?|\n/).entries()) {
    const code = source.replace(/(^|\s)#.*$/, "").trimEnd();
    if (!code) continue;

    if (/^\s*(?:extend\s+)?type\b|^\s*(?:condition|module|model)\b/.test(code)) {
      type = undefined;
      relation = undefined;
    }

    const header = /^(\s*(?:extend\s+)?type\s+)([^\s:@#]+)$/.exec(code);
    const definition = /^(\s*define\s+)([^\s:@#]+)\s*:/.exec(code);
    const match = header ?? definition;
    if (/^\s*define\b/.test(code)) relation = undefined;
    if (match) {
      const start = match[1].length;
      const name = match[2];
      const selection = Range.create(line, start, line, start + name.length);
      const range = Range.create(line, code.search(/\S/), line, code.length);
      if (header) {
        type = DocumentSymbol.create(name, undefined, SymbolKind.Class, range, selection, []);
        types.push(type);
      } else if (type) {
        relation = DocumentSymbol.create(name, undefined, SymbolKind.Property, range, selection);
        type.children?.push(relation);
      }
    }
    if (type) type.range.end = Position.create(line, code.length);
    if (relation) relation.range.end = Position.create(line, code.length);
  }
  return types;
}

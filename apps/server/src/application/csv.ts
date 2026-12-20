/**
 * Minimal RFC 4180 CSV reader/writer (no dependencies).
 *
 * Reader: UTF-8 BOM, `,` or `;` separator (detected from the header line),
 * quoted fields with `""` escapes and embedded newlines, blank lines skipped.
 * Writer: CRLF records and formula-injection protection (OWASP): cells that
 * start with `=`, `+`, `-`, `@`, TAB or CR are prefixed with `'`. A legitimate
 * leading `'` (followed by a dangerous character, after any other `'`) is
 * prefixed too, so `unguardCell` removes the marker only where the exporter
 * put it and import restores the exact original value.
 */

export interface CsvRow {
  /** 1-based physical line where the record starts. */
  line: number;
  cells: string[];
}

export interface ParsedCsv {
  /** Lower-cased, trimmed header cells. */
  header: string[];
  rows: CsvRow[];
}

function detectSeparator(text: string): "," | ";" {
  let inQuotes = false;
  let commas = 0;
  let semis = 0;
  for (const ch of text) {
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes) {
      if (ch === "\n") break;
      if (ch === ",") commas += 1;
      else if (ch === ";") semis += 1;
    }
  }
  return semis > commas ? ";" : ",";
}

export function parseCsv(input: string): ParsedCsv {
  const text = input.startsWith("\uFEFF") ? input.slice(1) : input;
  const sep = detectSeparator(text);
  const records: CsvRow[] = [];
  let cells: string[] = [];
  let field = "";
  let inQuotes = false;
  let wasQuoted = false;
  let line = 1;
  let startLine = 1;
  let hasContent = false;

  const endField = (): void => {
    cells.push(field);
    field = "";
    wasQuoted = false;
  };
  const endRecord = (): void => {
    endField();
    const blank = cells.length === 1 && cells[0]!.trim() === "" && !hasContent;
    if (!blank) records.push({ line: startLine, cells });
    cells = [];
    hasContent = false;
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === "\n") line += 1;
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field === "" && !wasQuoted) {
      inQuotes = true;
      wasQuoted = true;
      hasContent = true;
    } else if (ch === sep) {
      hasContent = true;
      endField();
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      endRecord();
      line += 1;
      startLine = line;
    } else {
      if (ch !== " " && ch !== "\t") hasContent = true;
      field += ch;
    }
  }
  if (field !== "" || cells.length > 0 || hasContent) endRecord();

  const headerRow = records.shift();
  return {
    header: headerRow ? headerRow.cells.map((c) => c.trim().toLowerCase()) : [],
    rows: records,
  };
}

const DANGEROUS_START = /^'*[=+\-@\t\r]/;

/** Prefix `'` when the value could be read as a formula, or would be mistaken for the marker. */
export function guardCell(text: string): string {
  return DANGEROUS_START.test(text) ? `'${text}` : text;
}

/** Inverse of `guardCell`: drop one `'` only if what remains still looks dangerous. */
export function unguardCell(text: string): string {
  return text.startsWith("'") && DANGEROUS_START.test(text.slice(1)) ? text.slice(1) : text;
}

export function escapeCsvCell(value: string | number | null | undefined): string {
  if (value == null) return "";
  let text = guardCell(String(value));
  if (/[",;\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export function serializeCsv(
  header: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>,
): string {
  const lines = [header, ...rows].map((r) => r.map(escapeCsvCell).join(","));
  return lines.join("\r\n") + "\r\n";
}

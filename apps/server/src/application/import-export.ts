/**
 * Import parsing and export formatting for `/domains/import` and
 * `/domains/export`. Exported CSV/JSON can be re-imported as is.
 */
import { normalizeNotes, normalizeTags, TagValidationError, type DomainWatch } from "@domainhunter/domain-core";
import type { BatchItemInput } from "./batch.ts";
import { parseCsv, serializeCsv, unguardCell as unguard } from "./csv.ts";

const PRIORITIES = ["CRITICAL", "HIGH", "MEDIUM", "LOW"] as const;
const STATES = ["ACTIVE", "PAUSED"] as const;

export const EXPORT_COLUMNS = [
  "domain",
  "status",
  "priority",
  "monitoring_state",
  "phase",
  "expiration_at",
  "current_holder",
  "next_check_at",
  "created_at",
  "tags",
  "notes",
] as const;

export class ImportFormatError extends Error {}

type Fields = { priority?: unknown; monitoringState?: unknown; tags?: unknown; notes?: unknown };

/** Tags arrive as `a;b;c` text or as a JSON array. */
function parseTagsField(value: unknown, undo: (v: string) => string): string[] | undefined {
  if (value == null) return undefined;
  const list = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? undo(value).split(";").filter((t) => t.trim() !== "")
      : value;
  return normalizeTags(list);
}

/** `csv` cells carry the export's formula guard; JSON values are raw. */
function applyFields(item: BatchItemInput, fields: Fields, source: "csv" | "json"): BatchItemInput {
  const undo = source === "csv" ? unguard : (v: string) => v;
  const priority = typeof fields.priority === "string" ? fields.priority.trim().toUpperCase() : "";
  const state = typeof fields.monitoringState === "string" ? fields.monitoringState.trim().toUpperCase() : "";
  if (fields.priority != null && typeof fields.priority !== "string") {
    return { ...item, error: "priority inválida" };
  }
  if (fields.monitoringState != null && typeof fields.monitoringState !== "string") {
    return { ...item, error: "monitoring_state inválido" };
  }
  try {
    const tags = parseTagsField(fields.tags, undo);
    if (tags != null && tags.length > 0) item.tags = tags;
    if (fields.notes != null) {
      const notes = normalizeNotes(typeof fields.notes === "string" ? undo(fields.notes) : fields.notes);
      if (notes != null) item.notes = notes;
    }
  } catch (error) {
    if (error instanceof TagValidationError) return { ...item, error: error.message };
    throw error;
  }
  if (priority !== "") {
    if (!(PRIORITIES as readonly string[]).includes(priority)) {
      return { ...item, error: `priority inválida: ${priority} (use ${PRIORITIES.join(", ")})` };
    }
    item.priority = priority as (typeof PRIORITIES)[number];
  }
  if (state !== "") {
    if (!(STATES as readonly string[]).includes(state)) {
      return { ...item, error: `monitoring_state inválido: ${state} (use ${STATES.join(", ")})` };
    }
    item.monitoringState = state as (typeof STATES)[number];
  }
  return item;
}

export function parseImportCsv(text: string): BatchItemInput[] {
  const { header, rows } = parseCsv(text);
  const domainCol = header.indexOf("domain");
  if (domainCol < 0) throw new ImportFormatError("CSV precisa do cabeçalho 'domain'");
  const priorityCol = header.indexOf("priority");
  const stateCol = header.indexOf("monitoring_state");
  const tagsCol = header.indexOf("tags");
  const notesCol = header.indexOf("notes");
  return rows.map((row) =>
    applyFields(
      { domain: (row.cells[domainCol] ?? "").trim(), line: row.line },
      {
        priority: priorityCol >= 0 ? (row.cells[priorityCol] ?? "") : undefined,
        monitoringState: stateCol >= 0 ? (row.cells[stateCol] ?? "") : undefined,
        tags: tagsCol >= 0 ? (row.cells[tagsCol] ?? "") : undefined,
        notes: notesCol >= 0 ? (row.cells[notesCol] ?? "") : undefined,
      },
      "csv",
    ),
  );
}

export function parseImportJson(value: unknown): BatchItemInput[] {
  if (!Array.isArray(value)) {
    throw new ImportFormatError("JSON precisa ser um array de strings ou objetos");
  }
  return value.map((entry): BatchItemInput => {
    if (typeof entry === "string") return { domain: entry };
    if (entry != null && typeof entry === "object") {
      const o = entry as Record<string, unknown>;
      const domain = typeof o.domain === "string" ? o.domain : "";
      return applyFields(
        { domain },
        {
          priority: o.priority,
          monitoringState: o.monitoring_state ?? o.monitoringState,
          tags: typeof o.tags === "string" ? o.tags.split(";").filter((t) => t.trim() !== "") : o.tags,
          notes: o.notes,
        },
        "json",
      );
    }
    return { domain: String(entry), error: "item inválido" };
  });
}

type TagsByWatch = ReadonlyMap<string, readonly string[]>;

function exportRecord(w: DomainWatch, tags: TagsByWatch): Record<(typeof EXPORT_COLUMNS)[number], string | null> {
  return {
    domain: w.domain,
    status: w.status,
    priority: w.priority,
    monitoring_state: w.monitoringState,
    phase: w.phase,
    expiration_at: w.expirationAt,
    current_holder: w.lastKnownOwner,
    next_check_at: w.nextCheckAt,
    created_at: w.createdAt,
    tags: (tags.get(w.id) ?? []).join(";"),
    notes: w.notes,
  };
}

export function exportJson(watches: readonly DomainWatch[], tags: TagsByWatch = new Map()): string {
  return JSON.stringify(watches.map((w) => exportRecord(w, tags)));
}

export function exportCsv(watches: readonly DomainWatch[], tags: TagsByWatch = new Map()): string {
  return serializeCsv(
    EXPORT_COLUMNS,
    watches.map((w) => {
      const r = exportRecord(w, tags);
      return EXPORT_COLUMNS.map((c) => r[c]);
    }),
  );
}

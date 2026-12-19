import type { DatabaseSync } from "node:sqlite";
import { uuidv7 } from "../uuid.ts";

export const MAX_TAGS_PER_DOMAIN = 10;
export const MAX_TAG_LENGTH = 32;
export const MAX_NOTES_LENGTH = 2000;

export class TagValidationError extends Error {}

const TAG_PATTERN = /^[a-z0-9_-]+$/;

/** Trim + lowercase; 1..32 chars of letters, digits, hyphen, underscore. */
export function normalizeTag(input: unknown): string {
  if (typeof input !== "string") throw new TagValidationError("tag deve ser texto");
  const tag = input.trim().toLowerCase();
  if (tag.length < 1 || tag.length > MAX_TAG_LENGTH) {
    throw new TagValidationError(`tag deve ter de 1 a ${MAX_TAG_LENGTH} caracteres`);
  }
  if (!TAG_PATTERN.test(tag)) {
    throw new TagValidationError(`tag inválida: "${tag}" (use letras, números, hífen e underscore)`);
  }
  return tag;
}

/** Normalizes, dedupes and enforces the per-domain limit. */
export function normalizeTags(input: unknown): string[] {
  if (!Array.isArray(input)) throw new TagValidationError("tags deve ser uma lista");
  const out: string[] = [];
  for (const raw of input) {
    const tag = normalizeTag(raw);
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > MAX_TAGS_PER_DOMAIN) {
    throw new TagValidationError(`no máximo ${MAX_TAGS_PER_DOMAIN} tags por domínio`);
  }
  return out;
}

/** null or string (blank becomes null), max 2000 characters. */
export function normalizeNotes(input: unknown): string | null {
  if (input === null) return null;
  if (typeof input !== "string") throw new TagValidationError("notes deve ser texto ou null");
  if (input.length > MAX_NOTES_LENGTH) {
    throw new TagValidationError(`notes deve ter no máximo ${MAX_NOTES_LENGTH} caracteres`);
  }
  return input.trim() === "" ? null : input;
}

export interface TagCount {
  name: string;
  count: number;
}

export interface TagRepository {
  /** Replaces the whole tag set of a domain (tags must be normalized). */
  setTags(watchId: string, tags: readonly string[]): void;
  tagsFor(watchId: string): string[];
  tagsByWatch(): Map<string, string[]>;
  listWithCounts(): TagCount[];
  /** Removes tags no domain uses. Returns how many were removed. */
  pruneOrphans(): number;
}

export class SqliteTagRepository implements TagRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  setTags(watchId: string, tags: readonly string[]): void {
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM domain_watch_tags WHERE domain_watch_id = ?").run(watchId);
      for (const name of tags) {
        this.db.prepare("INSERT OR IGNORE INTO tags (id, name) VALUES (?, ?)").run(uuidv7(), name);
        const row = this.db.prepare("SELECT id FROM tags WHERE name = ?").get(name) as { id: string };
        this.db
          .prepare("INSERT OR IGNORE INTO domain_watch_tags (domain_watch_id, tag_id) VALUES (?, ?)")
          .run(watchId, row.id);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.pruneOrphans();
  }

  tagsFor(watchId: string): string[] {
    const rows = this.db
      .prepare(
        `SELECT t.name FROM tags t JOIN domain_watch_tags d ON d.tag_id = t.id
         WHERE d.domain_watch_id = ? ORDER BY t.name`,
      )
      .all(watchId) as { name: string }[];
    return rows.map((r) => r.name);
  }

  tagsByWatch(): Map<string, string[]> {
    const rows = this.db
      .prepare(
        `SELECT d.domain_watch_id AS id, t.name FROM tags t JOIN domain_watch_tags d ON d.tag_id = t.id
         ORDER BY t.name`,
      )
      .all() as { id: string; name: string }[];
    const map = new Map<string, string[]>();
    for (const r of rows) {
      const list = map.get(r.id) ?? [];
      list.push(r.name);
      map.set(r.id, list);
    }
    return map;
  }

  listWithCounts(): TagCount[] {
    const rows = this.db
      .prepare(
        `SELECT t.name, COUNT(w.id) AS n
         FROM tags t
         JOIN domain_watch_tags d ON d.tag_id = t.id
         JOIN domain_watches w ON w.id = d.domain_watch_id AND w.deleted_at IS NULL
         GROUP BY t.id ORDER BY t.name`,
      )
      .all() as { name: string; n: number }[];
    return rows.map((r) => ({ name: r.name, count: Number(r.n) }));
  }

  pruneOrphans(): number {
    const result = this.db
      .prepare("DELETE FROM tags WHERE id NOT IN (SELECT tag_id FROM domain_watch_tags)")
      .run();
    return Number(result.changes);
  }
}

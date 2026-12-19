import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { MAX_NOTES_LENGTH, MAX_TAGS_PER_DOMAIN, normalizeNotes, normalizeTag, normalizeTags, SqliteTagRepository, TagValidationError } from "./tag-repository.ts";
import { MIGRATIONS } from "../db/migrations.ts";

describe("normalizeTag", () => {
  it("trims and lowercases", () => assert.equal(normalizeTag("  Cliente_A-1 "), "cliente_a-1"));
  it("rejects empty, long and invalid characters", () => {
    assert.throws(() => normalizeTag("   "), TagValidationError);
    assert.throws(() => normalizeTag("a".repeat(33)), TagValidationError);
    assert.throws(() => normalizeTag("com espaço"), TagValidationError);
    assert.throws(() => normalizeTag("<script>"), TagValidationError);
    assert.throws(() => normalizeTag(5 as unknown as string), TagValidationError);
  });
  it("accepts 32 characters", () => assert.equal(normalizeTag("a".repeat(32)).length, 32));
});

describe("normalizeTags", () => {
  it("dedupes after normalization", () => assert.deepEqual(normalizeTags(["A", "a", "b"]), ["a", "b"]));
  it("limits to 10 per domain", () => {
    const ok = Array.from({ length: MAX_TAGS_PER_DOMAIN }, (_, i) => `t${i}`);
    assert.equal(normalizeTags(ok).length, 10);
    assert.throws(() => normalizeTags([...ok, "extra"]), TagValidationError);
  });
  it("requires an array", () => assert.throws(() => normalizeTags("x" as unknown), TagValidationError));
});

describe("normalizeNotes", () => {
  it("accepts null and strings up to 2000, treats blank as null", () => {
    assert.equal(normalizeNotes(null), null);
    assert.equal(normalizeNotes("   "), null);
    assert.equal(normalizeNotes("ok"), "ok");
    assert.equal(normalizeNotes("a".repeat(MAX_NOTES_LENGTH))?.length, 2000);
  });
  it("rejects longer or non-string", () => {
    assert.throws(() => normalizeNotes("a".repeat(2001)), TagValidationError);
    assert.throws(() => normalizeNotes(1), TagValidationError);
  });
});

describe("SqliteTagRepository", () => {
  let repo: SqliteTagRepository;
  let a: string;
  let b: string;
  beforeEach(() => {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const mk = (domain: string) =>
      watches.create({ domain, userId: null, status: "REGISTERED", priority: "LOW", nextCheckAt: "2026-01-01T00:00:00.000Z" }).id;
    a = mk("a.com.br");
    b = mk("b.com.br");
    repo = new SqliteTagRepository(db);
  });

  it("replaces the tag set of a domain", () => {
    repo.setTags(a, ["x", "y"]);
    assert.deepEqual(repo.tagsFor(a), ["x", "y"]);
    repo.setTags(a, ["y", "z"]);
    assert.deepEqual(repo.tagsFor(a), ["y", "z"]);
    repo.setTags(a, []);
    assert.deepEqual(repo.tagsFor(a), []);
  });

  it("shares tags between domains case-insensitively and counts them", () => {
    repo.setTags(a, ["x", "y"]);
    repo.setTags(b, ["X"]);
    assert.deepEqual(repo.listWithCounts(), [
      { name: "x", count: 2 },
      { name: "y", count: 1 },
    ]);
  });

  it("returns tags for all domains and prunes orphans", () => {
    repo.setTags(a, ["x"]);
    repo.setTags(b, ["y"]);
    assert.deepEqual(Object.fromEntries(repo.tagsByWatch()), { [a]: ["x"], [b]: ["y"] });
    repo.setTags(a, []);
    assert.equal(repo.pruneOrphans(), 0, "setTags already prunes");
    assert.deepEqual(repo.listWithCounts(), [{ name: "y", count: 1 }]);
  });
});

describe("migration 3", () => {
  it("is the latest listed migration after 2", () => {
    assert.ok(MIGRATIONS.some((m) => m.version === 3 && m.name === "domain_notes_and_tags"));
  });
});

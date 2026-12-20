import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import { SqliteNotificationPreferenceRepository } from "./preference-repository.ts";

function setup() {
  const db = createInMemoryDatabase();
  migrate(db);
  const watches = new SqliteDomainWatchRepository(db);
  const mk = (domain: string) =>
    watches.create({ domain, userId: null, status: "REGISTERED", priority: "LOW", nextCheckAt: "2026-01-01T00:00:00.000Z", phase: "A" });
  return { db, repo: new SqliteNotificationPreferenceRepository(db), a: mk("a.com.br"), b: mk("b.com.br") };
}

describe("SqliteNotificationPreferenceRepository", () => {
  it("replaceGlobal replaces the whole global set", () => {
    const { repo } = setup();
    repo.replaceGlobal([
      { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false },
      { eventType: "DOMAIN_AVAILABLE", channel: "ntfy", enabled: false },
    ]);
    repo.replaceGlobal([{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: true }]);
    assert.deepEqual(repo.listGlobal(), [
      { domainWatchId: null, eventType: "DOMAIN_RENEWED", channel: "email", enabled: true },
    ]);
  });

  it("replace limited to some channels keeps the rules of the others", () => {
    const { repo, a } = setup();
    repo.replaceGlobal([
      { eventType: "DOMAIN_RENEWED", channel: "ntfy", enabled: false },
      { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false },
    ]);
    repo.replaceGlobal([{ eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false }], ["dashboard", "email"]);
    assert.deepEqual(
      repo.listGlobal().map((r) => `${r.eventType}|${r.channel}`),
      ["DOMAIN_AVAILABLE|email", "DOMAIN_RENEWED|ntfy"],
    );
    repo.replaceForDomain(a.id, [{ eventType: "DOMAIN_RENEWED", channel: "ntfy", enabled: false }]);
    repo.replaceForDomain(a.id, [], ["email"]);
    assert.equal(repo.listForDomain(a.id).length, 1);
  });

  it("global and domain rules coexist and are kept apart", () => {
    const { repo, a, b } = setup();
    repo.replaceGlobal([{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: false }]);
    repo.replaceForDomain(a.id, [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: true }]);
    assert.equal(repo.listForDomain(a.id).length, 1);
    assert.equal(repo.listForDomain(b.id).length, 0);
    assert.equal(repo.listGlobal().length, 1);
    assert.equal(repo.rulesFor(a.id).length, 2);
    assert.equal(repo.rulesFor(b.id).length, 1);
  });

  it("clearForDomain returns to the global default", () => {
    const { repo, a } = setup();
    repo.replaceForDomain(a.id, [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: false }]);
    repo.clearForDomain(a.id);
    assert.deepEqual(repo.listForDomain(a.id), []);
  });

  it("upsertMany upserts one rule across domains without duplicates", () => {
    const { repo, a, b } = setup();
    repo.upsertMany([a.id, b.id], { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false });
    repo.upsertMany([a.id], { eventType: "DOMAIN_RENEWED", channel: "email", enabled: true });
    assert.equal(repo.listForDomain(a.id)[0]?.enabled, true);
    assert.equal(repo.listForDomain(b.id)[0]?.enabled, false);
    assert.equal(repo.listForDomain(a.id).length, 1);
  });

  it("the database refuses duplicate global rules (NULL handled)", () => {
    const { db } = setup();
    const ins = () =>
      db.prepare("INSERT INTO notification_preferences (id, domain_watch_id, event_type, channel, enabled) VALUES (?, NULL, 'DOMAIN_RENEWED', 'email', 1)");
    ins().run("x1");
    assert.throws(() => ins().run("x2"));
  });

  it("deleting a domain cascades its rules", () => {
    const { db, repo, a } = setup();
    repo.replaceForDomain(a.id, [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: false }]);
    db.prepare("DELETE FROM domain_watches WHERE id = ?").run(a.id);
    const n = (db.prepare("SELECT COUNT(*) AS n FROM notification_preferences").get() as { n: number }).n;
    assert.equal(n, 0);
  });
});

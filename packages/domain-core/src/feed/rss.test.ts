import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { PREFERENCE_EVENT_TYPES } from "../notification-preferences/preferences.ts";
import { SqliteDomainEventRepository } from "../repositories/domain-event-repository.ts";
import { SqliteDomainWatchRepository } from "../repositories/domain-watch-repository.ts";
import {
  generateRss,
  RSS_EVENT_TITLES,
  SqliteEventFeedRepository,
  escapeXml,
  toRfc822,
  type FeedEvent,
} from "./rss.ts";

const ev = (over: Partial<FeedEvent> = {}): FeedEvent => ({
  id: "e1",
  domainWatchId: "w1",
  domain: "exemplo.com.br",
  type: "DOMAIN_AVAILABLE",
  occurredAt: "2026-03-10T12:00:00.000Z",
  previousValue: null,
  newValue: null,
  ...over,
});

describe("rss", () => {
  it("covers every notifiable type with a Portuguese title", () => {
    for (const t of PREFERENCE_EVENT_TYPES) assert.ok(RSS_EVENT_TITLES[t], t);
  });

  it("formats RFC 822 dates", () => {
    assert.equal(toRfc822("2026-03-10T12:00:00.000Z"), "Tue, 10 Mar 2026 12:00:00 GMT");
  });

  it("escapes XML special characters", () => {
    assert.equal(escapeXml(`a&b<c>"d"'e`), "a&amp;b&lt;c&gt;&quot;d&quot;&apos;e");
    assert.equal(escapeXml("a\u0001b"), "ab");
  });

  it("builds a valid item with stable non-permalink guid and link", () => {
    const xml = generateRss({ events: [ev()], baseUrl: "https://painel.exemplo/", now: "2026-03-11T00:00:00.000Z" });
    assert.ok(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0">'));
    assert.match(xml, /<title>Disponível para registro: exemplo\.com\.br<\/title>/);
    assert.match(xml, /<guid isPermaLink="false">e1<\/guid>/);
    assert.match(xml, /<pubDate>Tue, 10 Mar 2026 12:00:00 GMT<\/pubDate>/);
    assert.match(xml, /<link>https:\/\/painel\.exemplo\/domains\/w1<\/link>/);
  });

  it("omits links without a base URL", () => {
    const xml = generateRss({ events: [ev()], now: "2026-03-11T00:00:00.000Z" });
    assert.equal(xml.includes("<link>"), false);
  });

  it("escapes values in titles and descriptions", () => {
    const xml = generateRss({
      events: [ev({ domain: 'a&b<"x".com.br', previousValue: "<old>", newValue: "a&b" })],
      now: "2026-03-11T00:00:00.000Z",
    });
    assert.match(xml, /a&amp;b&lt;&quot;x&quot;\.com\.br/);
    assert.match(xml, /&lt;old&gt; → a&amp;b/);
    assert.equal(xml.includes("<old>"), false);
  });

  it("limits to 50 items", () => {
    const events = Array.from({ length: 60 }, (_, i) => ev({ id: `e${i}` }));
    const xml = generateRss({ events, now: "2026-03-11T00:00:00.000Z" });
    assert.equal((xml.match(/<item>/g) ?? []).length, 50);
  });
});

describe("SqliteEventFeedRepository", () => {
  it("lists only notifiable events, newest first, optionally per domain", () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const watches = new SqliteDomainWatchRepository(db);
    const events = new SqliteDomainEventRepository(db);
    const base = { userId: null, status: "REGISTERED", priority: "HIGH", nextCheckAt: "2026-01-01T00:00:00.000Z" } as const;
    const a = watches.create({ ...base, domain: "a.com.br" });
    const b = watches.create({ ...base, domain: "b.com.br" });
    const gone = watches.create({ ...base, domain: "c.com.br" });
    const mk = (id: string, type: string, at: string) =>
      events.create({
        domainWatchId: id, type: type as never, source: "system", sourceVersion: "1", occurredAt: at,
        previousValue: null, newValue: null, evidenceJson: "{}", priority: null,
      });
    mk(a.id, "DOMAIN_AVAILABLE", "2026-03-01T00:00:00.000Z");
    mk(a.id, "CHECK_SUCCEEDED", "2026-03-02T00:00:00.000Z");
    mk(a.id, "NOTIFICATION_SENT", "2026-03-03T00:00:00.000Z");
    mk(b.id, "CHECK_FAILED", "2026-03-04T00:00:00.000Z");
    mk(gone.id, "DOMAIN_AVAILABLE", "2026-03-05T00:00:00.000Z");
    watches.delete(gone.id);
    const repo = new SqliteEventFeedRepository(db);
    assert.deepEqual(repo.listRecent({ limit: 50 }).map((e) => e.type), ["CHECK_FAILED", "DOMAIN_AVAILABLE"]);
    assert.deepEqual(repo.listRecent({ limit: 50, domainWatchId: a.id }).map((e) => e.domain), ["a.com.br"]);
    assert.equal(repo.listRecent({ limit: 1 }).length, 1);
  });
});

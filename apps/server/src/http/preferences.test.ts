import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  createInMemoryDatabase,
  migrate,
  PREFERENCE_EVENT_TYPES,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteNotificationPreferenceRepository,
  SqliteScheduledJobRepository,
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainAppDeps } from "./app.ts";
import { providers } from "./test-providers.ts";

function makeDeps(): DomainAppDeps {
  const db = createInMemoryDatabase();
  migrate(db);
  return {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    preferences: new SqliteNotificationPreferenceRepository(db),
    activeChannels: () => ["dashboard", "email"],
    providers: providers(),
    clock: () => "2026-08-11T12:00:00.000Z",
  };
}

async function withApp<T>(deps: DomainAppDeps, fn: (base: string) => Promise<T>): Promise<T> {
  const server = createServer(createDomainApp(deps).handle);
  server.listen(0);
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  try {
    return await fn(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

const send = (base: string, method: string, path: string, body?: unknown) =>
  fetch(`${base}${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });

function seed(deps: DomainAppDeps, domain: string) {
  return deps.watches.create({
    domain, userId: null, status: "REGISTERED", priority: "LOW", nextCheckAt: "2026-08-12T00:00:00.000Z", phase: "A",
  });
}

type Cell = { eventType: string; channel: string; enabled: boolean; inherited: boolean };
const cell = (body: { preferences: Cell[] }, eventType: string, channel: string) =>
  body.preferences.find((p) => p.eventType === eventType && p.channel === channel);

describe("global notification preferences", () => {
  it("GET lists only active channels, everything enabled and inherited by default", async () => {
    await withApp(makeDeps(), async (base) => {
      const body = (await (await send(base, "GET", "/notification-preferences")).json()) as {
        channels: string[]; preferences: Cell[];
      };
      assert.deepEqual(body.channels, ["dashboard", "email"]);
      assert.equal(body.preferences.length, PREFERENCE_EVENT_TYPES.length * 2);
      assert.ok(body.preferences.every((p) => p.enabled && p.inherited));
      assert.ok(!body.preferences.some((p) => p.channel === "ntfy"));
    });
  });

  it("PUT replaces the global set and GET reflects it", async () => {
    await withApp(makeDeps(), async (base) => {
      let res = await send(base, "PUT", "/notification-preferences", {
        preferences: [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: false }],
      });
      assert.equal(res.status, 200);
      res = await send(base, "PUT", "/notification-preferences", {
        preferences: [{ eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false }],
      });
      const body = (await res.json()) as { preferences: Cell[] };
      assert.deepEqual(cell(body, "DOMAIN_RENEWED", "email"), { eventType: "DOMAIN_RENEWED", channel: "email", enabled: true, inherited: true });
      assert.deepEqual(cell(body, "DOMAIN_AVAILABLE", "email"), { eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false, inherited: false });
    });
  });

  it("PUT rejects unknown event types, channels and malformed bodies with 400", async () => {
    await withApp(makeDeps(), async (base) => {
      for (const preferences of [
        [{ eventType: "NOPE", channel: "email", enabled: false }],
        [{ eventType: "DOMAIN_RENEWED", channel: "sms", enabled: false }],
        [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: "no" }],
        "x",
      ]) {
        const res = await send(base, "PUT", "/notification-preferences", { preferences });
        assert.equal(res.status, 400);
      }
      assert.equal((await send(base, "PUT", "/notification-preferences", {})).status, 400);
    });
  });
});

describe("per-domain notification preferences", () => {
  it("inherits from the global set until overridden, then DELETE restores", async () => {
    const deps = makeDeps();
    const w = seed(deps, "a.com.br");
    await withApp(deps, async (base) => {
      await send(base, "PUT", "/notification-preferences", {
        preferences: [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: false }],
      });
      let body = (await (await send(base, "GET", `/domains/${w.id}/notification-preferences`)).json()) as { preferences: Cell[] };
      assert.deepEqual(cell(body, "DOMAIN_RENEWED", "email"), { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false, inherited: true });

      let res = await send(base, "PUT", `/domains/${w.id}/notification-preferences`, {
        preferences: [{ eventType: "DOMAIN_RENEWED", channel: "email", enabled: true }],
      });
      assert.equal(res.status, 200);
      body = (await res.json()) as { preferences: Cell[] };
      assert.deepEqual(cell(body, "DOMAIN_RENEWED", "email"), { eventType: "DOMAIN_RENEWED", channel: "email", enabled: true, inherited: false });

      res = await send(base, "DELETE", `/domains/${w.id}/notification-preferences`);
      assert.equal(res.status, 200);
      body = (await res.json()) as { preferences: Cell[] };
      assert.equal(cell(body, "DOMAIN_RENEWED", "email")?.inherited, true);
      assert.equal(cell(body, "DOMAIN_RENEWED", "email")?.enabled, false);
    });
  });

  it("returns 404 for unknown domains and 400 for invalid rules", async () => {
    const deps = makeDeps();
    const w = seed(deps, "a.com.br");
    await withApp(deps, async (base) => {
      assert.equal((await send(base, "GET", "/domains/nope/notification-preferences")).status, 404);
      assert.equal((await send(base, "PUT", "/domains/nope/notification-preferences", { preferences: [] })).status, 404);
      assert.equal((await send(base, "DELETE", "/domains/nope/notification-preferences")).status, 404);
      const res = await send(base, "PUT", `/domains/${w.id}/notification-preferences`, {
        preferences: [{ eventType: "X", channel: "email", enabled: true }],
      });
      assert.equal(res.status, 400);
    });
  });
});

describe("POST /notification-preferences/bulk", () => {
  it("applies one rule to many domains and reports unknown ids", async () => {
    const deps = makeDeps();
    const a = seed(deps, "a.com.br");
    const b = seed(deps, "b.com.br");
    await withApp(deps, async (base) => {
      const res = await send(base, "POST", "/notification-preferences/bulk", {
        domainIds: [a.id, b.id, "ghost"], eventType: "DOMAIN_RENEWED", channel: "email", enabled: false,
      });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), { applied: 2, unknown: ["ghost"] });
      for (const id of [a.id, b.id]) {
        const body = (await (await send(base, "GET", `/domains/${id}/notification-preferences`)).json()) as { preferences: Cell[] };
        assert.equal(cell(body, "DOMAIN_RENEWED", "email")?.enabled, false);
      }
    });
  });

  it("validates ids (max 500), event type, channel and enabled", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const ok = { domainIds: ["x"], eventType: "DOMAIN_RENEWED", channel: "email", enabled: true };
      const bad = [
        { ...ok, domainIds: [] },
        { ...ok, domainIds: Array.from({ length: 501 }, (_, i) => `id${i}`) },
        { ...ok, domainIds: [1] },
        { ...ok, eventType: "NOPE" },
        { ...ok, channel: "sms" },
        { ...ok, enabled: "yes" },
      ];
      for (const body of bad) {
        assert.equal((await send(base, "POST", "/notification-preferences/bulk", body)).status, 400);
      }
      const max = { ...ok, domainIds: Array.from({ length: 500 }, (_, i) => `id${i}`) };
      assert.equal((await send(base, "POST", "/notification-preferences/bulk", max)).status, 200);
    });
  });
});

describe("PUT preserves rules of inactive channels", () => {
  it("global: a rule for a channel disabled by env survives a PUT and returns when the channel is reactivated", async () => {
    const deps = makeDeps();
    let active: ("dashboard" | "email" | "ntfy")[] = ["dashboard", "email", "ntfy"];
    deps.activeChannels = () => active;
    await withApp(deps, async (base) => {
      await send(base, "PUT", "/notification-preferences", {
        preferences: [{ eventType: "DOMAIN_RENEWED", channel: "ntfy", enabled: false }],
      });
      active = ["dashboard", "email"];
      const res = await send(base, "PUT", "/notification-preferences", {
        preferences: [{ eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false }],
      });
      assert.equal(res.status, 200);
      active = ["dashboard", "email", "ntfy"];
      const body = (await (await send(base, "GET", "/notification-preferences")).json()) as { preferences: Cell[] };
      assert.equal(cell(body, "DOMAIN_RENEWED", "ntfy")?.enabled, false);
      assert.equal(cell(body, "DOMAIN_RENEWED", "ntfy")?.inherited, false);
      assert.equal(cell(body, "DOMAIN_AVAILABLE", "email")?.enabled, false);
    });
  });

  it("per domain: same guarantee for overrides", async () => {
    const deps = makeDeps();
    let active: ("dashboard" | "email" | "ntfy")[] = ["dashboard", "email", "ntfy"];
    deps.activeChannels = () => active;
    const w = seed(deps, "a.com.br");
    await withApp(deps, async (base) => {
      await send(base, "PUT", `/domains/${w.id}/notification-preferences`, {
        preferences: [{ eventType: "DOMAIN_RENEWED", channel: "ntfy", enabled: false }],
      });
      active = ["dashboard", "email"];
      await send(base, "PUT", `/domains/${w.id}/notification-preferences`, {
        preferences: [{ eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false }],
      });
      active = ["dashboard", "email", "ntfy"];
      const body = (await (await send(base, "GET", `/domains/${w.id}/notification-preferences`)).json()) as { preferences: Cell[] };
      assert.equal(cell(body, "DOMAIN_RENEWED", "ntfy")?.enabled, false);
      assert.equal(cell(body, "DOMAIN_RENEWED", "ntfy")?.inherited, false);
    });
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import {
  createInMemoryDatabase,
  migrate,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteScheduledJobRepository,
  SqliteTagRepository,
  createInitialCheckService,
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainAppDeps } from "./app.ts";
import { isavailProviderFixture, providers, rdapProviderFixture, whoisProviderFixture } from "./test-providers.ts";
import { parseCsv } from "../application/csv.ts";

function makeDeps(overrides: Partial<DomainAppDeps> = {}): DomainAppDeps {
  const db = createInMemoryDatabase();
  migrate(db);
  return {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    tags: new SqliteTagRepository(db),
    providers: providers(),
    clock: () => "2026-08-11T12:00:00.000Z",
    ...overrides,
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

function post(base: string, path: string, body: string, type: string) {
  return fetch(`${base}${path}`, { method: "POST", headers: { "content-type": type }, body });
}

describe("POST /domains/batch", () => {
  it("returns per-item status without letting bad items block others", async () => {
    await withApp(makeDeps(), async (base) => {
      const res = await post(
        base,
        "/domains/batch",
        JSON.stringify({ domains: ["a.com.br", "invalido.com", "A.com.br", "b.com.br"] }),
        "application/json",
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { results: any[] };
      assert.deepEqual(body.results.map((r) => r.status), ["created", "invalid", "duplicate", "created"]);
      assert.ok(body.results[0].id);
      assert.ok(body.results[1].error);
      const again = await post(base, "/domains/batch", JSON.stringify({ domains: ["a.com.br"] }), "application/json");
      assert.equal(((await again.json()) as any).results[0].status, "duplicate");
    });
  });

  it("rejects more than 200 items and malformed bodies", async () => {
    await withApp(makeDeps(), async (base) => {
      const many = Array.from({ length: 201 }, (_, i) => `d${i}.com.br`);
      assert.equal((await post(base, "/domains/batch", JSON.stringify({ domains: many }), "application/json")).status, 400);
      assert.equal((await post(base, "/domains/batch", JSON.stringify({}), "application/json")).status, 400);
      assert.equal((await post(base, "/domains/batch", "{", "application/json")).status, 400);
    });
  });

  it("serializes the initial checks (no more than one provider call in flight)", async () => {
    let active = 0;
    let max = 0;
    const base = providers();
    const slow = {
      ...base,
      whois: {
        async query(domain: string) {
          active += 1;
          max = Math.max(max, active);
          await new Promise((r) => setTimeout(r, 2));
          active -= 1;
          return base.whois.query(domain);
        },
      },
    };
    await withApp(makeDeps({ providers: slow }), async (url) => {
      const domains = Array.from({ length: 8 }, (_, i) => `d${i}.com.br`);
      await post(url, "/domains/batch", JSON.stringify({ domains }), "application/json");
    });
    assert.equal(max, 1);
  });
});

describe("POST /domains/import", () => {
  it("imports CSV with ; separator, BOM, quotes, blank lines and reports lines", async () => {
    const csv = '\uFEFFdomain;priority;monitoring_state\r\n"a.com.br";high;PAUSED\r\n\r\nruim.com;LOW;ACTIVE\r\nb.com.br;URGENT;ACTIVE\r\nc.com.br;;\r\n';
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const res = await post(base, "/domains/import", csv, "text/csv; charset=utf-8");
      assert.equal(res.status, 200);
      const { results } = (await res.json()) as { results: any[] };
      assert.deepEqual(results.map((r) => [r.line, r.status]), [
        [2, "created"],
        [4, "invalid"],
        [5, "invalid"],
        [6, "created"],
      ]);
      assert.match(results[2].error, /priority/);
    });
    const a = deps.watches.findByDomain("a.com.br");
    assert.equal(a?.priority, "HIGH");
    assert.equal(a?.monitoringState, "PAUSED");
    assert.equal(deps.watches.findByDomain("c.com.br")?.priority, "LOW");
  });

  it("keeps the imported priority on later checks that change the status", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const csv = "domain;priority\nmanual.com.br;MEDIUM\nauto.com.br;\n";
      const res = await post(base, "/domains/import", csv, "text/csv");
      assert.equal(res.status, 200);
    });
    const manual = deps.watches.findByDomain("manual.com.br")!;
    const auto = deps.watches.findByDomain("auto.com.br")!;
    assert.equal(manual.priority, "MEDIUM");
    assert.equal(auto.priority, "LOW");
    assert.equal(manual.status, "REGISTERED");

    // A later check finds the domains available: status becomes AVAILABLE,
    // whose automatic priority is CRITICAL.
    const at = "2026-08-12T12:00:00.000Z";
    const service = createInitialCheckService({ watches: deps.watches, events: deps.events, clock: () => at });
    for (const watch of [manual, auto]) {
      const outcome = await service.run({
        watchId: watch.id,
        providers: {
          whois: (d) => whoisProviderFixture("not-found", at).query(d),
          rdap: (d) => rdapProviderFixture("not-found", at).query(d),
          isavail: (d) => isavailProviderFixture("available", at).check(d),
        },
      });
      assert.equal(outcome.watch?.status, "AVAILABLE");
    }
    assert.equal(deps.watches.findByDomain("manual.com.br")?.priority, "MEDIUM");
    assert.equal(deps.watches.findByDomain("auto.com.br")?.priority, "CRITICAL");
  });

  it("requires the domain header", async () => {
    await withApp(makeDeps(), async (base) => {
      const res = await post(base, "/domains/import", "name\nx.com.br\n", "text/csv");
      assert.equal(res.status, 400);
    });
  });

  it("imports JSON arrays of strings and objects", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const res = await post(
        base,
        "/domains/import",
        JSON.stringify(["a.com.br", { domain: "b.com.br", priority: "CRITICAL", monitoring_state: "PAUSED" }]),
        "application/json",
      );
      const { results } = (await res.json()) as { results: any[] };
      assert.deepEqual(results.map((r) => r.status), ["created", "created"]);
    });
    assert.equal(deps.watches.findByDomain("b.com.br")?.priority, "CRITICAL");
  });

  it("rejects unsupported content types and bodies over 1 MB", async () => {
    await withApp(makeDeps(), async (base) => {
      assert.equal((await post(base, "/domains/import", "x", "text/plain")).status, 415);
      const big = "domain\n" + "a.com.br\n".repeat(150_000);
      assert.equal((await post(base, "/domains/import", big, "text/csv")).status, 413);
    });
  });
});

describe("GET /domains/export", () => {
  async function seeded() {
    const deps = makeDeps();
    deps.watches.create({
      domain: "a.com.br", userId: null, status: "REGISTERED", priority: "HIGH",
      monitoringState: "PAUSED", nextCheckAt: "2026-08-12T00:00:00.000Z", phase: "A",
    });
    const gone = deps.watches.create({
      domain: "gone.com.br", userId: null, status: "UNKNOWN", priority: "LOW",
      monitoringState: "ACTIVE", nextCheckAt: "2026-08-12T00:00:00.000Z", phase: "A",
    });
    deps.watches.delete(gone.id);
    const b = deps.watches.create({
      domain: "b.com.br", userId: null, status: "REGISTERED", priority: "LOW",
      monitoringState: "ACTIVE", nextCheckAt: "2026-08-12T00:00:00.000Z", phase: "A",
    });
    deps.watches.update(b.id, { lastKnownOwner: "=cmd|' /C calc'!A0, Ltda" });
    return deps;
  }

  it("exports CSV by default with attachment header, escaping and formula guard", async () => {
    await withApp(await seeded(), async (base) => {
      const res = await fetch(`${base}/domains/export`);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type") ?? "", /^text\/csv/);
      assert.match(res.headers.get("content-disposition") ?? "", /^attachment; filename="domainhunter-domains\.csv"/);
      const text = await res.text();
      const parsed = parseCsv(text);
      assert.deepEqual(parsed.header, [
        "domain", "status", "priority", "monitoring_state", "phase",
        "expiration_at", "current_holder", "next_check_at", "created_at", "tags", "notes",
      ]);
      assert.equal(parsed.rows.length, 2);
      assert.equal(text.includes("gone.com.br"), false);
      const b = parsed.rows.find((r) => r.cells[0] === "b.com.br")!;
      assert.equal(b.cells[6], "'=cmd|' /C calc'!A0, Ltda");
    });
  });

  it("exports JSON and rejects unknown formats", async () => {
    await withApp(await seeded(), async (base) => {
      const res = await fetch(`${base}/domains/export?format=json`);
      assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="domainhunter-domains\.json"/);
      const rows = (await res.json()) as any[];
      assert.equal(rows.length, 2);
      assert.equal(rows[0].monitoring_state !== undefined, true);
      assert.equal((await fetch(`${base}/domains/export?format=xml`)).status, 400);
    });
  });

  it("round-trips: exported CSV and JSON re-import as duplicates, and into a fresh DB as created", async () => {
    const src = await seeded();
    let csv = "";
    let json = "";
    await withApp(src, async (base) => {
      csv = await (await fetch(`${base}/domains/export`)).text();
      json = await (await fetch(`${base}/domains/export?format=json`)).text();
      const r = await post(base, "/domains/import", csv, "text/csv");
      assert.deepEqual(((await r.json()) as any).results.map((x: any) => x.status), ["duplicate", "duplicate"]);
    });
    for (const [body, type] of [[csv, "text/csv"], [json, "application/json"]] as const) {
      const fresh = makeDeps();
      await withApp(fresh, async (base) => {
        const r = await post(base, "/domains/import", body, type);
        assert.deepEqual(((await r.json()) as any).results.map((x: any) => x.status), ["created", "created"]);
      });
      assert.equal(fresh.watches.findByDomain("a.com.br")?.priority, "HIGH");
      assert.equal(fresh.watches.findByDomain("a.com.br")?.monitoringState, "PAUSED");
    }
  });
});

describe("initial check limiter in batch/import", () => {
  it("spaces new domains, keeps the domain on RATE_LIMIT and leaves the INITIAL job queued", async () => {
    const { createInitialCheckLimiter } = await import("../application/initial-check-limiter.ts");
    let t = 0;
    const sleeps: number[] = [];
    const limiter = createInitialCheckLimiter({
      minIntervalMs: 500,
      now: () => t,
      sleep: async (ms) => {
        sleeps.push(ms);
        t += ms;
      },
    });
    const base0 = providers();
    const limited = Object.assign(new Error("429"), { code: "RATE_LIMIT" });
    const deps = makeDeps({
      initialCheckLimiter: limiter,
      providers: {
        ...base0,
        whois: {
          async query(domain: string) {
            if (domain === "a.com.br") throw limited;
            return base0.whois.query(domain);
          },
        },
        rdap: {
          async query(domain: string) {
            if (domain === "a.com.br") throw limited;
            return base0.rdap.query(domain);
          },
        },
        isavail: {
          async check(domain: string) {
            if (domain === "a.com.br") throw limited;
            return base0.isavail.check(domain);
          },
        },
      },
    });
    await withApp(deps, async (url) => {
      const res = await post(url, "/domains/batch", JSON.stringify({ domains: ["a.com.br", "b.com.br"] }), "application/json");
      const body = (await res.json()) as { results: any[] };
      assert.deepEqual(body.results.map((r) => r.status), ["created", "created"]);
    });
    const a = deps.watches.findByDomain("a.com.br");
    assert.ok(a);
    assert.equal(a.status, "UNKNOWN");
    assert.ok(a.checkFailureCount >= 1);
    // b.com.br waited for the 5 s RATE_LIMIT pause (which covers the 500 ms interval).
    assert.deepEqual(sleeps, [5000]);
  });
});

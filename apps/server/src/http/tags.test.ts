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
} from "@domainhunter/domain-core";
import { createDomainApp, type DomainAppDeps } from "./app.ts";
import { providers } from "./test-providers.ts";
import { parseCsv } from "../application/csv.ts";

function makeDeps(): DomainAppDeps {
  const db = createInMemoryDatabase();
  migrate(db);
  return {
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    tags: new SqliteTagRepository(db),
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

const patch = (base: string, id: string, body: unknown) =>
  fetch(`${base}/domains/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

function seed(deps: DomainAppDeps, domain: string, priority: "HIGH" | "LOW" = "LOW") {
  return deps.watches.create({
    domain, userId: null, status: "REGISTERED", priority, nextCheckAt: "2026-08-12T00:00:00.000Z", phase: "A",
  });
}

describe("PATCH /domains/:id tags and notes", () => {
  it("replaces tags (normalized) and sets notes, returned by GET", async () => {
    const deps = makeDeps();
    const w = seed(deps, "a.com.br");
    await withApp(deps, async (base) => {
      const res = await patch(base, w.id, { tags: ["Cliente", " vip ", "cliente"], notes: "renovar em março" });
      assert.equal(res.status, 200);
      const body = (await res.json()) as any;
      assert.deepEqual(body.tags, ["cliente", "vip"]);
      assert.equal(body.notes, "renovar em março");
      const one = (await (await fetch(`${base}/domains/${w.id}`)).json()) as any;
      assert.deepEqual(one.tags, ["cliente", "vip"]);
      const list = (await (await fetch(`${base}/domains`)).json()) as any;
      assert.deepEqual(list.domains[0].tags, ["cliente", "vip"]);
      assert.equal(list.domains[0].notes, "renovar em março");
      const cleared = (await (await patch(base, w.id, { tags: [], notes: null })).json()) as any;
      assert.deepEqual(cleared.tags, []);
      assert.equal(cleared.notes, null);
    });
  });

  it("keeps pause/resume working and combining with tags", async () => {
    const deps = makeDeps();
    const w = seed(deps, "a.com.br");
    await withApp(deps, async (base) => {
      const res = await patch(base, w.id, { monitoringState: "PAUSED", tags: ["x"] });
      const body = (await res.json()) as any;
      assert.equal(body.monitoringState, "PAUSED");
      assert.deepEqual(body.tags, ["x"]);
      assert.equal((await patch(base, w.id, {})).status, 400);
      assert.equal((await patch(base, w.id, { monitoringState: "NOPE", tags: [] })).status, 400);
    });
  });

  it("rejects invalid tags and notes with 400", async () => {
    const deps = makeDeps();
    const w = seed(deps, "a.com.br");
    await withApp(deps, async (base) => {
      for (const body of [
        { tags: "x" },
        { tags: ["com espaço"] },
        { tags: ["a".repeat(33)] },
        { tags: Array.from({ length: 11 }, (_, i) => `t${i}`) },
        { notes: "a".repeat(2001) },
        { notes: 5 },
      ]) {
        const res = await patch(base, w.id, body);
        assert.equal(res.status, 400, JSON.stringify(body).slice(0, 40));
        assert.ok(((await res.json()) as any).message);
      }
    });
  });
});

describe("GET /domains filters and GET /tags", () => {
  async function seeded() {
    const deps = makeDeps();
    const a = seed(deps, "alfa.com.br", "HIGH");
    const b = seed(deps, "beta.com.br");
    seed(deps, "gama.com.br");
    deps.watches.update(a.id, { notes: "Cliente Beta", expirationAt: "2026-09-01T00:00:00.000Z" });
    deps.watches.update(b.id, { monitoringState: "PAUSED", expirationAt: "2026-05-01T00:00:00.000Z" });
    deps.tags!.setTags(a.id, ["x", "y"]);
    deps.tags!.setTags(b.id, ["x"]);
    return deps;
  }
  const domains = async (base: string, qs: string) =>
    ((await (await fetch(`${base}/domains?${qs}`)).json()) as any).domains.map((d: any) => d.domain);

  it("filters and sorts by query string", async () => {
    await withApp(await seeded(), async (base) => {
      assert.deepEqual(await domains(base, "q=cliente"), ["alfa.com.br"]);
      assert.deepEqual((await domains(base, "q=beta")).sort(), ["alfa.com.br", "beta.com.br"]);
      assert.deepEqual((await domains(base, "tag=x")).sort(), ["alfa.com.br", "beta.com.br"]);
      assert.deepEqual(await domains(base, "tag=x&tag=y"), ["alfa.com.br"]);
      assert.deepEqual(await domains(base, "priority=HIGH&tag=X"), ["alfa.com.br"]);
      assert.deepEqual(await domains(base, "monitoringState=PAUSED"), ["beta.com.br"]);
      assert.deepEqual(await domains(base, "status=REGISTERED&sort=expiration_at"), ["beta.com.br", "alfa.com.br", "gama.com.br"]);
      assert.deepEqual(await domains(base, "sort=domain&order=desc"), ["gama.com.br", "beta.com.br", "alfa.com.br"]);
    });
  });

  it("returns 400 with a clear message for invalid values", async () => {
    await withApp(await seeded(), async (base) => {
      for (const [qs, re] of [
        ["status=NOPE", /status/],
        ["priority=urgent", /priority/],
        ["monitoringState=x", /monitoringState/],
        ["sort=foo", /sort/],
        ["order=up", /order/],
        ["tag=a%20b", /tag/],
      ] as const) {
        const res = await fetch(`${base}/domains?${qs}`);
        assert.equal(res.status, 400, qs);
        assert.match(((await res.json()) as any).message, re);
      }
    });
  });

  it("GET /tags lists tags with domain counts", async () => {
    await withApp(await seeded(), async (base) => {
      const body = (await (await fetch(`${base}/tags`)).json()) as any;
      assert.deepEqual(body.tags, [
        { name: "x", count: 2 },
        { name: "y", count: 1 },
      ]);
    });
  });
});

describe("import/export of tags and notes", () => {
  it("round-trips tags and notes through CSV and JSON", async () => {
    const src = makeDeps();
    const a = seed(src, "a.com.br", "HIGH");
    src.watches.update(a.id, { notes: "-começa com hífen; e \"aspas\"" });
    src.tags!.setTags(a.id, ["-lead", "vip"]);
    seed(src, "b.com.br");
    let csv = "";
    let json = "";
    await withApp(src, async (base) => {
      csv = await (await fetch(`${base}/domains/export`)).text();
      json = await (await fetch(`${base}/domains/export?format=json`)).text();
      const row = parseCsv(csv).rows.find((r) => r.cells[0] === "a.com.br")!;
      assert.equal(row.cells[10], "-lead;vip".replace("-lead", "'-lead"));
      const rows = JSON.parse(json) as any[];
      assert.equal(rows.find((r) => r.domain === "a.com.br").tags, "-lead;vip");
    });
    for (const [body, type] of [[csv, "text/csv"], [json, "application/json"]] as const) {
      const fresh = makeDeps();
      await withApp(fresh, async (base) => {
        const res = await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": type }, body });
        assert.deepEqual(((await res.json()) as any).results.map((r: any) => r.status), ["created", "created"]);
      });
      const w = fresh.watches.findByDomain("a.com.br")!;
      assert.equal(w.notes, "-começa com hífen; e \"aspas\"");
      assert.deepEqual(fresh.tags!.tagsFor(w.id), ["-lead", "vip"]);
      assert.deepEqual(fresh.tags!.tagsFor(fresh.watches.findByDomain("b.com.br")!.id), []);
    }
  });

  it("reports invalid tags on import without blocking other rows", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const csv = "domain,tags,notes\na.com.br,ok;ruim tag,\nb.com.br,fine,nota\n";
      const res = await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": "text/csv" }, body: csv });
      const { results } = (await res.json()) as any;
      assert.deepEqual(results.map((r: any) => r.status), ["invalid", "created"]);
      assert.match(results[0].error, /tag/);
    });
    assert.equal(deps.watches.findByDomain("b.com.br")?.notes, "nota");
  });
});

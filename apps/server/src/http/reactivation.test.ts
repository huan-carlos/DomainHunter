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

const json = (base: string, path: string, body: unknown, method = "POST") =>
  fetch(`${base}${path}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

async function registerAndRemove(base: string, deps: DomainAppDeps, domain: string): Promise<string> {
  const created = await json(base, "/domains", { domain });
  assert.equal(created.status, 201);
  const id = ((await created.json()) as { id: string }).id;
  deps.tags!.setTags(id, ["antiga"]);
  deps.watches.update(id, { notes: "nota antiga" });
  assert.equal((await fetch(`${base}/domains/${id}`, { method: "DELETE" })).status, 204);
  return id;
}

describe("re-registering a removed domain (B2)", () => {
  it("POST /domains reactivates the row, resets monitoring and keeps the history", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const id = await registerAndRemove(base, deps, "volta.com.br");
      const eventsBefore = deps.events.findByDomainWatchId(id, 1000).length;
      const again = await json(base, "/domains", { domain: "volta.com.br" });
      assert.equal(again.status, 201);
      const body = (await again.json()) as { id: string; monitoringState: string; tags: string[]; notes: string | null };
      assert.equal(body.id, id);
      assert.equal(body.monitoringState, "ACTIVE");
      assert.deepEqual(body.tags, []);
      assert.equal(body.notes, null);
      assert.ok(deps.events.findByDomainWatchId(id, 1000).length > eventsBefore, "history preserved and extended");
      const list = (await (await fetch(`${base}/domains`)).json()) as { domains: unknown[] };
      assert.equal(list.domains.length, 1);
    });
  });

  it("batch and import reactivate removed domains with their tags and notes", async () => {
    const deps = makeDeps();
    await withApp(deps, async (base) => {
      const a = await registerAndRemove(base, deps, "lote.com.br");
      const b = await registerAndRemove(base, deps, "importado.com.br");
      const batch = await json(base, "/domains/batch", { domains: ["lote.com.br"] });
      const batchBody = (await batch.json()) as { results: { status: string; id: string }[] };
      assert.deepEqual(batchBody.results.map((r) => r.status), ["created"]);
      assert.equal(batchBody.results[0]!.id, a);

      const csv = "domain,tags,notes\r\nimportado.com.br,nova;outra,nota nova\r\n";
      const imp = await fetch(`${base}/domains/import`, { method: "POST", headers: { "content-type": "text/csv" }, body: csv });
      const impBody = (await imp.json()) as { results: { status: string; id: string; error?: string }[] };
      assert.equal(impBody.results[0]!.status, "created");
      assert.equal(impBody.results[0]!.id, b);
      assert.deepEqual(deps.tags!.tagsFor(b), ["nova", "outra"]);
      assert.equal(deps.watches.findById(b)!.notes, "nota nova");
      assert.deepEqual(deps.tags!.tagsFor(a), []);
    });
  });
});

describe("unexpected database errors", () => {
  it("never leak raw SQL messages from POST /domains or batch items", async () => {
    const deps = makeDeps();
    const real = deps.watches;
    deps.watches = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "create") {
          return () => {
            throw new Error("UNIQUE constraint failed: domain_watches.domain");
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    await withApp(deps, async (base) => {
      const single = await json(base, "/domains", { domain: "falha.com.br" });
      assert.equal(single.status, 500);
      assert.doesNotMatch(JSON.stringify(await single.json()), /UNIQUE|SQL|constraint/i);
      const batch = await json(base, "/domains/batch", { domains: ["falha.com.br"] });
      const text = JSON.stringify(await batch.json());
      assert.doesNotMatch(text, /UNIQUE|SQL|constraint/i);
      assert.match(text, /invalid|erro/i);
    });
  });
});

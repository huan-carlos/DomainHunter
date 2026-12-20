import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import type { Server } from "node:http";
import { fileURLToPath } from "node:url";
import { createDefaultApp, createLexServer } from "./index.ts";

const TOKEN = "t".repeat(48);

async function startServer(): Promise<{ server: Server; port: number }> {
  const server = createLexServer({
    port: 0,
    app: createDefaultApp({
      databasePath: ":memory:",
      auth: { mode: "enabled", adminToken: TOKEN },
    }),
  });
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return { server, port: address.port };
}

const authHeaders = { authorization: `Bearer ${TOKEN}` };

test("GET /health returns 200 ok without credentials", async () => {
  const { server, port } = await startServer();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status?: string };
    assert.equal(body.status, "ok");
  } finally {
    server.close();
  }
});

test("GET /unknown returns 404 for an authenticated client", async () => {
  const { server, port } = await startServer();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/nope`, { headers: authHeaders });
    assert.equal(res.status, 404);
  } finally {
    server.close();
  }
});

test("the real app rejects unauthenticated domain requests and serves token routes", async () => {
  const { server, port } = await startServer();
  try {
    const base = `http://127.0.0.1:${port}`;
    assert.equal((await fetch(`${base}/domains`)).status, 401);
    assert.equal((await fetch(`${base}/domains`, { headers: authHeaders })).status, 200);
    const created = await fetch(`${base}/api-tokens`, {
      method: "POST",
      headers: { ...authHeaders, "content-type": "application/json" },
      body: JSON.stringify({ name: "ro", scope: "read" }),
    });
    assert.equal(created.status, 201);
    const { token } = (await created.json()) as { token: string };
    const ro = { authorization: `Bearer ${token}` };
    assert.equal((await fetch(`${base}/domains`, { headers: ro })).status, 200);
    const write = await fetch(`${base}/domains`, {
      method: "POST",
      headers: { ...ro, "content-type": "application/json" },
      body: JSON.stringify({ domain: "exemplo.com.br" }),
    });
    assert.equal(write.status, 403);
  } finally {
    server.close();
  }
});

test("createDefaultApp refuses to start without a (strong) admin token", () => {
  const saved = { ...process.env };
  try {
    delete process.env.DOMAINHUNTER_API_TOKEN;
    delete process.env.DOMAINHUNTER_API_AUTH;
    assert.throws(() => createDefaultApp({ databasePath: ":memory:" }), /DOMAINHUNTER_API_TOKEN/);
    process.env.DOMAINHUNTER_API_TOKEN = "curto";
    assert.throws(() => createDefaultApp({ databasePath: ":memory:" }), /32/);
  } finally {
    process.env = saved;
  }
});

test("createDefaultApp with DOMAINHUNTER_API_AUTH=disabled starts and warns", () => {
  const saved = { ...process.env };
  const warnings: string[] = [];
  try {
    delete process.env.DOMAINHUNTER_API_TOKEN;
    process.env.DOMAINHUNTER_API_AUTH = "disabled";
    createDefaultApp({ databasePath: ":memory:", log: (m) => warnings.push(m) });
    assert.match(warnings.join("\n"), /SEM AUTENTICA/);
  } finally {
    process.env = saved;
  }
});

test("the server process exits non-zero without DOMAINHUNTER_API_TOKEN", () => {
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: "0", DOMAINHUNTER_DB_PATH: ":memory:" };
  delete env.DOMAINHUNTER_API_TOKEN;
  delete env.DOMAINHUNTER_API_AUTH;
  const result = spawnSync(
    process.execPath,
    ["--experimental-strip-types", fileURLToPath(new URL("./index.ts", import.meta.url))],
    { env, encoding: "utf8", timeout: 20_000 },
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /DOMAINHUNTER_API_TOKEN/);
});

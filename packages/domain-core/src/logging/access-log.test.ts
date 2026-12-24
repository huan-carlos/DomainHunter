import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { describe, it } from "node:test";
import { attachAccessLog } from "./access-log.ts";
import { createLogger } from "./logger.ts";

async function serve(status: number, path: string) {
  const lines: string[] = [];
  const logger = createLogger("test", { format: "json", level: "debug", write: (_l, line) => lines.push(line) });
  const server = createServer((req, res) => {
    attachAccessLog(logger, req, res);
    res.statusCode = status;
    res.end("ok");
  }).listen(0);
  await once(server, "listening");
  const { port } = server.address() as { port: number };
  const res = await fetch(`http://127.0.0.1:${port}${path}`);
  await res.text();
  // O evento "finish" pode chegar um instante depois de o cliente ler o corpo.
  await new Promise((resolve) => setTimeout(resolve, 20));
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return lines.map((line) => JSON.parse(line));
}

describe("access log", () => {
  it("registra método, caminho sem query, status e duração", async () => {
    const [entry] = await serve(201, "/domains?token=segredo&q=x");
    assert.equal(entry.event, "http.request");
    assert.equal(entry.level, "info");
    assert.equal(entry.method, "GET");
    assert.equal(entry.path, "/domains");
    assert.equal(entry.status, 201);
    assert.equal(typeof entry.durationMs, "number");
    assert.doesNotMatch(JSON.stringify(entry), /segredo/);
  });

  it("classifica 4xx como warn e 5xx como error", async () => {
    assert.equal((await serve(400, "/a"))[0].level, "warn");
    assert.equal((await serve(502, "/a"))[0].level, "error");
  });

  it("rebaixa o health check para debug", async () => {
    assert.equal((await serve(200, "/health"))[0].level, "debug");
  });
});

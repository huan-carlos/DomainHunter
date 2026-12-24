import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createLogger, describeError, errorStack, parseLogFormat, parseLogLevel, type LogLevel } from "./logger.ts";

function capture(options: Parameters<typeof createLogger>[1] = {}) {
  const lines: Array<{ level: LogLevel; line: string }> = [];
  const logger = createLogger("web", {
    now: () => new Date("2026-12-24T10:00:00.000Z"),
    write: (level, line) => lines.push({ level, line }),
    ...options,
  });
  return { logger, lines };
}

describe("logger", () => {
  it("escreve uma linha de texto com timestamp, nível, componente, evento e campos", () => {
    const { logger, lines } = capture();
    logger.info("domain.register.ok", { domain: "exemplo.com.br", status: 201, note: "dois termos" });
    assert.equal(
      lines[0]?.line,
      '2026-12-24T10:00:00.000Z INFO  web domain.register.ok domain=exemplo.com.br status=201 note="dois termos"',
    );
  });

  it("escreve JSON quando o formato é json", () => {
    const { logger, lines } = capture({ format: "json" });
    logger.warn("x", { a: 1 });
    assert.deepEqual(JSON.parse(lines[0]!.line), {
      ts: "2026-12-24T10:00:00.000Z",
      level: "warn",
      component: "web",
      event: "x",
      a: 1,
    });
  });

  it("respeita o nível mínimo e o modo silent", () => {
    const warnOnly = capture({ level: "warn" });
    warnOnly.logger.info("a");
    warnOnly.logger.warn("b");
    assert.deepEqual(warnOnly.lines.map((l) => l.level), ["warn"]);
    const silent = capture({ level: "silent" });
    silent.logger.error("c");
    assert.equal(silent.lines.length, 0);
  });

  it("mascara campos sensíveis, inclusive os herdados do child", () => {
    const { logger, lines } = capture({ format: "json" });
    logger.child({ apiToken: "abc" }).info("x", { password: "p", Authorization: "Bearer z", ok: "v", tokenId: "t1" });
    const parsed = JSON.parse(lines[0]!.line);
    assert.equal(parsed.apiToken, "[redacted]");
    assert.equal(parsed.password, "[redacted]");
    assert.equal(parsed.Authorization, "[redacted]");
    assert.equal(parsed.ok, "v");
    assert.equal(parsed.tokenId, "t1", "ids de token não são segredos");
  });

  it("expande Error com código e causa (motivo real do 'fetch failed')", () => {
    const cause = Object.assign(new Error("connect ECONNREFUSED 10.0.0.2:3000"), { code: "ECONNREFUSED" });
    const error = new TypeError("fetch failed", { cause });
    assert.deepEqual(describeError(error), {
      error: "fetch failed",
      errorName: "TypeError",
      cause: "connect ECONNREFUSED 10.0.0.2:3000",
      causeCode: "ECONNREFUSED",
    });
    const { logger, lines } = capture({ format: "json" });
    logger.warn("api.request.failed", { error });
    const parsed = JSON.parse(lines[0]!.line);
    assert.equal(parsed.cause, "connect ECONNREFUSED 10.0.0.2:3000");
    assert.equal(parsed.causeCode, "ECONNREFUSED");
    assert.equal(parsed.stack, undefined, "stack só aparece quando passada explicitamente");
  });

  it("inclui a stack apenas quando passada explicitamente com errorStack", () => {
    const { logger, lines } = capture({ format: "json" });
    const error = new Error("x");
    logger.error("boom", { error, stack: errorStack(error) });
    assert.match(JSON.parse(lines[0]!.line).stack, /Error: x/);
    assert.equal(errorStack("não é Error"), undefined);
  });

  it("interpreta nível e formato do ambiente com padrões seguros", () => {
    assert.equal(parseLogLevel("DEBUG"), "debug");
    assert.equal(parseLogLevel("lixo"), "info");
    assert.equal(parseLogLevel(undefined), "info");
    assert.equal(parseLogFormat("JSON"), "json");
    assert.equal(parseLogFormat("outro"), "text");
  });
});

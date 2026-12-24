import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  collectWeeklyDigestData,
  createInMemoryDatabase,
  migrate,
  SqliteWeeklyDigestRepository,
  type Database,
} from "@domainhunter/domain-core";
import { InMemoryEmailProvider } from "./mock-email-provider.ts";
import { createWeeklyDigestService } from "./weekly-digest-service.ts";

// Segunda-feira 2026-08-10, 08:00 em São Paulo = 11:00 UTC.
const DUE = "2026-08-10T11:00:00.000Z";

describe("createWeeklyDigestService", () => {
  let db: Database;
  let now: string;
  let email: InMemoryEmailProvider;
  const logs: string[] = [];

  function make(overrides: Partial<Parameters<typeof createWeeklyDigestService>[0]> = {}) {
    return createWeeklyDigestService({
      repository: new SqliteWeeklyDigestRepository(db),
      collect: (n) => collectWeeklyDigestData(db, n),
      email,
      emailTo: "eu@exemplo.com",
      schedule: { day: 1, hour: 8 },
      clock: () => now,
      log: (m) => logs.push(m),
      ...overrides,
    });
  }

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    now = DUE;
    email = new InMemoryEmailProvider();
    logs.length = 0;
  });

  it("não envia antes da hora nem fora do dia", async () => {
    const service = make();
    now = "2026-08-10T10:59:00.000Z";
    assert.deepEqual(await service.runDue(), { status: "skipped", reason: "not_due" });
    now = "2026-08-11T12:00:00.000Z";
    assert.deepEqual(await service.runDue(), { status: "skipped", reason: "not_due" });
    assert.equal(email.sent.length, 0);
  });

  it("envia uma única vez por semana, mesmo com vários ciclos e serviços", async () => {
    const a = make();
    const b = make();
    assert.equal((await a.runDue()).status, "sent");
    now = "2026-08-10T11:00:05.000Z";
    assert.deepEqual(await a.runDue(), { status: "skipped", reason: "already_reserved" });
    assert.deepEqual(await b.runDue(), { status: "skipped", reason: "already_reserved" });
    assert.equal(email.sent.length, 1);
    assert.match(email.sent[0]!.subject, /Resumo semanal/);
    assert.equal(email.sent[0]!.to, "eu@exemplo.com");
    // semana seguinte envia de novo
    now = "2026-08-17T11:00:00.000Z";
    assert.equal((await a.runDue()).status, "sent");
    assert.equal(email.sent.length, 2);
  });

  it("ciclos simultâneos não duplicam o envio", async () => {
    const a = make();
    const b = make();
    const results = await Promise.all([a.runDue(), b.runDue()]);
    assert.deepEqual(results.map((r) => r.status).sort(), ["sent", "skipped"]);
    assert.equal(email.sent.length, 1);
  });

  it("falha libera a reserva e repete após a espera", async () => {
    email = new InMemoryEmailProvider({ failCount: 1 });
    const service = make();
    const first = await service.runDue();
    assert.equal(first.status, "failed");
    assert.equal(logs.length, 1);
    now = "2026-08-10T11:00:10.000Z"; // antes dos 30 s de espera
    assert.deepEqual(await service.runDue(), { status: "skipped", reason: "already_reserved" });
    now = "2026-08-10T11:00:31.000Z";
    assert.equal((await service.runDue()).status, "sent");
    assert.equal(email.sent.length, 1);
    now = "2026-08-10T12:00:00.000Z";
    assert.deepEqual(await service.runDue(), { status: "skipped", reason: "already_reserved" });
  });

  it("fica desligado sem agenda e sem e-mail configurado", async () => {
    assert.deepEqual(await make({ schedule: null }).runDue(), { status: "skipped", reason: "disabled" });
    assert.deepEqual(await make({ email: null }).runDue(), { status: "skipped", reason: "no_email" });
    assert.deepEqual(await make({ emailTo: null }).runDue(), { status: "skipped", reason: "no_email" });
    assert.equal(email.sent.length, 0);
  });

  it("envio manual funciona sem agenda e não consome a semana", async () => {
    const service = make({ schedule: null });
    assert.equal((await service.sendNow()).status, "sent");
    const scheduled = make();
    assert.equal((await scheduled.runDue()).status, "sent");
    assert.equal(email.sent.length, 2);
  });

  it("atende pedidos manuais uma única vez", async () => {
    const service = make({ schedule: null });
    assert.equal(await service.runManualRequests(), null);
    new SqliteWeeklyDigestRepository(db).requestManual(now);
    assert.equal((await service.runManualRequests())?.status, "sent");
    assert.equal(await service.runManualRequests(), null);
    assert.equal(email.sent.length, 1);
  });

  it("não registra mensagens com segredos além do erro truncado", async () => {
    email = new InMemoryEmailProvider({ failAlways: true });
    await make().runDue();
    assert.equal(logs.length, 1);
    assert.doesNotMatch(logs[0]!, /eu@exemplo\.com/);
  });
});

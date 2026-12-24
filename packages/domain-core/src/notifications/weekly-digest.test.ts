import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildWeeklyDigest,
  digestEmailConfigured,
  digestScheduleFromEnv,
  isDigestDue,
  isoWeekKey,
  type WeeklyDigestData,
} from "./weekly-digest.ts";

const empty: WeeklyDigestData = {
  generatedAt: "2026-08-10T11:00:00.000Z",
  expirations: [],
  releases: [],
  statusChanges: [],
  countsByStatus: {},
  failedNotifications: [],
};

describe("digestScheduleFromEnv", () => {
  it("fica desligado quando o dia está ausente ou vazio, sem aviso", () => {
    const warns: string[] = [];
    assert.equal(digestScheduleFromEnv({}, (m) => warns.push(m)), null);
    assert.equal(digestScheduleFromEnv({ DOMAINHUNTER_WEEKLY_DIGEST_DAY: " " }, (m) => warns.push(m)), null);
    assert.deepEqual(warns, []);
  });

  it("usa a hora padrão 8", () => {
    assert.deepEqual(digestScheduleFromEnv({ DOMAINHUNTER_WEEKLY_DIGEST_DAY: "1" }), { day: 1, hour: 8 });
    assert.deepEqual(
      digestScheduleFromEnv({ DOMAINHUNTER_WEEKLY_DIGEST_DAY: "0", DOMAINHUNTER_WEEKLY_DIGEST_HOUR: "23" }),
      { day: 0, hour: 23 },
    );
  });

  it("desliga e avisa com valores inválidos", () => {
    for (const env of [
      { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "7" },
      { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "-1" },
      { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "seg" },
      { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "1.5" },
      { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "1", DOMAINHUNTER_WEEKLY_DIGEST_HOUR: "24" },
      { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "1", DOMAINHUNTER_WEEKLY_DIGEST_HOUR: "x" },
    ]) {
      const warns: string[] = [];
      assert.equal(digestScheduleFromEnv(env, (m) => warns.push(m)), null, JSON.stringify(env));
      assert.equal(warns.length, 1);
    }
  });
});

describe("digestEmailConfigured", () => {
  it("exige SMTP e destinatário", () => {
    assert.equal(digestEmailConfigured({}), false);
    assert.equal(digestEmailConfigured({ DOMAINHUNTER_SMTP_HOST: "h" }), false);
    assert.equal(digestEmailConfigured({ DOMAINHUNTER_SMTP_HOST: "h", DOMAINHUNTER_NOTIFICATION_EMAIL_TO: "a@b.c" }), true);
  });
});

describe("isoWeekKey", () => {
  it("calcula a semana ISO no fuso de São Paulo", () => {
    assert.equal(isoWeekKey("2026-08-10T12:00:00.000Z"), "2026-W33");
    // domingo 2026-08-09 23:00 em SP já é segunda 02:00 UTC: ainda semana 32 local
    assert.equal(isoWeekKey("2026-08-10T02:00:00.000Z"), "2026-W32");
    // segunda 00:30 em SP (03:30 UTC) abre a semana 33
    assert.equal(isoWeekKey("2026-08-10T03:30:00.000Z"), "2026-W33");
  });

  it("trata a virada de ano ISO", () => {
    assert.equal(isoWeekKey("2021-01-03T12:00:00.000Z"), "2020-W53");
    assert.equal(isoWeekKey("2024-12-30T12:00:00.000Z"), "2025-W01");
    assert.equal(isoWeekKey("2026-01-01T12:00:00.000Z"), "2026-W01");
  });
});

describe("isDigestDue", () => {
  const monday8 = { day: 1, hour: 8 };
  it("é hora a partir da hora local do dia agendado", () => {
    assert.equal(isDigestDue("2026-08-10T10:59:00.000Z", monday8), false); // 07:59 em SP
    assert.equal(isDigestDue("2026-08-10T11:00:00.000Z", monday8), true); // 08:00 em SP
    assert.equal(isDigestDue("2026-08-10T23:00:00.000Z", monday8), true);
  });
  it("não é hora em outro dia local", () => {
    assert.equal(isDigestDue("2026-08-11T11:00:00.000Z", monday8), false);
    // terça 01:00 UTC ainda é segunda 22:00 em SP
    assert.equal(isDigestDue("2026-08-11T01:00:00.000Z", monday8), true);
  });
});

describe("buildWeeklyDigest", () => {
  it("monta resumo vazio", () => {
    const mail = buildWeeklyDigest(empty);
    assert.match(mail.subject, /Resumo semanal — 0 domínio/);
    assert.match(mail.text, /Nenhuma expiração nos próximos 30 dias\./);
    assert.match(mail.text, /Nenhuma notificação falhou\./);
    assert.match(mail.html, /<h2>DomainHunter — resumo semanal<\/h2>/);
  });

  it("lista as seções e as contagens", () => {
    const mail = buildWeeklyDigest({
      ...empty,
      countsByStatus: { REGISTERED: 3, AVAILABLE: 1, UNKNOWN: 0 },
      expirations: [{ domain: "a.com.br", expirationAt: "2026-08-20T12:00:00.000Z", daysLeft: 10, status: "REGISTERED" }],
      releases: [{ domain: "b.com.br", releaseStartAt: "2026-08-15T12:00:00.000Z", releaseEndAt: null, status: "RELEASE_PENDING" }],
      statusChanges: [{ domain: "c.com.br", from: "REGISTERED", to: "AVAILABLE", occurredAt: "2026-08-08T12:00:00.000Z" }],
      failedNotifications: [{ domain: "d.com.br", channel: "email", attempts: 3, createdAt: "2026-08-09T12:00:00.000Z" }],
    });
    assert.match(mail.subject, /4 domínio/);
    assert.match(mail.text, /AVAILABLE: 1/);
    assert.doesNotMatch(mail.text, /UNKNOWN/);
    assert.match(mail.text, /a\.com\.br — expira em 20\/08\/2026 \(10 dia\(s\)\)/);
    assert.match(mail.text, /b\.com\.br — janela de 15\/08\/2026/);
    assert.match(mail.text, /c\.com\.br — REGISTERED → AVAILABLE/);
    assert.match(mail.text, /d\.com\.br — canal email, 3 tentativa/);
  });

  it("escapa o HTML de qualquer texto vindo dos dados", () => {
    const evil = `<script>alert("x")</script>&`;
    const mail = buildWeeklyDigest({
      ...empty,
      countsByStatus: { [evil]: 1 },
      expirations: [{ domain: evil, expirationAt: "2026-08-20T12:00:00.000Z", daysLeft: 1, status: evil }],
      statusChanges: [{ domain: evil, from: evil, to: evil, occurredAt: "2026-08-08T12:00:00.000Z" }],
      failedNotifications: [{ domain: evil, channel: evil, attempts: 1, createdAt: "2026-08-09T12:00:00.000Z" }],
    });
    assert.doesNotMatch(mail.html, /<script>/);
    assert.match(mail.html, /&lt;script&gt;/);
  });

  it("limita as seções e informa o excedente", () => {
    const expirations = Array.from({ length: 35 }, (_, i) => ({
      domain: `d${i}.com.br`, expirationAt: "2026-08-20T12:00:00.000Z", daysLeft: 10, status: "REGISTERED",
    }));
    const mail = buildWeeklyDigest({ ...empty, expirations });
    assert.match(mail.text, /e mais 5/);
    assert.doesNotMatch(mail.text, /d34\.com\.br/);
  });
});

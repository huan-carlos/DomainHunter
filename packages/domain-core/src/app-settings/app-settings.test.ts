import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { createInMemoryDatabase, migrate } from "../db/connection.ts";
import { dnsMonitorFromEnv } from "../dns/dns-records.ts";
import { sslMonitorFromEnv } from "../ssl/ssl-records.ts";
import { digestScheduleFromEnv } from "../notifications/weekly-digest.ts";
import {
  APP_SETTING_DEFINITIONS,
  AppSettingsError,
  SqliteAppSettingsRepository,
  applyAppSettings,
  appSecretsStatus,
  describeAppSettings,
  effectiveEnv,
  resolveSetting,
} from "./app-settings.ts";

describe("app_settings", () => {
  let db: DatabaseSync;
  let repo: SqliteAppSettingsRepository;

  beforeEach(() => {
    db = createInMemoryDatabase();
    migrate(db);
    repo = new SqliteAppSettingsRepository(db);
  });

  it("repositório: get/set/delete/list", () => {
    assert.equal(repo.get("smtp_host"), undefined);
    repo.set("smtp_host", "smtp.exemplo.com");
    repo.set("smtp_host", "smtp2.exemplo.com");
    repo.set("smtp_port", "465");
    assert.equal(repo.get("smtp_host"), "smtp2.exemplo.com");
    assert.deepEqual(repo.list(), { smtp_host: "smtp2.exemplo.com", smtp_port: "465" });
    repo.delete("smtp_host");
    assert.equal(repo.get("smtp_host"), undefined);
  });

  it("repositório recusa chaves fora do registro", () => {
    assert.throws(() => repo.set("smtp_pass", "x"), AppSettingsError);
    assert.throws(() => repo.set("DOMAINHUNTER_SMTP_PASS", "x"), AppSettingsError);
  });

  it("precedência: salvo > ambiente > padrão", () => {
    assert.deepEqual(resolveSetting("smtp_port", db, {}), { value: "587", source: "default" });
    assert.deepEqual(resolveSetting("smtp_port", db, { DOMAINHUNTER_SMTP_PORT: "2525" }), {
      value: "2525",
      source: "env",
    });
    repo.set("smtp_port", "465");
    assert.deepEqual(resolveSetting("smtp_port", db, { DOMAINHUNTER_SMTP_PORT: "2525" }), {
      value: "465",
      source: "db",
    });
    repo.delete("smtp_port");
    assert.equal(resolveSetting("smtp_port", db, { DOMAINHUNTER_SMTP_PORT: "2525" }).source, "env");
  });

  it("resolveSetting rejeita chave desconhecida", () => {
    assert.throws(() => resolveSetting("nao_existe", db, {}), AppSettingsError);
  });

  it("sem nada salvo, effectiveEnv equivale ao ambiente", () => {
    const env = { DOMAINHUNTER_DNS_MONITOR: "true", DOMAINHUNTER_SMTP_PASS: "segredo", OUTRA: "x" };
    assert.deepEqual(effectiveEnv(db, env), env);
  });

  it("valor salvo sobrepõe o ambiente nos leitores existentes (DNS, SSL, resumo)", () => {
    const env = { DOMAINHUNTER_DNS_MONITOR: "false" };
    assert.deepEqual(dnsMonitorFromEnv(effectiveEnv(db, env)), { enabled: false, intervalHours: 24 });
    assert.ok(applyAppSettings(db, { dns_monitor: true, dns_interval_hours: 6, ssl_monitor: "true" }).ok);
    assert.deepEqual(dnsMonitorFromEnv(effectiveEnv(db, env)), { enabled: true, intervalHours: 6 });
    assert.equal(sslMonitorFromEnv(effectiveEnv(db, env)).enabled, true);
    assert.equal(digestScheduleFromEnv(effectiveEnv(db, env), () => {}), null);
    assert.ok(applyAppSettings(db, { weekly_digest_day: 1, weekly_digest_hour: 9 }).ok);
    assert.deepEqual(digestScheduleFromEnv(effectiveEnv(db, env), () => {}), { day: 1, hour: 9 });
  });

  it("dia do resumo salvo vazio desliga mesmo com o ambiente ligado", () => {
    const env = { DOMAINHUNTER_WEEKLY_DIGEST_DAY: "3" };
    assert.ok(applyAppSettings(db, { weekly_digest_day: "" }).ok);
    assert.equal(digestScheduleFromEnv(effectiveEnv(db, env), () => {}), null);
    assert.equal(describeAppSettings(db, env).find((s) => s.key === "weekly_digest_day")?.source, "db");
  });

  it("remetente salvo vazio volta ao padrão", () => {
    assert.ok(applyAppSettings(db, { smtp_from: "" }).ok);
    assert.equal("DOMAINHUNTER_SMTP_FROM" in effectiveEnv(db, { DOMAINHUNTER_SMTP_FROM: "a@b.co" }), false);
  });

  it("describeAppSettings mostra valor tipado, origem e padrão", () => {
    const list = describeAppSettings(db, { DOMAINHUNTER_DNS_INTERVAL_HOURS: "12" });
    const interval = list.find((s) => s.key === "dns_interval_hours")!;
    assert.deepEqual([interval.value, interval.source, interval.default], [12, "env", 24]);
    const monitor = list.find((s) => s.key === "dns_monitor")!;
    assert.deepEqual([monitor.value, monitor.source, monitor.default], [false, "default", false]);
    assert.equal(list.length, APP_SETTING_DEFINITIONS.length);
    assert.equal(list.find((s) => s.key === "weekly_digest_day")?.value, null);
  });

  it("null remove a sobrescrita", () => {
    assert.ok(applyAppSettings(db, { smtp_port: 465 }).ok);
    const result = applyAppSettings(db, { smtp_port: null });
    assert.deepEqual(result, { ok: true, changed: ["smtp_port"] });
    assert.equal(repo.get("smtp_port"), undefined);
  });

  it("aplicação é atômica: uma chave inválida não grava nenhuma", () => {
    const result = applyAppSettings(db, { smtp_host: "smtp.exemplo.com", smtp_port: 99999 });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.deepEqual(Object.keys(result.errors), ["smtp_port"]);
      assert.match(result.errors.smtp_port!, /Porta SMTP/);
    }
    assert.deepEqual(repo.list(), {});
  });

  it("validações por chave", () => {
    const bad = (patch: Record<string, unknown>, key: string): void => {
      const r = applyAppSettings(db, patch);
      assert.equal(r.ok, false, JSON.stringify(patch));
      if (!r.ok) assert.ok(r.errors[key], key);
    };
    bad({ weekly_digest_day: 7 }, "weekly_digest_day");
    bad({ weekly_digest_day: "x" }, "weekly_digest_day");
    bad({ weekly_digest_hour: 24 }, "weekly_digest_hour");
    bad({ weekly_digest_hour: "" }, "weekly_digest_hour");
    bad({ notification_email_to: "sem-arroba" }, "notification_email_to");
    bad({ smtp_host: "smtp://x" }, "smtp_host");
    bad({ smtp_host: "a b" }, "smtp_host");
    bad({ smtp_port: 0 }, "smtp_port");
    bad({ smtp_secure: "talvez" }, "smtp_secure");
    bad({ smtp_from: "a@b.co\nBcc: x@y.z" }, "smtp_from");
    bad({ dns_monitor: "sim" }, "dns_monitor");
    bad({ dns_interval_hours: 0 }, "dns_interval_hours");
    bad({ dns_servers: "1.1.1.1, não-é-ip" }, "dns_servers");
    bad({ ssl_interval_hours: 1.5 }, "ssl_interval_hours");
    bad({ public_url: "ftp://x.com" }, "public_url");
    bad({ public_url: "https://u:p@x.com" }, "public_url");
    bad({ public_url: "painel.exemplo" }, "public_url");
    bad({ smtp_user: {} }, "smtp_user");
    assert.deepEqual(repo.list(), {});
  });

  it("aceita valores válidos e normaliza", () => {
    const r = applyAppSettings(db, {
      smtp_host: " smtp.exemplo.com ",
      smtp_secure: "TRUE",
      dns_servers: "1.1.1.1,8.8.8.8",
      public_url: "https://painel.exemplo.com.br",
      smtp_from: "Alertas <alertas@exemplo.com.br>",
      notification_email_to: "eu@exemplo.com.br",
    });
    assert.ok(r.ok);
    assert.equal(repo.get("smtp_host"), "smtp.exemplo.com");
    assert.equal(repo.get("smtp_secure"), "true");
    assert.equal(repo.get("dns_servers"), "1.1.1.1, 8.8.8.8");
  });

  it("segredos nunca são gravados: chave de segredo recebe erro e nada é salvo", () => {
    for (const key of ["smtp_pass", "DOMAINHUNTER_SMTP_PASS", "NTFY_TOKEN", "DISCORD_WEBHOOK_URL", "TELEGRAM_BOT_TOKEN", "APPRISE_KEY", "DOMAINHUNTER_API_TOKEN", "DOMAINHUNTER_PASSWORD"]) {
      const r = applyAppSettings(db, { [key]: "valor-secreto" });
      assert.equal(r.ok, false, key);
      if (!r.ok) assert.match(r.errors[key]!, /Segredos só podem/);
    }
    assert.deepEqual(repo.list(), {});
    const rows = db.prepare("SELECT * FROM app_settings").all();
    assert.equal(rows.length, 0);
  });

  it("nenhuma chave do registro é um segredo conhecido", () => {
    const secrets = new Set(appSecretsStatus({}).map((s) => s.envVar));
    for (const def of APP_SETTING_DEFINITIONS) assert.equal(secrets.has(def.envVar), false, def.key);
  });

  it("appSecretsStatus só informa configurado ou não, sem valor", () => {
    const status = appSecretsStatus({ DOMAINHUNTER_SMTP_PASS: "supersegredo", NTFY_TOKEN: "  " });
    assert.equal(status.find((s) => s.envVar === "DOMAINHUNTER_SMTP_PASS")?.configured, true);
    assert.equal(status.find((s) => s.envVar === "NTFY_TOKEN")?.configured, false);
    assert.equal(JSON.stringify(status).includes("supersegredo"), false);
  });
});

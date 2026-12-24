/**
 * Configurações editáveis pela tela (`/settings`), salvas no SQLite.
 *
 * Precedência por chave: valor salvo > variável de ambiente > padrão.
 * Segredos (senha SMTP, tokens, webhooks) NUNCA passam por aqui: só chaves do
 * registro abaixo são aceitas e nenhuma delas é secreta. Todos os valores são
 * guardados como texto; `effectiveEnv` sobrepõe os valores salvos às variáveis
 * de ambiente para que o código existente (que lê "env") continue igual.
 */
import { Resolver } from "node:dns";
import type { DatabaseSync } from "node:sqlite";
import { now } from "../db/helpers.ts";

export type AppSettingSource = "db" | "env" | "default";
export type AppSettingType = "int" | "bool" | "text" | "list";
export type AppSettingSection = "digest" | "email" | "monitoring" | "general";

export type ValidationResult = { ok: true; value: string } | { ok: false; message: string };

export interface AppSettingDefinition {
  key: string;
  envVar: string;
  section: AppSettingSection;
  type: AppSettingType;
  label: string;
  description: string;
  /** Valor padrão como texto (o que vale sem nada salvo e sem variável de ambiente). */
  default: string;
  /** Normaliza e valida a entrada (já aparada); devolve o texto canônico a salvar. */
  validate(raw: string): ValidationResult;
}

const ok = (value: string): ValidationResult => ({ ok: true, value });
const fail = (message: string): ValidationResult => ({ ok: false, message });

function intRange(min: number, max: number, what: string) {
  return (raw: string): ValidationResult => {
    if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) {
      return fail(`${what}: informe um número inteiro de ${min} a ${max}.`);
    }
    return ok(String(Number(raw)));
  };
}

function bool(what: string) {
  return (raw: string): ValidationResult => {
    const v = raw.toLowerCase();
    if (v === "true" || v === "false") return ok(v);
    return fail(`${what}: use true (ligado) ou false (desligado).`);
  };
}

const EMAIL_RE = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

function email(what: string, allowName = false) {
  return (raw: string): ValidationResult => {
    if (raw === "") return ok("");
    if (raw.length > 254 || /[\r\n]/.test(raw)) return fail(`${what}: endereço inválido.`);
    if (EMAIL_RE.test(raw)) return ok(raw);
    if (allowName) {
      const m = raw.match(/^[^<>\r\n]{1,100}<([^\s@<>]+@[^\s@<>]+\.[^\s@<>]+)>$/);
      if (m) return ok(raw);
    }
    return fail(`${what}: informe um e-mail válido${allowName ? " (ou Nome <email>)" : ""}.`);
  };
}

function validDnsServer(entry: string): boolean {
  try {
    new Resolver().setServers([entry]);
    return true;
  } catch {
    return false;
  }
}

export const APP_SETTING_DEFINITIONS: readonly AppSettingDefinition[] = [
  {
    key: "weekly_digest_day",
    envVar: "DOMAINHUNTER_WEEKLY_DIGEST_DAY",
    section: "digest",
    type: "int",
    label: "Dia do resumo semanal",
    description: "Dia da semana do envio automático, de 0 (domingo) a 6 (sábado). Vazio desliga o envio automático.",
    default: "",
    validate: (raw) => (raw === "" ? ok("") : intRange(0, 6, "Dia do resumo")(raw)),
  },
  {
    key: "weekly_digest_hour",
    envVar: "DOMAINHUNTER_WEEKLY_DIGEST_HOUR",
    section: "digest",
    type: "int",
    label: "Hora do resumo semanal",
    description: "Hora do envio (0 a 23), no fuso America/Sao_Paulo.",
    default: "8",
    validate: intRange(0, 23, "Hora do resumo"),
  },
  {
    key: "notification_email_to",
    envVar: "DOMAINHUNTER_NOTIFICATION_EMAIL_TO",
    section: "email",
    type: "text",
    label: "Destinatário dos e-mails",
    description: "Recebe os alertas e o resumo semanal por e-mail. Vazio desliga o canal de e-mail.",
    default: "",
    validate: email("Destinatário"),
  },
  {
    key: "smtp_host",
    envVar: "DOMAINHUNTER_SMTP_HOST",
    section: "email",
    type: "text",
    label: "Servidor SMTP",
    description: "Host do servidor SMTP. Vazio desliga o envio por e-mail.",
    default: "",
    validate: (raw) => {
      if (raw === "") return ok("");
      if (raw.length > 253 || !/^[A-Za-z0-9.:_-]+$/.test(raw)) {
        return fail("Servidor SMTP: use só o nome do host ou IP, sem espaços nem protocolo.");
      }
      return ok(raw);
    },
  },
  {
    key: "smtp_port",
    envVar: "DOMAINHUNTER_SMTP_PORT",
    section: "email",
    type: "int",
    label: "Porta SMTP",
    description: "Porta do servidor SMTP (587 para STARTTLS, 465 para TLS implícito).",
    default: "587",
    validate: intRange(1, 65535, "Porta SMTP"),
  },
  {
    key: "smtp_secure",
    envVar: "DOMAINHUNTER_SMTP_SECURE",
    section: "email",
    type: "bool",
    label: "TLS implícito",
    description: "Ligue para TLS implícito (porta 465); desligado usa STARTTLS.",
    default: "false",
    validate: bool("TLS implícito"),
  },
  {
    key: "smtp_user",
    envVar: "DOMAINHUNTER_SMTP_USER",
    section: "email",
    type: "text",
    label: "Usuário SMTP",
    description: "Usuário de autenticação do SMTP (a senha só pode ser definida no ambiente).",
    default: "",
    validate: (raw) => {
      if (raw.length > 256 || /[\r\n\0]/.test(raw)) return fail("Usuário SMTP: valor inválido.");
      return ok(raw);
    },
  },
  {
    key: "smtp_from",
    envVar: "DOMAINHUNTER_SMTP_FROM",
    section: "email",
    type: "text",
    label: "Remetente",
    description: "Endereço de remetente dos e-mails. Vazio usa o padrão.",
    default: "domainhunter@domainhunter.local",
    validate: email("Remetente", true),
  },
  {
    key: "dns_monitor",
    envVar: "DOMAINHUNTER_DNS_MONITOR",
    section: "monitoring",
    type: "bool",
    label: "Monitorar DNS",
    description: "Liga o monitoramento de DNS dos domínios ativos.",
    default: "false",
    validate: bool("Monitorar DNS"),
  },
  {
    key: "dns_interval_hours",
    envVar: "DOMAINHUNTER_DNS_INTERVAL_HOURS",
    section: "monitoring",
    type: "int",
    label: "Intervalo do DNS (horas)",
    description: "Frequência da consulta de DNS por domínio (mínimo 1).",
    default: "24",
    validate: intRange(1, 8760, "Intervalo do DNS"),
  },
  {
    key: "dns_servers",
    envVar: "DOMAINHUNTER_DNS_SERVERS",
    section: "monitoring",
    type: "list",
    label: "Servidores DNS",
    description: "Servidores DNS separados por vírgula (ex.: 1.1.1.1, 8.8.8.8). Vazio usa os do sistema.",
    default: "",
    validate: (raw) => {
      if (raw === "") return ok("");
      const entries = raw.split(",").map((s) => s.trim()).filter((s) => s !== "");
      if (entries.length === 0) return ok("");
      if (entries.length > 8) return fail("Servidores DNS: no máximo 8 entradas.");
      const bad = entries.find((e) => !validDnsServer(e));
      if (bad != null) return fail(`Servidores DNS: entrada inválida "${bad.slice(0, 60)}".`);
      return ok(entries.join(", "));
    },
  },
  {
    key: "ssl_monitor",
    envVar: "DOMAINHUNTER_SSL_MONITOR",
    section: "monitoring",
    type: "bool",
    label: "Monitorar SSL",
    description: "Liga o monitoramento do certificado SSL dos domínios ativos.",
    default: "false",
    validate: bool("Monitorar SSL"),
  },
  {
    key: "ssl_interval_hours",
    envVar: "DOMAINHUNTER_SSL_INTERVAL_HOURS",
    section: "monitoring",
    type: "int",
    label: "Intervalo do SSL (horas)",
    description: "Frequência da leitura do certificado por domínio (mínimo 1).",
    default: "24",
    validate: intRange(1, 8760, "Intervalo do SSL"),
  },
  {
    key: "public_url",
    envVar: "DOMAINHUNTER_PUBLIC_URL",
    section: "general",
    type: "text",
    label: "URL pública do painel",
    description: "Base dos links do feed RSS (http ou https). Vazio: os itens ficam sem link.",
    default: "",
    validate: (raw) => {
      if (raw === "") return ok("");
      if (raw.length > 2048) return fail("URL pública: muito longa.");
      let url: URL;
      try {
        url = new URL(raw);
      } catch {
        return fail("URL pública: informe uma URL completa, como https://painel.exemplo.");
      }
      if (url.protocol !== "http:" && url.protocol !== "https:") {
        return fail("URL pública: só são aceitas URLs http ou https.");
      }
      if (url.username !== "" || url.password !== "") {
        return fail("URL pública: não inclua usuário ou senha na URL.");
      }
      return ok(raw);
    },
  },
];

const DEFINITIONS_BY_KEY = new Map(APP_SETTING_DEFINITIONS.map((d) => [d.key, d]));

export function appSettingDefinition(key: string): AppSettingDefinition | undefined {
  return DEFINITIONS_BY_KEY.get(key);
}

/** Segredos que ficam só no ambiente: nunca gravados no banco nem exibidos. */
export const APP_SECRET_ENV_VARS: readonly { envVar: string; label: string }[] = [
  { envVar: "DOMAINHUNTER_SMTP_PASS", label: "Senha do SMTP" },
  { envVar: "NTFY_TOKEN", label: "ntfy: token" },
  { envVar: "NTFY_PASSWORD", label: "ntfy: senha" },
  { envVar: "DISCORD_WEBHOOK_URL", label: "Discord: URL do webhook" },
  { envVar: "TELEGRAM_BOT_TOKEN", label: "Telegram: token do bot" },
  { envVar: "APPRISE_URLS", label: "Apprise: URLs" },
  { envVar: "APPRISE_KEY", label: "Apprise: chave" },
];

const SECRET_NAMES = new Set([
  ...APP_SECRET_ENV_VARS.map((s) => s.envVar.toLowerCase()),
  "smtp_pass",
  "smtp_password",
  "api_token",
  "domainhunter_api_token",
  "domainhunter_password",
  "password",
]);

export interface AppSecretStatus {
  envVar: string;
  label: string;
  /** Só "definido ou não": o valor nunca é lido para fora. */
  configured: boolean;
}

export function appSecretsStatus(env: NodeJS.ProcessEnv = process.env): AppSecretStatus[] {
  return APP_SECRET_ENV_VARS.map((s) => ({
    envVar: s.envVar,
    label: s.label,
    configured: (env[s.envVar]?.trim() ?? "") !== "",
  }));
}

/** Repositório da tabela `app_settings` (chave -> texto). Só aceita chaves do registro. */
export interface AppSettingsRepository {
  get(key: string): string | undefined;
  set(key: string, value: string): void;
  delete(key: string): void;
  list(): Record<string, string>;
}

export class AppSettingsError extends Error {}

export class SqliteAppSettingsRepository implements AppSettingsRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  get(key: string): string | undefined {
    const row = this.db.prepare("SELECT value FROM app_settings WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row == null ? undefined : String(row.value);
  }

  set(key: string, value: string): void {
    if (!DEFINITIONS_BY_KEY.has(key)) throw new AppSettingsError("chave de configuração desconhecida");
    this.db
      .prepare(
        `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(key, value, now());
  }

  delete(key: string): void {
    this.db.prepare("DELETE FROM app_settings WHERE key = ?").run(key);
  }

  list(): Record<string, string> {
    const rows = this.db.prepare("SELECT key, value FROM app_settings").all() as { key: string; value: string }[];
    const out: Record<string, string> = {};
    for (const row of rows) out[String(row.key)] = String(row.value);
    return out;
  }
}

export interface ResolvedSetting {
  value: string;
  source: AppSettingSource;
}

function resolveFrom(
  def: AppSettingDefinition,
  stored: Record<string, string>,
  env: NodeJS.ProcessEnv,
): ResolvedSetting {
  const saved = stored[def.key];
  if (saved !== undefined) return { value: saved, source: "db" };
  const fromEnv = env[def.envVar]?.trim() ?? "";
  if (fromEnv !== "") return { value: fromEnv, source: "env" };
  return { value: def.default, source: "default" };
}

/** Resolve uma chave: valor salvo > variável de ambiente > padrão. Lê o banco a cada chamada. */
export function resolveSetting(
  key: string,
  db: DatabaseSync,
  env: NodeJS.ProcessEnv = process.env,
): ResolvedSetting {
  const def = DEFINITIONS_BY_KEY.get(key);
  if (def == null) throw new AppSettingsError(`chave de configuração desconhecida: ${key}`);
  return resolveFrom(def, new SqliteAppSettingsRepository(db).list(), env);
}

/**
 * Cópia de `env` com os valores salvos sobrepostos às variáveis correspondentes.
 * Sem nada salvo, devolve um objeto equivalente ao `env` (comportamento idêntico).
 * Um remetente salvo vazio volta ao padrão (a variável é removida).
 */
export function effectiveEnv(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const stored = new SqliteAppSettingsRepository(db).list();
  const out: NodeJS.ProcessEnv = { ...env };
  for (const def of APP_SETTING_DEFINITIONS) {
    const saved = stored[def.key];
    if (saved === undefined) continue;
    if (saved === "" && def.key === "smtp_from") delete out[def.envVar];
    else out[def.envVar] = saved;
  }
  return out;
}

export type AppSettingValue = string | number | boolean | null;

export interface AppSettingView {
  key: string;
  envVar: string;
  section: AppSettingSection;
  type: AppSettingType;
  label: string;
  description: string;
  value: AppSettingValue;
  source: AppSettingSource;
  default: AppSettingValue;
}

function typed(def: AppSettingDefinition, value: string): AppSettingValue {
  if (def.type === "bool") return value.toLowerCase() === "true";
  if (def.type === "int") {
    if (value === "") return null;
    return /^\d+$/.test(value) ? Number(value) : value;
  }
  return value;
}

/** Visão para a API/tela: cada chave com valor efetivo, origem e padrão (tipados). */
export function describeAppSettings(
  db: DatabaseSync,
  env: NodeJS.ProcessEnv = process.env,
): AppSettingView[] {
  const stored = new SqliteAppSettingsRepository(db).list();
  return APP_SETTING_DEFINITIONS.map((def) => {
    const resolved = resolveFrom(def, stored, env);
    return {
      key: def.key,
      envVar: def.envVar,
      section: def.section,
      type: def.type,
      label: def.label,
      description: def.description,
      value: typed(def, resolved.value),
      source: resolved.source,
      default: typed(def, def.default),
    };
  });
}

export type ApplyAppSettingsResult =
  | { ok: true; changed: string[] }
  | { ok: false; errors: Record<string, string> };

function inputToText(value: unknown): string | null {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  if (typeof value === "boolean") return value ? "true" : "false";
  return null;
}

/**
 * Aplica um patch `{ chave: valor | null }`. `null` remove a sobrescrita (volta ao
 * ambiente). Tudo ou nada: qualquer chave inválida impede qualquer gravação.
 */
export function applyAppSettings(
  db: DatabaseSync,
  patch: Record<string, unknown>,
): ApplyAppSettingsResult {
  const errors: Record<string, string> = {};
  const toSet: [string, string][] = [];
  const toDelete: string[] = [];
  for (const [key, raw] of Object.entries(patch)) {
    const def = DEFINITIONS_BY_KEY.get(key);
    if (def == null) {
      errors[key] = SECRET_NAMES.has(key.toLowerCase())
        ? "Segredos só podem ser definidos no ambiente, nunca pela tela."
        : "Chave de configuração desconhecida.";
      continue;
    }
    if (raw === null) {
      toDelete.push(key);
      continue;
    }
    const text = inputToText(raw);
    if (text == null) {
      errors[key] = `${def.label}: valor inválido.`;
      continue;
    }
    const result = def.validate(text);
    if (!result.ok) errors[key] = result.message;
    else toSet.push([key, result.value]);
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };

  const repo = new SqliteAppSettingsRepository(db);
  db.exec("BEGIN");
  try {
    for (const [key, value] of toSet) repo.set(key, value);
    for (const key of toDelete) repo.delete(key);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return { ok: true, changed: [...toSet.map(([k]) => k), ...toDelete] };
}

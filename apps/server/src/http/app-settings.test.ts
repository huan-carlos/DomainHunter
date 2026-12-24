import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createDatabase,
  createInMemoryDatabase,
  generateApiToken,
  migrate,
  SqliteApiTokenRepository,
  SqliteDomainEventRepository,
  SqliteDomainWatchRepository,
  SqliteScheduledJobRepository,
} from "@domainhunter/domain-core";
import type { EmailMessage, EmailProvider, SmtpEmailConfig } from "@domainhunter/notifications";
import { createDomainApp } from "./app.ts";
import { createAuthenticatedApp } from "./auth.ts";
import { providers } from "./test-providers.ts";
import { createAppSettingsApi, scrubError } from "../app-settings-api.ts";
import { createDefaultApp, createLexServer } from "../index.ts";

const NOW = "2026-08-11T12:00:00.000Z";
const SECRET = "senha-super-secreta-123";

function setup(env: NodeJS.ProcessEnv, emailProvider?: (config: SmtpEmailConfig) => EmailProvider) {
  const db = createInMemoryDatabase();
  migrate(db);
  const api = createAppSettingsApi({ db, env, ...(emailProvider ? { emailProvider } : {}) });
  const app = createDomainApp({
    watches: new SqliteDomainWatchRepository(db),
    events: new SqliteDomainEventRepository(db),
    jobs: new SqliteScheduledJobRepository(db),
    appSettings: api,
    providers: providers(),
    clock: () => NOW,
  });
  return { db, app };
}

async function withServer<T>(
  handle: ReturnType<typeof createDomainApp>["handle"],
  fn: (base: string) => Promise<T>,
): Promise<T> {
  const server = createServer(handle);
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

const put = (base: string, settings: unknown) =>
  fetch(`${base}/app-settings`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ settings }),
  });

interface Listing {
  settings: { key: string; value: unknown; source: string; default: unknown; envVar: string; description: string }[];
  secrets: { envVar: string; configured: boolean }[];
}

describe("GET /app-settings", () => {
  it("lista cada chave com valor, origem, padrão, variável e descrição", async () => {
    const { app } = setup({ DOMAINHUNTER_DNS_INTERVAL_HOURS: "12" });
    await withServer(app.handle, async (base) => {
      const res = await fetch(`${base}/app-settings`);
      assert.equal(res.status, 200);
      const body = (await res.json()) as Listing;
      const interval = body.settings.find((s) => s.key === "dns_interval_hours")!;
      assert.deepEqual(
        [interval.value, interval.source, interval.default, interval.envVar],
        [12, "env", 24, "DOMAINHUNTER_DNS_INTERVAL_HOURS"],
      );
      assert.ok(interval.description.length > 0);
      assert.equal(body.settings.find((s) => s.key === "dns_monitor")?.source, "default");
      assert.equal(body.settings.length, 14);
    });
  });

  it("segredos aparecem só como configurado/não, nunca o valor", async () => {
    const { app } = setup({ DOMAINHUNTER_SMTP_PASS: SECRET, DISCORD_WEBHOOK_URL: "https://discord.example/hook/xyz" });
    await withServer(app.handle, async (base) => {
      const text = await (await fetch(`${base}/app-settings`)).text();
      assert.equal(text.includes(SECRET), false);
      assert.equal(text.includes("hook/xyz"), false);
      const body = JSON.parse(text) as Listing;
      assert.equal(body.secrets.find((s) => s.envVar === "DOMAINHUNTER_SMTP_PASS")?.configured, true);
      assert.equal(body.secrets.find((s) => s.envVar === "TELEGRAM_BOT_TOKEN")?.configured, false);
      for (const s of body.secrets) assert.deepEqual(Object.keys(s).sort(), ["configured", "envVar", "label"]);
    });
  });
});

describe("PUT /app-settings", () => {
  it("salva, passa a valer (origem db) e null volta ao ambiente", async () => {
    const { app, db } = setup({ DOMAINHUNTER_SMTP_PORT: "2525" });
    await withServer(app.handle, async (base) => {
      const saved = await put(base, { smtp_port: 465, smtp_host: "smtp.exemplo.com" });
      assert.equal(saved.status, 200);
      const body = (await saved.json()) as Listing & { changed: string[] };
      assert.deepEqual(body.changed.sort(), ["smtp_host", "smtp_port"]);
      const port = body.settings.find((s) => s.key === "smtp_port")!;
      assert.deepEqual([port.value, port.source], [465, "db"]);
      const back = await put(base, { smtp_port: null });
      const after = ((await back.json()) as Listing).settings.find((s) => s.key === "smtp_port")!;
      assert.deepEqual([after.value, after.source], [2525, "env"]);
    });
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM app_settings").get() as { n: number }).n, 1);
  });

  it("é atômico: erro em uma chave devolve 400 com mensagem por chave e nada é gravado", async () => {
    const { app, db } = setup({});
    await withServer(app.handle, async (base) => {
      const res = await put(base, { smtp_host: "smtp.exemplo.com", smtp_port: 70000, public_url: "ftp://x" });
      assert.equal(res.status, 400);
      const body = (await res.json()) as { error: string; errors: Record<string, string> };
      assert.equal(body.error, "invalid_settings");
      assert.deepEqual(Object.keys(body.errors).sort(), ["public_url", "smtp_port"]);
    });
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM app_settings").get() as { n: number }).n, 0);
  });

  it("rejeita chaves de segredo com 400 e não grava nada", async () => {
    const { app, db } = setup({});
    await withServer(app.handle, async (base) => {
      for (const key of ["smtp_pass", "DOMAINHUNTER_SMTP_PASS", "NTFY_TOKEN", "TELEGRAM_BOT_TOKEN", "DOMAINHUNTER_API_TOKEN"]) {
        const res = await put(base, { [key]: SECRET });
        assert.equal(res.status, 400, key);
        const text = await res.text();
        assert.equal(text.includes(SECRET), false);
        assert.match(text, /Segredos só podem/);
      }
      const unknown = await put(base, { nao_existe: "x" });
      assert.equal(unknown.status, 400);
    });
    assert.equal((db.prepare("SELECT COUNT(*) AS n FROM app_settings").get() as { n: number }).n, 0);
  });

  it("corpo inválido: 400", async () => {
    const { app } = setup({});
    await withServer(app.handle, async (base) => {
      assert.equal((await put(base, "texto")).status, 400);
      assert.equal((await put(base, [1])).status, 400);
      const res = await fetch(`${base}/app-settings`, { method: "PUT", body: "{" });
      assert.equal(res.status, 400);
    });
  });

  it("registra no log só os nomes das chaves, nunca os valores", async () => {
    const { app } = setup({});
    const lines: string[] = [];
    const original = console.info;
    console.info = (...args: unknown[]) => void lines.push(args.join(" "));
    try {
      await withServer(app.handle, async (base) => {
        await put(base, { smtp_user: "usuario-sigiloso", smtp_host: "smtp.exemplo.com" });
      });
    } finally {
      console.info = original;
    }
    const joined = lines.join("\n");
    assert.match(joined, /smtp_user/);
    assert.equal(joined.includes("usuario-sigiloso"), false);
    assert.equal(joined.includes("smtp.exemplo.com"), false);
  });
});

describe("POST /app-settings/test-email", () => {
  it("409 quando SMTP ou destinatário estão incompletos", async () => {
    const { app } = setup({});
    await withServer(app.handle, async (base) => {
      assert.equal((await fetch(`${base}/app-settings/test-email`, { method: "POST" })).status, 409);
      await put(base, { smtp_host: "smtp.exemplo.com" });
      assert.equal((await fetch(`${base}/app-settings/test-email`, { method: "POST" })).status, 409);
    });
  });

  it("202 e envia ao destinatário salvo, usando a senha do ambiente", async () => {
    const sent: { config: SmtpEmailConfig; message: EmailMessage }[] = [];
    const { app } = setup({ DOMAINHUNTER_SMTP_PASS: SECRET, DOMAINHUNTER_SMTP_USER: "u" }, (config) => ({
      async send(message) {
        sent.push({ config, message });
      },
    }));
    await withServer(app.handle, async (base) => {
      await put(base, { smtp_host: "smtp.exemplo.com", notification_email_to: "eu@exemplo.com.br" });
      const res = await fetch(`${base}/app-settings/test-email`, { method: "POST" });
      assert.equal(res.status, 202);
      assert.equal(((await res.json()) as { status: string }).status, "sent");
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]!.message.to, "eu@exemplo.com.br");
    assert.equal(sent[0]!.config.host, "smtp.exemplo.com");
    assert.equal(sent[0]!.config.pass, SECRET);
  });

  it("falha de envio: 502 com mensagem sem segredos", async () => {
    const { app } = setup({ DOMAINHUNTER_SMTP_PASS: SECRET, DOMAINHUNTER_SMTP_USER: "usuario-x" }, () => ({
      async send() {
        throw new Error(`535 login recusado para usuario-x com ${SECRET}`);
      },
    }));
    await withServer(app.handle, async (base) => {
      await put(base, { smtp_host: "smtp.exemplo.com", notification_email_to: "eu@exemplo.com.br" });
      const res = await fetch(`${base}/app-settings/test-email`, { method: "POST" });
      assert.equal(res.status, 502);
      const text = await res.text();
      assert.equal(text.includes(SECRET), false);
      assert.equal(text.includes("usuario-x"), false);
      assert.match(text, /email_send_failed/);
    });
  });

  it("tempo esgotado no envio vira falha", async () => {
    const db = createInMemoryDatabase();
    migrate(db);
    const api = createAppSettingsApi({
      db,
      env: { DOMAINHUNTER_SMTP_HOST: "smtp.exemplo.com", DOMAINHUNTER_NOTIFICATION_EMAIL_TO: "a@b.co" },
      emailProvider: () => ({ send: () => new Promise<void>(() => {}) }),
      sendTimeoutMs: 20,
    });
    const outcome = await api.sendTestEmail();
    assert.equal(outcome.status, "failed");
  });

  it("scrubError remove segredos e limita o tamanho", () => {
    assert.equal(scrubError("falhou com abc123 e abc123", ["abc123", undefined, ""]), "falhou com *** e ***");
    assert.equal(scrubError("x".repeat(500), []).length, 200);
  });
});

describe("escopos de token em /app-settings", () => {
  it("leitura pode listar mas não alterar nem enviar teste; escrita pode", async () => {
    const { app, db } = setup({});
    const tokens = new SqliteApiTokenRepository(db);
    const read = generateApiToken();
    tokens.create({ name: "r", scope: "read", token: read, now: NOW, expiresAt: null });
    const write = generateApiToken();
    tokens.create({ name: "w", scope: "write", token: write, now: NOW, expiresAt: null });
    const guarded = createAuthenticatedApp(app, {
      config: { mode: "enabled", adminToken: "a".repeat(40) },
      tokens,
      clock: () => NOW,
      log: () => {},
    });
    await withServer((req, res) => guarded.handle(req, res), async (base) => {
      const h = (t: string) => ({ authorization: `Bearer ${t}`, "content-type": "application/json" });
      assert.equal((await fetch(`${base}/app-settings`)).status, 401);
      assert.equal((await fetch(`${base}/app-settings`, { headers: h(read) })).status, 200);
      const body = JSON.stringify({ settings: { smtp_port: 25 } });
      assert.equal((await fetch(`${base}/app-settings`, { method: "PUT", headers: h(read), body })).status, 403);
      assert.equal((await fetch(`${base}/app-settings/test-email`, { method: "POST", headers: h(read) })).status, 403);
      assert.equal((await fetch(`${base}/app-settings`, { method: "PUT", headers: h(write), body })).status, 200);
    });
  });
});

describe("configuração relida a cada requisição (createDefaultApp)", () => {
  it("DNS ligado pela tela aparece em GET /domains/:id/dns sem reiniciar", async () => {
    const dir = mkdtempSync(join(tmpdir(), "dh-srv-cfg-"));
    const path = join(dir, "t.sqlite");
    const keys = ["DOMAINHUNTER_DNS_MONITOR", "DOMAINHUNTER_PUBLIC_URL"];
    const saved = keys.map((k) => process.env[k]);
    for (const k of keys) delete process.env[k];
    const server = createLexServer({
      port: 0,
      app: createDefaultApp({ databasePath: path, auth: { mode: "enabled", adminToken: "t".repeat(48) } }),
    });
    await once(server, "listening");
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const headers = { authorization: `Bearer ${"t".repeat(48)}`, "content-type": "application/json" };
    const db = createDatabase(path);
    try {
      const watch = new SqliteDomainWatchRepository(db).create({
        domain: "cfg.com.br",
        userId: null,
        status: "REGISTERED",
        priority: "LOW",
        nextCheckAt: NOW,
      });
      const dns = async () => ((await (await fetch(`${base}/domains/${watch.id}/dns`, { headers })).json()) as { enabled: boolean }).enabled;
      assert.equal(await dns(), false);
      const res = await fetch(`${base}/app-settings`, {
        method: "PUT",
        headers,
        body: JSON.stringify({ settings: { dns_monitor: true, public_url: "https://painel.exemplo.com.br" } }),
      });
      assert.equal(res.status, 200);
      assert.equal(await dns(), true);
      await fetch(`${base}/app-settings`, { method: "PUT", headers, body: JSON.stringify({ settings: { dns_monitor: null } }) });
      assert.equal(await dns(), false);
    } finally {
      db.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i])));
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

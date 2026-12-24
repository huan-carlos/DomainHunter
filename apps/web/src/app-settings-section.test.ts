import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { ApiError, type AppSettingDto, type AppSettingsDto, type DomainApiClient } from "./api.ts";
import { renderAppSections } from "./app-settings-section.ts";
import { renderSettingsPage } from "./settings-page.ts";
import { createWebApp } from "./index.ts";

const setting = (over: Partial<AppSettingDto> & Pick<AppSettingDto, "key">): AppSettingDto => ({
  envVar: "DOMAINHUNTER_X",
  section: "email",
  type: "text",
  label: over.key,
  description: "desc",
  value: "",
  source: "default",
  default: "",
  ...over,
});

const SECRET = "senha-super-secreta-123";

const data: AppSettingsDto = {
  settings: [
    setting({ key: "weekly_digest_day", section: "digest", type: "int", value: 2, source: "db", envVar: "DOMAINHUNTER_WEEKLY_DIGEST_DAY" }),
    setting({ key: "smtp_host", value: "smtp.exemplo.com", source: "env", envVar: "DOMAINHUNTER_SMTP_HOST" }),
    setting({ key: "smtp_secure", type: "bool", value: false, default: false }),
    setting({ key: "dns_monitor", section: "monitoring", type: "bool", value: true, source: "db" }),
    setting({ key: "public_url", section: "general", value: "https://x.test/\"><script>", source: "db" }),
  ],
  secrets: [
    { envVar: "DOMAINHUNTER_SMTP_PASS", label: "Senha do SMTP", configured: true },
    { envVar: "TELEGRAM_BOT_TOKEN", label: "Telegram", configured: false },
  ],
};

describe("renderAppSections", () => {
  const html = renderAppSections({ appSettings: data, actionBase: "/base", digestForm: "<form data-testid=\"digest-form\"></form>" });

  it("mostra as quatro seções, a origem de cada campo e o botão de restaurar", () => {
    for (const title of ["Resumo semanal", "E-mail", "Monitoramento \\(DNS e SSL\\)", "Geral"]) {
      assert.match(html, new RegExp(`<h2>${title}</h2>`));
    }
    assert.match(html, /data-testid="source-weekly_digest_day">definido aqui</);
    assert.match(html, /data-testid="source-smtp_host">vindo do ambiente</);
    assert.match(html, /data-testid="source-smtp_secure">padrão</);
    assert.match(html, /Restaurar padrão do ambiente/);
    assert.match(html, /name="reset" value="smtp_host"[^>]*disabled/);
    assert.doesNotMatch(html, /name="reset" value="weekly_digest_day"[^>]*disabled/);
    assert.match(html, /action="\/base\/settings\/app"/);
    assert.match(html, /action="\/base\/settings\/app\/test-email"/);
    assert.match(html, /Enviar e-mail de teste/);
    assert.match(html, /data-testid="digest-form"/);
  });

  it("dia do resumo é um seletor com 'Desligado' e dias da semana; booleano é seletor", () => {
    assert.match(html, /<option value="2" selected>Terça-feira<\/option>/);
    assert.match(html, /<option value="">Desligado<\/option>/);
    assert.match(html, /<option value="false" selected>Desligado<\/option>/);
    assert.match(html, /<option value="true" selected>Ligado<\/option>/);
  });

  it("lista segredos só como configurado/não configurado", () => {
    assert.match(html, /Segredos configurados no ambiente/);
    assert.match(html, /DOMAINHUNTER_SMTP_PASS<\/code> \(Senha do SMTP\): <strong>configurado</);
    assert.match(html, /TELEGRAM_BOT_TOKEN<\/code> \(Telegram\): <strong>não configurado</);
  });

  it("escapa valores e mensagens de erro", () => {
    assert.ok(!html.includes('"><script>'));
    assert.match(html, /&quot;&gt;&lt;script&gt;/);
    const withError = renderAppSections({
      appSettings: data,
      actionBase: "",
      appErrors: { smtp_host: "<b>ruim</b>" },
      appValues: { smtp_host: "<i>x</i>" },
      digestForm: "",
    });
    assert.match(withError, /&lt;b&gt;ruim&lt;\/b&gt;/);
    assert.match(withError, /value="&lt;i&gt;x&lt;\/i&gt;"/);
    assert.match(withError, /name="orig_smtp_host" value="smtp.exemplo.com"/);
  });

  it("falha ao carregar mostra aviso e mantém o formulário do resumo", () => {
    const failed = renderAppSections({ appSettings: null, actionBase: "", digestForm: "<form id=\"d\"></form>" });
    assert.match(failed, /app-settings-error/);
    assert.match(failed, /id="d"/);
  });

  it("renderSettingsPage inclui as seções e as mensagens de aviso novas", () => {
    const page = renderSettingsPage({
      settings: { notificationEmail: null, expirationNoticeDays: 90, expirationNoticeDaysList: [90] },
      actionBase: "",
      appSettings: data,
      notice: "test-email-sent",
    });
    assert.match(page, /E-mail de teste enviado/);
    assert.match(page, /app-section-email/);
    assert.match(page, /settings-form/);
  });
});

function makeApi(over: Partial<DomainApiClient>): DomainApiClient {
  return new Proxy({ ...over } as Record<string, unknown>, {
    get: (target, prop: string) => target[prop] ?? (async () => ({ notificationEmail: null, expirationNoticeDays: 90, expirationNoticeDaysList: [90] })),
  }) as unknown as DomainApiClient;
}

async function withApp<T>(api: DomainApiClient, fn: (base: string) => Promise<T>): Promise<T> {
  const server = createServer(createWebApp({ api, actionBase: "" }).handle);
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

const post = (base: string, path: string, form: Record<string, string>, headers: Record<string, string> = {}) =>
  fetch(`${base}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(form).toString(),
  });

describe("rotas /settings/app", () => {
  it("GET /settings mostra as seções com os dados da API", async () => {
    await withApp(makeApi({ getAppSettings: async () => data }), async (base) => {
      const res = await fetch(`${base}/settings`);
      assert.equal(res.status, 200);
      const body = await res.text();
      assert.match(body, /Monitoramento \(DNS e SSL\)/);
      assert.match(body, /Segredos configurados no ambiente/);
      assert.equal(body.includes(SECRET), false);
    });
  });

  it("GET /settings sobrevive à falha de /app-settings", async () => {
    await withApp(
      makeApi({ getAppSettings: async () => { throw new ApiError(502, "x"); } }),
      async (base) => {
        const res = await fetch(`${base}/settings`);
        assert.equal(res.status, 200);
        assert.match(await res.text(), /app-settings-error/);
      },
    );
  });

  it("salvar envia só os campos alterados da seção e redireciona", async () => {
    const calls: Record<string, string | null>[] = [];
    await withApp(
      makeApi({ getAppSettings: async () => data, saveAppSettings: async (p) => (calls.push(p), data) }),
      async (base) => {
        const res = await post(base, "/settings/app", {
          section: "email",
          smtp_host: "novo.exemplo.com",
          orig_smtp_host: "smtp.exemplo.com",
          smtp_secure: "false",
          orig_smtp_secure: "false",
          dns_monitor: "false",
          orig_dns_monitor: "true",
        });
        assert.equal(res.status, 303);
        assert.match(res.headers.get("location") ?? "", /notice=app-saved/);
      },
    );
    assert.deepEqual(calls, [{ smtp_host: "novo.exemplo.com" }]);
  });

  it("sem alterações não chama a API", async () => {
    let called = 0;
    await withApp(
      makeApi({ getAppSettings: async () => data, saveAppSettings: async () => (called++, data) }),
      async (base) => {
        const res = await post(base, "/settings/app", { section: "email", smtp_host: "smtp.exemplo.com", orig_smtp_host: "smtp.exemplo.com" });
        assert.match(res.headers.get("location") ?? "", /notice=app-unchanged/);
      },
    );
    assert.equal(called, 0);
  });

  it("restaurar padrão envia null só para a chave", async () => {
    const calls: Record<string, string | null>[] = [];
    await withApp(
      makeApi({ getAppSettings: async () => data, saveAppSettings: async (p) => (calls.push(p), data) }),
      async (base) => {
        const res = await post(base, "/settings/app", { section: "digest", reset: "weekly_digest_day", weekly_digest_day: "5", orig_weekly_digest_day: "2" });
        assert.match(res.headers.get("location") ?? "", /notice=app-reset/);
        const bad = await post(base, "/settings/app", { reset: "smtp_pass" });
        assert.equal(bad.status, 400);
      },
    );
    assert.deepEqual(calls, [{ weekly_digest_day: null }]);
  });

  it("erro de validação da API volta 400 com mensagem no campo e valor enviado", async () => {
    await withApp(
      makeApi({
        getAppSettings: async () => data,
        saveAppSettings: async () => {
          throw new ApiError(400, "Porta SMTP inválida.", "invalid_settings", { smtp_host: "Servidor SMTP: host inválido." });
        },
      }),
      async (base) => {
        const res = await post(base, "/settings/app", { section: "email", smtp_host: "ruim!", orig_smtp_host: "smtp.exemplo.com" });
        assert.equal(res.status, 400);
        const body = await res.text();
        assert.match(body, /data-testid="error-smtp_host">Servidor SMTP: host inválido\./);
        assert.match(body, /name="smtp_host" value="ruim!"/);
      },
    );
  });

  it("e-mail de teste: sucesso redireciona; 409 e falha mostram a mensagem", async () => {
    await withApp(makeApi({ getAppSettings: async () => data, sendTestEmail: async () => {} }), async (base) => {
      const res = await post(base, "/settings/app/test-email", {});
      assert.equal(res.status, 303);
      assert.match(res.headers.get("location") ?? "", /notice=test-email-sent/);
    });
    await withApp(
      makeApi({ getAppSettings: async () => data, sendTestEmail: async () => { throw new ApiError(409, "Informe o servidor SMTP e o destinatário.", "email_not_configured"); } }),
      async (base) => {
        const res = await post(base, "/settings/app/test-email", {});
        assert.equal(res.status, 409);
        assert.match(await res.text(), /Informe o servidor SMTP/);
      },
    );
    await withApp(
      makeApi({ getAppSettings: async () => data, sendTestEmail: async () => { throw new ApiError(502, "535 login recusado", "email_send_failed"); } }),
      async (base) => {
        const res = await post(base, "/settings/app/test-email", {});
        assert.equal(res.status, 502);
        assert.match(await res.text(), /535 login recusado/);
      },
    );
  });

  it("recusa POST de outra origem (como /settings/tokens)", async () => {
    let called = 0;
    await withApp(
      makeApi({ getAppSettings: async () => data, saveAppSettings: async () => (called++, data), sendTestEmail: async () => void called++ }),
      async (base) => {
        const evil = { origin: "https://evil.example" };
        assert.equal((await post(base, "/settings/app", { section: "email", smtp_host: "x", orig_smtp_host: "y" }, evil)).status, 403);
        assert.equal((await post(base, "/settings/app", { reset: "smtp_host" }, evil)).status, 403);
        assert.equal((await post(base, "/settings/app/test-email", {}, evil)).status, 403);
        assert.equal((await post(base, "/settings/digest", {}, evil)).status, 403);
      },
    );
    assert.equal(called, 0);
  });
});

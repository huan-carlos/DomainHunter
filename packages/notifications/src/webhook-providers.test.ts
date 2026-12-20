import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  AppriseProvider,
  DiscordProvider,
  NtfyProvider,
  TelegramProvider,
  WebhookDeliveryError,
  maskSecrets,
  parseRetryAfter,
  webhookProvidersFromEnv,
  type WebhookMessage,
} from "./webhook-providers.ts";

interface Captured {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
}

let server: Server;
let base: string;
let captured: Captured[];
let respond: (res: ServerResponse) => void;

beforeEach(async () => {
  captured = [];
  respond = (res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  };
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      captured.push({
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      });
      respond(res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise<void>((r) => server.close(() => r()));
});

const message = (priority: string | null = "CRITICAL"): WebhookMessage => ({
  title: "[DomainHunter] exemplo.com.br — domínio disponível",
  body: "Domínio: exemplo.com.br\nPrioridade: CRITICAL",
  priority,
});

describe("NtfyProvider", () => {
  it("publishes JSON to the base URL with mapped priority", async () => {
    const p = new NtfyProvider({ url: `${base}/`, topic: "alertas" });
    await p.send(message("CRITICAL"));
    assert.equal(captured.length, 1);
    assert.equal(captured[0]!.method, "POST");
    assert.equal(captured[0]!.url, "/");
    const body = JSON.parse(captured[0]!.body);
    assert.equal(body.topic, "alertas");
    assert.equal(body.priority, 5);
    assert.match(body.title, /exemplo\.com\.br/);
    assert.equal(captured[0]!.headers.authorization, undefined);
  });

  it("maps priorities HIGH=4, MEDIUM=3, LOW=2", async () => {
    const p = new NtfyProvider({ url: base, topic: "t" });
    for (const pr of ["HIGH", "MEDIUM", "LOW"]) await p.send(message(pr));
    assert.deepEqual(
      captured.map((c) => JSON.parse(c.body).priority),
      [4, 3, 2],
    );
  });

  it("uses Bearer token auth", async () => {
    await new NtfyProvider({ url: base, topic: "t", token: "tk_secret" }).send(message());
    assert.equal(captured[0]!.headers.authorization, "Bearer tk_secret");
  });

  it("uses Basic auth with user/password", async () => {
    await new NtfyProvider({ url: base, topic: "t", user: "u", password: "p" }).send(message());
    assert.equal(
      captured[0]!.headers.authorization,
      `Basic ${Buffer.from("u:p").toString("base64")}`,
    );
  });
});

describe("DiscordProvider", () => {
  it("sends an embed with title, description and priority color", async () => {
    await new DiscordProvider({ webhookUrl: `${base}/api/webhooks/1/abc` }).send(message("HIGH"));
    assert.equal(captured[0]!.url, "/api/webhooks/1/abc");
    const body = JSON.parse(captured[0]!.body);
    assert.equal(body.embeds.length, 1);
    assert.match(body.embeds[0].title, /exemplo\.com\.br/);
    assert.match(body.embeds[0].description, /CRITICAL/);
    assert.equal(typeof body.embeds[0].color, "number");
  });

  it("uses different colors per priority", async () => {
    const p = new DiscordProvider({ webhookUrl: base });
    for (const pr of ["CRITICAL", "HIGH", "MEDIUM", "LOW"]) await p.send(message(pr));
    const colors = captured.map((c) => JSON.parse(c.body).embeds[0].color);
    assert.equal(new Set(colors).size, 4);
  });
});

describe("TelegramProvider", () => {
  it("calls sendMessage with chat_id and text", async () => {
    await new TelegramProvider({ botToken: "123:SECRET", chatId: "-100", apiUrl: base }).send(
      message(),
    );
    assert.equal(captured[0]!.url, "/bot123:SECRET/sendMessage");
    const body = JSON.parse(captured[0]!.body);
    assert.equal(body.chat_id, "-100");
    assert.match(body.text, /exemplo\.com\.br/);
    assert.match(body.text, /Prioridade/);
  });
});

describe("AppriseProvider", () => {
  it("posts to /notify with urls and tag", async () => {
    await new AppriseProvider({ apiUrl: `${base}/`, urls: "json://a,json://b", tag: "dh" }).send(
      message(),
    );
    assert.equal(captured[0]!.url, "/notify");
    const body = JSON.parse(captured[0]!.body);
    assert.equal(body.urls, "json://a,json://b");
    assert.equal(body.tag, "dh");
    assert.match(body.title, /exemplo/);
    assert.match(body.body, /Prioridade/);
  });

  it("posts to /notify/<key> when a key is configured", async () => {
    await new AppriseProvider({ apiUrl: base, key: "meu key" }).send(message());
    assert.equal(captured[0]!.url, "/notify/meu%20key");
    const body = JSON.parse(captured[0]!.body);
    assert.equal(body.urls, undefined);
    assert.equal(body.tag, undefined);
  });
});

describe("error classification and masking", () => {
  it("treats 4xx (except 429) as permanent", async () => {
    respond = (res) => {
      res.writeHead(404);
      res.end("nope");
    };
    await assert.rejects(
      new DiscordProvider({ webhookUrl: `${base}/hook/TOKEN123` }).send(message()),
      (e: unknown) => e instanceof WebhookDeliveryError && e.permanent === true && /404/.test(e.message),
    );
  });

  it("treats 429 and 5xx as retryable", async () => {
    for (const status of [429, 500, 503]) {
      respond = (res) => {
        res.writeHead(status);
        res.end();
      };
      await assert.rejects(
        new NtfyProvider({ url: base, topic: "t" }).send(message()),
        (e: unknown) => e instanceof WebhookDeliveryError && e.permanent === false,
      );
    }
  });

  it("exposes Retry-After (seconds) from a 429 as retryAfterMs", async () => {
    respond = (res) => {
      res.writeHead(429, { "retry-after": "120" });
      res.end();
    };
    await assert.rejects(
      new NtfyProvider({ url: base, topic: "t" }).send(message()),
      (e: unknown) => e instanceof WebhookDeliveryError && e.permanent === false && e.retryAfterMs === 120_000,
    );
  });

  it("times out as a retryable failure", async () => {
    respond = () => {
      /* never answer */
    };
    await assert.rejects(
      new NtfyProvider({ url: base, topic: "t", timeoutMs: 50 }).send(message()),
      (e: unknown) => e instanceof WebhookDeliveryError && e.permanent === false && /timeout/i.test(e.message),
    );
  });

  it("network errors are retryable and never leak the URL or token", async () => {
    const dead = new TelegramProvider({
      botToken: "123:SECRET",
      chatId: "1",
      apiUrl: "http://127.0.0.1:1",
    });
    await assert.rejects(dead.send(message()), (e: unknown) => {
      assert.ok(e instanceof WebhookDeliveryError);
      assert.equal(e.permanent, false);
      assert.doesNotMatch(e.message, /SECRET/);
      assert.doesNotMatch(e.message, /127\.0\.0\.1/);
      return true;
    });
  });

  it("HTTP error messages do not leak the webhook URL or token", async () => {
    respond = (res) => {
      res.writeHead(401);
      res.end("bad token tk_secret at /hook/TOKEN123");
    };
    await assert.rejects(
      new NtfyProvider({ url: `${base}`, topic: "t", token: "tk_secret" }).send(message()),
      (e: unknown) => {
        assert.ok(e instanceof Error);
        assert.doesNotMatch(e.message, /tk_secret/);
        assert.doesNotMatch(e.message, /127\.0\.0\.1/);
        return true;
      },
    );
  });

  it("maskSecrets replaces every secret occurrence", () => {
    assert.equal(maskSecrets("a SECRET b SECRET", ["SECRET"]), "a *** b ***");
    assert.equal(maskSecrets("nothing", ["", "x1"]), "nothing");
  });
});

describe("webhookProvidersFromEnv", () => {
  it("returns no providers without variables", () => {
    assert.deepEqual(webhookProvidersFromEnv({}), []);
  });

  it("ignores channels with missing required variables", () => {
    assert.deepEqual(
      webhookProvidersFromEnv({
        NTFY_URL: "https://ntfy.sh",
        TELEGRAM_BOT_TOKEN: "x",
        APPRISE_API_URL: "http://a",
        DISCORD_WEBHOOK_URL: "",
      }),
      [],
    );
  });

  it("activates each channel with its required variables", () => {
    const providers = webhookProvidersFromEnv({
      NTFY_URL: "https://ntfy.sh",
      NTFY_TOPIC: "t",
      DISCORD_WEBHOOK_URL: "https://discord.com/api/webhooks/1/x",
      TELEGRAM_BOT_TOKEN: "1:x",
      TELEGRAM_CHAT_ID: "9",
      APPRISE_API_URL: "http://apprise:8000",
      APPRISE_URLS: "json://x",
    });
    assert.deepEqual(
      providers.map((p) => p.channel),
      ["ntfy", "discord", "telegram", "apprise"],
    );
  });

  it("apprise accepts APPRISE_KEY instead of APPRISE_URLS", () => {
    const providers = webhookProvidersFromEnv({ APPRISE_API_URL: "http://a", APPRISE_KEY: "k" });
    assert.deepEqual(providers.map((p) => p.channel), ["apprise"]);
  });
});

describe("parseRetryAfter", () => {
  const NOW = Date.parse("2026-08-11T12:00:00.000Z");

  it("reads delay-seconds", () => {
    assert.equal(parseRetryAfter("30", NOW), 30_000);
    assert.equal(parseRetryAfter(" 0 ", NOW), 0);
  });

  it("reads an HTTP date relative to now", () => {
    assert.equal(parseRetryAfter("Tue, 11 Aug 2026 12:05:00 GMT", NOW), 300_000);
    assert.equal(parseRetryAfter("Tue, 11 Aug 2026 11:00:00 GMT", NOW), 0);
  });

  it("caps at one hour", () => {
    assert.equal(parseRetryAfter("86400", NOW), 3_600_000);
    assert.equal(parseRetryAfter("Wed, 12 Aug 2026 12:00:00 GMT", NOW), 3_600_000);
  });

  it("ignores missing or invalid values", () => {
    assert.equal(parseRetryAfter(null, NOW), undefined);
    assert.equal(parseRetryAfter("soon", NOW), undefined);
    assert.equal(parseRetryAfter("-5", NOW), undefined);
  });
});

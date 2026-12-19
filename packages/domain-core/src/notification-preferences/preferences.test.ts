import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  activeChannelsFromEnv,
  PREFERENCE_CHANNELS,
  PREFERENCE_EVENT_TYPES,
  resolvePreference,
  type PreferenceRule,
} from "./preferences.ts";

const WATCH = "w1";
const g = (eventType: string, channel: string, enabled: boolean): PreferenceRule =>
  ({ domainWatchId: null, eventType, channel, enabled }) as PreferenceRule;
const d = (eventType: string, channel: string, enabled: boolean, watch = WATCH): PreferenceRule =>
  ({ domainWatchId: watch, eventType, channel, enabled }) as PreferenceRule;

describe("resolvePreference", () => {
  it("defaults to enabled without rules", () => {
    const r = resolvePreference([], { domainWatchId: WATCH, eventType: "DOMAIN_RENEWED", channel: "email", priority: "MEDIUM" });
    assert.deepEqual(r, { enabled: true, source: "default" });
  });

  it("uses the global rule when there is no domain rule", () => {
    const r = resolvePreference([g("DOMAIN_RENEWED", "email", false)], {
      domainWatchId: WATCH, eventType: "DOMAIN_RENEWED", channel: "email", priority: "MEDIUM",
    });
    assert.deepEqual(r, { enabled: false, source: "global" });
  });

  it("the domain rule wins over the global rule", () => {
    const rules = [g("DOMAIN_RENEWED", "email", false), d("DOMAIN_RENEWED", "email", true)];
    const r = resolvePreference(rules, { domainWatchId: WATCH, eventType: "DOMAIN_RENEWED", channel: "email", priority: "MEDIUM" });
    assert.deepEqual(r, { enabled: true, source: "domain" });
  });

  it("ignores rules of other domains, events and channels", () => {
    const rules = [
      d("DOMAIN_RENEWED", "email", false, "other"),
      g("DOMAIN_AVAILABLE", "email", false),
      g("DOMAIN_RENEWED", "discord", false),
    ];
    const r = resolvePreference(rules, { domainWatchId: WATCH, eventType: "DOMAIN_RENEWED", channel: "email", priority: "MEDIUM" });
    assert.equal(r.enabled, true);
    assert.equal(r.source, "default");
  });

  it("never disables the panel for CRITICAL or HIGH events", () => {
    for (const priority of ["CRITICAL", "HIGH"]) {
      const rules = [g("DOMAIN_AVAILABLE", "dashboard", false), d("DOMAIN_AVAILABLE", "dashboard", false)];
      const r = resolvePreference(rules, { domainWatchId: WATCH, eventType: "DOMAIN_AVAILABLE", channel: "dashboard", priority });
      assert.equal(r.enabled, true);
      assert.equal(r.source, "locked");
    }
  });

  it("allows disabling the panel for MEDIUM and LOW events", () => {
    for (const priority of ["MEDIUM", "LOW", null]) {
      const r = resolvePreference([g("DOMAIN_RENEWED", "dashboard", false)], {
        domainWatchId: WATCH, eventType: "DOMAIN_RENEWED", channel: "dashboard", priority,
      });
      assert.equal(r.enabled, false);
    }
  });

  it("other channels can be disabled even for CRITICAL events", () => {
    const r = resolvePreference([g("DOMAIN_AVAILABLE", "email", false)], {
      domainWatchId: WATCH, eventType: "DOMAIN_AVAILABLE", channel: "email", priority: "CRITICAL",
    });
    assert.equal(r.enabled, false);
  });
});

describe("catalogs", () => {
  it("lists known channels and notifiable event types", () => {
    assert.ok(PREFERENCE_CHANNELS.includes("dashboard"));
    assert.ok(PREFERENCE_EVENT_TYPES.includes("DOMAIN_AVAILABLE"));
    assert.ok(!PREFERENCE_EVENT_TYPES.includes("NOTIFICATION_SENT" as never));
  });
});

describe("activeChannelsFromEnv", () => {
  it("is dashboard only without configuration", () => {
    assert.deepEqual(activeChannelsFromEnv({}), ["dashboard"]);
  });
  it("adds email only with SMTP host and recipient", () => {
    assert.deepEqual(activeChannelsFromEnv({ DOMAINHUNTER_SMTP_HOST: "smtp.x" }), ["dashboard"]);
    assert.deepEqual(
      activeChannelsFromEnv({ DOMAINHUNTER_SMTP_HOST: "smtp.x", DOMAINHUNTER_NOTIFICATION_EMAIL_TO: "a@b.c" }),
      ["dashboard", "email"],
    );
  });
  it("adds webhooks only with all required variables", () => {
    assert.deepEqual(
      activeChannelsFromEnv({
        NTFY_URL: "https://n", NTFY_TOPIC: "t", DISCORD_WEBHOOK_URL: "https://d",
        TELEGRAM_BOT_TOKEN: "x", APPRISE_API_URL: "https://a", APPRISE_KEY: "k",
      }),
      ["dashboard", "ntfy", "discord", "apprise"],
    );
    assert.deepEqual(activeChannelsFromEnv({ TELEGRAM_BOT_TOKEN: "x", TELEGRAM_CHAT_ID: "1" }), ["dashboard", "telegram"]);
  });
});

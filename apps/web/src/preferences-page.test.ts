import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PreferenceMatrixDto } from "./api.ts";
import {
  renderBulkAlertBar,
  renderDomainPreferencesCard,
  renderPreferencesPage,
  rulesFromForm,
} from "./preferences-page.ts";

const matrix = (overrides: Partial<PreferenceMatrixDto> = {}): PreferenceMatrixDto => ({
  channels: ["dashboard", "email"],
  preferences: [
    { eventType: "DOMAIN_AVAILABLE", channel: "dashboard", enabled: true, inherited: true },
    { eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false, inherited: false },
    { eventType: "DOMAIN_RENEWED", channel: "dashboard", enabled: true, inherited: true },
    { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false, inherited: true },
  ],
  ...overrides,
});

describe("renderPreferencesPage", () => {
  it("renders an event x channel matrix with Portuguese labels and checked state", () => {
    const html = renderPreferencesPage({ matrix: matrix(), actionBase: "" });
    assert.match(html, /Disponível para registro/);
    assert.match(html, /Renovação detectada/);
    assert.match(html, /<th[^>]*>E-mail<\/th>/);
    assert.match(html, /action="\/notifications\/preferences"/);
    assert.match(html, /value="DOMAIN_AVAILABLE\|dashboard" checked/);
    assert.doesNotMatch(html, /value="DOMAIN_AVAILABLE\|email" checked/);
    assert.match(html, /painel[^<]*crítica/i);
  });

  it("shows loading and error states", () => {
    assert.match(renderPreferencesPage({ matrix: null, actionBase: "" }), /Carregando/);
    assert.match(renderPreferencesPage({ matrix: null, actionBase: "", error: "<b>x</b>" }), /&lt;b&gt;x&lt;\/b&gt;/);
  });

  it("escapes channel names coming from the API", () => {
    const html = renderPreferencesPage({
      matrix: matrix({ channels: ['<img src=x onerror=1>'], preferences: [] }),
      actionBase: "",
    });
    assert.doesNotMatch(html, /<img src=x/);
  });
});

describe("renderDomainPreferencesCard", () => {
  it("marks inherited cells and offers a restore button", () => {
    const html = renderDomainPreferencesCard(matrix(), "w/1", "");
    assert.match(html, /herdado do padrão/);
    assert.match(html, /action="\/domains\/w%2F1\/notification-preferences"/);
    assert.match(html, /action="\/domains\/w%2F1\/notification-preferences\/reset"/);
    assert.match(html, /Restaurar padrão/);
    assert.match(html, /name="inherited" value="DOMAIN_AVAILABLE\|dashboard"/);
    assert.doesNotMatch(html, /name="inherited" value="DOMAIN_AVAILABLE\|email"/);
  });

  it("hides the restore button when nothing is overridden", () => {
    const m = matrix({ preferences: matrix().preferences.map((p) => ({ ...p, inherited: true })) });
    assert.doesNotMatch(renderDomainPreferencesCard(m, "w1", ""), /Restaurar padrão/);
  });
});

describe("rulesFromForm", () => {
  it("global: sends only the unchecked cells as disabled rules", () => {
    const rules = rulesFromForm(matrix(), new URLSearchParams([["pref", "DOMAIN_AVAILABLE|dashboard"], ["pref", "DOMAIN_RENEWED|dashboard"]]), "global");
    assert.deepEqual(rules, [
      { eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false },
      { eventType: "DOMAIN_RENEWED", channel: "email", enabled: false },
    ]);
  });

  it("domain: untouched inherited cells stay inherited; changed or explicit ones become overrides", () => {
    const form = new URLSearchParams([
      ["pref", "DOMAIN_AVAILABLE|dashboard"],
      ["pref", "DOMAIN_RENEWED|dashboard"],
      ["pref", "DOMAIN_RENEWED|email"], // inherited disabled, user enabled it
      ["inherited", "DOMAIN_AVAILABLE|dashboard"],
      ["inherited", "DOMAIN_RENEWED|dashboard"],
      ["inherited", "DOMAIN_RENEWED|email"],
    ]);
    const rules = rulesFromForm(matrix(), form, "domain");
    assert.deepEqual(rules, [
      { eventType: "DOMAIN_AVAILABLE", channel: "email", enabled: false }, // explicit override kept
      { eventType: "DOMAIN_RENEWED", channel: "email", enabled: true },
    ]);
  });
});

describe("renderBulkAlertBar", () => {
  it("renders event, channel and action selectors in Portuguese", () => {
    const html = renderBulkAlertBar(["dashboard", "email"], "");
    assert.match(html, /Definir alerta/);
    assert.match(html, /name="eventType"/);
    assert.match(html, /<option value="email">E-mail<\/option>/);
    assert.match(html, /Disponível para registro/);
    assert.match(html, /name="enabled"/);
  });
});

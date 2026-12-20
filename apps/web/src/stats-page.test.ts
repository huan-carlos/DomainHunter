import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { StatsDto } from "./api.ts";
import { renderStatsPage } from "./stats-page.ts";

function emptyStats(): StatsDto {
  return {
    generatedAt: "2026-08-11T12:00:00.000Z",
    totals: { domains: 0, active: 0, paused: 0, available: 0 },
    byStatus: { AVAILABLE: 0, REGISTERED: 0 },
    byPhase: { A: 0, B: 0, C: 0, D: 0, E: 0 },
    byPriority: { CRITICAL: 0, HIGH: 0, MEDIUM: 0, LOW: 0 },
    byTag: [],
    upcomingExpirations: [],
    upcomingReleases: [],
    expirationTimeline: Array.from({ length: 12 }, (_, i) => ({ month: `2026-${String(i + 1).padStart(2, "0")}`, count: 0 })),
    recentActivity: Array.from({ length: 30 }, (_, i) => ({ date: `2026-07-${String(i + 1).padStart(2, "0")}`, total: 0, critical: 0, high: 0 })),
  };
}

function fullStats(): StatsDto {
  const s = emptyStats();
  s.totals = { domains: 12, active: 10, paused: 2, available: 3 };
  s.byStatus = { AVAILABLE: 3, REGISTERED: 9 };
  s.byPhase = { A: 9, B: 0, C: 0, D: 0, E: 3 };
  s.byPriority = { CRITICAL: 1, HIGH: 4, MEDIUM: 0, LOW: 7 };
  s.byTag = [{ name: "cliente", count: 5 }, { name: "vip", count: 2 }];
  s.upcomingExpirations = [{ id: "w1", domain: "soon.com.br", status: "REGISTERED", expirationAt: "2026-08-14T12:00:00.000Z", daysLeft: 3 }];
  s.upcomingReleases = [{ id: "w2", domain: "rel.com.br", status: "RELEASE_PENDING", releaseStartAt: "2026-08-15T12:00:00.000Z", releaseEndAt: null, daysUntilStart: 4 }];
  s.expirationTimeline[7] = { month: "2026-08", count: 6 };
  s.recentActivity[29] = { date: "2026-07-30", total: 8, critical: 2, high: 1 };
  return s;
}

describe("renderStatsPage", () => {
  it("shows total cards and Portuguese labels", () => {
    const html = renderStatsPage({ stats: fullStats(), actionBase: "" });
    assert.match(html, /Domínios/);
    assert.match(html, /Disponíveis agora/);
    assert.match(html, /Disponível/);
    assert.match(html, /Registrado/);
    assert.match(html, /Crítica/);
    assert.match(html, /Fase E/);
  });

  it("links upcoming domains and tags", () => {
    const html = renderStatsPage({ stats: fullStats(), actionBase: "/app" });
    assert.match(html, /href="\/app\/domains\/w1"[^>]*>soon\.com\.br/);
    assert.match(html, /href="\/app\/domains\/w2"/);
    assert.match(html, /href="\/app\/domains\?tag=cliente"/);
    assert.match(html, /3 dias/);
  });

  it("gives every SVG a role, title and description, and never relies on colour alone", () => {
    const html = renderStatsPage({ stats: fullStats(), actionBase: "" });
    const svgs = html.match(/<svg[\s\S]*?<\/svg>/g) ?? [];
    assert.equal(svgs.length, 2);
    for (const svg of svgs) {
      assert.match(svg, /role="img"/);
      assert.match(svg, /<title id="[^"]+">[^<]+<\/title>/);
      assert.match(svg, /<desc id="[^"]+">[^<]+<\/desc>/);
      assert.match(svg, /aria-labelledby="[^"]+"/);
    }
    assert.match(html, /2026-08|08\/2026|ago/i);
    assert.match(html, /Eventos críticos ou altos/);
    assert.match(html, /stroke-dasharray|chart__line/);
  });

  it("shows clear empty states and no charts when there is no data", () => {
    const html = renderStatsPage({ stats: emptyStats(), actionBase: "" });
    assert.match(html, /Nenhum domínio cadastrado/);
    assert.match(html, /Nenhuma expiração prevista/);
    assert.match(html, /Nenhuma liberação prevista/);
    assert.match(html, /Nenhum evento nos últimos 30 dias/);
    assert.match(html, /Nenhuma tag em uso/);
    assert.equal((html.match(/<svg/g) ?? []).length, 0);
  });

  it("escapes domain names", () => {
    const s = fullStats();
    s.upcomingExpirations[0]!.domain = "<script>x</script>";
    assert.doesNotMatch(renderStatsPage({ stats: s, actionBase: "" }), /<script>x/);
  });
});

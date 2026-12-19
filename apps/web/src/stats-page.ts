/**
 * Statistics dashboard (home page). Server-rendered; charts are inline SVG or
 * CSS bars, so there is no client-side JavaScript. Every chart carries a
 * title/description and prints its values as text, so colour is never the
 * only carrier of information.
 */
import type { StatsDto } from "./api.ts";
import { escapeHtml, formatDate, pageShell } from "./design-system.ts";
import { priorityLabel, statusLabel } from "./labels.ts";

export interface StatsPageProps {
  stats: StatsDto;
  actionBase: string;
}

interface BarItem {
  label: string;
  count: number;
  href?: string;
}

const STATUS_ORDER = [
  "REGISTERED", "EXPIRATION_APPROACHING", "POST_EXPIRATION_MONITORING", "RELEASE_PENDING",
  "RELEASE_PROCESS", "COMPETITIVE_RELEASE", "AVAILABLE", "RENEWED", "UNKNOWN", "CHECK_FAILED",
  "MONITORING_STOPPED",
];
const PRIORITY_ORDER = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];

function monthLabel(month: string): string {
  const [year, m] = month.split("-");
  return `${MONTHS[Number(m) - 1] ?? m}/${(year ?? "").slice(2)}`;
}

function dayLabel(date: string): string {
  const [, m, d] = date.split("-");
  return `${d}/${m}`;
}

function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

function statCard(label: string, value: number, tone = ""): string {
  return `<div class="stat-card${tone}"><div class="stat-card__label">${escapeHtml(label)}</div><div class="stat-card__value">${value}</div></div>`;
}

function card(title: string, content: string, testId: string): string {
  return `<section class="card" data-testid="${testId}"><h2>${escapeHtml(title)}</h2>${content}</section>`;
}

function emptyState(message: string): string {
  return `<p class="empty">${escapeHtml(message)}</p>`;
}

function barList(items: BarItem[], emptyMessage: string): string {
  const visible = items.filter((item) => item.count > 0);
  if (visible.length === 0) return emptyState(emptyMessage);
  const max = Math.max(...visible.map((item) => item.count));
  const rows = visible
    .map((item) => {
      const width = Math.max(2, Math.round((item.count / max) * 100));
      const label =
        item.href != null
          ? `<a href="${escapeHtml(item.href)}">${escapeHtml(item.label)}</a>`
          : escapeHtml(item.label);
      return `<li><span class="bars__label">${label}</span><span class="bars__track" aria-hidden="true"><span class="bars__fill" style="width:${width}%"></span></span><span class="bars__value">${item.count}</span></li>`;
    })
    .join("\n");
  return `<ul class="bars">${rows}</ul>`;
}

const W = 600;
const H = 200;
const PAD_L = 8;
const PAD_R = 8;
const PAD_T = 18;
const PAD_B = 28;

function chartFrame(id: string, title: string, desc: string, inner: string): string {
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-labelledby="${id}-t ${id}-d" xmlns="http://www.w3.org/2000/svg">
<title id="${id}-t">${escapeHtml(title)}</title>
<desc id="${id}-d">${escapeHtml(desc)}</desc>
${inner}
</svg>`;
}

function plotGeometry(count: number, max: number) {
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const slot = plotW / count;
  const barW = Math.max(2, slot * 0.64);
  const x = (i: number) => PAD_L + i * slot + (slot - barW) / 2;
  const y = (v: number) => PAD_T + plotH - (v / max) * plotH;
  return { slot, barW, x, y, baseline: PAD_T + plotH };
}

function monthlyChart(timeline: StatsDto["expirationTimeline"]): string {
  const total = timeline.reduce((n, m) => n + m.count, 0);
  if (total === 0) return emptyState("Nenhuma expiração prevista nos próximos 12 meses.");
  const max = Math.max(...timeline.map((m) => m.count));
  const g = plotGeometry(timeline.length, max);
  const parts = timeline.map((m, i) => {
    const cx = g.x(i) + g.barW / 2;
    const top = g.y(m.count);
    const tip = `${monthLabel(m.month)}: ${plural(m.count, "expiração", "expirações")}`;
    return `<g><title>${escapeHtml(tip)}</title>${
      m.count > 0
        ? `<rect class="chart__col" x="${g.x(i).toFixed(1)}" y="${top.toFixed(1)}" width="${g.barW.toFixed(1)}" height="${(g.baseline - top).toFixed(1)}" />`
        : ""
    }<text class="chart__value" x="${cx.toFixed(1)}" y="${(top - 4).toFixed(1)}" text-anchor="middle">${m.count}</text><text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle">${escapeHtml(monthLabel(m.month))}</text></g>`;
  });
  const inner = `<line class="chart__axis" x1="${PAD_L}" y1="${g.baseline}" x2="${W - PAD_R}" y2="${g.baseline}" />${parts.join("")}`;
  const desc = `${plural(total, "expiração", "expirações")} nos próximos 12 meses. ${timeline
    .filter((m) => m.count > 0)
    .map((m) => `${monthLabel(m.month)}: ${m.count}`)
    .join("; ")}.`;
  return chartFrame("chart-exp", "Expirações por mês nos próximos 12 meses", desc, inner);
}

function activityChart(days: StatsDto["recentActivity"]): string {
  const total = days.reduce((n, d) => n + d.total, 0);
  if (total === 0) return emptyState("Nenhum evento nos últimos 30 dias.");
  const max = Math.max(...days.map((d) => d.total));
  const g = plotGeometry(days.length, max);
  const cols = days
    .map((d, i) => {
      if (d.total === 0) return "";
      const top = g.y(d.total);
      const tip = `${dayLabel(d.date)}: ${plural(d.total, "evento", "eventos")} (${d.critical} críticos, ${d.high} altos)`;
      return `<rect class="chart__col" x="${g.x(i).toFixed(1)}" y="${top.toFixed(1)}" width="${g.barW.toFixed(1)}" height="${(g.baseline - top).toFixed(1)}"><title>${escapeHtml(tip)}</title></rect>`;
    })
    .join("");
  const pts = days.map((d, i) => `${(g.x(i) + g.barW / 2).toFixed(1)},${g.y(d.critical + d.high).toFixed(1)}`);
  const dots = days
    .map((d, i) =>
      d.critical + d.high > 0
        ? `<circle class="chart__dot" cx="${(g.x(i) + g.barW / 2).toFixed(1)}" cy="${g.y(d.critical + d.high).toFixed(1)}" r="3"><title>${escapeHtml(`${dayLabel(d.date)}: ${d.critical + d.high} críticos ou altos`)}</title></circle>`
        : "",
    )
    .join("");
  const ticks = [0, 7, 14, 21, 29]
    .map((i) => {
      const day = days[i];
      return day == null
        ? ""
        : `<text x="${(g.x(i) + g.barW / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle">${escapeHtml(dayLabel(day.date))}</text>`;
    })
    .join("");
  const inner = `<line class="chart__axis" x1="${PAD_L}" y1="${g.baseline}" x2="${W - PAD_R}" y2="${g.baseline}" />${cols}<polyline class="chart__line" points="${pts.join(" ")}" />${dots}<text class="chart__value" x="${PAD_L}" y="12">máx. ${max}/dia</text>${ticks}`;
  const critHigh = days.reduce((n, d) => n + d.critical + d.high, 0);
  const desc = `${plural(total, "evento", "eventos")} nos últimos 30 dias, dos quais ${critHigh} de prioridade crítica ou alta. Pico de ${max} eventos em um dia.`;
  const legend = `<ul class="chart-legend"><li><span class="chart-legend__swatch chart-legend__swatch--col"></span>Eventos por dia (colunas)</li><li><span class="chart-legend__swatch chart-legend__swatch--line"></span>Eventos críticos ou altos (linha tracejada)</li></ul>`;
  return chartFrame("chart-act", "Eventos por dia nos últimos 30 dias", desc, inner) + legend;
}

function expirationList(stats: StatsDto, base: string): string {
  if (stats.upcomingExpirations.length === 0) return emptyState("Nenhuma expiração prevista.");
  const items = stats.upcomingExpirations
    .map(
      (i) =>
        `<li><a href="${escapeHtml(base)}/domains/${encodeURIComponent(i.id)}">${escapeHtml(i.domain)}</a><span class="upcoming__when">${escapeHtml(formatDate(i.expirationAt))} · ${plural(i.daysLeft, "dia", "dias")}</span></li>`,
    )
    .join("\n");
  return `<ul class="upcoming">${items}</ul>`;
}

function releaseList(stats: StatsDto, base: string): string {
  if (stats.upcomingReleases.length === 0) return emptyState("Nenhuma liberação prevista.");
  const items = stats.upcomingReleases
    .map((i) => {
      const when =
        i.daysUntilStart === 0
          ? "janela aberta"
          : `em ${plural(i.daysUntilStart, "dia", "dias")}`;
      return `<li><a href="${escapeHtml(base)}/domains/${encodeURIComponent(i.id)}">${escapeHtml(i.domain)}</a><span class="upcoming__when">${escapeHtml(formatDate(i.releaseStartAt))} · ${escapeHtml(when)}</span></li>`;
    })
    .join("\n");
  return `<ul class="upcoming">${items}</ul>`;
}

export function renderStatsPage(props: StatsPageProps): string {
  const { stats, actionBase } = props;
  const base = actionBase;
  const statusItems = STATUS_ORDER.concat(Object.keys(stats.byStatus).filter((k) => !STATUS_ORDER.includes(k))).map(
    (key) => ({ label: statusLabel(key), count: stats.byStatus[key] ?? 0 }),
  );
  const phaseItems = Object.keys(stats.byPhase)
    .sort()
    .map((key) => ({ label: `Fase ${key}`, count: stats.byPhase[key] ?? 0 }));
  const priorityItems = PRIORITY_ORDER.map((key) => ({
    label: priorityLabel(key),
    count: stats.byPriority[key] ?? 0,
    href: `${base}/domains?priority=${key}`,
  }));
  const tagItems = stats.byTag.map((t) => ({
    label: t.name,
    count: t.count,
    href: `${base}/domains?tag=${encodeURIComponent(t.name)}`,
  }));
  const noDomains = "Nenhum domínio cadastrado.";

  const body = `
  <header class="page-head">
    <p class="eyebrow">Visão geral</p>
    <h1>Dashboard</h1>
    <p class="summary">Atualizado em ${escapeHtml(formatDate(stats.generatedAt))}.</p>
  </header>
  <div class="stat-grid" data-testid="stats-totals">
    ${statCard("Domínios", stats.totals.domains)}
    ${statCard("Ativos", stats.totals.active)}
    ${statCard("Pausados", stats.totals.paused)}
    ${statCard("Disponíveis agora", stats.totals.available, " stat-card--green")}
  </div>
  <div class="stats-cols">
    ${card("Por estado", barList(statusItems, noDomains), "stats-status")}
    ${card("Por fase de monitoramento", barList(phaseItems, noDomains), "stats-phase")}
    ${card("Por prioridade", barList(priorityItems, noDomains), "stats-priority")}
    ${card("Principais tags", barList(tagItems, "Nenhuma tag em uso."), "stats-tags")}
  </div>
  ${card("Expirações por mês (próximos 12 meses)", monthlyChart(stats.expirationTimeline), "stats-timeline")}
  ${card("Atividade dos últimos 30 dias", activityChart(stats.recentActivity), "stats-activity")}
  <div class="stats-cols">
    ${card("Próximas expirações", expirationList(stats, base), "stats-expirations")}
    ${card("Próximas liberações", releaseList(stats, base), "stats-releases")}
  </div>`;

  return pageShell({ title: "DomainHunter — Dashboard", active: "dashboard", actionBase, body });
}

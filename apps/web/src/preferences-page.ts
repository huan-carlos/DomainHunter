/**
 * Alert preferences UI: event x channel matrix for the global default, the
 * equivalent card on each domain page ("herdado do padrão" + restore) and the
 * bulk "Definir alerta" bar of the domain list. Server-rendered; every
 * user/API-provided text is escaped.
 */
import { PREFERENCE_EVENT_TYPES } from "@domainhunter/domain-core";
import type { PreferenceMatrixDto, PreferenceRuleDto } from "./api.ts";
import { escapeHtml, pageShell } from "./design-system.ts";
import { channelLabel, eventTypeLabel } from "./labels.ts";

const PANEL_NOTE =
  "O painel nunca é desativado para eventos de prioridade crítica ou alta, para que alertas críticos não sejam silenciados por engano.";

type Mode = "global" | "domain";

function cellKey(eventType: string, channel: string): string {
  return `${eventType}|${channel}`;
}

function renderMatrix(matrix: PreferenceMatrixDto, mode: Mode): string {
  const byKey = new Map(matrix.preferences.map((p) => [cellKey(p.eventType, p.channel), p]));
  const head = matrix.channels.map((c) => `<th scope="col">${escapeHtml(channelLabel(c))}</th>`).join("");
  const rows = PREFERENCE_EVENT_TYPES.map((eventType) => {
    const cells = matrix.channels
      .map((channel) => {
        const key = cellKey(eventType, channel);
        const cell = byKey.get(key);
        const enabled = cell?.enabled ?? true;
        const inherited = cell?.inherited ?? true;
        const label = `${eventTypeLabel(eventType)} — ${channelLabel(channel)}`;
        const hint =
          mode === "domain" && inherited ? ` <span class="muted pref-inherited">herdado do padrão</span>` : "";
        const hidden =
          mode === "domain" && inherited
            ? `<input type="hidden" name="inherited" value="${escapeHtml(key)}" />`
            : "";
        return `<td>${hidden}<label><input type="checkbox" name="pref" value="${escapeHtml(key)}"${enabled ? " checked" : ""} aria-label="${escapeHtml(label)}" />${hint}</label></td>`;
      })
      .join("");
    return `<tr><th scope="row">${escapeHtml(eventTypeLabel(eventType))}</th>${cells}</tr>`;
  }).join("\n");
  return `<div class="table-wrap">
  <table class="ledger preferences" data-testid="preferences-matrix">
    <thead><tr><th scope="col">Evento</th>${head}</tr></thead>
    <tbody>${rows}</tbody>
  </table>
</div>
<p class="field-hint">${escapeHtml(PANEL_NOTE)}</p>`;
}

export interface PreferencesPageProps {
  /** Global matrix; null = loading or failed. */
  matrix: PreferenceMatrixDto | null;
  actionBase: string;
  notice?: string | null;
  error?: string | null;
}

export function renderPreferencesPage(props: PreferencesPageProps): string {
  const { matrix, actionBase } = props;
  const notices =
    (props.notice != null ? `<div class="notice notice--ok">${escapeHtml(props.notice)}</div>` : "") +
    (props.error != null
      ? `<div class="notice notice--error" data-testid="preferences-error">${escapeHtml(props.error)}</div>`
      : "");
  const content =
    matrix == null
      ? props.error != null
        ? ""
        : `<div class="loading" data-testid="preferences-loading">Carregando preferências…</div>`
      : `<p class="muted">Padrão para todos os domínios. Cada domínio pode sobrescrever estas escolhas na sua página. Só aparecem os canais ativos nesta instância.</p>
  <form method="post" action="${escapeHtml(actionBase)}/notifications/preferences" data-testid="preferences-form">
    ${renderMatrix(matrix, "global")}
    <div><button type="submit" class="button" data-testid="preferences-save">Salvar preferências</button></div>
  </form>`;
  const body = `
  <header class="page-head">
    <a class="back" href="${escapeHtml(actionBase)}/notifications">← Notificações</a>
    <h1>Preferências de alertas</h1>
  </header>
  ${notices}
  ${content}`;
  return pageShell({ title: "DomainHunter — Preferências de alertas", active: "preferences", actionBase, body });
}

/** Per-domain section: effective values, inheritance markers and restore. */
export function renderDomainPreferencesCard(
  matrix: PreferenceMatrixDto,
  domainId: string,
  actionBase: string,
): string {
  const id = encodeURIComponent(domainId);
  const base = `${escapeHtml(actionBase)}/domains/${id}/notification-preferences`;
  const overridden = matrix.preferences.some((p) => !p.inherited);
  const restore = overridden
    ? `<form method="post" action="${base}/reset" class="inline-form">
      <button type="submit" class="button button--ghost" data-testid="preferences-reset">Restaurar padrão</button>
    </form>`
    : `<p class="muted">Este domínio segue o padrão global.</p>`;
  return `<section class="card" data-testid="domain-preferences">
    <h2>Alertas deste domínio</h2>
    <form method="post" action="${base}">
      ${renderMatrix(matrix, "domain")}
      <div><button type="submit" class="button">Salvar alertas do domínio</button></div>
    </form>
    ${restore}
  </section>`;
}

/**
 * Turn a submitted matrix form into the rules to PUT.
 * - global: only the unchecked cells (disabled); checked equals the default.
 * - domain: explicit overrides stay; a cell that was inherited and was not
 *   changed stays inherited (no rule).
 */
export function rulesFromForm(
  current: PreferenceMatrixDto,
  form: URLSearchParams,
  mode: Mode,
): PreferenceRuleDto[] {
  const checked = new Set(form.getAll("pref"));
  const wasInherited = new Set(form.getAll("inherited"));
  const rules: PreferenceRuleDto[] = [];
  for (const cell of current.preferences) {
    const key = cellKey(cell.eventType, cell.channel);
    const enabled = checked.has(key);
    if (mode === "global") {
      if (!enabled) rules.push({ eventType: cell.eventType, channel: cell.channel, enabled: false });
      continue;
    }
    if (wasInherited.has(key) && enabled === cell.enabled) continue;
    rules.push({ eventType: cell.eventType, channel: cell.channel, enabled });
  }
  return rules;
}

/** Bulk "Definir alerta" toolbar, rendered inside the list form. */
export function renderBulkAlertBar(channels: readonly string[], actionBase: string): string {
  const events = PREFERENCE_EVENT_TYPES.map(
    (t) => `<option value="${escapeHtml(t)}">${escapeHtml(eventTypeLabel(t))}</option>`,
  ).join("");
  const chans = channels
    .map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(channelLabel(c))}</option>`)
    .join("");
  return `<div class="filters bulk-alert" data-testid="bulk-alert-bar">
    <span class="filter__label">Definir alerta para os domínios selecionados</span>
    <label class="filter"><span class="filter__label">Evento</span><select name="eventType">${events}</select></label>
    <label class="filter"><span class="filter__label">Canal</span><select name="channel">${chans}</select></label>
    <label class="filter"><span class="filter__label">Ação</span>
      <select name="enabled"><option value="true">Ativar</option><option value="false">Desativar</option></select>
    </label>
    <button type="submit" class="button" formaction="${escapeHtml(actionBase)}/notifications/preferences/bulk" data-testid="bulk-alert-apply">Definir alerta</button>
  </div>`;
}

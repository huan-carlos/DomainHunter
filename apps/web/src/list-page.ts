/**
 * DomainHunter dashboard (LEX-22, technical plan §11, product brief §20).
 *
 * Server-rendered list of monitored domains: table with Domínio | Estado |
 * Expiração | Processo | Próxima consulta | Prioridade, filters by state and
 * priority (brief §20) and a visual priority indicator (Crítica/Alta/Média).
 * Plain module + fetch (plan §11) — no SPA.
 */
import type { DomainWatchDto } from "./api.ts";
import type { DashboardFilters, SortKey } from "./domains.ts";
import { DEFAULT_FILTERS, applyFilters, sortDomains } from "./domains.ts";
import { PRIORITY_LABELS, STATUS_LABELS } from "./labels.ts";
import { STATUS_FILTERS, PRIORITY_FILTERS } from "./labels.ts";
import { renderBulkAlertBar } from "./preferences-page.ts";
import {
  escapeHtml,
  formatDate,
  formatDateTime,
  pageShell,
  priorityChip,
  statusTone,
  stamp,
} from "./design-system.ts";

export interface ListPageProps {
  domains: DomainWatchDto[];
  /** Base URL used to build links and the filter form target. */
  actionBase: string;
  notice?: string | null;
  error?: string | null;
  /** Active filters (from query params); defaults to all. */
  filters?: DashboardFilters;
  /** Active alert channels; when present the list is selectable for bulk "Definir alerta". */
  alertChannels?: string[];
}

function releaseWindow(domain: DomainWatchDto): string {
  if (domain.releaseStartAt == null && domain.releaseEndAt == null) return "—";
  const start = formatDate(domain.releaseStartAt);
  const end = formatDate(domain.releaseEndAt);
  if (start === "—") return end;
  if (end === "—") return start;
  if (start === end) return start;
  return `${start} → ${end}`;
}

function selectedOption(current: string, value: string): string {
  return current === value ? ' selected="selected"' : "";
}

/** Ledger columns, in display order; names map to `SortKey`. */
const COLUMNS: { key: SortKey; label: string }[] = [
  { key: "domain", label: "Domínio" },
  { key: "status", label: "Estado" },
  { key: "expiration", label: "Expiração" },
  { key: "process", label: "Processo" },
  { key: "nextCheck", label: "Próxima consulta" },
  { key: "priority", label: "Prioridade" },
];

function renderTableHead(filters: DashboardFilters, actionBase: string): string {
  const heads = COLUMNS.map((column) => {
    const isActive = filters.sort.key === column.key;
    const nextDir =
      isActive && filters.sort.dir === "asc" ? "desc" : "asc";
    const params = new URLSearchParams({
      status: filters.status,
      priority: filters.priority,
      sort: column.key,
      dir: nextDir,
    });
    if (filters.query !== "") params.set("q", filters.query);
    for (const tag of filters.tags) params.append("tag", tag);
    const href = `${actionBase}/domains?${params.toString()}`;
    const arrow = isActive
      ? ` <span class="sort-arrow" aria-hidden="true">${filters.sort.dir === "asc" ? "▲" : "▼"}</span>`
      : "";
    const ariaSort = isActive
      ? ` aria-sort="${filters.sort.dir === "asc" ? "ascending" : "descending"}"`
      : "";
    const className = isActive ? "sort-head is-active" : "sort-head";
    return `<th${ariaSort}><a class="${className}" href="${escapeHtml(href)}">${escapeHtml(column.label)}${arrow}</a></th>`;
  });
  return heads.join("\n      ");
}

function renderFilterBar(
  filters: DashboardFilters,
  actionBase: string,
  allTags: string[],
): string {
  const activeTag = filters.tags[0] ?? "";
  const tagOptions = [
    `<option value=""${selectedOption(activeTag, "")}>Todas</option>`,
    ...allTags.map(
      (tag) => `<option value="${escapeHtml(tag)}"${selectedOption(activeTag, tag)}>${escapeHtml(tag)}</option>`,
    ),
  ].join("");
  // Extra required tags (beyond the first) survive a form submit as hidden fields.
  const extraTags = filters.tags
    .slice(1)
    .map((tag) => `<input type="hidden" name="tag" value="${escapeHtml(tag)}" />`)
    .join("");
  const statusOptions = STATUS_FILTERS.map(
    (option) =>
      `<option value="${option.key}"${selectedOption(filters.status, option.key)}>${escapeHtml(option.label)}</option>`,
  ).join("");
  const priorityOptions = PRIORITY_FILTERS.map(
    (option) =>
      `<option value="${option.key}"${selectedOption(filters.priority, option.key)}>${escapeHtml(option.label)}</option>`,
  ).join("");

  return `<form class="filters" method="get" action="${escapeHtml(actionBase)}/domains">
    <label class="filter">
      <span class="filter__label">Buscar</span>
      <input type="search" name="q" value="${escapeHtml(filters.query)}" placeholder="Domínio ou nota" data-testid="filter-query" />
    </label>
    <label class="filter">
      <span class="filter__label">Estado</span>
      <select name="status" data-testid="filter-status">${statusOptions}</select>
    </label>
    <label class="filter">
      <span class="filter__label">Prioridade</span>
      <select name="priority" data-testid="filter-priority">${priorityOptions}</select>
    </label>
    <label class="filter">
      <span class="filter__label">Tag</span>
      <select name="tag" data-testid="filter-tag">${tagOptions}</select>
    </label>
    ${extraTags}
    <input type="hidden" name="sort" value="${filters.sort.key}" />
    <input type="hidden" name="dir" value="${filters.sort.dir}" />
    <button type="submit" class="button" data-testid="filter-apply">Aplicar</button>
    <a class="button button--ghost" href="${escapeHtml(actionBase)}/domains">Limpar</a>
  </form>`;
}

function renderTagChips(tags: readonly string[], actionBase: string): string {
  if (tags.length === 0) return "";
  const chips = tags
    .map(
      (tag) =>
        `<a class="tag-chip" href="${escapeHtml(actionBase)}/domains?tag=${encodeURIComponent(tag)}">${escapeHtml(tag)}</a>`,
    )
    .join(" ");
  return `<div class="tag-chips" data-testid="tag-chips">${chips}</div>`;
}

function renderStatusCell(domain: DomainWatchDto): string {
  const label = STATUS_LABELS[domain.status] ?? domain.status;
  const rawStatus = escapeHtml(domain.status);
  const raw =
    domain.rawLastStatus != null && domain.rawLastStatus !== domain.status
      ? ` <code class="raw" title="status bruto">${escapeHtml(domain.rawLastStatus)}</code>`
      : "";
  return `<span class="status" title="${rawStatus}">${stamp(label, statusTone(domain.status))}</span>${raw}`;
}

function renderTable(
  domains: DomainWatchDto[],
  actionBase: string,
  filters: DashboardFilters,
  selectable: boolean,
): string {
  if (domains.length === 0) {
    return `<div class="empty" data-testid="empty-state">Nenhum domínio encontrado com os filtros selecionados.</div>`;
  }
  const rows = domains
    .map((domain) => {
      const id = encodeURIComponent(domain.id);
      const process = releaseWindow(domain);
      const select = selectable
        ? `<td><input type="checkbox" name="domainId" value="${escapeHtml(domain.id)}" aria-label="Selecionar ${escapeHtml(domain.domain)}" /></td>`
        : "";
      return `<tr data-domain="${escapeHtml(domain.domain)}">
        ${select}<td class="domain-cell"><a class="domain" href="${escapeHtml(actionBase)}/domains/${id}">${escapeHtml(domain.domain)}</a>${renderTagChips(domain.tags, actionBase)}</td>
        <td>${renderStatusCell(domain)}</td>
        <td>${escapeHtml(formatDate(domain.expirationAt))}</td>
        <td>${escapeHtml(process)}</td>
        <td>${escapeHtml(formatDateTime(domain.nextCheckAt))}</td>
        <td>${priorityChip(PRIORITY_LABELS[domain.priority] ?? domain.priority, domain.priority)}</td>
      </tr>`;
    })
    .join("\n");

  return `<div class="table-wrap">
<table class="ledger domains" data-testid="domains-table">
  <thead>
    <tr>
      ${selectable ? '<th><span class="visually-hidden">Selecionar</span></th>' : ""}${renderTableHead(filters, actionBase)}
    </tr>
  </thead>
  <tbody>${rows}
  </tbody>
</table>
</div>`;
}

function renderTableSection(
  domains: DomainWatchDto[],
  actionBase: string,
  filters: DashboardFilters,
  alertChannels: string[] | undefined,
): string {
  if (alertChannels == null || domains.length === 0) {
    return renderTable(domains, actionBase, filters, false);
  }
  return `<form method="post" action="${escapeHtml(actionBase)}/notifications/preferences/bulk" data-testid="bulk-form">
  ${renderBulkAlertBar(alertChannels, actionBase)}
  ${renderTable(domains, actionBase, filters, true)}
</form>`;
}

export function renderListPage(props: ListPageProps): string {
  const { domains, actionBase } = props;
  const notice = props.notice ?? null;
  const error = props.error ?? null;
  const noticeText = notice === "deleted" ? "Monitoramento encerrado." : notice;
  const filters = props.filters ?? DEFAULT_FILTERS;
  const filtered = sortDomains(applyFilters(domains, filters), filters.sort);

  const notices =
    (noticeText != null
      ? `<div class="notice notice--ok">${escapeHtml(noticeText)}</div>`
      : "") +
    (error != null
      ? `<div class="notice notice--error" data-testid="api-error">${escapeHtml(error)}</div>`
      : "");

  const body = `
  <header class="page-head">
    <p class="eyebrow">Painel de monitoramento · .br</p>
    <h1>Domínios monitorados</h1>
  </header>
  ${notices}
  <p class="calendar-export"><a class="button button--ghost" data-testid="calendar-export" href="${escapeHtml(actionBase)}/calendar.ics">Exportar calendário (.ics)</a></p>
  <p class="calendar-export">
    <a class="button button--ghost" data-testid="import-link" href="${escapeHtml(actionBase)}/domains/import">Importar</a>
    <a class="button button--ghost" data-testid="export-csv" href="${escapeHtml(actionBase)}/domains/export?format=csv">Exportar CSV</a>
    <a class="button button--ghost" data-testid="export-json" href="${escapeHtml(actionBase)}/domains/export?format=json">Exportar JSON</a>
  </p>
  ${renderFilterBar(filters, actionBase, [...new Set(domains.flatMap((d) => d.tags))].sort())}
  <p class="summary" data-testid="summary">${filtered.length} de ${domains.length} domínio(s) monitorados</p>
  ${renderTableSection(filtered, actionBase, filters, props.alertChannels)}`;

  return pageShell({
    title: "DomainHunter — Dashboard",
    active: "domains",
    actionBase,
    body,
  });
}

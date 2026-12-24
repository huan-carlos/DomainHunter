/**
 * Domain detail page renderer (LEX-26, technical plan §11, product brief §21).
 *
 * Pure functions: given a watch and its event timeline (fetched from the API)
 * they produce the server-rendered HTML for `/domains/:id`. No I/O, no
 * framework — plain module + fetch (plan §11).
 *
 * The page is built on the "protocolo do registro" system: the domain name is
 * the hero query line (as if typed into whois.registro.br), state reads as a
 * rubber stamp, and the event timeline is a teletype protocol log.
 */
import {
  DEFAULT_PHASE_FREQUENCIES,
  type DomainWatchStatus,
  type MonitoringPhase,
  type WatchPriority,
} from "@domainhunter/domain-core";
import type { DnsDto, SslDto, DomainEventDto, DomainWatchDto, ObservedChangeDto, PreferenceMatrixDto } from "./api.ts";
import { renderDomainPreferencesCard } from "./preferences-page.ts";
import { EVENT_TYPE_LABELS } from "./labels.ts";
import {
  escapeHtml,
  formatDateTime,
  pageShell,
  priorityChip,
  statusTone,
  stamp,
} from "./design-system.ts";

export { formatDateTime } from "./design-system.ts";

export interface DomainPageProps {
  watch: DomainWatchDto;
  events: DomainEventDto[];
  /** Alterações observadas entre consultas WHOIS/RDAP (mais novas primeiro). */
  changes?: ObservedChangeDto[];
  /** DNS atual e mudanças (`GET /domains/:id/dns`); null quando a API não respondeu. */
  dns?: DnsDto | null;
  /** Certificado SSL (`GET /domains/:id/ssl`); null quando a API não respondeu. */
  ssl?: SslDto | null;
  /** Base URL used to build the action form targets (same-origin web server). */
  actionBase: string;
  /** Official registrar flow URL ("Registrar domínio", RF-032). */
  registrarUrl: string;
  /** Optional success/notice message rendered on top (e.g. "check queued"). */
  notice?: string | null;
  /** Alert preferences of this domain (matrix with inheritance); omitted when unavailable. */
  preferences?: PreferenceMatrixDto | null;
  /** Optional error message rendered on top. */
  error?: string | null;
}

export const STATUS_LABELS: Record<DomainWatchStatus, string> = {
  REGISTERED: "Registrado",
  EXPIRATION_APPROACHING: "Expiração próxima",
  POST_EXPIRATION_MONITORING: "Pós-expiração (monitorando)",
  RELEASE_PENDING: "Liberação pendente",
  RELEASE_PROCESS: "Em processo de liberação",
  AVAILABLE: "Disponível",
  RENEWED: "Renovado",
  UNKNOWN: "Desconhecido",
  CHECK_FAILED: "Falha de consulta",
  COMPETITIVE_RELEASE: "Liberação competitiva",
  MONITORING_STOPPED: "Monitoramento encerrado",
};

export const PRIORITY_LABELS: Record<WatchPriority, string> = {
  CRITICAL: "Crítica",
  HIGH: "Alta",
  MEDIUM: "Média",
  LOW: "Baixa",
};

export const SOURCE_LABELS: Record<string, string> = {
  whois: "WHOIS",
  rdap: "RDAP",
  isavail: "ISAVAIL",
  dns: "DNS",
  ssl: "SSL",
  release_collector: "Coletor de liberação",
  system: "Sistema",
  user: "Usuário",
};

const MONITORING_LABELS: Record<string, string> = {
  ACTIVE: "Monitorando",
  PAUSED: "Pausado",
  STOPPED: "Encerrado",
};

/** Label for the frequency policy of a phase (RNF-021, plan §7). */
export function phaseFrequencyLabel(phase: MonitoringPhase): string {
  const frequency =
    DEFAULT_PHASE_FREQUENCIES[phase] ?? DEFAULT_PHASE_FREQUENCIES.A;
  return `Fase ${phase} — ${frequency.label}`;
}

/** Source of the last confirmation that produced the current state. */
export function confirmationSource(
  watch: DomainWatchDto,
  events: DomainEventDto[],
): string {
  const statusEvents = events.filter((event) =>
    [
      "DOMAIN_STATUS_CHANGED",
      "DOMAIN_AVAILABLE",
      "DOMAIN_UNAVAILABLE",
      "DOMAIN_RENEWED",
      "DOMAIN_ENTERED_RELEASE",
      "DOMAIN_RELEASE_DETECTED",
    ].includes(event.type),
  );
  const last = statusEvents[statusEvents.length - 1];
  return SOURCE_LABELS[last?.source ?? "system"] ?? last?.source ?? "—";
}

/** Confidence in the current state (brief §21 "confiança/qualidade"). */
export function confidenceLabel(watch: DomainWatchDto): string {
  if (watch.status === "CHECK_FAILED" || watch.status === "UNKNOWN")
    return "Baixa";
  if (watch.lastSuccessfulCheckAt == null) return "Sem consulta confirmada";
  return "Alta";
}

function statusBadge(status: DomainWatchStatus): string {
  return stamp(STATUS_LABELS[status] ?? status, statusTone(status));
}

function monitoringBadge(state: string): string {
  const label = MONITORING_LABELS[state] ?? state;
  const tone =
    state === "ACTIVE" ? "green" : state === "PAUSED" ? "amber" : "grey";
  return stamp(label, tone);
}

function dataRow(label: string, value: string): string {
  return `<dt>${escapeHtml(label)}</dt><dd>${value}</dd>`;
}

function timelineRow(event: DomainEventDto): string {
  const source = SOURCE_LABELS[event.source] ?? event.source;
  const change =
    event.previousValue != null || event.newValue != null
      ? `<span class="timeline-change">${escapeHtml(event.previousValue ?? "—")} → ${escapeHtml(event.newValue ?? "—")}</span>`
      : "";
  return `<li class="timeline-item">
    <time>${escapeHtml(formatDateTime(event.occurredAt))}</time>
    <span class="timeline-source">${escapeHtml(source)}</span>
    <span class="timeline-type">${escapeHtml(EVENT_TYPE_LABELS[event.type] ?? event.type)}</span>
    ${change}
  </li>`;
}

const CHANGE_FIELD_LABELS: Record<string, string> = {
  exists: "Registro existe",
  owner: "Titular",
  ownerId: "Identificador do titular",
  expiresAt: "Expiração",
  createdAt: "Criação",
  changedAt: "Última alteração no registro",
  status: "Status (EPP)",
  nameServers: "Servidores DNS",
};

const DATE_FIELDS = new Set(["expiresAt", "createdAt", "changedAt"]);

function changeValue(campo: string, value: string | boolean | string[] | null): string {
  if (value == null || (Array.isArray(value) && value.length === 0)) return "—";
  if (typeof value === "boolean") return value ? "sim" : "não";
  if (Array.isArray(value)) return value.join(", ");
  return DATE_FIELDS.has(campo) ? formatDateTime(value) : value;
}

function changeLine(change: ObservedChangeDto["changes"][number]): string {
  const label = CHANGE_FIELD_LABELS[change.campo] ?? change.campo;
  let detail = "";
  if (change.adicionados != null || change.removidos != null) {
    const parts: string[] = [];
    if ((change.adicionados ?? []).length > 0) parts.push(`adicionados: ${change.adicionados!.join(", ")}`);
    if ((change.removidos ?? []).length > 0) parts.push(`removidos: ${change.removidos!.join(", ")}`);
    detail = ` <span class="muted">(${escapeHtml(parts.join("; "))})</span>`;
  }
  return `<li><strong>${escapeHtml(label)}:</strong> ${escapeHtml(changeValue(change.campo, change.antes))} → ${escapeHtml(changeValue(change.campo, change.depois))}${detail}</li>`;
}

/** Seção "Alterações observadas": antes → depois por consulta (tudo escapado). */
export function renderChangesCard(changes: ObservedChangeDto[]): string {
  const body =
    changes.length > 0
      ? changes
          .map((entry) => {
            const source = SOURCE_LABELS[entry.source] ?? entry.source;
            return `<div class="change-entry" data-testid="change-entry">
        <p><time>${escapeHtml(formatDateTime(entry.observedAt))}</time> · ${escapeHtml(source)}</p>
        <ul>${entry.changes.map(changeLine).join("")}</ul>
      </div>`;
          })
          .join("")
      : `<p class="muted" data-testid="changes-empty">Nenhuma alteração observada ainda. As mudanças aparecem aqui quando uma consulta bem-sucedida trouxer dados diferentes da anterior.</p>`;
  return `<section class="card" data-testid="changes-card">
    <h2>Alterações observadas</h2>
    ${body}
  </section>`;
}

const DNS_TYPE_ORDER = ["A", "AAAA", "MX", "NS", "TXT", "CNAME"];

/** Seção "DNS": registros atuais e mudanças; mensagem quando o monitoramento está desligado (tudo escapado). */
export function renderDnsCard(dns: DnsDto | null | undefined): string {
  let body: string;
  if (dns == null) {
    body = `<p class="muted" data-testid="dns-unavailable">Não foi possível carregar os dados de DNS agora.</p>`;
  } else if (!dns.enabled) {
    body = `<p class="muted" data-testid="dns-disabled">O monitoramento de DNS está desligado. Para ligar, use a seção Monitoramento em Configurações (<code>/settings</code>) ou defina <code>DOMAINHUNTER_DNS_MONITOR=true</code> (padrão: desligado).</p>`;
  } else if (dns.current == null) {
    body = `<p class="muted" data-testid="dns-empty">Aguardando a primeira consulta de DNS (a cada ${escapeHtml(String(dns.intervalHours))} h).</p>`;
  } else {
    const rows = DNS_TYPE_ORDER.map((type) => {
      const values = dns.current!.records[type] ?? [];
      const cell =
        values.length > 0
          ? values.map((v) => `<code>${escapeHtml(v)}</code>`).join("<br />")
          : `<span class="muted">—</span>`;
      return dataRow(type, cell);
    }).join("");
    const history =
      dns.history.length > 0
        ? dns.history
            .map(
              (entry) => `<div class="change-entry" data-testid="dns-change">
        <p><time>${escapeHtml(formatDateTime(entry.observedAt))}</time></p>
        <ul>${entry.changes
          .map((change) => {
            const parts: string[] = [];
            if (change.adicionados.length > 0) parts.push(`adicionados: ${change.adicionados.join(", ")}`);
            if (change.removidos.length > 0) parts.push(`removidos: ${change.removidos.join(", ")}`);
            return `<li><strong>${escapeHtml(change.tipo)}:</strong> ${escapeHtml(parts.join("; "))}</li>`;
          })
          .join("")}</ul>
      </div>`,
            )
            .join("")
        : `<p class="muted" data-testid="dns-no-changes">Nenhuma mudança de DNS registrada desde a primeira leitura.</p>`;
    body = `<p class="muted">Última leitura: <time>${escapeHtml(formatDateTime(dns.current.observedAt))}</time> (a cada ${escapeHtml(String(dns.intervalHours))} h)</p>
    <dl class="detail" data-testid="dns-records">${rows}</dl>
    <h3>Mudanças</h3>
    ${history}`;
  }
  return `<section class="card" data-testid="dns-card">
    <h2>DNS</h2>
    ${body}
  </section>`;
}

const SSL_STATE_LABELS: Record<string, string> = {
  valid: "Válido",
  expiring: "Perto de expirar",
  invalid: "Não confiável",
  none: "Sem certificado",
};

/** Seção "Certificado SSL": estado, validade e emissor; mensagem quando o monitoramento está desligado (tudo escapado). */
export function renderSslCard(ssl: SslDto | null | undefined): string {
  let body: string;
  if (ssl == null) {
    body = `<p class="muted" data-testid="ssl-unavailable">Não foi possível carregar os dados do certificado agora.</p>`;
  } else if (!ssl.enabled) {
    body = `<p class="muted" data-testid="ssl-disabled">O monitoramento de SSL está desligado. Para ligar, use a seção Monitoramento em Configurações (<code>/settings</code>) ou defina <code>DOMAINHUNTER_SSL_MONITOR=true</code> (padrão: desligado).</p>`;
  } else if (ssl.current == null) {
    body = `<p class="muted" data-testid="ssl-empty">Aguardando a primeira leitura do certificado (a cada ${escapeHtml(String(ssl.intervalHours))} h).</p>`;
  } else {
    const cur = ssl.current;
    const stateLabel = SSL_STATE_LABELS[cur.state] ?? cur.state;
    const head = `<p class="muted">Última leitura: <time>${escapeHtml(formatDateTime(cur.observedAt))}</time> (a cada ${escapeHtml(String(ssl.intervalHours))} h)</p>`;
    if (cur.certificate == null) {
      body = `${head}
    <p data-testid="ssl-none"><strong>${escapeHtml(stateLabel)}.</strong> O domínio não respondeu com HTTPS na última leitura.</p>`;
    } else {
      const cert = cur.certificate;
      const remaining =
        cur.daysRemaining == null
          ? ""
          : cur.daysRemaining < 0
            ? ` (expirou há ${escapeHtml(String(-cur.daysRemaining))} dia${cur.daysRemaining === -1 ? "" : "s"})`
            : ` (faltam ${escapeHtml(String(cur.daysRemaining))} dia${cur.daysRemaining === 1 ? "" : "s"})`;
      const sans =
        cert.sans.length > 0
          ? cert.sans.map((v) => `<code>${escapeHtml(v)}</code>`).join("<br />")
          : `<span class="muted">—</span>`;
      const trust = cert.authorized
        ? "Confiável"
        : `Não confiável (${escapeHtml(cert.authorizationError ?? "motivo desconhecido")})`;
      body = `${head}
    <dl class="detail" data-testid="ssl-details" data-state="${escapeHtml(cur.state)}">
      ${dataRow("Estado", `<strong>${escapeHtml(stateLabel)}</strong>`)}
      ${dataRow("Confiança", trust)}
      ${dataRow("Válido de", `<time>${escapeHtml(formatDateTime(cert.validFrom))}</time>`)}
      ${dataRow("Válido até", `<time>${escapeHtml(formatDateTime(cert.validTo))}</time>${remaining}`)}
      ${dataRow("Emissor", escapeHtml(cert.issuer))}
      ${dataRow("Assunto", escapeHtml(cert.subject))}
      ${dataRow("Nomes (SANs)", sans)}
      ${dataRow("Fingerprint SHA-256", `<code>${escapeHtml(cert.fingerprint)}</code>`)}
    </dl>`;
    }
  }
  return `<section class="card" data-testid="ssl-card">
    <h2>Certificado SSL</h2>
    ${body}
  </section>`;
}

function monitoringActions(watch: DomainWatchDto, actionBase: string): string {
  const id = encodeURIComponent(watch.id);
  const paused = watch.monitoringState === "PAUSED";
  return `<form method="post" action="${actionBase}/domains/${id}/check" class="inline-form">
      <button type="submit" class="button" ${watch.monitoringState === "STOPPED" ? "disabled" : ""}>Consultar agora</button>
    </form>
    <form method="post" action="${actionBase}/domains/${id}/monitoring" class="inline-form">
      <input type="hidden" name="monitoringState" value="${paused ? "ACTIVE" : "PAUSED"}" />
      <button type="submit" class="button button--ghost" ${watch.monitoringState === "STOPPED" ? "disabled" : ""}>${paused ? "Retomar" : "Pausar"}</button>
    </form>
    <form method="post" action="${actionBase}/domains/${id}/delete" class="inline-form" data-confirm="Encerrar o monitoramento deste domínio?">
      <button type="submit" class="button button--danger">Encerrar monitoramento</button>
    </form>`;
}

/** Tags and notes: read view plus an edit form (all user text escaped). */
function detailsCard(watch: DomainWatchDto, actionBase: string): string {
  const id = encodeURIComponent(watch.id);
  const chips =
    watch.tags.length > 0
      ? `<div class="tag-chips" data-testid="domain-tags">${watch.tags
          .map(
            (tag) =>
              `<a class="tag-chip" href="${escapeHtml(actionBase)}/domains?tag=${encodeURIComponent(tag)}">${escapeHtml(tag)}</a>`,
          )
          .join(" ")}</div>`
      : `<p class="muted">Sem tags.</p>`;
  const notes =
    watch.notes != null && watch.notes !== ""
      ? `<p class="notes-text" data-testid="domain-notes">${escapeHtml(watch.notes)}</p>`
      : `<p class="muted">Sem notas.</p>`;
  return `<section class="card">
    <h2>Tags e notas</h2>
    ${chips}
    ${notes}
    <form method="post" action="${escapeHtml(actionBase)}/domains/${id}/details" class="details-form" data-testid="details-form">
      <label class="filter">
        <span class="filter__label">Tags (separadas por vírgula, até 10)</span>
        <input type="text" name="tags" value="${escapeHtml(watch.tags.join(", "))}" maxlength="400" />
      </label>
      <label class="filter">
        <span class="filter__label">Notas (até 2000 caracteres)</span>
        <textarea name="notes" rows="4" maxlength="2000">${escapeHtml(watch.notes ?? "")}</textarea>
      </label>
      <div><button type="submit" class="button">Salvar tags e notas</button></div>
    </form>
  </section>`;
}

/**
 * Render the full domain detail page.
 */
export function renderDomainPage(props: DomainPageProps): string {
  const { watch, events, actionBase, registrarUrl } = props;
  const notice = props.notice ?? null;
  const error = props.error ?? null;
  const id = encodeURIComponent(watch.id);

  const noticeText =
    notice === "check-queued"
      ? "Consulta enfileirada."
      : notice === "monitoring-active"
        ? "Monitoramento retomado."
        : notice === "monitoring-paused"
          ? "Monitoramento pausado."
          : notice === "details-saved"
            ? "Tags e notas salvas."
            : notice === "preferences-saved"
              ? "Alertas do domínio salvos."
              : notice === "preferences-reset"
                ? "Alertas restaurados para o padrão."
                : notice;

  const monitoringRows = [
    dataRow(
      "Última consulta WHOIS",
      escapeHtml(formatDateTime(watch.lastWhoisCheckAt)),
    ),
    dataRow(
      "Última consulta RDAP",
      escapeHtml(formatDateTime(watch.lastRdapCheckAt)),
    ),
    dataRow(
      "Última consulta ISAVAIL",
      escapeHtml(formatDateTime(watch.lastIsavailCheckAt)),
    ),
    dataRow("Próxima consulta", escapeHtml(formatDateTime(watch.nextCheckAt))),
    dataRow(
      "Política de frequência",
      escapeHtml(phaseFrequencyLabel(watch.phase)),
    ),
  ].join("");

  const releaseRows =
    watch.releaseStartAt != null || watch.releaseEndAt != null
      ? [
          dataRow(
            "Início do processo de liberação",
            escapeHtml(formatDateTime(watch.releaseStartAt)),
          ),
          dataRow(
            "Fim do processo de liberação",
            escapeHtml(formatDateTime(watch.releaseEndAt)),
          ),
        ].join("")
      : `<p class="muted">Sem processo de liberação associado.</p>`;

  const timelineHtml =
    events.length > 0
      ? `<ol class="timeline">${events.map(timelineRow).join("")}</ol>`
      : `<p class="muted">Nenhum evento registrado.</p>`;

  const notices =
    (noticeText != null
      ? `<div class="notice notice--ok">${escapeHtml(noticeText)}</div>`
      : "") +
    (error != null
      ? `<div class="notice notice--error">${escapeHtml(error)}</div>`
      : "");

  const domainEscaped = escapeHtml(watch.domain);
  const body = `
  <header class="page-head">
    <a class="back" href="${actionBase}/domains">← Todos os domínios</a>
  </header>
  ${notices}

  <section class="hero" aria-label="Estado atual de ${domainEscaped}">
    <div class="hero__stamps">${statusBadge(watch.status)} ${monitoringBadge(watch.monitoringState)}</div>
    <h1 class="hero__query"><span class="prompt">&gt;</span> <span class="type">${domainEscaped}</span><span class="cursor" aria-hidden="true">▍</span></h1>
    <dl class="hero__meta">
      <div class="hero__fact"><dt>Prioridade</dt><dd>${priorityChip(PRIORITY_LABELS[watch.priority] ?? watch.priority, watch.priority)}</dd></div>
      <div class="hero__fact"><dt>Fonte da confirmação</dt><dd>${escapeHtml(confirmationSource(watch, events))}</dd></div>
      <div class="hero__fact"><dt>Última consulta</dt><dd>${escapeHtml(formatDateTime(watch.lastCheckAt))}</dd></div>
      <div class="hero__fact"><dt>Confiança</dt><dd>${escapeHtml(confidenceLabel(watch))}</dd></div>
    </dl>
  </section>

  <section class="card">
    <h2>Estado atual</h2>
    <dl class="detail">
      ${dataRow("Status", statusBadge(watch.status))}
      ${watch.rawLastStatus != null ? dataRow("Status bruto observado", escapeHtml(watch.rawLastStatus)) : ""}
      ${watch.lastKnownOwner != null ? dataRow("Titular", escapeHtml(watch.lastKnownOwner)) : ""}
      ${watch.lastKnownOwnerId != null ? dataRow("Identificador do titular", escapeHtml(watch.lastKnownOwnerId)) : ""}
    </dl>
  </section>

  <section class="card">
    <h2>Datas</h2>
    <dl class="detail">
      ${dataRow("Criação do monitoramento", escapeHtml(formatDateTime(watch.createdAt)))}
      ${dataRow("Última alteração", escapeHtml(formatDateTime(watch.lastCheckAt)))}
      ${dataRow("Expiração", escapeHtml(formatDateTime(watch.expirationAt)))}
      ${watch.availableSince != null ? dataRow("Disponível desde", escapeHtml(formatDateTime(watch.availableSince))) : ""}
    </dl>
  </section>

  <section class="card">
    <h2>Monitoramento</h2>
    <dl class="detail">${monitoringRows}</dl>
  </section>

  ${watch.releaseStartAt != null || watch.releaseEndAt != null ? `<section class="card"><h2>Processo de liberação</h2><dl class="detail">${releaseRows}</dl></section>` : ""}

  ${detailsCard(watch, actionBase)}

  ${props.preferences != null ? renderDomainPreferencesCard(props.preferences, watch.id, actionBase) : ""}

  <section class="card">
    <h2>Ações</h2>
    ${monitoringActions(watch, actionBase)}
    <div class="actions">
      <a class="button button--ghost" data-testid="calendar-export" href="${escapeHtml(actionBase)}/calendar.ics?domain=${encodeURIComponent(watch.id)}">Exportar calendário (.ics)</a>
      <a class="button button--ghost" href="${escapeHtml(registrarUrl)}" target="_blank" rel="noopener noreferrer">Registrar domínio (Registro.br) ↗</a>
    </div>
  </section>

  ${renderChangesCard(props.changes ?? [])}

  ${renderDnsCard(props.dns)}

  ${renderSslCard(props.ssl)}

  <section class="card">
    <h2>Linha do tempo</h2>
    ${timelineHtml}
  </section>`;

  const script = `
  <script>
    for (const form of document.querySelectorAll("form[data-confirm]")) {
      form.addEventListener("submit", (event) => {
        if (!window.confirm(form.dataset.confirm)) event.preventDefault();
      });
    }
    (() => {
      const target = document.querySelector(".hero__query .type");
      if (!target) return;
      if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
      const text = target.textContent;
      target.textContent = "";
      let index = 0;
      const timer = window.setInterval(() => {
        target.textContent = text.slice(0, index + 1);
        index += 1;
        if (index >= text.length) window.clearInterval(timer);
      }, 36);
    })();
  </script>`;

  return pageShell({
    title: `${watch.domain} — DomainHunter`,
    active: "domains",
    actionBase,
    body,
    script,
  });
}

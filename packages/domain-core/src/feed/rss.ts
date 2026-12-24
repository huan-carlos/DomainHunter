/**
 * Feed RSS 2.0 dos eventos notificáveis. Funções puras: a consulta fica em
 * `SqliteEventFeedRepository` e a montagem do XML aqui.
 */
import type { DomainEventType } from "../entities/domain-event.ts";
import { PREFERENCE_EVENT_TYPES } from "../notification-preferences/preferences.ts";
import type { DatabaseSync } from "node:sqlite";

/** Quantidade máxima de itens do feed. */
export const RSS_MAX_ITEMS = 50;

/** Títulos legíveis (espelha os rótulos do painel; um teste garante a cobertura dos tipos notificáveis). */
export const RSS_EVENT_TITLES: Record<string, string> = {
  DOMAIN_CREATED_MONITOR: "Monitoramento iniciado",
  DOMAIN_STATUS_CHANGED: "Estado alterado",
  DOMAIN_RENEWED: "Renovação detectada",
  DOMAIN_EXPIRATION_CHANGED: "Expiração alterada",
  DOMAIN_APPROACHING_EXPIRATION: "Expiração próxima",
  DOMAIN_POST_EXPIRATION: "Entrou em pós-expiração",
  DOMAIN_RELEASE_DETECTED: "Liberação detectada",
  DOMAIN_ENTERED_RELEASE: "Em processo de liberação",
  CANDIDATURE_WINDOW_OPEN: "Janela de candidatura aberta",
  CANDIDATURE_WINDOW_CLOSED: "Janela de candidatura fechada",
  COMPETITIVE_PROCESS_DETECTED: "Processo competitivo detectado",
  RELEASE_RESULT_PUBLISHED: "Resultado da liberação publicado",
  DOMAIN_AVAILABLE: "Disponível para registro",
  DOMAIN_UNAVAILABLE: "Indisponível",
  CHECK_FAILED: "Falha de consulta",
  EXPIRATION_APPROACHING: "Expiração próxima",
  RELEASE_DETECTED: "Liberação detectada",
  RELEASE_CANDIDATURE_OPEN: "Candidatura aberta",
  RELEASE_COMPETITIVE: "Liberação competitiva",
  RELEASE_CLOSED: "Liberação encerrada",
  DNS_CHANGED: "DNS alterado",
  SSL_CHANGED: "Certificado SSL alterado",
  SSL_EXPIRING: "Certificado SSL perto de expirar",
  SSL_INVALID: "Certificado SSL inválido",
};

export interface FeedEvent {
  id: string;
  domainWatchId: string;
  domain: string;
  type: DomainEventType;
  occurredAt: string;
  previousValue: string | null;
  newValue: string | null;
}

export interface EventFeedRepository {
  /** Eventos notificáveis mais recentes (ordem decrescente), opcionalmente de um domínio. */
  listRecent(options: { limit: number; domainWatchId?: string }): FeedEvent[];
}

export class SqliteEventFeedRepository implements EventFeedRepository {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  listRecent(options: { limit: number; domainWatchId?: string }): FeedEvent[] {
    const types = PREFERENCE_EVENT_TYPES;
    const placeholders = types.map(() => "?").join(", ");
    const params: (string | number)[] = [...types];
    let where = `e.type IN (${placeholders}) AND w.deleted_at IS NULL`;
    if (options.domainWatchId != null) {
      where += " AND e.domain_watch_id = ?";
      params.push(options.domainWatchId);
    }
    params.push(options.limit);
    const rows = this.db
      .prepare(
        `SELECT e.id, e.domain_watch_id, w.domain, e.type, e.occurred_at, e.previous_value, e.new_value
           FROM domain_events e JOIN domain_watches w ON w.id = e.domain_watch_id
          WHERE ${where}
          ORDER BY e.occurred_at DESC, e.id DESC LIMIT ?`,
      )
      .all(...params) as Record<string, unknown>[];
    return rows.map((r) => ({
      id: String(r.id),
      domainWatchId: String(r.domain_watch_id),
      domain: String(r.domain),
      type: String(r.type) as DomainEventType,
      occurredAt: String(r.occurred_at),
      previousValue: r.previous_value == null ? null : String(r.previous_value),
      newValue: r.new_value == null ? null : String(r.new_value),
    }));
  }
}

/** Escapa texto para XML 1.0 (remove caracteres de controle inválidos). */
export function escapeXml(value: string): string {
  return value
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Data RFC 822 em GMT (ex.: `Tue, 10 Mar 2026 12:00:00 GMT`). */
export function toRfc822(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return toRfc822(new Date(0).toISOString());
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${DAYS[d.getUTCDay()]}, ${p(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())} GMT`;
}

export function rssEventTitle(event: Pick<FeedEvent, "type" | "domain">): string {
  const label = RSS_EVENT_TITLES[event.type] ?? event.type.replaceAll("_", " ").toLowerCase();
  return `${label}: ${event.domain}`;
}

function describe(event: FeedEvent): string {
  const parts = [rssEventTitle(event)];
  if (event.previousValue != null || event.newValue != null) {
    parts.push(`${event.previousValue ?? "—"} → ${event.newValue ?? "—"}`);
  }
  return parts.join(". ");
}

export interface GenerateRssOptions {
  events: FeedEvent[];
  /** URL pública do painel (opcional); sem ela os links são omitidos. */
  baseUrl?: string | null;
  /** Data de geração (ISO), usada em `lastBuildDate`. */
  now: string;
  /** Domínio do filtro, só para o título do canal. */
  domain?: string | null;
}

export function generateRss(options: GenerateRssOptions): string {
  const base = (options.baseUrl ?? "").replace(/\/+$/, "");
  const title = options.domain != null ? `DomainHunter: ${options.domain}` : "DomainHunter: eventos";
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0">',
    "<channel>",
    `<title>${escapeXml(title)}</title>`,
    "<description>Eventos recentes dos domínios monitorados pelo DomainHunter.</description>",
  ];
  if (base !== "") lines.push(`<link>${escapeXml(base)}/</link>`);
  lines.push("<language>pt-BR</language>", `<lastBuildDate>${toRfc822(options.now)}</lastBuildDate>`);
  for (const event of options.events.slice(0, RSS_MAX_ITEMS)) {
    lines.push("<item>", `<title>${escapeXml(rssEventTitle(event))}</title>`);
    if (base !== "") {
      lines.push(`<link>${escapeXml(`${base}/domains/${encodeURIComponent(event.domainWatchId)}`)}</link>`);
    }
    lines.push(
      `<guid isPermaLink="false">${escapeXml(event.id)}</guid>`,
      `<pubDate>${toRfc822(event.occurredAt)}</pubDate>`,
      `<description>${escapeXml(describe(event))}</description>`,
      "</item>",
    );
  }
  lines.push("</channel>", "</rss>");
  return `${lines.join("\n")}\n`;
}

/**
 * iCalendar (RFC 5545) export of expiration and release dates.
 *
 * Pure function: takes the active domain watches (plus their release
 * processes) and returns `text/calendar` content. Removed (soft-deleted)
 * domains are skipped; paused ones are included. UIDs are stable so calendar
 * clients update events instead of duplicating them.
 */
import type { DomainWatch } from "../entities/domain-watch.ts";
import type { ReleaseProcess } from "../entities/release-process.ts";

export interface CalendarDomainInput {
  watch: DomainWatch;
  releaseProcess?: ReleaseProcess | null;
}

export interface GenerateCalendarOptions {
  domains: CalendarDomainInput[];
  /** Lead times (days) that each add a VALARM to the expiration event. */
  noticeDays: readonly number[];
  /** Timestamp used for DTSTAMP (ISO-8601). */
  now: string;
}

const MAX_LINE_OCTETS = 75;
const PRODID = "-//DomainHunter//Calendario de dominios//PT-BR";

export function escapeIcalText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

/** Fold a content line at 75 octets; continuation lines start with a space. */
export function foldIcalLine(line: string): string {
  if (Buffer.byteLength(line, "utf8") <= MAX_LINE_OCTETS) return line;
  const parts: string[] = [];
  let current = "";
  let currentBytes = 0;
  let limit = MAX_LINE_OCTETS;
  for (const char of line) {
    const bytes = Buffer.byteLength(char, "utf8");
    if (currentBytes + bytes > limit) {
      parts.push(current);
      current = "";
      currentBytes = 0;
      limit = MAX_LINE_OCTETS - 1; // leading space counts
    }
    current += char;
    currentBytes += bytes;
  }
  parts.push(current);
  return parts.map((part, index) => (index === 0 ? part : ` ${part}`)).join("\r\n");
}

const CALENDAR_TIME_ZONE = "America/Sao_Paulo";

const civilDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: CALENDAR_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/** Civil date (YYYYMMDD) of an instant in the America/Sao_Paulo time zone. */
function civilDate(ms: number): string {
  return civilDateFormat.format(new Date(ms)).replace(/-/g, "");
}

function icalDate(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  return civilDate(ms);
}

function nextDay(iso: string): string | null {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  // Add one day to the civil date (not to the instant) to stay DST-safe.
  const today = civilDate(ms);
  const next = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(4, 6)) - 1, Number(today.slice(6, 8)) + 1),
  );
  return next.toISOString().slice(0, 10).replace(/-/g, "");
}

function icalDateTimeUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

function allDayEvent(
  uid: string,
  dtstamp: string,
  date: string,
  summary: string,
  description: string,
  alarms: readonly number[],
): string[] | null {
  const start = icalDate(date);
  const end = nextDay(date);
  if (start == null || end == null) return null;
  const lines = [
    "BEGIN:VEVENT",
    `UID:${uid}`,
    `DTSTAMP:${dtstamp}`,
    `DTSTART;VALUE=DATE:${start}`,
    `DTEND;VALUE=DATE:${end}`,
    `SUMMARY:${escapeIcalText(summary)}`,
    `DESCRIPTION:${escapeIcalText(description)}`,
    "TRANSP:TRANSPARENT",
  ];
  for (const days of alarms) {
    lines.push(
      "BEGIN:VALARM",
      "ACTION:DISPLAY",
      `DESCRIPTION:${escapeIcalText(summary)}`,
      `TRIGGER:-P${days}D`,
      "END:VALARM",
    );
  }
  lines.push("END:VEVENT");
  return lines;
}

export function generateCalendar(options: GenerateCalendarOptions): string {
  const dtstamp = icalDateTimeUtc(options.now);
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    `PRODID:${PRODID}`,
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "X-WR-CALNAME:DomainHunter",
  ];

  for (const { watch, releaseProcess } of options.domains) {
    if (watch.deletedAt != null) continue;
    const domain = watch.domain;

    if (watch.expirationAt != null) {
      const event = allDayEvent(
        `${watch.id}-expiracao@domainhunter`,
        dtstamp,
        watch.expirationAt,
        `Expira: ${domain}`,
        `Expiração do domínio ${domain}`,
        options.noticeDays,
      );
      if (event) lines.push(...event);
    }

    const candidatureStart =
      releaseProcess?.candidatureWindowStartAt ?? releaseProcess?.startAt ?? watch.releaseStartAt;
    if (candidatureStart != null) {
      const event = allDayEvent(
        `${watch.id}-liberacao-candidatura@domainhunter`,
        dtstamp,
        candidatureStart,
        `Liberação: candidaturas de ${domain}`,
        `Início da janela de candidatura do domínio ${domain} no Registro.br`,
        [],
      );
      if (event) lines.push(...event);
    }

    if (releaseProcess?.publicationAt != null) {
      const event = allDayEvent(
        `${watch.id}-liberacao-publicacao@domainhunter`,
        dtstamp,
        releaseProcess.publicationAt,
        `Liberação: resultado de ${domain}`,
        `Publicação do resultado da liberação do domínio ${domain} no Registro.br`,
        [],
      );
      if (event) lines.push(...event);
    }
  }

  lines.push("END:VCALENDAR");
  return lines.map(foldIcalLine).join("\r\n") + "\r\n";
}

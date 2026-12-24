/**
 * Resumo semanal por e-mail: funções puras (configuração, semana ISO,
 * horário de envio e montagem do assunto/corpo). Sem acesso a banco nem rede.
 */

export const DIGEST_TIME_ZONE = "America/Sao_Paulo";
export const DEFAULT_DIGEST_HOUR = 8;
/** Máximo de linhas por seção; o excedente vira "e mais N". */
export const DIGEST_SECTION_LIMIT = 30;

export interface DigestSchedule {
  /** 0 = domingo ... 6 = sábado (fuso America/Sao_Paulo). */
  day: number;
  /** 0 a 23 (fuso America/Sao_Paulo). */
  hour: number;
}

export interface DigestExpiration {
  domain: string;
  expirationAt: string;
  daysLeft: number;
  status: string;
}

export interface DigestRelease {
  domain: string;
  releaseStartAt: string;
  releaseEndAt: string | null;
  status: string;
}

export interface DigestStatusChange {
  domain: string;
  from: string | null;
  to: string | null;
  occurredAt: string;
}

export interface DigestFailedNotification {
  domain: string;
  channel: string;
  attempts: number;
  createdAt: string;
}

export interface WeeklyDigestData {
  generatedAt: string;
  expirations: DigestExpiration[];
  releases: DigestRelease[];
  statusChanges: DigestStatusChange[];
  countsByStatus: Record<string, number>;
  failedNotifications: DigestFailedNotification[];
}

export interface WeeklyDigestEmail {
  subject: string;
  text: string;
  html: string;
}

/**
 * Lê `DOMAINHUNTER_WEEKLY_DIGEST_DAY` e `_HOUR`. Ausente/vazio = desligado
 * (sem aviso). Valor inválido = desligado e `warn` é chamado.
 */
export function digestScheduleFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  warn: (message: string) => void = (m) => console.warn(m),
): DigestSchedule | null {
  const rawDay = env.DOMAINHUNTER_WEEKLY_DIGEST_DAY?.trim() ?? "";
  if (rawDay === "") return null;
  const day = Number(rawDay);
  if (!/^\d+$/.test(rawDay) || !Number.isInteger(day) || day < 0 || day > 6) {
    warn(
      "DOMAINHUNTER_WEEKLY_DIGEST_DAY inválido (use 0=domingo a 6=sábado): resumo semanal desligado.",
    );
    return null;
  }
  const rawHour = env.DOMAINHUNTER_WEEKLY_DIGEST_HOUR?.trim() ?? "";
  let hour = DEFAULT_DIGEST_HOUR;
  if (rawHour !== "") {
    hour = Number(rawHour);
    if (!/^\d+$/.test(rawHour) || !Number.isInteger(hour) || hour < 0 || hour > 23) {
      warn(
        "DOMAINHUNTER_WEEKLY_DIGEST_HOUR inválido (use 0 a 23): resumo semanal desligado.",
      );
      return null;
    }
  }
  return { day, hour };
}

/** O e-mail do resumo usa o mesmo SMTP e destinatário dos alertas. */
export function digestEmailConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const filled = (key: string): boolean => (env[key]?.trim() ?? "") !== "";
  return filled("DOMAINHUNTER_SMTP_HOST") && filled("DOMAINHUNTER_NOTIFICATION_EMAIL_TO");
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  /** 0 = domingo ... 6 = sábado. */
  weekday: number;
}

function localParts(instant: Date, timeZone: string): LocalParts {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(instant);
  const get = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year");
  const month = get("month");
  const day = get("day");
  return {
    year,
    month,
    day,
    hour: get("hour") % 24,
    weekday: new Date(Date.UTC(year, month - 1, day)).getUTCDay(),
  };
}

/** Semana ISO 8601 (`YYYY-Www`) da data local do instante em America/Sao_Paulo. */
export function isoWeekKey(instantIso: string, timeZone: string = DIGEST_TIME_ZONE): string {
  const local = localParts(new Date(instantIso), timeZone);
  const date = new Date(Date.UTC(local.year, local.month - 1, local.day));
  // A quinta-feira da semana define o ano ISO.
  const dayNumber = date.getUTCDay() === 0 ? 7 : date.getUTCDay();
  date.setUTCDate(date.getUTCDate() + 4 - dayNumber);
  const isoYear = date.getUTCFullYear();
  const yearStart = Date.UTC(isoYear, 0, 1);
  const week = Math.ceil(((date.getTime() - yearStart) / 86_400_000 + 1) / 7);
  return `${isoYear}-W${String(week).padStart(2, "0")}`;
}

/** Verdadeiro quando, no fuso do resumo, é o dia agendado e a hora já chegou. */
export function isDigestDue(
  instantIso: string,
  schedule: DigestSchedule,
  timeZone: string = DIGEST_TIME_ZONE,
): boolean {
  const local = localParts(new Date(instantIso), timeZone);
  return local.weekday === schedule.day && local.hour >= schedule.hour;
}

export function escapeDigestHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: DIGEST_TIME_ZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(d);
}

interface Section {
  title: string;
  lines: string[];
  more: number;
  empty: string;
}

function section(title: string, all: string[], empty: string): Section {
  return {
    title,
    lines: all.slice(0, DIGEST_SECTION_LIMIT),
    more: Math.max(0, all.length - DIGEST_SECTION_LIMIT),
    empty,
  };
}

/** Monta assunto e corpo (texto e HTML escapado) do resumo semanal. */
export function buildWeeklyDigest(data: WeeklyDigestData): WeeklyDigestEmail {
  const total = Object.values(data.countsByStatus).reduce((a, b) => a + b, 0);
  const sections: Section[] = [
    section(
      "Próximas expirações (30 dias)",
      data.expirations.map((e) => `${e.domain} — expira em ${formatDate(e.expirationAt)} (${e.daysLeft} dia(s)) [${e.status}]`),
      "Nenhuma expiração nos próximos 30 dias.",
    ),
    section(
      "Próximas liberações e janelas",
      data.releases.map((r) => {
        const end = r.releaseEndAt != null ? ` a ${formatDate(r.releaseEndAt)}` : "";
        return `${r.domain} — janela de ${formatDate(r.releaseStartAt)}${end} [${r.status}]`;
      }),
      "Nenhuma liberação ou janela prevista.",
    ),
    section(
      "Mudanças de estado na semana",
      data.statusChanges.map(
        (c) => `${c.domain} — ${c.from ?? "?"} → ${c.to ?? "?"} (${formatDate(c.occurredAt)})`,
      ),
      "Nenhum domínio mudou de estado.",
    ),
    section(
      "Notificações com falha",
      data.failedNotifications.map(
        (n) => `${n.domain} — canal ${n.channel}, ${n.attempts} tentativa(s) (${formatDate(n.createdAt)})`,
      ),
      "Nenhuma notificação falhou.",
    ),
  ];
  const counts = Object.entries(data.countsByStatus)
    .filter(([, n]) => n > 0)
    .sort(([a], [b]) => a.localeCompare(b));

  const subject = `[DomainHunter] Resumo semanal — ${total} domínio(s) monitorado(s)`;

  const textParts: string[] = ["DomainHunter — resumo semanal", `Gerado em ${formatDate(data.generatedAt)}`, ""];
  textParts.push("Domínios por estado");
  if (counts.length === 0) textParts.push("  Nenhum domínio monitorado.");
  for (const [status, n] of counts) textParts.push(`  ${status}: ${n}`);
  for (const s of sections) {
    textParts.push("", s.title);
    if (s.lines.length === 0) textParts.push(`  ${s.empty}`);
    for (const line of s.lines) textParts.push(`  - ${line}`);
    if (s.more > 0) textParts.push(`  ... e mais ${s.more}`);
  }
  textParts.push("", "Acesse o painel para mais detalhes.");

  const htmlParts: string[] = [
    "<h2>DomainHunter — resumo semanal</h2>",
    `<p>Gerado em ${escapeDigestHtml(formatDate(data.generatedAt))}</p>`,
    "<h3>Domínios por estado</h3>",
  ];
  if (counts.length === 0) {
    htmlParts.push("<p>Nenhum domínio monitorado.</p>");
  } else {
    htmlParts.push(
      "<table>",
      ...counts.map(
        ([status, n]) =>
          `  <tr><th align="left">${escapeDigestHtml(status)}</th><td>${n}</td></tr>`,
      ),
      "</table>",
    );
  }
  for (const s of sections) {
    htmlParts.push(`<h3>${escapeDigestHtml(s.title)}</h3>`);
    if (s.lines.length === 0) {
      htmlParts.push(`<p>${escapeDigestHtml(s.empty)}</p>`);
    } else {
      htmlParts.push("<ul>", ...s.lines.map((l) => `  <li>${escapeDigestHtml(l)}</li>`));
      if (s.more > 0) htmlParts.push(`  <li>… e mais ${s.more}</li>`);
      htmlParts.push("</ul>");
    }
  }
  htmlParts.push("<p>Acesse o painel para mais detalhes.</p>");

  return { subject, text: textParts.join("\n"), html: htmlParts.join("\n") };
}

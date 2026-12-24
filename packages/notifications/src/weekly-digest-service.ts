/**
 * Serviço do resumo semanal: decide se é hora (relógio injetável), reserva a
 * semana ISO antes de enviar (idempotência entre ciclos e processos) e libera
 * a reserva com espera crescente quando o envio falha. Segredos nunca entram
 * nos logs: só a mensagem de erro do provedor, truncada.
 */
import {
  buildWeeklyDigest,
  isDigestDue,
  isoWeekKey,
  type DigestSchedule,
  type WeeklyDigestData,
  type WeeklyDigestRepository,
} from "@domainhunter/domain-core";
import type { EmailProvider } from "./email-provider.ts";
import { webhookBackoffMs } from "./notification-service.ts";

export interface WeeklyDigestServiceDeps {
  repository: WeeklyDigestRepository;
  /** Reúne os dados do resumo (consultas ao banco). */
  collect: (nowIso: string) => WeeklyDigestData;
  email: EmailProvider | null;
  emailTo: string | null;
  /** Null = envio automático desligado (o envio manual continua possível). */
  schedule: DigestSchedule | null;
  clock?: () => string;
  log?: (message: string) => void;
}

export type DigestRunResult =
  | { status: "sent"; weekKey: string }
  | { status: "failed"; weekKey: string; error: string }
  | { status: "skipped"; reason: "disabled" | "no_email" | "not_due" | "already_reserved" };

export interface WeeklyDigestService {
  /** Chamado a cada ciclo do worker: envia o resumo da semana se for hora e ainda não foi enviado. */
  runDue(): Promise<DigestRunResult>;
  /** Envio imediato (teste manual): não consome nem reserva a semana ISO. */
  sendNow(): Promise<DigestRunResult>;
  /** Atende pedidos feitos por `POST /digest/send`. */
  runManualRequests(): Promise<DigestRunResult | null>;
}

export function createWeeklyDigestService(deps: WeeklyDigestServiceDeps): WeeklyDigestService {
  const clock = deps.clock ?? (() => new Date().toISOString());
  const log = deps.log ?? ((m: string) => console.warn(m));
  const emailReady = deps.email != null && deps.emailTo != null && deps.emailTo.length > 0;

  async function deliver(nowIso: string): Promise<void> {
    const mail = buildWeeklyDigest(deps.collect(nowIso));
    await deps.email!.send({ to: deps.emailTo!, subject: mail.subject, text: mail.text, html: mail.html });
  }

  function errorMessage(error: unknown): string {
    return (error instanceof Error ? error.message : String(error)).slice(0, 300);
  }

  async function runDue(): Promise<DigestRunResult> {
    if (deps.schedule == null) return { status: "skipped", reason: "disabled" };
    if (!emailReady) return { status: "skipped", reason: "no_email" };
    const nowIso = clock();
    if (!isDigestDue(nowIso, deps.schedule)) return { status: "skipped", reason: "not_due" };
    const weekKey = isoWeekKey(nowIso);
    if (!deps.repository.reserve(weekKey, nowIso)) return { status: "skipped", reason: "already_reserved" };
    try {
      await deliver(nowIso);
      deps.repository.markSent(weekKey, clock());
      return { status: "sent", weekKey };
    } catch (error) {
      const message = errorMessage(error);
      const attempts = deps.repository.attemptsOf(weekKey);
      const next = new Date(Date.parse(clock()) + webhookBackoffMs(attempts)).toISOString();
      deps.repository.release(weekKey, message, next);
      log(`resumo semanal ${weekKey}: falha no envio (tentativa ${attempts}): ${message}`);
      return { status: "failed", weekKey, error: message };
    }
  }

  async function sendNow(): Promise<DigestRunResult> {
    if (!emailReady) return { status: "skipped", reason: "no_email" };
    const nowIso = clock();
    const weekKey = isoWeekKey(nowIso);
    try {
      await deliver(nowIso);
      return { status: "sent", weekKey };
    } catch (error) {
      const message = errorMessage(error);
      log(`resumo semanal (envio manual): falha no envio: ${message}`);
      return { status: "failed", weekKey, error: message };
    }
  }

  async function runManualRequests(): Promise<DigestRunResult | null> {
    if (!emailReady) return null;
    // Reivindica antes de enviar: dois workers nunca atendem o mesmo pedido.
    if (deps.repository.claimManualRequests(clock()) === 0) return null;
    return sendNow();
  }

  return { runDue, sendNow, runManualRequests };
}

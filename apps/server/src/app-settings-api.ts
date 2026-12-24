/**
 * Implementação de `/app-settings` sobre o SQLite: lê e grava as configurações
 * editáveis e envia o e-mail de teste. Nada aqui devolve ou registra segredos:
 * a senha SMTP vem só do ambiente e é removida de qualquer mensagem de erro.
 */
import {
  appSecretsStatus,
  applyAppSettings,
  describeAppSettings,
  effectiveEnv,
  type Database,
} from "@domainhunter/domain-core";
import { smtpConfigFromEnv, SmtpEmailProvider, type EmailProvider, type SmtpEmailConfig } from "@domainhunter/notifications";
import type { AppSettingsApi, TestEmailOutcome } from "./http/app.ts";

const SEND_TIMEOUT_MS = 20_000;

export interface AppSettingsApiOptions {
  db: Database;
  env?: NodeJS.ProcessEnv;
  /** Cria o provedor de envio (padrão: SMTP real). Injetável nos testes. */
  emailProvider?: (config: SmtpEmailConfig) => EmailProvider;
  sendTimeoutMs?: number;
}

/** Remove valores secretos da mensagem e a limita a 200 caracteres. */
export function scrubError(message: string, secrets: readonly (string | undefined)[]): string {
  let out = message;
  for (const secret of secrets) {
    if (secret != null && secret !== "") out = out.split(secret).join("***");
  }
  return out.replace(/\s+/g, " ").slice(0, 200);
}

export function createAppSettingsApi(options: AppSettingsApiOptions): AppSettingsApi {
  const env = options.env ?? process.env;
  const makeProvider = options.emailProvider ?? ((config: SmtpEmailConfig) => new SmtpEmailProvider(config));
  const timeoutMs = options.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  return {
    list: () => describeAppSettings(options.db, env),
    secrets: () => appSecretsStatus(env),
    apply: (patch) => applyAppSettings(options.db, patch),
    async sendTestEmail(): Promise<TestEmailOutcome> {
      const current = effectiveEnv(options.db, env);
      const config = smtpConfigFromEnv(current);
      const to = current.DOMAINHUNTER_NOTIFICATION_EMAIL_TO?.trim() ?? "";
      if (config == null || to === "") return { status: "incomplete" };
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          makeProvider(config).send({
            to,
            subject: "DomainHunter: e-mail de teste",
            text: "Este é um e-mail de teste do DomainHunter. Se você o recebeu, o envio por SMTP está funcionando.",
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error("tempo esgotado ao falar com o servidor SMTP")), timeoutMs);
          }),
        ]);
        return { status: "sent" };
      } catch (error) {
        const raw = error instanceof Error ? error.message : "falha desconhecida";
        return {
          status: "failed",
          message: scrubError(raw, [config.pass, config.user, env.DOMAINHUNTER_SMTP_PASS]) || "Falha ao enviar o e-mail de teste.",
        };
      } finally {
        if (timer != null) clearTimeout(timer);
      }
    },
  };
}

/**
 * Notification settings page (RF-021, LEX-28, technical plan §9/§11).
 *
 * Server-rendered form to configure the alert email address and the
 * expiration notice lead time (antecedência). Reads current settings from the
 * API and saves them via a POST handled by the web server (which proxies to
 * PUT /settings).
 */
import type { AppSettingsDto, NotificationSettingsDto } from "./api.ts";
import { renderAppSections } from "./app-settings-section.ts";
import { escapeHtml, pageShell } from "./design-system.ts";

export interface SettingsPageProps {
  /** Current settings; null signals the loading state. */
  settings: NotificationSettingsDto | null;
  /** Base URL used to build the form action target. */
  actionBase: string;
  /** Optional success/notice message. */
  notice?: string | null;
  /** Optional error message rendered on top. */
  error?: string | null;
  /** Previously submitted email to keep in the field after an error. */
  value?: string;
  /** Previously submitted lead times text, kept after a validation error. */
  daysValue?: string;
  /** Configurações editáveis; `undefined` omite as seções, `null` mostra erro de carregamento. */
  appSettings?: AppSettingsDto | null;
  /** Valores enviados no formulário, mantidos após erro de validação. */
  appValues?: Record<string, string>;
  /** Mensagens de validação por chave. */
  appErrors?: Record<string, string>;
}

export function renderSettingsPage(props: SettingsPageProps): string {
  const { settings, actionBase } = props;
  const notice = props.notice ?? null;
  const error = props.error ?? null;
  const noticeText =
    notice === "saved"
      ? "Configurações salvas."
      : notice === "digest-queued"
        ? "Resumo semanal na fila: o e-mail chega em instantes."
        : notice === "app-saved"
          ? "Configurações salvas."
          : notice === "app-reset"
            ? "Valor restaurado para o do ambiente."
            : notice === "app-unchanged"
              ? "Nada foi alterado."
              : notice === "test-email-sent"
                ? "E-mail de teste enviado. Confira a caixa de entrada do destinatário."
                : notice === "digest-no-email"
                  ? null
                  : notice;
  const digestError =
    notice === "digest-no-email"
      ? "Configure o SMTP e o destinatário (seção E-mail desta página, ou DOMAINHUNTER_NOTIFICATION_EMAIL_TO) para enviar o resumo."
      : null;

  let content: string;
  if (settings == null) {
    content = `<div class="loading" data-testid="settings-loading">Carregando configurações…</div>`;
  } else {
    const emailValue = escapeHtml(
      props.value ?? settings.notificationEmail ?? "",
    );
    content = `
  <form method="post" action="${escapeHtml(actionBase)}/settings" class="settings" data-testid="settings-form">
    <label>
      <span>E-mail para alertas</span>
      <input type="email" name="notificationEmail" value="${emailValue}" placeholder="alertas@exemplo.com.br" autocomplete="email" />
      <span class="field-hint">Deixe em branco para desativar alertas por e-mail (RNF-010).</span>
    </label>
    <label>
      <span>Antecedências dos avisos de expiração (dias)</span>
      <input type="text" name="expirationNoticeDays" inputmode="numeric" pattern="[0-9 ,]+" value="${escapeHtml(props.daysValue ?? settings.expirationNoticeDaysList.join(", "))}" placeholder="90, 30, 7, 2" required />
      <span class="field-hint">Dias antes da expiração em que você quer ser avisado, separados por vírgula (até 10, sem repetir; RF-021).</span>
    </label>
    <button type="submit" class="button" data-testid="settings-save">Salvar configurações</button>
  </form>`;
  }

  const notices =
    (noticeText != null
      ? `<div class="notice notice--ok">${escapeHtml(noticeText)}</div>`
      : "") +
    (error != null || digestError != null
      ? `<div class="notice notice--error" data-testid="settings-error">${escapeHtml(error ?? digestError ?? "")}</div>`
      : "");

  const digestHeading = props.appSettings === undefined ? "<h2>Resumo semanal</h2>" : "";
  const digestForm = `<form method="post" action="${escapeHtml(actionBase)}/settings/digest" class="settings" data-testid="digest-form">
    ${digestHeading}
    <p class="field-hint">Envia agora, por e-mail, o resumo com expirações, janelas, mudanças de estado, contagem por estado e falhas de notificação. O envio automático semanal é configurado na seção Resumo semanal.</p>
    <button type="submit" class="button" data-testid="digest-send">Enviar resumo agora</button>
  </form>`;

  const body = `
  <header class="page-head">
    <a class="back" href="${escapeHtml(actionBase)}/domains">← Domínios</a>
    <h1>Configurações de alertas</h1>
  </header>
  ${notices}
  ${content}
  ${renderAppSections({ appSettings: props.appSettings, actionBase, ...(props.appValues ? { appValues: props.appValues } : {}), ...(props.appErrors ? { appErrors: props.appErrors } : {}), digestForm })}
  <p class="field-hint"><a href="${escapeHtml(actionBase)}/settings/tokens" data-testid="tokens-link">Gerenciar tokens de API</a></p>`;

  return pageShell({
    title: "DomainHunter — Configurações",
    active: "settings",
    actionBase,
    narrow: true,
    body,
  });
}

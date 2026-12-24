/**
 * Seções de configuração editável de `/settings` (resumo semanal, e-mail,
 * monitoramento, geral) e a caixa de segredos do ambiente. Cada campo mostra
 * a origem do valor e permite voltar ao ambiente. Segredos só aparecem como
 * "configurado" ou "não configurado".
 */
import type { AppSecretDto, AppSettingDto, AppSettingsDto } from "./api.ts";
import { escapeHtml } from "./design-system.ts";

const SECTIONS: { id: AppSettingDto["section"]; title: string; intro: string }[] = [
  {
    id: "digest",
    title: "Resumo semanal",
    intro:
      "Envio automático do resumo por e-mail, no fuso America/Sao_Paulo. Sem dia definido, o envio automático fica desligado (o botão \"Enviar resumo agora\" continua disponível).",
  },
  {
    id: "email",
    title: "E-mail",
    intro:
      "Servidor SMTP e destinatário usados nos alertas e no resumo semanal. A senha do SMTP só pode ser definida no ambiente.",
  },
  {
    id: "monitoring",
    title: "Monitoramento (DNS e SSL)",
    intro: "Consultas periódicas de DNS e do certificado SSL dos domínios ativos. Valem para o servidor e para o worker.",
  },
  { id: "general", title: "Geral", intro: "Opções gerais do painel." },
];

const SOURCE_LABEL: Record<AppSettingDto["source"], string> = {
  db: "definido aqui",
  env: "vindo do ambiente",
  default: "padrão",
};

const WEEKDAYS = ["Domingo", "Segunda-feira", "Terça-feira", "Quarta-feira", "Quinta-feira", "Sexta-feira", "Sábado"];

export function settingText(value: AppSettingDto["value"]): string {
  return value == null ? "" : String(value);
}

export interface AppSectionsProps {
  /** `undefined`: não mostrar; `null`: falha ao carregar. */
  appSettings: AppSettingsDto | null | undefined;
  actionBase: string;
  /** Valores enviados (mantidos após erro de validação), por chave. */
  appValues?: Record<string, string>;
  /** Mensagens de validação por chave. */
  appErrors?: Record<string, string>;
  /** Formulário "Enviar resumo agora" (exibido na seção do resumo semanal). */
  digestForm: string;
}

function renderField(setting: AppSettingDto, props: AppSectionsProps): string {
  const original = settingText(setting.value);
  const shown = props.appValues?.[setting.key] ?? original;
  const name = escapeHtml(setting.key);
  const id = `app-${name}`;
  const error = props.appErrors?.[setting.key];
  let control: string;
  if (setting.type === "bool") {
    control = `<select id="${id}" name="${name}">
        <option value="true"${shown === "true" ? " selected" : ""}>Ligado</option>
        <option value="false"${shown !== "true" ? " selected" : ""}>Desligado</option>
      </select>`;
  } else if (setting.key === "weekly_digest_day") {
    control = `<select id="${id}" name="${name}">
        <option value=""${shown === "" ? " selected" : ""}>Desligado</option>
        ${WEEKDAYS.map((day, i) => `<option value="${i}"${shown === String(i) ? " selected" : ""}>${day}</option>`).join("")}
      </select>`;
  } else if (setting.type === "int") {
    control = `<input id="${id}" type="number" name="${name}" value="${escapeHtml(shown)}" step="1" inputmode="numeric" />`;
  } else {
    const type = setting.key === "public_url" ? "url" : setting.key === "notification_email_to" ? "email" : "text";
    control = `<input id="${id}" type="${type}" name="${name}" value="${escapeHtml(shown)}" autocomplete="off" />`;
  }
  const canReset = setting.source === "db";
  return `
    <div class="app-field" data-testid="field-${name}">
      <label for="${id}"><span>${escapeHtml(setting.label)}</span></label>
      ${control}
      <input type="hidden" name="orig_${name}" value="${escapeHtml(original)}" />
      <span class="field-hint">${escapeHtml(setting.description)}</span>
      <span class="field-hint">Origem: <strong data-testid="source-${name}">${SOURCE_LABEL[setting.source]}</strong> · variável <code>${escapeHtml(setting.envVar)}</code></span>
      ${error != null ? `<span class="notice notice--error" data-testid="error-${name}">${escapeHtml(error)}</span>` : ""}
      <button type="submit" name="reset" value="${name}" formnovalidate class="button button--ghost" data-testid="reset-${name}"${canReset ? "" : " disabled"}>Restaurar padrão do ambiente</button>
    </div>`;
}

function renderSecrets(secrets: AppSecretDto[]): string {
  const rows = secrets
    .map(
      (s) =>
        `<li data-testid="secret-${escapeHtml(s.envVar)}"><code>${escapeHtml(s.envVar)}</code> (${escapeHtml(s.label)}): <strong>${s.configured ? "configurado" : "não configurado"}</strong></li>`,
    )
    .join("");
  return `
  <section class="settings-box" data-testid="secrets-box">
    <h2>Segredos configurados no ambiente</h2>
    <p class="field-hint">Senhas, tokens e webhooks ficam só nas variáveis de ambiente do servidor e do worker: nunca são salvos no banco nem exibidos aqui. A lista informa apenas se cada um está configurado.</p>
    <ul class="field-hint">${rows}</ul>
  </section>`;
}

/** HTML das seções editáveis + caixa de segredos (vazio quando `appSettings` é indefinido). */
export function renderAppSections(props: AppSectionsProps): string {
  const base = escapeHtml(props.actionBase);
  if (props.appSettings === undefined) return props.digestForm;
  if (props.appSettings === null) {
    return `<div class="notice notice--error" data-testid="app-settings-error">Não foi possível carregar as configurações do painel.</div>
  ${props.digestForm}`;
  }
  const { settings, secrets } = props.appSettings;
  const parts: string[] = [];
  for (const section of SECTIONS) {
    const fields = settings.filter((s) => s.section === section.id);
    const extra =
      section.id === "digest"
        ? props.digestForm
        : section.id === "email"
          ? `<form method="post" action="${base}/settings/app/test-email" class="settings" data-testid="test-email-form">
    <p class="field-hint">Envia um e-mail de teste ao destinatário salvo, usando o servidor SMTP salvo e a senha do ambiente.</p>
    <button type="submit" class="button" data-testid="test-email-send">Enviar e-mail de teste</button>
  </form>`
          : "";
    if (fields.length === 0) {
      if (extra !== "") parts.push(extra);
      continue;
    }
    parts.push(`
  <form method="post" action="${base}/settings/app" class="settings" data-testid="app-section-${section.id}">
    <h2>${escapeHtml(section.title)}</h2>
    <p class="field-hint">${escapeHtml(section.intro)}</p>
    <input type="hidden" name="section" value="${section.id}" />
    ${fields.map((f) => renderField(f, props)).join("")}
    <button type="submit" class="button" data-testid="save-${section.id}">Salvar ${escapeHtml(section.title.toLowerCase())}</button>
  </form>
  ${extra}`);
  }
  parts.push(renderSecrets(secrets));
  return parts.join("\n");
}

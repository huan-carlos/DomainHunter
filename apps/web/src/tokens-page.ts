/**
 * API tokens page (`/settings/tokens`): list, create and revoke tokens.
 *
 * The plain token is shown exactly once, right after creation, in the
 * response to the creating POST (never in a redirect/query string, never
 * stored). Listings only carry the identification prefix. All text is escaped.
 */
import type { ApiTokenDto } from "./api.ts";
import { escapeHtml, pageShell } from "./design-system.ts";

export interface TokensPageProps {
  /** Existing tokens; null signals that loading failed. */
  tokens: ApiTokenDto[] | null;
  actionBase: string;
  notice?: string | null;
  error?: string | null;
  /** Token just created, displayed once. */
  createdToken?: { name: string; token: string } | null;
  /** Previously submitted name, kept after a validation error. */
  nameValue?: string;
}

function formatDate(value: string | null): string {
  return value == null ? "—" : value.replace("T", " ").slice(0, 16) + " UTC";
}

function statusOf(token: ApiTokenDto, nowMs: number): string {
  if (token.revokedAt != null) return "Revogado";
  if (token.expiresAt != null && Date.parse(token.expiresAt) <= nowMs) return "Expirado";
  return "Ativo";
}

export function renderTokensPage(props: TokensPageProps & { nowMs?: number }): string {
  const { actionBase } = props;
  const nowMs = props.nowMs ?? Date.now();
  const base = escapeHtml(actionBase);
  const noticeText =
    props.notice === "revoked" ? "Token revogado." : null;

  const created = props.createdToken;
  const createdBlock =
    created != null
      ? `<section class="notice notice--ok" data-testid="token-created">
    <p><strong>Token "${escapeHtml(created.name)}" criado.</strong> Copie agora: ele é exibido <strong>somente esta vez</strong> e não pode ser recuperado depois.</p>
    <p><code id="new-token" data-testid="token-value">${escapeHtml(created.token)}</code></p>
    <p><button type="button" class="button" data-copy-target="new-token" data-testid="token-copy">Copiar token</button></p>
  </section>`
      : "";

  let list: string;
  if (props.tokens == null) {
    list = `<div class="loading">Não foi possível carregar os tokens.</div>`;
  } else if (props.tokens.length === 0) {
    list = `<p class="muted" data-testid="tokens-empty">Nenhum token criado.</p>`;
  } else {
    const rows = props.tokens
      .map((t) => {
        const status = statusOf(t, nowMs);
        const revoke =
          t.revokedAt == null
            ? `<form method="post" action="${base}/settings/tokens/${encodeURIComponent(t.id)}/revoke">
          <button type="submit" class="button" data-testid="token-revoke">Revogar</button>
        </form>`
            : "";
        return `<tr data-testid="token-row">
      <td>${escapeHtml(t.name)}</td>
      <td><code>${escapeHtml(t.prefix)}…</code></td>
      <td>${t.scope === "write" ? "Escrita" : "Leitura"}</td>
      <td>${escapeHtml(status)}</td>
      <td>${escapeHtml(formatDate(t.createdAt))}</td>
      <td>${escapeHtml(formatDate(t.expiresAt))}</td>
      <td>${escapeHtml(formatDate(t.lastUsedAt))}</td>
      <td>${revoke}</td>
    </tr>`;
      })
      .join("\n");
    list = `<div class="table-wrap"><table class="ledger" data-testid="tokens-table">
    <thead><tr><th>Nome</th><th>Prefixo</th><th>Escopo</th><th>Situação</th><th>Criado</th><th>Expira</th><th>Último uso</th><th></th></tr></thead>
    <tbody>
    ${rows}
    </tbody>
  </table></div>`;
  }

  const notices =
    (noticeText != null ? `<div class="notice notice--ok">${escapeHtml(noticeText)}</div>` : "") +
    (props.error != null
      ? `<div class="notice notice--error" data-testid="tokens-error">${escapeHtml(props.error)}</div>`
      : "");

  const body = `
  <header class="page-head">
    <a class="back" href="${base}/settings">← Configurações</a>
    <h1>Tokens de API</h1>
  </header>
  ${notices}
  ${createdBlock}
  <form method="post" action="${base}/settings/tokens" class="settings" data-testid="token-form">
    <label>
      <span>Nome</span>
      <input type="text" name="name" value="${escapeHtml(props.nameValue ?? "")}" maxlength="64" required placeholder="integração-ci" />
    </label>
    <label>
      <span>Escopo</span>
      <select name="scope">
        <option value="read">Leitura (somente GET)</option>
        <option value="write">Escrita (todos os métodos)</option>
      </select>
    </label>
    <label>
      <span>Validade (dias, opcional)</span>
      <input type="number" name="expiresInDays" min="1" max="3650" step="1" />
      <span class="field-hint">Em branco: o token não expira. Máximo de 50 tokens ativos.</span>
    </label>
    <button type="submit" class="button" data-testid="token-create">Criar token</button>
  </form>
  <h2>Tokens existentes</h2>
  ${list}`;

  const script = `<script>
document.addEventListener("click", function (event) {
  var button = event.target.closest("[data-copy-target]");
  if (!button) return;
  var el = document.getElementById(button.getAttribute("data-copy-target"));
  if (!el || !navigator.clipboard) return;
  navigator.clipboard.writeText(el.textContent || "").then(function () { button.textContent = "Copiado"; });
});
</script>`;

  return pageShell({
    title: "DomainHunter — Tokens de API",
    active: "settings",
    actionBase,
    narrow: true,
    body,
    script,
  });
}

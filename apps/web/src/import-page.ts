/**
 * Import page (`/domains/import`): paste a list (one domain per line or CSV)
 * or load a file into the field, submit, and read the per-item report.
 * File upload is done client-side (FileReader fills the textarea) so the
 * form stays a plain urlencoded POST.
 */
import type { ImportResultDto } from "./api.ts";
import { escapeHtml, pageShell, stamp } from "./design-system.ts";

export interface ImportPageProps {
  actionBase: string;
  value?: string;
  error?: string | null;
  results?: ImportResultDto[] | null;
  /** Subtracted from report line numbers (1 when a header was prepended). */
  lineOffset?: number;
}

/**
 * Convert pasted text into CSV for the API. A first line whose first cell is
 * `domain` is taken as a CSV header; otherwise each non-blank line is a
 * domain and the header is prepended (blank lines are kept so line numbers
 * still match, offset by one).
 */
export function toImportCsv(text: string): { csv: string; headerAdded: boolean } {
  const clean = text.startsWith("\uFEFF") ? text.slice(1) : text;
  const firstLine = clean.split(/\r?\n/).find((l) => l.trim() !== "") ?? "";
  const firstCell = (firstLine.split(/[,;]/)[0] ?? "").trim().replace(/^"|"$/g, "").toLowerCase();
  if (firstCell === "domain") return { csv: clean, headerAdded: false };
  const body = clean
    .split(/\r?\n/)
    .map((l) => l.trim())
    .map((l) => (l === "" ? "" : `"${l.replace(/"/g, '""')}"`))
    .join("\n");
  return { csv: `domain\n${body.replace(/\n+$/, "")}\n`, headerAdded: true };
}

const STATUS_LABEL = { created: "Criado", duplicate: "Duplicado", invalid: "Inválido" } as const;
const STATUS_TONE = { created: "green", duplicate: "blue", invalid: "amber" } as const;

function renderReport(results: ImportResultDto[], lineOffset: number): string {
  const count = (s: ImportResultDto["status"]): number => results.filter((r) => r.status === s).length;
  const rows = results
    .map(
      (r, i) => `<tr data-status="${r.status}">
        <td>${r.line != null ? r.line - lineOffset : i + 1}</td>
        <td>${escapeHtml(r.domain)}</td>
        <td>${stamp(STATUS_LABEL[r.status], STATUS_TONE[r.status])}</td>
        <td>${r.error != null ? escapeHtml(r.error) : ""}</td>
      </tr>`,
    )
    .join("\n");
  return `<section class="card" data-testid="import-report">
    <h2>Relatório</h2>
    <p class="summary">${count("created")} criado(s) · ${count("duplicate")} duplicado(s) · ${count("invalid")} inválido(s)</p>
    <div class="table-wrap"><table class="ledger">
      <thead><tr><th>Linha</th><th>Domínio</th><th>Resultado</th><th>Detalhe</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>`;
}

export function renderImportPage(props: ImportPageProps): string {
  const { actionBase } = props;
  const base = escapeHtml(actionBase);
  const error =
    props.error != null
      ? `<div class="notice notice--error" role="alert" data-testid="import-error">${escapeHtml(props.error)}</div>`
      : "";
  const report =
    props.results != null ? renderReport(props.results, props.lineOffset ?? 0) : "";
  const body = `
  <header class="page-head">
    <a class="back" href="${base}/domains">← Todos os domínios</a>
    <p class="eyebrow">Cadastro em lote</p>
    <h1>Importar domínios</h1>
  </header>
  ${error}
  <section class="card form-card">
    <p class="hint">Cole uma lista (um domínio por linha) ou um CSV com cabeçalho <code>domain</code> e, opcionalmente, <code>priority</code> e <code>monitoring_state</code>. Máximo de 1 MB.</p>
    <form method="post" action="${base}/domains/import" data-testid="import-form">
      <div class="field">
        <label for="list">Lista ou CSV</label>
        <textarea id="list" name="list" spellcheck="false" placeholder="exemplo.com.br&#10;outro.com.br" data-testid="import-list">${escapeHtml(props.value ?? "")}</textarea>
      </div>
      <div class="field">
        <label for="file">Ou carregue um arquivo (.csv, .txt)</label>
        <input id="file" type="file" accept=".csv,.txt,text/csv,text/plain" data-testid="import-file" />
      </div>
      <button type="submit" class="button" data-testid="import-submit">Importar</button>
    </form>
    <p class="calendar-export">
      <a class="button button--ghost" href="${base}/domains/export?format=csv">Exportar CSV</a>
      <a class="button button--ghost" href="${base}/domains/export?format=json">Exportar JSON</a>
    </p>
  </section>
  ${report}`;
  const script = `
  <script>
    (() => {
      const file = document.getElementById("file");
      const list = document.getElementById("list");
      if (!file || !list) return;
      file.addEventListener("change", () => {
        const f = file.files && file.files[0];
        if (!f) return;
        f.text().then((t) => { list.value = t; });
      });
    })();
  </script>`;
  return pageShell({
    title: "Importar domínios — DomainHunter",
    active: "domains",
    actionBase,
    narrow: true,
    body,
    script,
  });
}

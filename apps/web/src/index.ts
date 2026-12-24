/**
 * DomainHunter web server (LEX-26, technical plan §11).
 *
 * Serves the dashboard pages with simple server-side rendering (no SPA).
 * Reads the API through `@domainhunter/web`'s `createApiClient`; actions are
 * POSTs handled here that proxy to the API and redirect back to the page.
 *
 * Env:
 *   PORT                    — listen port (default 8080)
 *   DOMAINHUNTER_API_URL    — API base URL (default http://127.0.0.1:3000)
 *   REGISTRO_BR_URL         — official registrar flow URL (RF-032)
 *   DOMAINHUNTER_PASSWORD   — dashboard password; when set, every page except
 *                             /login and /logout requires a valid session
 */
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import {
  attachAccessLog,
  createEnvLogger,
  errorStack,
  noopLogger,
  type Logger,
} from "@domainhunter/domain-core";
import {
  ApiError,
  createApiClient,
  type ApiTokenDto,
  type AppSettingsDto,
  type DomainApiClient,
} from "./api.ts";
import {
  clearSessionCookie,
  deriveSecret,
  isAuthenticated,
  isSafeNextPath,
  issueSession,
  passwordMatches,
} from "./auth.ts";
import { validateBrDomain } from "./br-validation.ts";
import { renderErrorPage } from "./design-system.ts";
import { parseFilters, toListQuery } from "./domains.ts";
import { renderDomainPage } from "./domain-page.ts";
import { renderListPage } from "./list-page.ts";
import { renderImportPage, toImportCsv } from "./import-page.ts";
import { renderLoginPage } from "./login-page.ts";
import { parseNoticeDays } from "./notice-days.ts";
import { renderNotificationsPage } from "./notifications-page.ts";
import { renderPreferencesPage, rulesFromForm } from "./preferences-page.ts";
import { renderRegisterForm, renderRegisterResult } from "./register-page.ts";
import { renderSettingsPage } from "./settings-page.ts";
import { renderStatsPage } from "./stats-page.ts";
import { renderTokensPage } from "./tokens-page.ts";

export interface WebAppOptions {
  api: DomainApiClient;
  /** Logger estruturado (padrão: silencioso). */
  logger?: Logger;
  /** Same-origin prefix used to build action form targets. */
  actionBase?: string;
  /** Official registrar flow URL (RF-032). */
  registrarUrl?: string;
  /**
   * Dashboard password. When set, `/login` is served and every other route
   * requires a valid session cookie (see `auth.ts`).
   */
  authPassword?: string;
}

export interface WebApp {
  handle(req: IncomingMessage, res: ServerResponse): Promise<void>;
}

const MAX_BODY_BYTES = 16 * 1024;

function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    connection: "close",
  });
  res.end(html);
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { location, connection: "close" });
  res.end();
}

const MAX_IMPORT_FORM_BYTES = 3 * 1024 * 1024;

async function readFormBody(
  req: IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, string>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      const error = new Error("body too large");
      Object.assign(error, { code: "BODY_TOO_LARGE" });
      throw error;
    }
    chunks.push(buffer);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const params = new URLSearchParams(raw);
  const result: Record<string, string> = {};
  for (const [key, value] of params) {
    result[key] = value;
  }
  return result;
}

const MAX_BULK_FORM_BYTES = 128 * 1024;

/** Like `readFormBody` but keeps repeated fields (checkbox groups). */
async function readFormParams(
  req: IncomingMessage,
  maxBytes: number = MAX_BODY_BYTES,
): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    size += buffer.length;
    if (size > maxBytes) {
      const error = new Error("body too large");
      Object.assign(error, { code: "BODY_TOO_LARGE" });
      throw error;
    }
    chunks.push(buffer);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

/**
 * Defence in depth for state-changing form posts on top of the SameSite=Lax
 * session cookie: when the browser sends `Origin`, it must match `Host`.
 */
function isSameOrigin(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  if (origin == null || origin === "") return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function apiMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

/**
 * Build the web app handler. Defaults are wired from the environment so the
 * `npm start` path works out of the box; tests inject fakes.
 */
export function createWebApp(options: WebAppOptions): WebApp {
  const actionBase = (options.actionBase ?? "").replace(/\/+$/, "");
  const registrarUrl =
    options.registrarUrl ??
    process.env.REGISTRO_BR_URL ??
    "https://registro.br/dominio/";
  const authPassword = options.authPassword ?? null;
  const logger = options.logger ?? noopLogger;
  const authSecret = authPassword != null ? deriveSecret(authPassword) : null;

  return {
    async handle(req, res): Promise<void> {
      try {
        const url = new URL(req.url ?? "/", "http://localhost");
        const path = url.pathname.replace(/\/+$/, "") || "/";
        const method = req.method ?? "GET";

        const isLoginRoute = path === "/login";
        const isLogoutRoute = path === "/logout" && method === "POST";
        if (
          authSecret != null &&
          !isLoginRoute &&
          !isLogoutRoute &&
          !isAuthenticated(req.headers.cookie, authSecret, Date.now())
        ) {
          const next = `${url.pathname}${url.search}`;
          const target =
            next === "/" ? "/login" : `/login?next=${encodeURIComponent(next)}`;
          redirect(res, `${actionBase}${target}`);
          return;
        }

        if (method === "GET" && path === "/login") {
          if (authSecret == null) {
            redirect(res, `${actionBase}/`);
            return;
          }
          const rawNext = url.searchParams.get("next");
          const next =
            rawNext != null && isSafeNextPath(rawNext) ? rawNext : null;
          sendHtml(res, 200, renderLoginPage({ actionBase, next }));
          return;
        }

        if (method === "POST" && path === "/login") {
          if (authSecret == null) {
            redirect(res, `${actionBase}/`);
            return;
          }
          const form = await readFormBody(req);
          const password = form["password"] ?? "";
          const rawNext = form["next"] ?? "";
          const next =
            rawNext !== "" && isSafeNextPath(rawNext) ? rawNext : "/";
          if (authPassword != null && passwordMatches(password, authPassword)) {
            res.setHeader(
              "set-cookie",
              issueSession(authSecret, Date.now()).cookie,
            );
            logger.info("auth.login.success", { ip: req.socket.remoteAddress });
            redirect(res, `${actionBase}${next}`);
            return;
          }
          logger.warn("auth.login.failed", { ip: req.socket.remoteAddress });
          const nextAfterError = next === "/" ? null : next;
          sendHtml(
            res,
            401,
            renderLoginPage({
              actionBase,
              next: nextAfterError,
              error: "Senha incorreta. Tente novamente.",
            }),
          );
          return;
        }

        if (method === "POST" && path === "/logout") {
          res.setHeader("set-cookie", clearSessionCookie());
          logger.info("auth.logout");
          redirect(res, `${actionBase}/login`);
          return;
        }

        if (method === "GET" && path === "/") {
          const stats = await options.api.getStats();
          sendHtml(res, 200, renderStatsPage({ stats, actionBase }));
          return;
        }

        if (method === "GET" && path === "/domains/new") {
          sendHtml(res, 200, renderRegisterForm({ actionBase }));
          return;
        }

        if (method === "GET" && path === "/domains/import") {
          sendHtml(res, 200, renderImportPage({ actionBase }));
          return;
        }

        if (method === "POST" && path === "/domains/import") {
          let value = "";
          try {
            const form = await readFormBody(req, MAX_IMPORT_FORM_BYTES);
            value = form["list"] ?? "";
          } catch {
            sendHtml(
              res,
              413,
              renderImportPage({ actionBase, error: "Arquivo grande demais (máximo 1 MB)." }),
            );
            return;
          }
          if (value.trim() === "") {
            sendHtml(
              res,
              400,
              renderImportPage({ actionBase, value, error: "Cole uma lista ou carregue um arquivo." }),
            );
            return;
          }
          const { csv, headerAdded } = toImportCsv(value);
          try {
            const { results } = await options.api.importDomains(csv, "text/csv");
            sendHtml(
              res,
              200,
              renderImportPage({ actionBase, value, results, lineOffset: headerAdded ? 1 : 0 }),
            );
          } catch (error) {
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível importar os domínios. Tente novamente.";
            sendHtml(
              res,
              error instanceof ApiError && error.status >= 400 && error.status < 500 ? 400 : 502,
              renderImportPage({ actionBase, value, error: message }),
            );
          }
          return;
        }

        if (method === "GET" && path === "/domains/export") {
          const format = url.searchParams.get("format") === "json" ? "json" : "csv";
          try {
            const body = await options.api.exportDomains(format);
            res.writeHead(200, {
              "content-type":
                format === "csv" ? "text/csv; charset=utf-8" : "application/json; charset=utf-8",
              "content-disposition": `attachment; filename="domainhunter-domains.${format}"`,
              connection: "close",
            });
            res.end(body);
          } catch (error) {
            logger.error("domain.export.failed", { format, error });
            sendHtml(
              res,
              502,
              renderErrorPage("Exportação indisponível", "Não foi possível exportar os domínios."),
            );
          }
          return;
        }

        if (method === "POST" && path === "/domains") {
          const form = await readFormBody(req);
          const rawDomain = (form["domain"] ?? "").trim();
          const validation = validateBrDomain(rawDomain);
          if (!validation.valid) {
            logger.warn("domain.register.invalid_input", { input: rawDomain, reason: validation.message });
            sendHtml(
              res,
              400,
              renderRegisterForm({
                actionBase,
                value: rawDomain,
                error: validation.message,
              }),
            );
            return;
          }
          let outcome;
          logger.info("domain.register.requested", { domain: validation.normalized });
          try {
            outcome = await options.api.registerDomain(validation.normalized);
          } catch (error) {
            logger.error("domain.register.failed", {
              domain: validation.normalized,
              ...(error instanceof ApiError ? { apiStatus: error.status, apiCode: error.code } : {}),
              error,
            });
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível cadastrar o domínio. Tente novamente.";
            sendHtml(
              res,
              502,
              renderRegisterForm({
                actionBase,
                value: rawDomain,
                error: message,
              }),
            );
            return;
          }
          if (outcome.kind === "already_watched") {
            logger.info("domain.register.duplicate", { domain: outcome.domain });
            sendHtml(
              res,
              409,
              renderRegisterForm({
                actionBase,
                value: rawDomain,
                error: `O domínio ${outcome.domain} já está sendo monitorado.`,
              }),
            );
            return;
          }
          logger[outcome.result.initialCheck.succeeded ? "info" : "warn"]("domain.register.completed", {
            domain: validation.normalized,
            watchId: outcome.result.watch.id,
            whois: outcome.result.initialCheck.sources.whois,
            rdap: outcome.result.initialCheck.sources.rdap,
            isavail: outcome.result.initialCheck.sources.isavail,
          });
          sendHtml(
            res,
            201,
            renderRegisterResult({ ...outcome.result, actionBase }),
          );
          return;
        }

        if (method === "GET" && path === "/domains") {
          const filters = parseFilters(url.searchParams);
          const { domains } = await options.api.listDomains(toListQuery(filters));
          const filtered =
            filters.query !== "" ||
            filters.tags.length > 0 ||
            filters.status !== "all" ||
            filters.priority !== "all";
          // Tag options and the unfiltered total are best-effort: the list still renders without them.
          let allTags: string[] | undefined;
          try {
            allTags = await options.api.listTags();
          } catch {
            allTags = undefined;
          }
          let total = domains.length;
          if (filtered) {
            try {
              total = Math.max((await options.api.getStats()).totals.domains, domains.length);
            } catch {
              total = domains.length;
            }
          }
          let alertChannels: string[] | undefined;
          try {
            alertChannels = (await options.api.getNotificationPreferences()).channels;
          } catch {
            alertChannels = undefined;
          }
          const applied = Number(url.searchParams.get("applied"));
          const notice =
            url.searchParams.get("notice") === "alerts-set" && Number.isInteger(applied)
              ? `Alerta definido para ${applied} domínio(s).`
              : null;
          sendHtml(
            res,
            200,
            renderListPage({
              domains,
              total,
              ...(allTags != null ? { allTags } : {}),
              actionBase,
              filters,
              notice,
              ...(alertChannels != null ? { alertChannels } : {}),
            }),
          );
          return;
        }

        if (method === "GET" && path === "/calendar.ics") {
          const domainId = url.searchParams.get("domain");
          try {
            const calendar = await options.api.getCalendar(
              domainId != null && domainId !== "" ? domainId : undefined,
            );
            res.writeHead(200, {
              "content-type": "text/calendar; charset=utf-8",
              "content-disposition": 'attachment; filename="domainhunter.ics"',
              connection: "close",
            });
            res.end(calendar);
          } catch (error) {
            const status = error instanceof ApiError && error.status === 404 ? 404 : 502;
            sendHtml(
              res,
              status,
              renderErrorPage(
                "Calendário indisponível",
                "Não foi possível gerar o calendário.",
              ),
            );
          }
          return;
        }

        if (method === "GET" && path === "/events.rss") {
          const domainId = url.searchParams.get("domain");
          try {
            const feed = await options.api.getEventsRss(
              domainId != null && domainId !== "" ? domainId : undefined,
            );
            res.writeHead(200, {
              "content-type": "application/rss+xml; charset=utf-8",
              connection: "close",
            });
            res.end(feed);
          } catch (error) {
            const status = error instanceof ApiError && error.status === 404 ? 404 : 502;
            sendHtml(
              res,
              status,
              renderErrorPage("Feed indisponível", "Não foi possível gerar o feed de eventos."),
            );
          }
          return;
        }

        if (method === "GET" && path === "/notifications") {
          const notice = url.searchParams.get("notice");
          try {
            const { notifications } = await options.api.listNotifications();
            sendHtml(
              res,
              200,
              renderNotificationsPage({ notifications, actionBase, notice }),
            );
          } catch (error) {
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível carregar as notificações.";
            sendHtml(
              res,
              502,
              renderNotificationsPage({
                notifications: [],
                actionBase,
                error: message,
              }),
            );
          }
          return;
        }

        const notificationReadMatch = path.match(
          /^\/notifications\/([^/]+)\/read$/,
        );
        if (notificationReadMatch && method === "POST") {
          const id = decodeURIComponent(notificationReadMatch[1] ?? "");
          try {
            await options.api.markNotificationRead(id);
            redirect(res, `${actionBase}/notifications?notice=read`);
          } catch (error) {
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível marcar a notificação como lida.";
            sendHtml(
              res,
              502,
              renderNotificationsPage({
                notifications: [],
                actionBase,
                error: message,
              }),
            );
          }
          return;
        }

        if (method === "POST" && path === "/notifications/clear") {
          try {
            await options.api.clearNotifications();
            redirect(res, `${actionBase}/notifications?notice=cleared`);
          } catch (error) {
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível limpar as notificações.";
            sendHtml(
              res,
              502,
              renderNotificationsPage({
                notifications: [],
                actionBase,
                error: message,
              }),
            );
          }
          return;
        }

        if (method === "GET" && path === "/notifications/preferences") {
          const notice = url.searchParams.get("notice") === "saved" ? "Preferências salvas." : null;
          try {
            const matrix = await options.api.getNotificationPreferences();
            sendHtml(res, 200, renderPreferencesPage({ matrix, actionBase, notice }));
          } catch (error) {
            sendHtml(
              res,
              502,
              renderPreferencesPage({
                matrix: null,
                actionBase,
                error: apiMessage(error, "Não foi possível carregar as preferências."),
              }),
            );
          }
          return;
        }

        if (method === "POST" && path === "/notifications/preferences") {
          const form = await readFormParams(req);
          try {
            const current = await options.api.getNotificationPreferences();
            await options.api.saveNotificationPreferences(rulesFromForm(current, form, "global"));
            redirect(res, `${actionBase}/notifications/preferences?notice=saved`);
          } catch (error) {
            sendHtml(
              res,
              error instanceof ApiError && error.status === 400 ? 400 : 502,
              renderPreferencesPage({
                matrix: null,
                actionBase,
                error: apiMessage(error, "Não foi possível salvar as preferências."),
              }),
            );
          }
          return;
        }

        if (method === "POST" && path === "/notifications/preferences/bulk") {
          let form: URLSearchParams;
          try {
            form = await readFormParams(req, MAX_BULK_FORM_BYTES);
          } catch {
            sendHtml(res, 413, renderErrorPage("Seleção grande demais", "Selecione menos domínios."));
            return;
          }
          const domainIds = form.getAll("domainId");
          const enabled = form.get("enabled");
          try {
            if (domainIds.length === 0) {
              throw new ApiError(400, "Selecione ao menos um domínio.", "invalid_preferences");
            }
            const result = await options.api.bulkSetNotificationPreference({
              domainIds,
              eventType: form.get("eventType") ?? "",
              channel: form.get("channel") ?? "",
              enabled: enabled === "true",
            });
            redirect(res, `${actionBase}/domains?notice=alerts-set&applied=${result.applied}`);
          } catch (error) {
            const { domains } = await options.api.listDomains();
            sendHtml(
              res,
              error instanceof ApiError && error.status === 400 ? 400 : 502,
              renderListPage({
                domains,
                actionBase,
                error: apiMessage(error, "Não foi possível definir o alerta."),
              }),
            );
          }
          return;
        }

        if (path === "/settings/tokens" || path.startsWith("/settings/tokens/")) {
          if (method === "POST" && !isSameOrigin(req)) {
            logger.warn("http.origin_mismatch", {
              path,
              origin: req.headers.origin,
              host: req.headers.host,
            });
            sendHtml(
              res,
              403,
              renderErrorPage("Requisição recusada", "Origem da requisição não confere."),
            );
            return;
          }
          res.setHeader("cache-control", "no-store");
          const loadTokens = async (): Promise<ApiTokenDto[] | null> => {
            try {
              return await options.api.listApiTokens();
            } catch {
              return null;
            }
          };

          if (method === "GET" && path === "/settings/tokens") {
            const tokens = await loadTokens();
            sendHtml(
              res,
              tokens == null ? 502 : 200,
              renderTokensPage({
                tokens,
                actionBase,
                notice: url.searchParams.get("notice"),
                error: tokens == null ? "Não foi possível carregar os tokens." : null,
              }),
            );
            return;
          }

          if (method === "POST" && path === "/settings/tokens") {
            const form = await readFormBody(req);
            const name = (form["name"] ?? "").trim();
            const scope = form["scope"] === "write" ? "write" : "read";
            const rawDays = (form["expiresInDays"] ?? "").trim();
            const input: { name: string; scope: "read" | "write"; expiresInDays?: number } = { name, scope };
            let problem: string | null = null;
            if (name.length < 1 || name.length > 64) {
              problem = "O nome deve ter de 1 a 64 caracteres.";
            }
            if (rawDays !== "") {
              const days = Number(rawDays);
              if (!/^\d+$/.test(rawDays) || days < 1 || days > 3650) {
                problem = "A validade deve ser um número inteiro de 1 a 3650 dias.";
              } else {
                input.expiresInDays = days;
              }
            }
            if (problem != null) {
              sendHtml(
                res,
                400,
                renderTokensPage({ tokens: await loadTokens(), actionBase, error: problem, nameValue: name }),
              );
              return;
            }
            try {
              const created = await options.api.createApiToken(input);
              sendHtml(
                res,
                200,
                renderTokensPage({
                  tokens: await loadTokens(),
                  actionBase,
                  createdToken: { name: created.name, token: created.token },
                }),
              );
            } catch (error) {
              sendHtml(
                res,
                error instanceof ApiError && error.status >= 400 && error.status < 500 ? 400 : 502,
                renderTokensPage({
                  tokens: await loadTokens(),
                  actionBase,
                  error: apiMessage(error, "Não foi possível criar o token."),
                  nameValue: name,
                }),
              );
            }
            return;
          }

          const revokeMatch = path.match(/^\/settings\/tokens\/([^/]+)\/revoke$/);
          if (method === "POST" && revokeMatch) {
            const id = decodeURIComponent(revokeMatch[1] ?? "");
            try {
              await options.api.revokeApiToken(id);
              redirect(res, `${actionBase}/settings/tokens?notice=revoked`);
            } catch (error) {
              sendHtml(
                res,
                error instanceof ApiError && error.status === 404 ? 404 : 502,
                renderTokensPage({
                  tokens: await loadTokens(),
                  actionBase,
                  error: apiMessage(error, "Não foi possível revogar o token."),
                }),
              );
            }
            return;
          }
        }

        if (method === "POST" && (path === "/settings" || path === "/settings/digest" || path.startsWith("/settings/app"))) {
          if (!isSameOrigin(req)) {
            sendHtml(
              res,
              403,
              renderErrorPage("Requisição recusada", "Origem da requisição não confere."),
            );
            return;
          }
        }

        if (path === "/settings/app" || path === "/settings/app/test-email") {
          if (method !== "POST") {
            redirect(res, `${actionBase}/settings`);
            return;
          }
          res.setHeader("cache-control", "no-store");
          const loadApp = async (): Promise<AppSettingsDto | null> => {
            try {
              return await options.api.getAppSettings();
            } catch {
              return null;
            }
          };
          const showSettings = async (
            status: number,
            extra: { error?: string; appValues?: Record<string, string>; appErrors?: Record<string, string> },
          ): Promise<void> => {
            let settings: Awaited<ReturnType<typeof options.api.getSettings>> | null = null;
            try {
              settings = await options.api.getSettings();
            } catch {
              settings = null;
            }
            sendHtml(
              res,
              status,
              renderSettingsPage({
                settings,
                actionBase,
                appSettings: await loadApp(),
                ...(extra.error != null ? { error: extra.error } : {}),
                ...(extra.appValues ? { appValues: extra.appValues } : {}),
                ...(extra.appErrors ? { appErrors: extra.appErrors } : {}),
              }),
            );
          };

          if (path === "/settings/app/test-email") {
            try {
              await options.api.sendTestEmail();
              redirect(res, `${actionBase}/settings?notice=test-email-sent`);
            } catch (error) {
              const status = error instanceof ApiError && error.status === 409 ? 409 : 502;
              await showSettings(status, {
                error: apiMessage(error, "Não foi possível enviar o e-mail de teste."),
              });
            }
            return;
          }

          const form = await readFormBody(req);
          const reset = (form["reset"] ?? "").trim();
          const current = await loadApp();
          if (current == null) {
            await showSettings(502, { error: "Não foi possível carregar as configurações do painel." });
            return;
          }
          const known = new Set(current.settings.map((s) => s.key));
          const patch: Record<string, string | null> = {};
          let appValues: Record<string, string> | undefined;
          if (reset !== "") {
            if (!known.has(reset)) {
              await showSettings(400, { error: "Configuração desconhecida." });
              return;
            }
            patch[reset] = null;
          } else {
            const section = form["section"] ?? "";
            appValues = {};
            for (const setting of current.settings) {
              if (setting.section !== section) continue;
              const submitted = (form[setting.key] ?? "").trim();
              appValues[setting.key] = submitted;
              // Só o que foi alterado vira sobrescrita: campos intactos continuam vindo do ambiente.
              if (submitted !== (form[`orig_${setting.key}`] ?? "")) patch[setting.key] = submitted;
            }
          }
          if (Object.keys(patch).length === 0) {
            redirect(res, `${actionBase}/settings?notice=app-unchanged`);
            return;
          }
          try {
            await options.api.saveAppSettings(patch);
            redirect(res, `${actionBase}/settings?notice=${reset !== "" ? "app-reset" : "app-saved"}`);
          } catch (error) {
            if (error instanceof ApiError && error.status === 400) {
              await showSettings(400, {
                error: "Corrija os campos indicados.",
                ...(appValues ? { appValues } : {}),
                appErrors: error.fieldErrors,
              });
            } else {
              await showSettings(502, {
                error: apiMessage(error, "Não foi possível salvar as configurações."),
                ...(appValues ? { appValues } : {}),
              });
            }
          }
          return;
        }

        if (method === "GET" && path === "/settings") {
          const notice = url.searchParams.get("notice");
          try {
            const settings = await options.api.getSettings();
            let appSettings: AppSettingsDto | null = null;
            try {
              appSettings = await options.api.getAppSettings();
            } catch {
              appSettings = null;
            }
            res.setHeader("cache-control", "no-store");
            sendHtml(
              res,
              200,
              renderSettingsPage({ settings, actionBase, notice, appSettings }),
            );
          } catch (error) {
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível carregar as configurações.";
            sendHtml(
              res,
              502,
              renderSettingsPage({
                settings: null,
                actionBase,
                error: message,
              }),
            );
          }
          return;
        }

        if (method === "POST" && path === "/settings/digest") {
          try {
            await options.api.requestDigestSend();
            redirect(res, `${actionBase}/settings?notice=digest-queued`);
          } catch (error) {
            if (error instanceof ApiError && error.status === 409) {
              redirect(res, `${actionBase}/settings?notice=digest-no-email`);
              return;
            }
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível pedir o envio do resumo.";
            sendHtml(
              res,
              502,
              renderSettingsPage({ settings: null, actionBase, error: message }),
            );
          }
          return;
        }

        if (method === "POST" && path === "/settings") {
          const form = await readFormBody(req);
          const notificationEmail = (form["notificationEmail"] ?? "").trim();
          const rawDays = form["expirationNoticeDays"] ?? "";
          const parsedDays = parseNoticeDays(rawDays);
          if (!parsedDays.ok) {
            sendHtml(
              res,
              400,
              renderSettingsPage({
                settings: {
                  notificationEmail: notificationEmail || null,
                  expirationNoticeDays: 0,
                  expirationNoticeDaysList: [],
                },
                actionBase,
                value: notificationEmail,
                daysValue: rawDays,
                error: parsedDays.message,
              }),
            );
            return;
          }
          const expirationNoticeDays = parsedDays.value;
          try {
            await options.api.saveSettings({
              notificationEmail: notificationEmail || null,
              expirationNoticeDaysList: expirationNoticeDays,
            });
            redirect(res, `${actionBase}/settings?notice=saved`);
          } catch (error) {
            const message =
              error instanceof ApiError
                ? error.message
                : "Não foi possível salvar as configurações.";
            sendHtml(
              res,
              502,
              renderSettingsPage({
                settings: {
                  notificationEmail: notificationEmail || null,
                  expirationNoticeDays: Math.max(...expirationNoticeDays),
                  expirationNoticeDaysList: expirationNoticeDays,
                },
                actionBase,
                value: notificationEmail,
                error: message,
              }),
            );
          }
          return;
        }

        const domainsMatch = path.match(/^\/domains\/([^/]+)$/);
        if (domainsMatch && method === "GET") {
          const id = decodeURIComponent(domainsMatch[1] ?? "");
          const [watch, events, changes, dns, ssl, preferences] = await Promise.all([
            options.api.getDomain(id),
            options.api.getTimeline(id),
            options.api.getChanges(id).catch(() => []),
            options.api.getDns(id).catch(() => null),
            options.api.getSsl(id).catch(() => null),
            options.api.getDomainNotificationPreferences(id).catch(() => null),
          ]);
          sendHtml(
            res,
            200,
            renderDomainPage({
              watch,
              events,
              changes,
              dns,
              ssl,
              actionBase,
              registrarUrl,
              preferences,
              notice: url.searchParams.get("notice"),
            }),
          );
          return;
        }

        const checkMatch = path.match(/^\/domains\/([^/]+)\/check$/);
        if (checkMatch && method === "POST") {
          const id = decodeURIComponent(checkMatch[1] ?? "");
          await options.api.requestCheck(id);
          redirect(
            res,
            `${actionBase}/domains/${encodeURIComponent(id)}?notice=check-queued`,
          );
          return;
        }

        const monitoringMatch = path.match(/^\/domains\/([^/]+)\/monitoring$/);
        if (monitoringMatch && method === "POST") {
          const id = decodeURIComponent(monitoringMatch[1] ?? "");
          const form = await readFormBody(req);
          const state = form["monitoringState"];
          if (state !== "ACTIVE" && state !== "PAUSED") {
            sendHtml(
              res,
              400,
              renderDomainPage({
                watch: await options.api.getDomain(id),
                events: await options.api.getTimeline(id),
                actionBase,
                registrarUrl,
                error: "monitoringState inválido.",
              }),
            );
            return;
          }
          await options.api.setMonitoringState(id, state);
          redirect(
            res,
            `${actionBase}/domains/${encodeURIComponent(id)}?notice=monitoring-${state.toLowerCase()}`,
          );
          return;
        }

        const detailsMatch = path.match(/^\/domains\/([^/]+)\/details$/);
        if (detailsMatch && method === "POST") {
          const id = decodeURIComponent(detailsMatch[1] ?? "");
          const form = await readFormBody(req);
          const tags = (form["tags"] ?? "")
            .split(/[,;\n]/)
            .map((t) => t.trim())
            .filter((t) => t !== "");
          try {
            await options.api.updateDomainDetails(id, { tags, notes: form["notes"] ?? "" });
          } catch (error) {
            if (error instanceof ApiError && error.status === 400) {
              sendHtml(
                res,
                400,
                renderDomainPage({
                  watch: await options.api.getDomain(id),
                  events: await options.api.getTimeline(id),
                  actionBase,
                  registrarUrl,
                  error: error.message,
                }),
              );
              return;
            }
            throw error;
          }
          redirect(
            res,
            `${actionBase}/domains/${encodeURIComponent(id)}?notice=details-saved`,
          );
          return;
        }

        const domainPrefsMatch = path.match(
          /^\/domains\/([^/]+)\/notification-preferences(\/reset)?$/,
        );
        if (domainPrefsMatch && method === "POST") {
          const id = decodeURIComponent(domainPrefsMatch[1] ?? "");
          const reset = domainPrefsMatch[2] != null;
          try {
            if (reset) {
              await options.api.resetDomainNotificationPreferences(id);
            } else {
              const form = await readFormParams(req);
              const current = await options.api.getDomainNotificationPreferences(id);
              await options.api.saveDomainNotificationPreferences(
                id,
                rulesFromForm(current, form, "domain"),
              );
            }
          } catch (error) {
            if (error instanceof ApiError && error.status === 400) {
              sendHtml(
                res,
                400,
                renderDomainPage({
                  watch: await options.api.getDomain(id),
                  events: await options.api.getTimeline(id),
                  actionBase,
                  registrarUrl,
                  error: error.message,
                }),
              );
              return;
            }
            throw error;
          }
          redirect(
            res,
            `${actionBase}/domains/${encodeURIComponent(id)}?notice=preferences-${reset ? "reset" : "saved"}`,
          );
          return;
        }

        const deleteMatch = path.match(/^\/domains\/([^/]+)\/delete$/);
        if (deleteMatch && method === "POST") {
          const id = decodeURIComponent(deleteMatch[1] ?? "");
          await options.api.deleteDomain(id);
          redirect(res, `${actionBase}/domains?notice=deleted`);
          return;
        }

        sendHtml(
          res,
          404,
          renderErrorPage(
            "Página não encontrada",
            "O endereço solicitado não existe.",
          ),
        );
      } catch (error) {
        logger.error("http.unexpected_error", {
          method: req.method ?? "GET",
          path: (req.url ?? "/").split("?")[0],
          ...(error instanceof ApiError ? { apiStatus: error.status, apiCode: error.code } : {}),
          error,
          stack: errorStack(error),
        });
        const message = error instanceof Error ? error.message : String(error);
        sendHtml(
          res,
          500,
          renderErrorPage("Erro interno", message.replaceAll("<", "&lt;")),
        );
      }
    },
  };
}

export function createWebServer(options: {
  port: number;
  host?: string;
  app: WebApp;
  /** Recebe o access log (uma linha por requisição). Padrão: silencioso. */
  logger?: Logger;
}): Server {
  const logger = options.logger ?? noopLogger;
  return createServer((req, res) => {
    attachAccessLog(logger, req, res);
    void options.app.handle(req, res);
  }).listen(options.port, options.host ?? "127.0.0.1");
}

/** Fallback password for the dashboard when DOMAINHUNTER_PASSWORD is unset. */
export const DEFAULT_AUTH_PASSWORD = "domainhunter";

/**
 * API client options from the environment. The Bearer token
 * (`DOMAINHUNTER_API_TOKEN`) exists only on the web server and is never sent
 * to the browser. Fails closed: without it (and without the explicit
 * `DOMAINHUNTER_API_AUTH=disabled`) the web refuses to start.
 */
export function apiClientOptionsFromEnv(
  baseUrl: string,
  env: Readonly<Record<string, string | undefined>> = process.env,
): { baseUrl: string; apiToken?: string } {
  const token = env.DOMAINHUNTER_API_TOKEN;
  if (token != null && token !== "") return { baseUrl, apiToken: token };
  if (env.DOMAINHUNTER_API_AUTH === "disabled") return { baseUrl };
  throw new Error(
    "DOMAINHUNTER_API_TOKEN não definido: o painel precisa do token da API (o mesmo valor do servidor).",
  );
}

/** Build the default app from the environment. */
export function createDefaultWebApp(options?: {
  api?: DomainApiClient;
  logger?: Logger;
}): WebApp {
  const apiBaseUrl =
    process.env.DOMAINHUNTER_API_URL ?? "http://127.0.0.1:3000";
  const appOptions: WebAppOptions = {
    api:
      options?.api ??
      createApiClient({
        ...apiClientOptionsFromEnv(apiBaseUrl),
        ...(options?.logger != null ? { logger: options.logger } : {}),
      }),
    ...(options?.logger != null ? { logger: options.logger } : {}),
  };
  const authPassword = process.env.DOMAINHUNTER_PASSWORD;
  appOptions.authPassword =
    authPassword != null && authPassword !== ""
      ? authPassword
      : DEFAULT_AUTH_PASSWORD;
  return createWebApp(appOptions);
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? "127.0.0.1";
  const logger = createEnvLogger("web");
  let app: WebApp;
  try {
    app = createDefaultWebApp({ logger });
  } catch (error) {
    logger.error("web.start.failed", { error, stack: errorStack(error) });
    process.exit(1);
  }
  const server = createWebServer({ port, host, app, logger });
  logger.info("web.listening", {
    host,
    port,
    apiUrl: process.env.DOMAINHUNTER_API_URL ?? "http://127.0.0.1:3000",
    logLevel: process.env.DOMAINHUNTER_LOG_LEVEL ?? "info",
  });
  process.on("unhandledRejection", (reason) => logger.error("process.unhandled_rejection", { error: reason, stack: errorStack(reason) }));
  if (process.env.DOMAINHUNTER_PASSWORD == null) {
    logger.warn("web.default_password", {
      message: `login ativo com a senha padrão '${DEFAULT_AUTH_PASSWORD}'; defina DOMAINHUNTER_PASSWORD para usar outra`,
    });
  }
  const shutdown = (): void => {
    server.close(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

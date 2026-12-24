import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "./logger.ts";

/**
 * Registra uma linha por requisição HTTP quando a resposta termina:
 * método, caminho (sem query string, que pode carregar dados), status e
 * duração. 5xx sai como error, 4xx como warn, o resto como info. Rotas de
 * health check saem em debug para não inundar o log.
 */
export function attachAccessLog(logger: Logger, req: IncomingMessage, res: ServerResponse): void {
  const startedAt = performance.now();
  let path = req.url ?? "/";
  const queryAt = path.indexOf("?");
  if (queryAt >= 0) path = path.slice(0, queryAt);
  let done = false;

  const report = (aborted: boolean): void => {
    if (done) return;
    done = true;
    const status = res.statusCode;
    const fields = {
      method: req.method ?? "GET",
      path,
      status: aborted ? 0 : status,
      durationMs: Math.round(performance.now() - startedAt),
      ...(aborted ? { aborted: true } : {}),
    };
    if (path === "/health") logger.debug("http.request", fields);
    else if (aborted || status >= 500) logger.error("http.request", fields);
    else if (status >= 400) logger.warn("http.request", fields);
    else logger.info("http.request", fields);
  };

  res.on("finish", () => report(false));
  // Cliente desconectou antes de a resposta terminar.
  res.on("close", () => report(!res.writableFinished));
}

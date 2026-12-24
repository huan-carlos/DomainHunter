/**
 * Erros técnicos tipados do cliente DNS. NXDOMAIN e ENODATA não chegam aqui:
 * viram lista vazia. Um erro de consulta nunca altera o estado confirmado.
 */
export type DnsErrorCode = "DNS_TIMEOUT" | "DNS_SERVER_FAILURE" | "DNS_UNAVAILABLE";

export class DnsError extends Error {
  readonly code: DnsErrorCode;
  readonly domain: string;
  /** Código de baixo nível do resolvedor (ex.: `ETIMEOUT`), quando houver. */
  readonly resolverCode: string | null;

  constructor(
    code: DnsErrorCode,
    message: string,
    options: { domain: string; resolverCode?: string | null; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = "DnsError";
    this.code = code;
    this.domain = options.domain;
    this.resolverCode = options.resolverCode ?? null;
  }

  static isDnsError(err: unknown): err is DnsError {
    return err instanceof DnsError;
  }
}

/** Traduz um erro do `node:dns` em falha tipada (mensagem sem dados sensíveis). */
export function classifyDnsError(domain: string, error: unknown): DnsError {
  const resolverCode =
    typeof (error as { code?: unknown } | null)?.code === "string"
      ? String((error as { code: string }).code)
      : null;
  if (resolverCode === "ETIMEOUT" || resolverCode === "ECANCELLED") {
    return new DnsError("DNS_TIMEOUT", `Consulta DNS de "${domain}" excedeu o tempo`, {
      domain,
      resolverCode,
      cause: error,
    });
  }
  if (resolverCode === "ESERVFAIL" || resolverCode === "EREFUSED" || resolverCode === "EBADRESP") {
    return new DnsError("DNS_SERVER_FAILURE", `Servidor DNS falhou ao consultar "${domain}" (${resolverCode})`, {
      domain,
      resolverCode,
      cause: error,
    });
  }
  return new DnsError(
    "DNS_UNAVAILABLE",
    `Consulta DNS de "${domain}" indisponível${resolverCode ? ` (${resolverCode})` : ""}`,
    { domain, resolverCode, cause: error },
  );
}

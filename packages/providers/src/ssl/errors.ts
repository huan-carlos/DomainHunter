/**
 * Erros técnicos tipados do cliente SSL. "Sem HTTPS" (conexão recusada, tempo
 * esgotado, servidor sem TLS) NÃO é erro: vira resultado sem certificado.
 * Um erro de consulta nunca altera o último instantâneo.
 */
export type SslErrorCode = "SSL_UNAVAILABLE";

export class SslError extends Error {
  readonly code: SslErrorCode;
  readonly domain: string;
  /** Código de baixo nível (ex.: `ECONNRESET`), quando houver. */
  readonly networkCode: string | null;

  constructor(
    message: string,
    options: { domain: string; networkCode?: string | null; cause?: unknown },
  ) {
    super(message, { cause: options.cause });
    this.name = "SslError";
    this.code = "SSL_UNAVAILABLE";
    this.domain = options.domain;
    this.networkCode = options.networkCode ?? null;
  }

  static isSslError(err: unknown): err is SslError {
    return err instanceof SslError;
  }
}

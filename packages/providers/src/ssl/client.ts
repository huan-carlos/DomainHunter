import { isIP } from "node:net";
import tls from "node:tls";
import type { SslCertificate, SslProvider, SslResult } from "../ssl-provider.ts";
import { SslError } from "./errors.ts";
import { SSL_CLIENT_VERSION } from "./version.ts";

export const SSL_TIMEOUT_MS = 8000;
export const SSL_PORT = 443;

/** Códigos que significam "este domínio não serve HTTPS" (sem certificado, sem erro). */
const NO_HTTPS_CODES = new Set([
  "ECONNREFUSED",
  "ETIMEDOUT",
  "SSL_TIMEOUT",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_SSL_PROTOCOL_ERROR",
  "ERR_SSL_UNEXPECTED_MESSAGE",
  "ERR_SSL_PACKET_LENGTH_TOO_LONG",
]);

/** Subconjunto do socket TLS usado pelo cliente (permite trocar nos testes). */
export interface TlsSocketLike {
  once(event: "secureConnect", listener: () => void): unknown;
  once(event: "error", listener: (error: Error) => void): unknown;
  authorized: boolean;
  authorizationError?: Error | string | null;
  getPeerCertificate(detailed?: boolean): tls.PeerCertificate | Record<string, never>;
  setTimeout(ms: number, listener?: () => void): unknown;
  destroy(): unknown;
}

export type TlsConnect = (options: tls.ConnectionOptions) => TlsSocketLike;

export interface SslClientOptions {
  port?: number;
  timeoutMs?: number;
  connect?: TlsConnect;
  clock?: () => string;
}

function formatName(value: unknown): string {
  if (value == null || typeof value !== "object") return "";
  const record = value as Record<string, string | string[] | undefined>;
  const parts: string[] = [];
  for (const key of ["CN", "O", "OU", "C"]) {
    const raw = record[key];
    if (raw == null) continue;
    const text = Array.isArray(raw) ? raw.join("/") : raw;
    if (text !== "") parts.push(`${key}=${text}`);
  }
  return parts.join(", ");
}

/** `DNS:a.com, DNS:b.com, IP Address:1.2.3.4` -> `["1.2.3.4", "a.com", "b.com"]` (ordenado, sem repetição). */
export function parseSubjectAltName(raw: string | undefined): string[] {
  if (raw == null || raw.trim() === "") return [];
  const out = new Set<string>();
  for (const part of raw.split(",")) {
    const entry = part.trim();
    const colon = entry.indexOf(":");
    if (colon < 0) continue;
    const value = entry.slice(colon + 1).trim().replace(/^"|"$/g, "");
    if (value !== "") out.add(value.toLowerCase());
  }
  return [...out].sort();
}

function toIso(value: string | undefined): string {
  const ms = value == null ? Number.NaN : Date.parse(value);
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString();
}

/** Converte o certificado do `node:tls` no formato do contrato (função pura, testável). */
export function toSslCertificate(
  peer: tls.PeerCertificate,
  trust: { authorized: boolean; authorizationError?: Error | string | null | undefined },
): SslCertificate {
  const errorText =
    trust.authorized || trust.authorizationError == null
      ? null
      : typeof trust.authorizationError === "string"
        ? trust.authorizationError
        : ((trust.authorizationError as { code?: string }).code ?? trust.authorizationError.message);
  return {
    issuer: formatName(peer.issuer),
    subject: formatName(peer.subject),
    sans: parseSubjectAltName(peer.subjectaltname),
    validFrom: toIso(peer.valid_from),
    validTo: toIso(peer.valid_to),
    fingerprint256: peer.fingerprint256 ?? "",
    authorized: trust.authorized,
    authorizationError: trust.authorized ? null : (errorText ?? "UNKNOWN"),
  };
}

export function createSslClientV1(options: SslClientOptions = {}): SslProvider {
  const clock = options.clock ?? (() => new Date().toISOString());
  const port = options.port ?? SSL_PORT;
  const timeoutMs = options.timeoutMs ?? SSL_TIMEOUT_MS;
  const connect: TlsConnect = options.connect ?? ((o) => tls.connect(o));

  return {
    async inspect(rawDomain: string): Promise<SslResult> {
      const domain = rawDomain.trim().toLowerCase().replace(/\.$/, "");
      const certificate = await new Promise<SslCertificate | null>((resolve, reject) => {
        let settled = false;
        let socket: TlsSocketLike | null = null;
        const finish = (fn: () => void): void => {
          if (settled) return;
          settled = true;
          try {
            socket?.destroy();
          } catch {
            // nada a fazer
          }
          fn();
        };
        const fail = (error: unknown): void => {
          const code = (error as { code?: unknown } | null)?.code;
          const networkCode = typeof code === "string" ? code : null;
          if (networkCode != null && NO_HTTPS_CODES.has(networkCode)) {
            finish(() => resolve(null));
            return;
          }
          finish(() =>
            reject(
              new SslError(`Leitura do certificado de "${domain}" indisponível${networkCode ? ` (${networkCode})` : ""}`, {
                domain,
                networkCode,
                cause: error,
              }),
            ),
          );
        };
        try {
          // rejectUnauthorized:false SÓ para ler o certificado; a confiança é
          // calculada abaixo a partir de `authorized`/`authorizationError`.
          socket = connect({
            host: domain,
            port,
            ...(isIP(domain) === 0 ? { servername: domain } : {}),
            rejectUnauthorized: false,
          });
        } catch (error) {
          fail(error);
          return;
        }
        socket.setTimeout(timeoutMs, () => fail(Object.assign(new Error("tempo esgotado"), { code: "SSL_TIMEOUT" })));
        socket.once("error", fail);
        socket.once("secureConnect", () => {
          const sock = socket as TlsSocketLike;
          const peer = sock.getPeerCertificate(false) as tls.PeerCertificate;
          if (peer == null || Object.keys(peer).length === 0 || !peer.fingerprint256) {
            finish(() => resolve(null));
            return;
          }
          const cert = toSslCertificate(peer, {
            authorized: sock.authorized === true,
            authorizationError: sock.authorizationError,
          });
          finish(() => resolve(cert));
        });
      });
      return { source: "ssl", sourceVersion: SSL_CLIENT_VERSION, domain, certificate, queriedAt: clock() };
    },
  };
}

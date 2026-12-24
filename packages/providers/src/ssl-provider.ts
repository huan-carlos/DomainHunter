/**
 * Contrato da fonte SSL (monitoramento opcional de certificados).
 *
 * O SSL NÃO decide disponibilidade: isso é papel exclusivo do ISAVAIL. Aqui só
 * se LÊ o certificado apresentado pelo domínio na porta 443. Nenhum dado é
 * enviado e nenhuma requisição HTTP é feita (só o handshake TLS).
 */

export interface SslCertificate {
  /** Emissor, ex.: `CN=R3, O=Let's Encrypt, C=US`. */
  issuer: string;
  /** Assunto, ex.: `CN=exemplo.com.br`. */
  subject: string;
  /** Nomes alternativos (SANs), ordenados e sem repetição. */
  sans: string[];
  /** Início da validade, ISO-8601 UTC. */
  validFrom: string;
  /** Fim da validade, ISO-8601 UTC. */
  validTo: string;
  /** Fingerprint SHA-256 em hexadecimal maiúsculo, separado por `:`. */
  fingerprint256: string;
  /** Se a cadeia é confiável (resultado de `authorized` do `node:tls`). */
  authorized: boolean;
  /** Motivo da não confiança (ex.: `DEPTH_ZERO_SELF_SIGNED_CERT`), ou null. */
  authorizationError: string | null;
}

export interface SslResult {
  source: "ssl";
  /** Versão do cliente que produziu o resultado, ex.: `ssl-client@v1`. */
  sourceVersion: string;
  /** Domínio consultado, normalizado. */
  domain: string;
  /** `null` = sem certificado (sem HTTPS: conexão recusada, tempo esgotado ou sem TLS). */
  certificate: SslCertificate | null;
  /** Instante da consulta, ISO-8601 UTC. */
  queriedAt: string;
}

export interface SslProvider {
  inspect(domain: string): Promise<SslResult>;
}

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { createSslClientV1, parseSubjectAltName, type TlsSocketLike } from "./client.ts";
import { SslError } from "./errors.ts";
import { createMockSslProvider } from "./mock.ts";

const PEER = {
  issuer: { CN: "R3", O: "Let's Encrypt", C: "US" },
  subject: { CN: "exemplo.com.br" },
  subjectaltname: "DNS:www.exemplo.com.br, DNS:exemplo.com.br, DNS:exemplo.com.br, IP Address:10.0.0.1",
  valid_from: "Jan  1 00:00:00 2026 GMT",
  valid_to: "Apr  1 00:00:00 2026 GMT",
  fingerprint256: "AA:BB",
} as unknown as tls.PeerCertificate;

function fakeSocket(behavior: (s: FakeSocket) => void, peer: unknown = PEER): TlsSocketLike {
  const s = new FakeSocket(peer);
  queueMicrotask(() => behavior(s));
  return s as unknown as TlsSocketLike;
}

class FakeSocket extends EventEmitter {
  authorized = true;
  authorizationError: Error | string | null = null;
  destroyed = false;
  timeoutMs = 0;
  private timeoutListener: (() => void) | null = null;
  private readonly peer: unknown;
  constructor(peer: unknown) {
    super();
    this.peer = peer;
  }
  getPeerCertificate() {
    return this.peer;
  }
  setTimeout(ms: number, listener?: () => void) {
    this.timeoutMs = ms;
    this.timeoutListener = listener ?? null;
  }
  fireTimeout() {
    this.timeoutListener?.();
  }
  destroy() {
    this.destroyed = true;
  }
}

describe("cliente SSL", () => {
  it("lê o certificado e normaliza os campos", async () => {
    let seen: tls.ConnectionOptions | null = null;
    const client = createSslClientV1({
      clock: () => "2026-02-01T00:00:00.000Z",
      connect: (o) => {
        seen = o;
        return fakeSocket((s) => s.emit("secureConnect"));
      },
    });
    const r = await client.inspect("Exemplo.com.br.");
    assert.equal(r.domain, "exemplo.com.br");
    assert.equal(r.sourceVersion, "ssl-client@v1");
    assert.equal(seen!.servername, "exemplo.com.br");
    assert.equal(seen!.port, 443);
    assert.equal(seen!.rejectUnauthorized, false);
    assert.deepEqual(r.certificate, {
      issuer: "CN=R3, O=Let's Encrypt, C=US",
      subject: "CN=exemplo.com.br",
      sans: ["10.0.0.1", "exemplo.com.br", "www.exemplo.com.br"],
      validFrom: "2026-01-01T00:00:00.000Z",
      validTo: "2026-04-01T00:00:00.000Z",
      fingerprint256: "AA:BB",
      authorized: true,
      authorizationError: null,
    });
  });

  it("não confiável: authorized false e motivo", async () => {
    const client = createSslClientV1({
      connect: () =>
        fakeSocket((s) => {
          s.authorized = false;
          s.authorizationError = Object.assign(new Error("self signed"), { code: "DEPTH_ZERO_SELF_SIGNED_CERT" });
          s.emit("secureConnect");
        }),
    });
    const r = await client.inspect("a.com.br");
    assert.equal(r.certificate?.authorized, false);
    assert.equal(r.certificate?.authorizationError, "DEPTH_ZERO_SELF_SIGNED_CERT");
  });

  it("conexão recusada, tempo esgotado e servidor sem TLS viram 'sem certificado'", async () => {
    for (const code of ["ECONNREFUSED", "ETIMEDOUT", "ERR_SSL_WRONG_VERSION_NUMBER"]) {
      const client = createSslClientV1({
        connect: () => fakeSocket((s) => s.emit("error", Object.assign(new Error(code), { code }))),
      });
      assert.equal((await client.inspect("a.com.br")).certificate, null, code);
    }
    let sock: FakeSocket | null = null;
    const slow = createSslClientV1({
      connect: () => {
        const s = fakeSocket((x) => x.fireTimeout());
        sock = s as unknown as FakeSocket;
        return s;
      },
    });
    assert.equal((await slow.inspect("a.com.br")).certificate, null);
    assert.equal(sock!.timeoutMs, 8000);
    assert.equal(sock!.destroyed, true);
  });

  it("erro transitório (ex.: ECONNRESET) vira SslError e não 'sem certificado'", async () => {
    const client = createSslClientV1({
      connect: () => fakeSocket((s) => s.emit("error", Object.assign(new Error("reset"), { code: "ECONNRESET" }))),
    });
    await assert.rejects(client.inspect("a.com.br"), (e: unknown) => {
      assert.ok(SslError.isSslError(e));
      assert.equal((e as SslError).networkCode, "ECONNRESET");
      return true;
    });
  });

  it("parseSubjectAltName tolera vazio", () => {
    assert.deepEqual(parseSubjectAltName(undefined), []);
    assert.deepEqual(parseSubjectAltName(""), []);
  });

  it("porta fechada real: sem certificado", async () => {
    const server = createNetServer();
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as { port: number }).port;
    await new Promise<void>((r) => server.close(() => r()));
    const r = await createSslClientV1({ port }).inspect("127.0.0.1");
    assert.equal(r.certificate, null);
  });

  it("servidor TLS real com certificado autoassinado: lê e marca como não confiável", async (t) => {
    const dir = mkdtempSync(join(tmpdir(), "dh-ssl-"));
    try {
      try {
        execFileSync(
          "openssl",
          ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "k.pem"), "-out", join(dir, "c.pem"),
            "-days", "10", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,DNS:alt.localhost"],
          { stdio: "ignore" },
        );
      } catch {
        t.skip("openssl indisponível");
        return;
      }
      const server = tls.createServer({ key: readFileSync(join(dir, "k.pem")), cert: readFileSync(join(dir, "c.pem")) }, (s) => s.end());
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
      const port = (server.address() as { port: number }).port;
      try {
        const r = await createSslClientV1({ port }).inspect("localhost");
        assert.ok(r.certificate);
        assert.equal(r.certificate.authorized, false);
        assert.match(r.certificate.fingerprint256, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
        assert.equal(r.certificate.subject, "CN=localhost");
        assert.deepEqual(r.certificate.sans, ["alt.localhost", "localhost"]);
        assert.ok(Date.parse(r.certificate.validTo) > Date.parse(r.certificate.validFrom));
      } finally {
        await new Promise<void>((r) => server.close(() => r()));
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("mock devolve certificado, ausência ou erro configurado", async () => {
    const cert = {
      issuer: "i", subject: "s", sans: [], validFrom: "", validTo: "", fingerprint256: "AA", authorized: true, authorizationError: null,
    };
    const mock = createMockSslProvider({ "a.com": cert, "b.com": new Error("x") });
    assert.equal((await mock.inspect("a.com")).certificate?.fingerprint256, "AA");
    assert.equal((await mock.inspect("c.com")).certificate, null);
    await assert.rejects(mock.inspect("b.com"));
    assert.deepEqual(mock.calls, ["a.com", "c.com", "b.com"]);
  });
});

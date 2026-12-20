import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DomainWatch } from "../entities/domain-watch.ts";
import type { ReleaseProcess } from "../entities/release-process.ts";
import { escapeIcalText, foldIcalLine, generateCalendar } from "./ical.ts";

function watch(overrides: Partial<DomainWatch> = {}): DomainWatch {
  return {
    id: "w1",
    domain: "exemplo.com.br",
    userId: null,
    status: "REGISTERED",
    rawLastStatus: null,
    priority: "HIGH",
    monitoringState: "ACTIVE",
    createdAt: "2026-01-01T00:00:00.000Z",
    lastCheckAt: null,
    nextCheckAt: "2026-01-02T00:00:00.000Z",
    expirationAt: "2026-09-10T12:00:00.000Z",
    lastKnownOwner: null,
    lastKnownOwnerId: null,
    releaseProcessId: null,
    releaseStartAt: null,
    releaseEndAt: null,
    lastWhoisCheckAt: null,
    lastRdapCheckAt: null,
    lastIsavailCheckAt: null,
    lastSuccessfulCheckAt: null,
    availableSince: null,
    checkFailureCount: 0,
    phase: "A",
    clientVersions: null,
    deletedAt: null,
    notes: null,
    ...overrides,
  };
}

function process(overrides: Partial<ReleaseProcess> = {}): ReleaseProcess {
  return {
    id: "rp1",
    sourceReference: "ref",
    startAt: null,
    endAt: null,
    publicationAt: "2026-10-20T12:00:00.000Z",
    candidatureWindowStartAt: "2026-10-01T12:00:00.000Z",
    candidatureWindowEndAt: "2026-10-10T12:00:00.000Z",
    status: "CANDIDATURE_OPEN",
    source: "registro.br",
    rawJson: null,
    collectedAt: "2026-09-01T00:00:00.000Z",
    ...overrides,
  };
}

const NOW = "2026-08-11T12:00:00.000Z";

function gen(domains: Parameters<typeof generateCalendar>[0]["domains"], noticeDays: number[] = [30, 7]): string {
  return generateCalendar({ domains, noticeDays, now: NOW });
}

describe("generateCalendar", () => {
  it("emits a CRLF-terminated VCALENDAR with required headers", () => {
    const ics = gen([{ watch: watch() }]);
    assert.ok(ics.startsWith("BEGIN:VCALENDAR\r\n"));
    assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
    assert.match(ics, /\r\nVERSION:2\.0\r\n/);
    assert.match(ics, /\r\nCALSCALE:GREGORIAN\r\n/);
    assert.match(ics, /\r\nPRODID:[^\r\n]+\r\n/);
    assert.equal(ics.replace(/\r\n/g, "").includes("\n"), false);
  });

  it("creates an all-day expiration event with stable UID and alarms", () => {
    const ics = gen([{ watch: watch() }]);
    assert.match(ics, /UID:w1-expiracao@domainhunter\r\n/);
    assert.match(ics, /DTSTAMP:20260811T120000Z\r\n/);
    assert.match(ics, /DTSTART;VALUE=DATE:20260910\r\n/);
    assert.match(ics, /DTEND;VALUE=DATE:20260911\r\n/);
    assert.match(ics, /SUMMARY:Expira: exemplo\.com\.br\r\n/);
    assert.equal((ics.match(/BEGIN:VALARM/g) ?? []).length, 2);
    assert.match(ics, /TRIGGER:-P30D\r\n/);
    assert.match(ics, /TRIGGER:-P7D\r\n/);
    assert.match(ics, /ACTION:DISPLAY\r\n/);
  });

  it("omits alarms when no notice days are configured", () => {
    assert.equal(gen([{ watch: watch() }], []).includes("VALARM"), false);
  });

  it("creates release window events with stable UIDs", () => {
    const ics = gen([{ watch: watch({ releaseProcessId: "rp1" }), releaseProcess: process() }]);
    assert.match(ics, /UID:w1-liberacao-candidatura@domainhunter\r\n/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261001\r\n/);
    assert.match(ics, /UID:w1-liberacao-publicacao@domainhunter\r\n/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261020\r\n/);
    assert.match(ics, /SUMMARY:Liberação: candidaturas de exemplo\.com\.br\r\n/);
    assert.match(ics, /SUMMARY:Liberação: resultado de exemplo\.com\.br\r\n/);
  });

  it("falls back to startAt and skips unknown windows", () => {
    const ics = gen([
      {
        watch: watch(),
        releaseProcess: process({ candidatureWindowStartAt: null, startAt: "2026-10-02T12:00:00.000Z", publicationAt: null }),
      },
    ]);
    assert.match(ics, /DTSTART;VALUE=DATE:20261002\r\n/);
    assert.equal(ics.includes("liberacao-publicacao"), false);
  });

  it("includes paused domains and excludes removed ones", () => {
    const ics = gen([
      { watch: watch({ id: "p", monitoringState: "PAUSED", domain: "pausado.com.br" }) },
      { watch: watch({ id: "d", deletedAt: NOW, domain: "removido.com.br" }) },
    ]);
    assert.match(ics, /pausado\.com\.br/);
    assert.equal(ics.includes("removido.com.br"), false);
  });

  it("skips domains without expiration date", () => {
    assert.equal(gen([{ watch: watch({ expirationAt: null }) }]).includes("BEGIN:VEVENT"), false);
  });

  it("uses the America/Sao_Paulo civil date for all-day events", () => {
    const ics = gen([
      {
        watch: watch({ expirationAt: "2026-03-10T00:30:00.000Z" }),
        releaseProcess: process({
          candidatureWindowStartAt: "2026-10-01T02:59:59.000Z",
          publicationAt: "2026-10-20T03:00:00.000Z",
        }),
      },
    ]);
    assert.match(ics, /DTSTART;VALUE=DATE:20260309\r\n/);
    assert.match(ics, /DTEND;VALUE=DATE:20260310\r\n/);
    assert.match(ics, /DTSTART;VALUE=DATE:20260930\r\n/);
    assert.match(ics, /DTSTART;VALUE=DATE:20261020\r\n/);
  });

  it("keeps UIDs stable regardless of timezone conversion", () => {
    const ics = gen([{ watch: watch({ expirationAt: "2026-03-10T00:30:00.000Z" }) }]);
    assert.match(ics, /UID:w1-expiracao@domainhunter\r\n/);
  });

  it("is stable across two generations", () => {
    const input = [{ watch: watch(), releaseProcess: process() }];
    assert.equal(gen(input), gen(input));
    const uids = (s: string) => s.match(/^UID:.*$/gm);
    assert.deepEqual(uids(gen(input)), uids(generateCalendar({ domains: input, noticeDays: [], now: "2027-01-01T00:00:00.000Z" })));
  });

  it("keeps every line within 75 octets", () => {
    const ics = gen([{ watch: watch({ domain: `${"á".repeat(60)}.com.br` }) }]);
    for (const line of ics.split("\r\n")) {
      assert.ok(Buffer.byteLength(line, "utf8") <= 75, line);
    }
  });
});

describe("escapeIcalText", () => {
  it("escapes backslash, semicolon, comma and newlines", () => {
    assert.equal(escapeIcalText("a,b;c\\d\ne\r\nf"), "a\\,b\\;c\\\\d\\ne\\nf");
  });
});

describe("foldIcalLine", () => {
  it("returns short lines unchanged", () => {
    assert.equal(foldIcalLine("SUMMARY:x"), "SUMMARY:x");
  });
  it("folds at 75 octets without splitting multibyte characters", () => {
    const line = `SUMMARY:${"é".repeat(100)}`;
    const folded = foldIcalLine(line);
    const parts = folded.split("\r\n");
    assert.ok(parts.length > 1);
    for (const [i, part] of parts.entries()) {
      assert.ok(Buffer.byteLength(part, "utf8") <= 75);
      if (i > 0) assert.ok(part.startsWith(" "));
    }
    assert.equal(parts.map((p, i) => (i === 0 ? p : p.slice(1))).join(""), line);
  });
});

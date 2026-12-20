import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { DomainWatch } from "@domainhunter/domain-core";
import { exportCsv, exportJson, parseImportCsv, parseImportJson } from "./import-export.ts";

function watch(domain: string, notes: string | null, holder: string | null = null): DomainWatch {
  return {
    id: `id-${domain}`, domain, userId: null, status: "REGISTERED", rawLastStatus: null, priority: "LOW",
    priorityManual: false, monitoringState: "ACTIVE", createdAt: "2026-08-11T00:00:00.000Z", lastCheckAt: null,
    nextCheckAt: "2026-08-12T00:00:00.000Z", expirationAt: null, lastKnownOwner: holder, lastKnownOwnerId: null,
    releaseProcessId: null, releaseStartAt: null, releaseEndAt: null, lastWhoisCheckAt: null, lastRdapCheckAt: null,
    lastIsavailCheckAt: null, lastSuccessfulCheckAt: null, availableSince: null, checkFailureCount: 0, phase: "A",
    clientVersions: null, deletedAt: null, notes,
  } as DomainWatch;
}

const NOTES = ["=1+1", "+1", "-1", "@x", "\tx", "\rx", "'=legítima", "'+x", "'abc", "''=x", "normal"];

describe("export -> import notes round-trip (B4)", () => {
  it("CSV restores every note exactly", () => {
    const watches = NOTES.map((n, i) => watch(`d${i}.com.br`, n));
    const items = parseImportCsv(exportCsv(watches));
    assert.deepEqual(items.map((i) => i.notes), NOTES);
  });

  it("JSON export is raw and its import does not unguard", () => {
    const watches = NOTES.map((n, i) => watch(`d${i}.com.br`, n));
    const items = parseImportJson(JSON.parse(exportJson(watches)));
    assert.deepEqual(items.map((i) => i.notes), NOTES);
  });

  it("guards a WHOIS holder that starts with a dangerous character", () => {
    const csv = exportCsv([watch("a.com.br", null, "\t=cmd|' /C calc'!A0")]);
    assert.match(csv, /'\t=cmd/);
  });
});

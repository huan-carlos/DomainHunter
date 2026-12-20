import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { activeChannelsFromEnv } from "./preferences.ts";

const here = dirname(fileURLToPath(import.meta.url));
const composeText = readFileSync(join(here, "../../../../docker-compose.yml"), "utf8");

/** Variables read by activeChannelsFromEnv, discovered by recording accesses. */
function channelVariables(): string[] {
  const seen = new Set<string>();
  const env = new Proxy({} as NodeJS.ProcessEnv, {
    get(_target, key) {
      if (typeof key === "string") seen.add(key);
      // Non-empty so `&&` chains keep reading every required variable.
      return "x";
    },
  });
  activeChannelsFromEnv(env);
  return [...seen];
}

/** Keys (uncommented) of a top-level or service-level mapping starting at `header`. */
function blockKeys(lines: string[], start: number, indent: number): { keys: string[]; merges: string[] } {
  const keys: string[] = [];
  const merges: string[] = [];
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const lead = line.length - line.trimStart().length;
    if (lead <= indent) break;
    const merge = line.trim().match(/^<<:\s*\*(\S+)/);
    if (merge) merges.push(merge[1]!);
    else {
      const key = line.trim().match(/^([A-Za-z_][A-Za-z0-9_]*):/);
      if (key) keys.push(key[1]!);
    }
  }
  return { keys, merges };
}

/** Environment keys a service receives, resolving `<<: *anchor` merges. */
function serviceEnvironment(service: string): string[] {
  const lines = composeText.split("\n");
  const svc = lines.findIndex((l) => l === `  ${service}:`);
  assert.ok(svc >= 0, `service ${service} exists`);
  const envLine = lines.findIndex((l, i) => i > svc && l.trim() === "environment:");
  assert.ok(envLine > svc, `${service} has environment`);
  const own = blockKeys(lines, envLine, lines[envLine]!.length - lines[envLine]!.trimStart().length);
  const keys = [...own.keys];
  for (const anchor of own.merges) {
    const defIndex = lines.findIndex((l) => l.includes(`&${anchor}`));
    assert.ok(defIndex >= 0, `anchor ${anchor} defined`);
    keys.push(...blockKeys(lines, defIndex, 0).keys);
  }
  return keys;
}

describe("docker-compose notification channel variables", () => {
  for (const service of ["server", "automations"]) {
    it(`passes every channel variable to ${service}`, () => {
      const present = new Set(serviceEnvironment(service));
      const missing = channelVariables().filter((v) => !present.has(v));
      assert.deepEqual(missing, []);
    });
  }

  it("keeps secrets out of the compose file", () => {
    assert.doesNotMatch(composeText, /^\s*[A-Z_]*(PASS|PASSWORD|TOKEN|KEY):\s+[^$\s]/m);
  });
});

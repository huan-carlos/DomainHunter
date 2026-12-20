/** Filtering and sorting for `GET /domains` (query string driven). */
import {
  normalizeTag,
  TagValidationError,
  type DomainWatch,
  type DomainWatchStatus,
  type MonitoringState,
  type WatchPriority,
} from "@domainhunter/domain-core";

export class DomainQueryError extends Error {}

const STATUSES: readonly DomainWatchStatus[] = [
  "REGISTERED",
  "EXPIRATION_APPROACHING",
  "POST_EXPIRATION_MONITORING",
  "RELEASE_PENDING",
  "RELEASE_PROCESS",
  "AVAILABLE",
  "RENEWED",
  "UNKNOWN",
  "CHECK_FAILED",
  "COMPETITIVE_RELEASE",
  "MONITORING_STOPPED",
];
const PRIORITIES: readonly WatchPriority[] = ["CRITICAL", "HIGH", "MEDIUM", "LOW"];
const STATES: readonly MonitoringState[] = ["ACTIVE", "PAUSED", "STOPPED"];
export const SORT_FIELDS = [
  "domain",
  "expiration_at",
  "next_check_at",
  "created_at",
  "priority",
  "release_at",
  "status",
] as const;
type SortField = (typeof SORT_FIELDS)[number];

export interface DomainQuery {
  q?: string;
  tags: string[];
  /** Any of these statuses (repeatable / comma-separated `status`). */
  statuses?: DomainWatchStatus[];
  priority?: WatchPriority;
  monitoringState?: MonitoringState;
  sort?: SortField;
  order?: "asc" | "desc";
}

function oneOf<T extends string>(value: string | null, allowed: readonly T[], name: string): T | undefined {
  if (value == null || value === "") return undefined;
  if (!(allowed as readonly string[]).includes(value)) {
    throw new DomainQueryError(`${name} inválido: ${value} (use ${allowed.join(", ")})`);
  }
  return value as T;
}

export function parseDomainQuery(params: URLSearchParams): DomainQuery {
  const query: DomainQuery = { tags: [] };
  const q = params.get("q")?.trim();
  if (q) query.q = q;
  for (const raw of params.getAll("tag")) {
    if (raw.trim() === "") continue;
    try {
      const tag = normalizeTag(raw);
      if (!query.tags.includes(tag)) query.tags.push(tag);
    } catch (error) {
      if (error instanceof TagValidationError) throw new DomainQueryError(`tag inválida: ${error.message}`);
      throw error;
    }
  }
  const statuses: DomainWatchStatus[] = [];
  for (const raw of params.getAll("status")) {
    for (const part of raw.split(",")) {
      const status = oneOf(part.trim(), STATUSES, "status");
      if (status && !statuses.includes(status)) statuses.push(status);
    }
  }
  if (statuses.length > 0) query.statuses = statuses;
  const priority = oneOf(params.get("priority"), PRIORITIES, "priority");
  if (priority) query.priority = priority;
  const state = oneOf(params.get("monitoringState"), STATES, "monitoringState");
  if (state) query.monitoringState = state;
  const sort = oneOf(params.get("sort"), SORT_FIELDS, "sort");
  if (sort) query.sort = sort;
  const order = oneOf(params.get("order"), ["asc", "desc"] as const, "order");
  if (order) query.order = order;
  return query;
}

const PRIORITY_RANK: Record<WatchPriority, string> = { CRITICAL: "0", HIGH: "1", MEDIUM: "2", LOW: "3" };

const SORT_KEY: Record<SortField, (w: DomainWatch) => string | null> = {
  priority: (w) => PRIORITY_RANK[w.priority],
  release_at: (w) => w.releaseStartAt ?? w.releaseEndAt,
  status: (w) => w.status,
  domain: (w) => w.domain,
  expiration_at: (w) => w.expirationAt,
  next_check_at: (w) => w.nextCheckAt,
  created_at: (w) => w.createdAt,
};

export function queryWatches(
  watches: readonly DomainWatch[],
  tagsByWatch: ReadonlyMap<string, readonly string[]>,
  query: DomainQuery,
): DomainWatch[] {
  const needle = query.q?.toLowerCase();
  const result = watches.filter((w) => {
    if (query.statuses && !query.statuses.includes(w.status)) return false;
    if (query.priority && w.priority !== query.priority) return false;
    if (query.monitoringState && w.monitoringState !== query.monitoringState) return false;
    if (needle && !w.domain.toLowerCase().includes(needle) && !(w.notes ?? "").toLowerCase().includes(needle)) {
      return false;
    }
    if (query.tags.length > 0) {
      const own = tagsByWatch.get(w.id) ?? tagsByWatch.get(w.domain) ?? [];
      if (!query.tags.every((t) => own.includes(t))) return false;
    }
    return true;
  });
  if (query.sort) {
    const key = SORT_KEY[query.sort];
    const dir = query.order === "desc" ? -1 : 1;
    result.sort((a, b) => {
      const ka = key(a);
      const kb = key(b);
      if (ka == null && kb == null) return 0;
      if (ka == null) return 1;
      if (kb == null) return -1;
      return ka < kb ? -dir : ka > kb ? dir : 0;
    });
  }
  return result;
}

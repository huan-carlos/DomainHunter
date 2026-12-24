/**
 * Batch registration (`POST /domains/batch`, `POST /domains/import`).
 *
 * Reuses the single-domain flow (`registerDomain`: normalization, `.br`
 * validation, duplicate detection) item by item. The HTTP layer asks it to
 * defer the initial check, so every item only validates and inserts and the
 * `INITIAL` jobs are left for the worker. One bad item never prevents the
 * others.
 */
import { errorStack, noopLogger, type Logger, type WatchPriority } from "@domainhunter/domain-core";
import { BrDomainError, normalizeBrDomain } from "../domain/br-domain.ts";
import type { RegisterOptions, RegisterResult } from "./registration.ts";

export const MAX_BATCH_SIZE = 200;

export interface BatchItemInput {
  domain: string;
  priority?: WatchPriority;
  /** Whether `priority` is pinned by the user; omitted means "manual iff priority is given". */
  priorityManual?: boolean;
  monitoringState?: "ACTIVE" | "PAUSED";
  tags?: string[];
  notes?: string;
  /** Source line (CSV imports). */
  line?: number;
  /** Pre-validation failure (e.g. unknown priority): reported as invalid. */
  error?: string;
}

export interface BatchItemResult {
  domain: string;
  status: "created" | "duplicate" | "invalid";
  id?: string;
  error?: string;
  line?: number;
}

export interface BatchDeps {
  register: (domain: string, options: RegisterOptions) => Promise<RegisterResult>;
  /** Max simultaneous registrations (initial checks). Defaults to 1. */
  concurrency?: number;
  logger?: Logger;
}

export async function registerBatch(
  items: readonly BatchItemInput[],
  deps: BatchDeps,
): Promise<BatchItemResult[]> {
  const results: BatchItemResult[] = new Array(items.length);
  const seen = new Map<string, number>();
  const queue: number[] = [];
  const normalizedAt: string[] = [];

  items.forEach((item, index) => {
    const base = item.line != null ? { line: item.line } : {};
    if (item.error != null) {
      results[index] = { domain: item.domain, status: "invalid", error: item.error, ...base };
      return;
    }
    let normalized: string;
    try {
      normalized = normalizeBrDomain(item.domain);
    } catch (error) {
      const message = error instanceof BrDomainError ? error.message : "domínio inválido";
      results[index] = { domain: item.domain, status: "invalid", error: message, ...base };
      return;
    }
    const first = seen.get(normalized);
    if (first != null) {
      // Repeated inside the same request: the first occurrence wins.
      results[index] = { domain: normalized, status: "duplicate", ...base };
      return;
    }
    seen.set(normalized, index);
    normalizedAt[index] = normalized;
    queue.push(index);
  });

  let cursor = 0;
  const worker = async (): Promise<void> => {
    while (cursor < queue.length) {
      const index = queue[cursor++]!;
      const item = items[index]!;
      const domain = normalizedAt[index]!;
      const base = item.line != null ? { line: item.line } : {};
      const options: RegisterOptions = {
        ...(item.priority != null ? { priority: item.priority } : {}),
        ...(item.priorityManual != null ? { priorityManual: item.priorityManual } : {}),
        ...(item.monitoringState != null ? { monitoringState: item.monitoringState } : {}),
        ...(item.tags != null ? { tags: item.tags } : {}),
        ...(item.notes != null ? { notes: item.notes } : {}),
      };
      try {
        const outcome = await deps.register(domain, options);
        results[index] =
          outcome.kind === "created"
            ? { domain, status: "created", id: outcome.watch.id, ...base }
            : { domain, status: "duplicate", id: outcome.watch.id, ...base };
      } catch (error) {
        if (!(error instanceof BrDomainError)) {
          (deps.logger ?? noopLogger).error("batch.item_failed", { domain, error, stack: errorStack(error) });
        }
        results[index] = {
          domain,
          status: "invalid",
          error: error instanceof BrDomainError ? error.message : "erro interno ao cadastrar o domínio",
          ...base,
        };
      }
    }
  };

  const size = Math.max(1, Math.min(deps.concurrency ?? 1, queue.length || 1));
  await Promise.all(Array.from({ length: size }, () => worker()));

  // Duplicates repeated inside the request point at the first occurrence's id.
  items.forEach((_item, index) => {
    const r = results[index]!;
    if (r.status === "duplicate" && r.id == null) {
      const first = seen.get(r.domain);
      const firstResult = first != null ? results[first] : undefined;
      if (firstResult?.id != null) r.id = firstResult.id;
    }
  });
  return results;
}

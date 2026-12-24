import { createEnvLogger, defaultDatabasePath, errorStack } from "@domainhunter/domain-core";
import { createWorker } from "./worker.ts";

const databasePath = process.env.DOMAINHUNTER_DB_PATH ?? defaultDatabasePath();
const pollIntervalMs = Number(process.env.DOMAINHUNTER_POLL_MS ?? "5000");
const workerId = process.env.DOMAINHUNTER_WORKER_ID ?? "automations-1";

const logger = createEnvLogger("automations");

process.on("unhandledRejection", (reason) => logger.error("process.unhandled_rejection", { error: reason, stack: errorStack(reason) }));

const worker = createWorker({ databasePath, pollIntervalMs, workerId }, { logger });

worker.start();
logger.info("worker.started", {
  workerId,
  pollIntervalMs,
  databasePath,
  logLevel: process.env.DOMAINHUNTER_LOG_LEVEL ?? "info",
});

function shutdown(signal: string): void {
  logger.info("worker.stopping", { signal });
  void worker.stop().then(() => process.exit(0));
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));

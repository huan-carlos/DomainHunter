/**
 * Notification settings (RF-021): alert email + expiration notice lead times.
 *
 * MVP is single-user (RNF-024): the settings are a single row keyed by the
 * fixed id `default`. `expirationNoticeDays` is the list of lead times (in
 * days) before a domain expires that each trigger one "expiração se
 * aproximando" alert (default 90, 30, 7 and 2 days).
 */
export const MAX_EXPIRATION_NOTICE_DAYS = 10;
export const MAX_EXPIRATION_NOTICE_LEAD_DAYS = 365;
export const DEFAULT_EXPIRATION_NOTICE_DAYS: readonly number[] = [90, 30, 7, 2];

export interface NotificationSettings {
  id: "default";
  /** Authorized alert recipient (RNF-010); null disables email alerts. */
  notificationEmail: string | null;
  /** Lead times in days before expiration, descending, unique (RF-021). */
  expirationNoticeDays: number[];
  updatedAt: string;
}

export type NotificationSettingsPatch = Partial<
  Pick<NotificationSettings, "notificationEmail" | "expirationNoticeDays">
>;

export type NoticeDaysResult =
  | { ok: true; value: number[] }
  | { ok: false; message: string };

/**
 * Validate and normalize lead times. Accepts a list of integers or, for
 * backwards compatibility, a single integer (treated as a one-item list).
 * Rules: positive integers (max 365), no duplicates, at most 10 items.
 * The result is sorted in descending order.
 */
export function normalizeNoticeDays(input: unknown): NoticeDaysResult {
  const list = Array.isArray(input) ? input : [input];
  if (list.length === 0) {
    return { ok: false, message: "informe ao menos uma antecedência" };
  }
  if (list.length > MAX_EXPIRATION_NOTICE_DAYS) {
    return { ok: false, message: `no máximo ${MAX_EXPIRATION_NOTICE_DAYS} antecedências` };
  }
  for (const item of list) {
    if (
      typeof item !== "number" ||
      !Number.isInteger(item) ||
      item < 1 ||
      item > MAX_EXPIRATION_NOTICE_LEAD_DAYS
    ) {
      return {
        ok: false,
        message: `cada antecedência deve ser um inteiro entre 1 e ${MAX_EXPIRATION_NOTICE_LEAD_DAYS}`,
      };
    }
  }
  if (new Set(list).size !== list.length) {
    return { ok: false, message: "antecedências duplicadas" };
  }
  return { ok: true, value: [...(list as number[])].sort((a, b) => b - a) };
}

/**
 * Parse the settings form text ("90, 30, 7, 2") into a validated list of
 * expiration notice lead times: positive integers (max 365), no duplicates,
 * at most 10 items, sorted in descending order.
 */
export type ParsedNoticeDays =
  | { ok: true; value: number[] }
  | { ok: false; message: string };

export function parseNoticeDays(raw: string): ParsedNoticeDays {
  const parts = raw
    .split(/[,\s]+/)
    .map((p) => p.trim())
    .filter((p) => p !== "");
  if (parts.length === 0) {
    return { ok: false, message: "Informe ao menos uma antecedência em dias." };
  }
  if (parts.length > 10) {
    return { ok: false, message: "Informe no máximo 10 antecedências." };
  }
  const days: number[] = [];
  for (const part of parts) {
    const n = Number(part);
    if (!/^\d+$/.test(part) || n < 1 || n > 365) {
      return {
        ok: false,
        message: "Cada antecedência deve ser um número inteiro entre 1 e 365 dias.",
      };
    }
    days.push(n);
  }
  if (new Set(days).size !== days.length) {
    return { ok: false, message: "Não repita antecedências." };
  }
  return { ok: true, value: days.sort((a, b) => b - a) };
}

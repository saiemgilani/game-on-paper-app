/** 2026 -> "2025-26" (assets are keyed by the season's ending year). */
export function seasonLabel(endYear: number): string {
  return `${endYear - 1}-${String(endYear % 100).padStart(2, "0")}`;
}

/** A `?season=` value: a listed season, else the current (last) one. */
export function parseSeason(param: string | null | undefined, seasons: number[]): number {
  const year = param != null && /^\d{4}$/.test(param) ? Number(param) : NaN;
  return seasons.includes(year) ? year : seasons[seasons.length - 1];
}

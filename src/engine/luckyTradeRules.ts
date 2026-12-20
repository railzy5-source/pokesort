/**
 * Shared guaranteed Lucky Trade cutoff rule.
 *
 * Guaranteed Lucky = caught before 1 Jan 2019 (UTC year <= 2018), matching accountFeatures.ts
 * and classifyMons in placementAndGates.ts. A 2019 catch is only guaranteed stock when the account
 * explicitly reports guaranteedLuckyTradesRemaining > 0, and then at most that many 2019 catches
 * are treated as stock (the remaining guaranteed trades).
 *
 * Timezone edge: m.year is derived from creationTimeMs with getUTCFullYear() in pgsParser.extractYear,
 * and the timestamp check uses UTC as well. Both checks agree with each other, but a local-time catch
 * near midnight on 1 Jan 2019 can fall in a different local calendar year (for example
 * 2018-12-31 23:30 UTC is 2019-01-01 in UTC+1). The rule uses UTC, like the export timestamps,
 * not the device timezone.
 */
export const GUARANTEED_LUCKY_CUTOFF_MS = Date.UTC(2019, 0, 1);

/** True only for catches before 1 Jan 2019 (year <= 2018). */
export function isGuaranteedLuckyYear(year: number | null): boolean {
  return year !== null && year <= 2018;
}

/** True when the account explicitly reports guaranteed Lucky trades still available. */
export function isGuaranteedLuckyOpen(guaranteedLuckyRemaining: number | null): boolean {
  return guaranteedLuckyRemaining !== null && guaranteedLuckyRemaining > 0;
}

/** Caps how many 2019 catches may use the remaining guaranteed trades. */
export function canUseGuaranteed2019Stock(
  guaranteedLuckyRemaining: number | null,
  used2019: number,
): boolean {
  return isGuaranteedLuckyOpen(guaranteedLuckyRemaining) && used2019 < (guaranteedLuckyRemaining as number);
}

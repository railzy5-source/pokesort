/**
 * Guaranteed Lucky Trade cutoff:
 *  - one shared rule: caught before 1 Jan 2019 (year <= 2018)
 *  - the 14-entry 2019 allowlist still yields the same TRADE stock
 *  - guaranteedLuckyTradesRemaining null / 0 -> no change
 *  - guaranteedLuckyTradesRemaining > 0 -> 2019 stock is capped by that count, not all 2019 catches
 * Run: npx tsx scripts/test-lucky-cutoff.mts
 */
import { analyzePgsExport } from '../src/engine/sorterEngine';
import { buildOfflineFallbackData } from '../src/engine/offlineFallback';
import { DEFAULT_CFG } from '../src/engine/defaultConfig';
import {
  canUseGuaranteed2019Stock,
  isGuaranteedLuckyOpen,
  isGuaranteedLuckyYear,
} from '../src/engine/luckyTradeRules';
import { loadFixture } from './_fixture.mts';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

const raw0: any = loadFixture();
const allowanceList: { sid: string; iv: string }[] = (DEFAULT_CFG as any).trade.lucky_2019_stock;
const run = (allowance?: number | null): any => {
  const r = JSON.parse(JSON.stringify(raw0));
  if (allowance !== undefined) r.trading = { ...(r.trading || {}), guaranteedLuckyTradesRemaining: allowance };
  return analyzePgsExport(r, {}, buildOfflineFallbackData(), undefined, undefined, { offlineFallback: false });
};
const stockKey = (m: any) => `${m.sid}|${m.a}/${m.d}/${m.s}`;
const stockRows = (rep: any) =>
  rep.mons
    .filter((m: any) => m.role === '2019 Trade Stock')
    .map((m: any) => `${stockKey(m)}|${m.verdict}`)
    .sort();
const lucky2019 = (rep: any) => rep.mons.filter((m: any) => m.year === 2019 && m.role === '2019 Lucky Trade');
const verdicts = (rep: any) => JSON.stringify(rep.counts.verdicts);

console.log('1. Shared rule');
check(isGuaranteedLuckyYear(2016) && isGuaranteedLuckyYear(2018), 'years 2016 and 2018 are guaranteed Lucky');
check(!isGuaranteedLuckyYear(2019) && !isGuaranteedLuckyYear(2020), 'years 2019+ are not guaranteed Lucky');
check(!isGuaranteedLuckyYear(null), 'unknown year is not guaranteed Lucky');
check(!isGuaranteedLuckyOpen(null) && !isGuaranteedLuckyOpen(0) && isGuaranteedLuckyOpen(3), 'open only when remaining is a positive number');
check(canUseGuaranteed2019Stock(3, 0) && canUseGuaranteed2019Stock(3, 2), '2019 guaranteed stock is allowed below the remaining count');
check(!canUseGuaranteed2019Stock(3, 3), '2019 guaranteed stock stops at the remaining count');
check(!canUseGuaranteed2019Stock(null, 0) && !canUseGuaranteed2019Stock(0, 0), 'null / zero remaining never allows 2019 guaranteed stock');

console.log('\n2. PGSStats.json as exported (guaranteedLuckyTradesRemaining is null)');
check(raw0.trading?.guaranteedLuckyTradesRemaining === null, 'fixture trading.guaranteedLuckyTradesRemaining is null');
check(allowanceList.length === 14, `allowlist has 14 entries (${allowanceList.length})`);
const base = run();
const baseStock = stockRows(base);
check(baseStock.length === 11, `allowlist yields 11 TRADE stock rows present in this export (${baseStock.length})`);
check(
  baseStock.every((row: string) => {
    const [sid, iv, verdict] = row.split('|');
    return verdict === 'TRADE' && allowanceList.some((x) => x.sid === sid && x.iv === iv);
  }),
  'every 2019 Trade Stock row matches the allowlist and is TRADE',
);
check(lucky2019(base).length === 0, 'no 2019 Lucky Trade rows when remaining is null');
const rNull = run(null);
const rZero = run(0);
check(JSON.stringify(stockRows(rNull)) === JSON.stringify(baseStock), 'remaining null keeps the same 2019 stock');
check(JSON.stringify(stockRows(rZero)) === JSON.stringify(baseStock), 'remaining 0 keeps the same 2019 stock');
check(verdicts(rNull) === verdicts(base), 'remaining null does not change verdict counts');
check(verdicts(rZero) === verdicts(base), 'remaining 0 does not change verdict counts');

console.log('\n3. guaranteedLuckyTradesRemaining > 0 caps 2019 stock');
for (const allowance of [2, 3]) {
  const r = run(allowance);
  const lucky = lucky2019(r);
  check(lucky.length === allowance, `remaining ${allowance} -> exactly ${allowance} 2019 Lucky Trade rows (${lucky.length})`);
  check(JSON.stringify(stockRows(r)) === JSON.stringify(baseStock), `remaining ${allowance} keeps the allowlist 2019 Trade Stock unchanged`);
  const vBase = JSON.parse(verdicts(base));
  const vNow = JSON.parse(verdicts(r));
  const baseVerdict = new Map(base.mons.map((m: any) => [m.id, m.verdict]));
  const fromKeep = lucky.filter((m: any) => baseVerdict.get(m.id) === 'KEEP').length;
  const fromTransfer = lucky.filter((m: any) => baseVerdict.get(m.id) === 'TRANSFER').length;
  check(
    fromKeep + fromTransfer === allowance &&
      vNow.TRADE === vBase.TRADE + allowance &&
      vNow.TRANSFER === vBase.TRANSFER - fromTransfer &&
      vNow.KEEP === vBase.KEEP - fromKeep &&
      vNow.BUILD_RAID === vBase.BUILD_RAID &&
      vNow.BUILD_MEGA === vBase.BUILD_MEGA &&
      vNow.BUILD_GYM === vBase.BUILD_GYM &&
      vNow.BUILD_PVP === vBase.BUILD_PVP &&
      vNow.BUILD_MAX === vBase.BUILD_MAX,
    `remaining ${allowance}: only ${allowance} catches become TRADE (${fromTransfer} from TRANSFER, ${fromKeep} from KEEP), all other verdicts unchanged`,
  );
  check(lucky.every((m: any) => /guaranteed trades available/.test(m.why)), `remaining ${allowance}: reason explains the guaranteed allowance`);
}
const rBig = run(999);
const luckyBig = lucky2019(rBig);
const all2019 = rBig.mons.filter((m: any) => m.year === 2019);
check(luckyBig.length > 0 && luckyBig.length < all2019.length, `remaining 999 does not treat all 2019 catches as stock (${luckyBig.length} of ${all2019.length})`);
check(luckyBig.length === 61, 'remaining 999 caps at the real number of eligible 2019 catches (61)');
check(JSON.stringify(stockRows(rBig)) === JSON.stringify(baseStock), 'remaining 999 still keeps the allowlist 2019 Trade Stock unchanged');

console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
process.exit(fails ? 1 : 0);

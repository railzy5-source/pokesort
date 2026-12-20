/**
 * Test: offline fallback transfer safety.
 *  - When game data is an offline fallback, no Pokémon is marked TRANSFER (all downgraded to REVIEW).
 *  - The report flags offline_fallback and counts transfer_blocked.
 *  - A non-offline (live/cached) source keeps its verdicts unchanged.
 * Run: npx tsx scripts/test-offline-fallback-safety.mts
 * Optional live check: POKESORT_LIVE=1 POKESORT_FIXTURE=./PGSStats.json npx tsx scripts/test-offline-fallback-safety.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import { analyzePgsExport, runFullAnalysis } from '../src/engine/sorterEngine';
import { buildOfflineFallbackData } from '../src/engine/offlineFallback';
import { generateSamplePgsStatsJson } from '../src/engine/sampleGenerator';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

async function main() {
  const candidates = [
    process.env.POKESORT_FIXTURE ? path.resolve(process.env.POKESORT_FIXTURE) : '',
    path.resolve(import.meta.dirname, '../PGSStats.json'),
    path.resolve(import.meta.dirname, '../public/assets/aistudio/PGSStats_e818d197.json'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  const raw: any = found ? JSON.parse(fs.readFileSync(found, 'utf8')) : generateSamplePgsStatsJson();
  console.log(found ? `Fixture: ${found}` : 'Fixture: generated sample');

  // Reference 1: same data labelled as live game data (no offline fallback path).
  const liveLabelRemote = { ...buildOfflineFallbackData(), sourceLabel: 'Live PvPoke + PokeMiners' };
  const before: any = analyzePgsExport(JSON.parse(JSON.stringify(raw)), {}, liveLabelRemote);

  console.log('\n1. Live-labelled source keeps TRANSFER verdicts');
  const beforeTransfer = before.mons.filter((m: any) => m.verdict === 'TRANSFER');
  check(before.meta.offline_fallback === false, 'meta.offline_fallback is false');
  check(before.meta.transfer_blocked === 0, 'meta.transfer_blocked is 0');
  check(beforeTransfer.length > 0, `non-offline source still has TRANSFER verdicts (${beforeTransfer.length})`);
  check(before.counts.verdicts.TRANSFER === beforeTransfer.length, 'counts.verdicts.TRANSFER matches the mon list');

  // Reference 2: the exact offline path with the safety block turned off (what the engine did before).
  const offlineRemote = buildOfflineFallbackData();
  const baseline: any = analyzePgsExport(
    JSON.parse(JSON.stringify(raw)),
    {},
    offlineRemote,
    undefined,
    undefined,
    { offlineFallback: false },
  );
  const baselineTransfer = baseline.mons.filter((m: any) => m.verdict === 'TRANSFER');

  // Offline run through the normal entry point (detection + block on).
  const offlineRes: any = await runFullAnalysis(JSON.parse(JSON.stringify(raw)), {}, { useOfflineFallbackOnly: true });
  const off = offlineRes.report;

  console.log('\n2. Offline fallback blocks every TRANSFER');
  const offTransfer = off.mons.filter((m: any) => m.verdict === 'TRANSFER');
  check(off.meta.offline_fallback === true, 'meta.offline_fallback is true');
  check(offTransfer.length === 0, `no mon is marked TRANSFER offline (found ${offTransfer.length})`);
  check((off.counts.verdicts.TRANSFER || 0) === 0, 'counts.verdicts.TRANSFER is 0');
  const vtransferGroup = (off.search_strings?.groups || []).find((g: any) => g.tag === 'VTRANSFER');
  check(
    !vtransferGroup || (vtransferGroup.target_count || 0) === 0,
    `no search string asks for offline transfers (VTRANSFER target_count=${vtransferGroup?.target_count ?? 0})`,
  );
  const blocked = off.mons.filter((m: any) => m.offline_transfer_blocked);
  check(baselineTransfer.length > 0, `offline baseline had TRANSFER verdicts to block (${baselineTransfer.length})`);
  check(blocked.length === baselineTransfer.length, `blocked transfers are tracked (${blocked.length}/${baselineTransfer.length})`);
  check(off.meta.transfer_blocked === blocked.length, 'meta.transfer_blocked matches blocked mons');
  check(
    blocked.every((m: any) => m.verdict === 'REVIEW' && /Offline data: transfer blocked/.test(String(m.why || ''))),
    'every blocked transfer is REVIEW with an offline warning in why',
  );

  console.log('\n3. Only TRANSFER changed in offline mode');
  const offlineByKey = new Map<string, any>();
  for (const m of off.mons) offlineByKey.set(String(m.id), m);
  const unexpected: string[] = [];
  for (const m of baseline.mons) {
    const o = offlineByKey.get(String(m.id));
    if (!o) {
      unexpected.push(`${m.name || m.id}: missing offline`);
      continue;
    }
    if (m.verdict === 'TRANSFER') {
      if (o.verdict !== 'REVIEW' || !o.offline_transfer_blocked) unexpected.push(`${m.name || m.id}: TRANSFER -> ${o.verdict}`);
    } else if (o.verdict !== m.verdict) {
      unexpected.push(`${m.name || m.id}: ${m.verdict} -> ${o.verdict}`);
    }
  }
  check(unexpected.length === 0, `only TRANSFER->REVIEW changed${unexpected.length ? ` (${unexpected.slice(0, 5).join(', ')})` : ''}`);
  const beforeOthers = baseline.mons.filter((m: any) => m.verdict !== 'TRANSFER').length;
  const offlineOthers = off.mons.filter((m: any) => !m.offline_transfer_blocked).length;
  check(beforeOthers === offlineOthers, `non-TRANSFER verdict count unchanged (${beforeOthers} vs ${offlineOthers})`);

  if (process.env.POKESORT_LIVE === '1') {
    console.log('\n4. Live data (network/cache) leaves TRANSFER untouched');
    const liveRes: any = await runFullAnalysis(JSON.parse(JSON.stringify(raw)), {}, {});
    const live = liveRes.report;
    console.log('  Live verdict counts:', JSON.stringify(live.counts.verdicts));
    check(live.meta.offline_fallback === false, 'live run meta.offline_fallback is false');
    check(live.meta.transfer_blocked === 0, 'live run meta.transfer_blocked is 0');
    check(live.mons.every((m: any) => !m.offline_transfer_blocked), 'no mon marked offline_transfer_blocked in live run');
    check(
      (live.counts.verdicts.TRANSFER || 0) === live.mons.filter((m: any) => m.verdict === 'TRANSFER').length,
      `live TRANSFER count matches mon list (${live.counts.verdicts.TRANSFER || 0})`,
    );
  }

  console.log(fails === 0 ? '\nAll offline fallback safety checks passed.' : `\n${fails} check(s) FAILED.`);
  process.exit(fails === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

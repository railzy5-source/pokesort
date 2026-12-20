/**
 * Test: View C / build affordability handles per-species candy that PGSStats does not export.
 *  - Cost side is accurate (species_candy / species_xl_candy need is filled from buildRowCosts).
 *  - With Rare Candy substitution OFF (default), a build needing species candy is CHECK, never READY.
 *  - With substitution ON and enough Rare Candy / Rare Candy XL, it may be READY.
 *  - resource_ledger has a species_candy row: unknown balance, required cost, reason "not in PGSStats export."
 * Run: npx tsx scripts/test-species-candy-affordability.mts  (needs POKESORT_FIXTURE or PGSStats.json)
 */
import { assessAlone, buildLedger, emptyCost, summarizeLedger, type CostBundle } from '../src/engine/resourceLedger';
import { runFullAnalysis } from '../src/engine/sorterEngine';
import { loadFixture } from './_fixture.mts';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};
const cost = (o: Partial<CostBundle>): CostBundle => ({ ...emptyCost(), ...o });
const fk = ['houndour'];

console.log('1. Species candy balance is unknown, with the PGSStats reason');
const baseLedger = buildLedger({
  items: [
    { item: 1301, itemName: 'RareCandy', count: 30 },
    { item: 1302, itemName: 'XlRareCandy', count: 20 },
  ],
} as any);
check(baseLedger.species_candy.state === 'unknown', 'species_candy balance is unknown (not zero)');
check(
  baseLedger.species_candy.state === 'unknown' && baseLedger.species_candy.reason === 'not in PGSStats export.',
  `unknown reason is "not in PGSStats export." (got ${baseLedger.species_candy.state === 'unknown' ? baseLedger.species_candy.reason : 'known'})`,
);
const row = summarizeLedger(baseLedger, { species_candy: 25 }).find((r) => r.key === 'species_candy');
check(Boolean(row) && row!.state === 'unknown', 'resource_ledger has a species_candy row marked unknown');
check(Boolean(row) && row!.required === 25, `species_candy row shows the required cost (${row?.required})`);
check(Boolean(row) && row!.reason === 'not in PGSStats export.', 'species_candy row shows the unknown reason');

console.log('\n2. Candy cost is CHECK when substitution is OFF (default)');
let r = assessAlone(cost({ species_candy: 25 }), baseLedger, fk, { allowRareCandy: false });
check(r.status === 'CHECK', `species candy need with substitution off is CHECK (got ${r.status})`);
check(r.status !== 'READY', 'it is not READY');
check(
  r.lines.some((l) => l.key === 'species_candy' && l.status === 'unknown' && l.need === 25),
  'the species_candy line is unknown and shows the need (25)',
);
r = assessAlone(cost({ species_candy: 25 }), baseLedger, fk);
check(r.status === 'CHECK', 'the default (no options) is the same: CHECK, never READY');
r = assessAlone(cost({ species_xl_candy: 15 }), baseLedger, fk);
check(r.status === 'CHECK', `species XL candy need with substitution off is CHECK (got ${r.status})`);

console.log('\n3. Substitution ON with enough Rare Candy / XL may be READY');
r = assessAlone(cost({ species_candy: 25 }), baseLedger, fk, { allowRareCandy: true });
check(r.status === 'READY', `25 species candy covered by 30 Rare Candy is READY (got ${r.status})`);
check(r.lines.some((l) => l.key === 'species_candy' && l.status === 'ok' && /Rare Candy/.test(l.note || '')), 'the line says it is covered by Rare Candy');
r = assessAlone(cost({ species_xl_candy: 15 }), baseLedger, fk, { allowRareCandy: true });
check(r.status === 'READY', `15 XL covered by 20 Rare Candy XL is READY (got ${r.status})`);
const lowRare = buildLedger({ items: [{ item: 1301, itemName: 'RareCandy', count: 10 }] } as any);
r = assessAlone(cost({ species_candy: 25 }), lowRare, fk, { allowRareCandy: true });
check(r.status === 'CHECK', `not enough Rare Candy (10 < 25) stays CHECK, not READY (got ${r.status})`);
r = assessAlone(cost({ species_candy: 25 }), buildLedger({ items: [] } as any), fk, { allowRareCandy: true });
check(r.status === 'CHECK', 'substitution ON with unknown/empty Rare Candy balance stays CHECK');

// Sequential: Rare Candy is consumed, so a second build cannot reuse it.
const two = [1, 2].map((i) => ({ id: 'b' + i, cost: cost({ species_candy: 20 }), familyKeys: fk }));
const seq = (await import('../src/engine/resourceLedger')).allocateQueue(two, baseLedger, { allowRareCandy: true });
check(
  seq[0].status === 'READY' && seq[1].status === 'CHECK' && !seq[1].lines.some((l) => l.status === 'ok' && l.key === 'species_candy'),
  `Rare Candy is consumed by the first build; the second cannot reuse it (${seq.map((x) => x.status).join(',')})`,
);

console.log('\n4. Engine: View C / build queue never marks candy-needing builds READY when flag is off');
const raw = loadFixture();
const run = async (data: any, cfg: any = {}) =>
  ((await runFullAnalysis(JSON.parse(JSON.stringify(data)), cfg, { useOfflineFallbackOnly: true })) as any).report;
const off: any = await run(raw, {});
const candyItems = (rep: any) =>
  (rep.grade.level_these || []).filter((i: any) => i.affordability && ['READY', 'CHECK'].includes(i.affordability.status) && (i.cost.candy > 0 || i.cost.xl > 0));
const offCandy = candyItems(off);
check(offCandy.length > 0, `builds that need candy were checked (${offCandy.length})`);
check(offCandy.every((i: any) => i.affordability.status === 'CHECK'), 'every candy-needing build is CHECK with substitution off');
check(
  (off.grade.level_these || []).filter((i: any) => i.affordability?.status === 'READY').every((i: any) => i.cost.candy === 0 && i.cost.xl === 0),
  'no READY build needs species candy',
);
const bundlesCandy = (off.grade.level_these || []).filter((i: any) => i.cost_bundle && i.cost.candy > 0);
check(bundlesCandy.length > 0 && bundlesCandy.every((i: any) => i.cost_bundle.species_candy === i.cost.candy), 'cost bundles carry the real species_candy cost (not 0)');
const ledRow = (off.resource_ledger || []).find((x: any) => x.key === 'species_candy');
check(Boolean(ledRow) && ledRow.state === 'unknown' && ledRow.required > 0, `report resource_ledger species_candy: unknown, required=${ledRow?.required}`);
check(Boolean(ledRow) && ledRow.reason === 'not in PGSStats export.', 'report resource_ledger reason is "not in PGSStats export."');

const rich = JSON.parse(JSON.stringify(raw));
rich.items = rich.items || [];
rich.items.push({ item: 1301, itemName: 'RareCandy', count: 1_000_000 }, { item: 1302, itemName: 'XlRareCandy', count: 1_000_000 });
const on: any = await run(rich, { allow_rare_candy_substitute: true });
const onReadyCandy = (on.grade.level_these || []).filter(
  (i: any) => i.affordability?.status === 'READY' && (i.cost.candy > 0 || i.cost.xl > 0),
);
check(onReadyCandy.length > 0, `with the flag ON and plenty of Rare Candy, candy builds can be READY (${onReadyCandy.length})`);
check(
  onReadyCandy.every((i: any) => i.affordability.lines.some((l: any) => l.key.startsWith('species_') && /Rare Candy/.test(l.note || ''))),
  'READY candy builds show that Rare Candy covers the need',
);
const offRich: any = await run(rich, {});
check(
  (offRich.grade.level_these || []).filter((i: any) => i.affordability?.status === 'READY').every((i: any) => i.cost.candy === 0 && i.cost.xl === 0),
  'same export with flag OFF (default) still never marks candy builds READY',
);

console.log(fails === 0 ? '\nAll species candy affordability checks passed.' : `\n${fails} check(s) FAILED.`);
process.exit(fails === 0 ? 0 : 1);

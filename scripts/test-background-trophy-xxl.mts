/**
 * Test: background-only Pokémon keep trophy IV and XXL protections.
 *  - A 97.7%+ IV background-only Pokémon stays KEEP (not TRANSFER).
 *  - An XXL (size 5) background-only Pokémon stays KEEP (not TRANSFER).
 *  - A plain background-only duplicate still goes to TRANSFER (control).
 * Run: npx tsx scripts/test-background-trophy-xxl.mts  (needs POKESORT_FIXTURE or PGSStats.json)
 */
import { analyzePgsExport } from '../src/engine/sorterEngine';
import { buildOfflineFallbackData } from '../src/engine/offlineFallback';
import { loadFixture } from './_fixture.mts';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

const raw = loadFixture();
const remote = buildOfflineFallbackData();
// Offline block is off so TRANSFER verdicts stay visible; this test is about the background rule.
const run = (data: any): any =>
  analyzePgsExport(JSON.parse(JSON.stringify(data)), {}, remote, undefined, undefined, { offlineFallback: false });

const baseline: any = run(raw);
const bgTransfer = baseline.mons.filter(
  (m: any) => m.verdict === 'TRANSFER' && /background/i.test(`${m.role || ''} ${m.why || ''}`),
);
check(bgTransfer.length > 0, `fixture has background-only transfer candidates (${bgTransfer.length})`);

const rawById = new Map<string, any>();
for (const p of raw.pokemons || raw.pokemon || []) rawById.set(String(p.id), p);

const memorable = new Set([420, 666, 777, 1337, 2000, 2500, 3000, 4000]);
const candidates = bgTransfer.filter((m: any) => {
  const p = rawById.get(String(m.id).split(':').slice(1).join(':'));
  return p && !m.shadow && (m.pvp || []).length === 0 && !memorable.has(m.cp);
});
check(candidates.length > 0, `found a safe background-only base (${candidates.length})`);
if (candidates.length === 0) process.exit(1);

const baseMon = candidates[0];
const rawId = String(baseMon.id).split(':').slice(1).join(':');
const baseRaw = rawById.get(rawId)!;

const mutated: any = JSON.parse(JSON.stringify(raw));
const cloneRaw = (id: string): any => {
  const c = JSON.parse(JSON.stringify(baseRaw));
  c.id = id;
  if (c.pokemonDisplay) c.pokemonDisplay.displayId = id;
  mutated.pokemons.push(c);
  return c;
};

const trophy = cloneRaw('test-bg-trophy');
trophy.individualAttack = 15;
trophy.individualDefense = 14;
trophy.individualStamina = 15;
trophy.atk = 15;
trophy.def = 14;
trophy.sta = 15;
trophy.size = 1;

const xxl = cloneRaw('test-bg-xxl');
xxl.individualAttack = 10;
xxl.individualDefense = 10;
xxl.individualStamina = 10;
xxl.atk = 10;
xxl.def = 10;
xxl.sta = 10;
xxl.size = 5;

const plain = cloneRaw('test-bg-plain');
plain.individualAttack = 10;
plain.individualDefense = 10;
plain.individualStamina = 10;
plain.atk = 10;
plain.def = 10;
plain.sta = 10;
plain.size = 1;

const after: any = run(mutated);
const byRawId = new Map<string, any>();
for (const m of after.mons) byRawId.set(String(m.id).split(':').slice(1).join(':'), m);

console.log('\nBackground trophy / XXL checks');
const t = byRawId.get('test-bg-trophy');
const x = byRawId.get('test-bg-xxl');
const p = byRawId.get('test-bg-plain');
console.log(`  trophy: ${t?.species} IV ${t?.iv} (${t?.iv_pct}%) verdict=${t?.verdict}`);
check(Boolean(t), 'trophy clone is in the report');
check(t?.iv_pct >= 97.7, `trophy clone has >= 97.7% IV (${t?.iv_pct}%)`);
check(t?.verdict === 'KEEP', `97.7%+ IV background-only Pokémon stays KEEP (got ${t?.verdict})`);
check(t?.verdict !== 'TRANSFER' && !/background transfer/i.test(String(t?.role || '')), 'it is not routed by the background TRANSFER branch');

console.log(`  xxl: ${x?.species} IV ${x?.iv} (${x?.iv_pct}%) size=${x?.size_code} verdict=${x?.verdict}`);
check(x?.size_code === 5, `XXL clone has size code 5 (${x?.size_code})`);
check(x?.verdict === 'KEEP', `XXL background-only Pokémon stays KEEP (got ${x?.verdict})`);
check(x?.verdict !== 'TRANSFER' && !/background transfer/i.test(String(x?.role || '')), 'it is not routed by the background TRANSFER branch');

console.log(`  plain: ${p?.species} IV ${p?.iv} (${p?.iv_pct}%) verdict=${p?.verdict} role=${p?.role}`);
check(p?.verdict === 'TRANSFER', `plain low-IV background-only duplicate still goes to TRANSFER (got ${p?.verdict})`);
check(/background transfer/i.test(String(p?.role || '')), 'control uses the background TRANSFER branch');

console.log(fails === 0 ? '\nAll background trophy/XXL checks passed.' : `\n${fails} check(s) FAILED.`);
process.exit(fails === 0 ? 0 : 1);

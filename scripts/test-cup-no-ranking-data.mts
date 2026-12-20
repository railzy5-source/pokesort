/**
 * A cup must only be active when its PvPoke ranking data really loaded.
 * An enabled cup with no ranking file (404 / empty) must report active: false,
 * ranking_status: no_ranking_data, evaluable: false, missing_fields includes
 * 'ranking_file', and must not show a candidate list or evaluated_count.
 * Run: npx tsx scripts/test-cup-no-ranking-data.mts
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
const d: any = buildOfflineFallbackData();
// Offline fallback only has rankings for fantasy.
const run = (remote: any, cups: string[]): any =>
  analyzePgsExport(
    JSON.parse(JSON.stringify(raw)),
    { pvp: { cups } },
    remote,
    undefined,
    undefined,
    { offlineFallback: false },
  );
const cupOf = (r: any, key: string) => (r.cups || []).find((c: any) => c.key === key);

const enabledMissing = ['fantasy', 'color', 'electric', 'fighting'];
const rep = run(d, enabledMissing);
const baseline = run(d, ['fantasy']);

console.log('1. Cups with loaded ranking data stay active');
for (const key of ['open_gl', 'fantasy']) {
  const c = cupOf(rep, key);
  check(Boolean(c), `${key} exists in cup report`);
  if (!c) continue;
  check(c.active === true, `${key} is active`);
  check(c.ranking_loaded === true, `${key} reports ranking_loaded: true`);
  check(c.ranking_status === 'loaded', `${key} reports ranking_status: loaded`);
  check(c.evaluable === true, `${key} is evaluable`);
  check(!c.missing_fields.includes('ranking_file'), `${key} does not list ranking_file as missing`);
  check(c.candidate_count > 0 && c.candidates.length > 0, `${key} has a real candidate list (${c.candidate_count})`);
  check(c.evaluated_count > 0, `${key} has a real evaluated_count (${c.evaluated_count})`);
}

console.log('\n2. Enabled cups with no ranking file are not active and show no candidates');
for (const key of ['color', 'electric', 'fighting']) {
  const c = cupOf(rep, key);
  check(Boolean(c), `${key} exists in cup report`);
  if (!c) continue;
  check(c.active === false, `${key} reports active: false despite being enabled in config`);
  check(c.ranking_loaded === false, `${key} reports ranking_loaded: false`);
  check(c.ranking_status === 'no_ranking_data', `${key} reports ranking_status: no_ranking_data`);
  check(c.evaluable === false, `${key} reports evaluable: false`);
  check(c.missing_fields.includes('ranking_file'), `${key} missing_fields includes ranking_file`);
  check(c.candidate_count === 0, `${key} candidate_count is 0 (was a misleading list)`);
  check(Array.isArray(c.candidates) && c.candidates.length === 0, `${key} candidates list is empty`);
  check(c.evaluated_count === 0, `${key} evaluated_count is 0`);
  check(
    c.notes.some((n: string) => /no pvpoke ranking file/i.test(n)),
    `${key} note explains that no ranking file was loaded`,
  );
}

console.log('\n3. Settings data and active cup keys exclude missing cups');
check(
  !(rep.settings.cups || []).includes('color') &&
    !(rep.settings.cups || []).includes('electric') &&
    !(rep.settings.cups || []).includes('fighting'),
  'settings.cups does not list cups without ranking data',
);
check((rep.settings.cups || []).includes('fantasy'), 'settings.cups still lists fantasy');
const avail = (key: string) =>
  (rep.settings.available_cups || []).find((c: any) => c.key === key);
check(avail('color')?.ranking_loaded === false, 'available_cups marks color ranking_loaded: false');
check(avail('fantasy')?.ranking_loaded === true, 'available_cups marks fantasy ranking_loaded: true');
check(avail('open_gl')?.ranking_loaded === true, 'available_cups marks open_gl ranking_loaded: true');
check(
  !Object.keys(rep.grade?.cup_readiness || {}).some((k) => ['color', 'electric', 'fighting'].includes(k)),
  'cup_readiness has no entries for cups without ranking data',
);

console.log('\n4. Verdicts and other output are unchanged by dead cup toggles');
check(
  JSON.stringify(rep.counts.verdicts) === JSON.stringify(baseline.counts.verdicts),
  'verdict counts with dead cups enabled equal verdict counts without them',
);
check(
  JSON.stringify((rep.raid_teams || []).map((t: any) => t.type)) ===
    JSON.stringify((baseline.raid_teams || []).map((t: any) => t.type)),
  'raid team structure is unchanged',
);
check(
  JSON.stringify(rep.max_teams || []) === JSON.stringify(baseline.max_teams || []),
  'Max Battle output is unchanged',
);

console.log('\n5. A cup becomes active again when its ranking file really loads');
const dColor: any = JSON.parse(JSON.stringify(d));
dColor.cupRanks.color = JSON.parse(JSON.stringify(d.cupRanks.fantasy));
const repColor = run(dColor, ['fantasy', 'color']);
const cc = cupOf(repColor, 'color');
check(cc?.active === true, 'color is active when cupRanks.color has rows');
check(cc?.ranking_loaded === true, 'color reports ranking_loaded: true with rows');
check(cc?.ranking_status === 'loaded', 'color reports ranking_status: loaded with rows');
check(cc?.evaluable === true, 'color is evaluable with rows');
check(cc?.candidate_count > 0 && cc?.candidates.length > 0, `color shows candidates when data loads (${cc?.candidate_count})`);
check((repColor.settings.cups || []).includes('color'), 'settings.cups lists color when data loads');
check(avail('color')?.ranking_loaded === false, 'original report still marks color missing (no regression)');

console.log('\n6. Inactive cups are not labeled no ranking data before request');
const baseColor = cupOf(baseline, 'color');
check(baseColor?.ranking_status === 'not_requested', 'inactive color has ranking_status: not_requested');
check(baseColor?.ranking_requested === false, 'inactive color has ranking_requested: false');
check(baseColor?.ranking_loaded === false, 'inactive color has ranking_loaded: false');
check(baseColor?.active === false, 'inactive color is not active');
check(baseColor?.missing_fields.includes('ranking_not_requested'), 'inactive color lists ranking_not_requested');
check(!baseColor?.missing_fields.includes('ranking_file'), 'inactive color does not list ranking_file as missing');
check(
  baseColor?.notes.some((n: string) => /not requested yet/i.test(n)),
  'inactive color note says the ranking file is not requested yet',
);
const baseAvailColor = (baseline.settings.available_cups || []).find((c: any) => c.key === 'color');
check(baseAvailColor?.ranking_requested === false, 'available_cups marks inactive color ranking_requested: false');
check(baseAvailColor?.ranking_loaded === false, 'available_cups marks inactive color ranking_loaded: false');
const dElectric: any = JSON.parse(JSON.stringify(d));
dElectric.cupRanks.electric = JSON.parse(JSON.stringify(d.cupRanks.fantasy));
const repElectric = run(dElectric, ['fantasy', 'electric']);
const ec = cupOf(repElectric, 'electric');
check(ec?.active === true, 'turning on inactive electric cup activates it when its ranking file loads');
check(ec?.ranking_requested === true, 'active electric cup reports ranking_requested: true');
check(ec?.candidate_count > 0, 'active electric cup shows candidates');
const availElectric = (repElectric.settings.available_cups || []).find((c: any) => c.key === 'electric');
check(availElectric?.ranking_loaded === true, 'available_cups marks electric ranking_loaded: true after load');

console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
process.exit(fails ? 1 : 0);

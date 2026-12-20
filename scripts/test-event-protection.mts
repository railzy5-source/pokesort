/**
 * Data-driven event protection:
 *  - background allowlist and rare costume rules live in eventProtection.ts
 *  - known entries keep their existing behavior
 *  - an unrecognised background or costume is KEEP with a REVIEW note, never TRANSFER
 * Run: npx tsx scripts/test-event-protection.mts
 */
import { analyzePgsExport } from '../src/engine/sorterEngine';
import { buildOfflineFallbackData } from '../src/engine/offlineFallback';
import {
  BACKGROUND_ALLOWLIST,
  RARE_COSTUME_RULES,
  isKnownBackgroundCard,
  isRareCostumeForm,
  matchBackgroundAllowlist,
} from '../src/engine/eventProtection';
import { loadFixture } from './_fixture.mts';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

console.log('1. Data tables');
const cards = new Set(BACKGROUND_ALLOWLIST.map((r) => r.card_id));
for (const id of ['336', '418', '241', '8', '340', '419', '407', '224', '420', '426', '213']) {
  check(cards.has(id), `background allowlist has card ${id}`);
}
check(!isKnownBackgroundCard('89') && !isKnownBackgroundCard('313') && !isKnownBackgroundCard('422'), 'unknown card ids are not in the allowlist');
check(BACKGROUND_ALLOWLIST.every((r) => Boolean(r.label)), 'every background rule has a label');
check(RARE_COSTUME_RULES.every((r) => Boolean(r.id && r.label && r.pattern)), 'every rare costume rule has id, label, pattern');
for (const form of ['EspeonGofest2024Sscarf', 'PikachuTshirt03', 'UnownO', 'FlabebeRed', 'MiniorGreen', 'SinisteaPHalloween202601', 'FurfrouDandy']) {
  check(isRareCostumeForm(form), `known rare costume form is recognised: ${form}`);
}
check(!isRareCostumeForm('MachampWildarea202601'), 'new costume form is not in the rare list');
check(!isRareCostumeForm('FurfrouNatural'), 'Furfrou Natural is not a rare trim');

console.log('\n2. Known background allowlist behavior is preserved');
const mk = (o: any): any => ({
  location_card: '', species: { speciesId: 'pikachu', tags: [] }, is_shiny: false, is_costume: false,
  is_gigantamax: false, a: 10, d: 10, s: 10, mega_sid: null, ...o,
});
check(matchBackgroundAllowlist(mk({ location_card: '336', is_costume: true })), 'card 336 Pikachu costume is protected');
check(!matchBackgroundAllowlist(mk({ location_card: '336', is_costume: false })), 'card 336 without costume is not protected');
check(matchBackgroundAllowlist(mk({ location_card: '419', species: { speciesId: 'hawlucha', tags: [] } })), 'card 419 Hawlucha is protected');
check(matchBackgroundAllowlist(mk({ location_card: '420', species: { speciesId: 'duraludon', tags: [] }, is_gigantamax: true })), 'card 420 G-Max Duraludon is protected');
check(matchBackgroundAllowlist(mk({ location_card: '426', species: { speciesId: 'mewtwo', tags: ['legendary'] } })), 'card 426 legendary is protected');
check(matchBackgroundAllowlist(mk({ location_card: '213', species: { speciesId: 'pawniard', tags: [] }, is_shiny: true })), 'card 213 shiny Pawniard is protected');
check(matchBackgroundAllowlist(mk({ location_card: '213', species: { speciesId: 'nickit', tags: [] }, is_shiny: true })), 'card 213 shiny Nickit is protected');
check(!matchBackgroundAllowlist(mk({ location_card: '213', species: { speciesId: 'nickit', tags: [] }, is_shiny: false })), 'card 213 non-shiny is not protected (known weak card)');

console.log('\n3. PGSStats.json unknown backgrounds / costumes are KEEP with REVIEW note');
const raw0: any = loadFixture();
const run = (raw: any): any => analyzePgsExport(raw, {}, buildOfflineFallbackData(), undefined, undefined, { offlineFallback: false });
const rep = run(JSON.parse(JSON.stringify(raw0)));
const unknownBg = rep.mons.filter((m: any) => ['89', '313', '422'].includes(String(m.location_card)) && m.verdict === 'KEEP');
check(unknownBg.length === 23, `unknown background copies are KEEP (${unknownBg.length})`);
check(
  unknownBg.every((m: any) => (m.warnings || []).some((w: string) => /unrecognised background/i.test(w) && /verify before transfer/i.test(w))),
  'every kept unknown background has the REVIEW note',
);
check(
  !rep.mons.some((m: any) => ['89', '313', '422'].includes(String(m.location_card)) && m.verdict === 'TRANSFER'),
  'no unknown background is TRANSFER',
);
const unknownCostumeWarn = rep.mons.filter((m: any) => (m.warnings || []).some((w: string) => /unrecognised costume/i.test(w)));
check(unknownCostumeWarn.length > 0, `unknown costumes are flagged with the REVIEW note (${unknownCostumeWarn.length})`);
check(
  unknownCostumeWarn.every((m: any) => m.verdict !== 'TRANSFER'),
  'no unknown costume with the REVIEW note is TRANSFER',
);
check(
  unknownCostumeWarn.some((m: any) => m.verdict === 'KEEP'),
  `unknown costumes that have no other rule are KEEP (${unknownCostumeWarn.filter((m: any) => m.verdict === 'KEEP').length})`,
);
check(
  !rep.mons.some((m: any) => m.verdict === 'TRANSFER' && (m.warnings || []).some((w: string) => /unrecognised costume/i.test(w))),
  'zero unknown costume copies remain TRANSFER',
);
check(
  unknownCostumeWarn.every((m: any) => /verify before transfer/i.test((m.warnings || []).join(' '))),
  'unknown costume note says verify before transfer',
);
const counts = rep.counts.verdicts;
check(
  counts.KEEP === 586 && counts.TRANSFER === 302 && counts.TRADE === 188 &&
    counts.BUILD_RAID === 110 && counts.BUILD_MEGA === 30 && counts.BUILD_GYM === 19 &&
    counts.BUILD_PVP === 40 && counts.BUILD_MAX === 51,
  `verdict counts match: only TRANSFER moved to KEEP (${JSON.stringify(counts)})`,
);

console.log('\n4. Synthetic unrecognised background / costume with no other protection -> KEEP/REVIEW');
const base = rep.mons.find(
  (m: any) => m.verdict === 'TRANSFER' && !/unrecognised/i.test((m.warnings || []).join(' ')) && !m.location_card && m.role === 'Surplus transfer',
);
check(Boolean(base), 'found a plain TRANSFER base for the synthetic test');
if (base) {
  const rawId = String(base.id).split(':').slice(1).join(':');
  const baseRaw = raw0.pokemons.find((p: any) => String(p.id) === rawId);
  const mutated: any = JSON.parse(JSON.stringify(raw0));
  const add = (id: string, change: (p: any) => void) => {
    const p = JSON.parse(JSON.stringify(baseRaw));
    p.id = id;
    if (p.pokemonDisplay) p.pokemonDisplay.displayId = id;
    change(p);
    mutated.pokemons.push(p);
  };
  add('test-unknown-bg', (p) => {
    p.pokemonDisplay = { ...(p.pokemonDisplay || {}), locationCard: { locationCard: 999999 } };
  });
  add('test-unknown-costume', (p) => {
    p.pokemonDisplay = { ...(p.pokemonDisplay || {}), formName: 'NewCostume2027' };
  });
  const after = run(mutated);
  const byRawId = new Map<string, any>();
  for (const m of after.mons) byRawId.set(String(m.id).split(':').slice(1).join(':'), m);
  const bg = byRawId.get('test-unknown-bg');
  const cst = byRawId.get('test-unknown-costume');
  console.log(`  unknown background clone: verdict=${bg?.verdict} role=${bg?.role}`);
  console.log(`  unknown costume clone: verdict=${cst?.verdict} role=${cst?.role}`);
  check(bg?.verdict === 'KEEP', 'unknown background clone is KEEP, not TRANSFER');
  check((bg?.warnings || []).some((w: string) => /unrecognised background/i.test(w) && /verify before transfer/i.test(w)), 'unknown background clone carries the REVIEW note');
  check(cst?.verdict === 'KEEP', 'unknown costume clone is KEEP, not TRANSFER');
  check((cst?.warnings || []).some((w: string) => /unrecognised costume/i.test(w) && /verify before transfer/i.test(w)), 'unknown costume clone carries the REVIEW note');
}

console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
process.exit(fails ? 1 : 0);

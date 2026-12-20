/**
 * Cross-league and cross-cup PvPoke comparison validation.
 *
 * Fixtures are generated from PvPoke's own GameMaster and ranking data for:
 * - Great League Open (cup all, CP 1500)
 * - Ultra League Open (cup all, CP 2500)
 * - Master League Open (cup all, CP 10000)
 * - Mountain Cup (Great League limited cup, CP 1500)
 * - Willpower Cup (Great League limited cup, CP 1500)
 *
 * Run: npx tsx scripts/test-pvp-cross-format.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import { effectiveStats, simulateMatchup, type Combatant, type SimEvent, type SimMoveSpec } from '../src/engine/battleSim';
import { computeCp } from '../src/engine/cpmTable';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

const fixturesDir = path.resolve(import.meta.dirname, 'fixtures');
const defs = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'pvpoke-cross-format-defs.json'), 'utf8'));

const FORMATS = [
  { id: 'great-open', title: 'Great League Open', cup: 'all', cp: 1500 },
  { id: 'ultra-open', title: 'Ultra League Open', cup: 'all', cp: 2500 },
  { id: 'master-open', title: 'Master League Open', cup: 'all', cp: 10000 },
  { id: 'mountain-cup', title: 'Mountain Cup', cup: 'mountain', cp: 1500 },
  { id: 'willpower-cup', title: 'Willpower Cup', cup: 'willpower', cp: 1500 },
];

const fastMoveIds = new Set<string>();
for (const [id, m] of Object.entries<any>(defs.moves)) {
  if (Number(m.energyGain ?? 0) > 0) fastMoveIds.add(normMove(id));
}

function normMove(name: string): string {
  return String(name).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function toMove(id: string): SimMoveSpec {
  const m = defs.moves[id];
  if (!m) throw new Error(`Missing move definition: ${id}`);
  return {
    moveId: id,
    name: id,
    type: m.type,
    power: m.power,
    energy: m.energyGain > 0 ? m.energyGain : m.energy,
    turns: m.turns,
    buffs: m.buffs ?? undefined,
    buffTarget: m.buffTarget ?? undefined,
    buffApplyChance: m.buffApplyChance,
  };
}

function makeCombatant(spec: any, label: string): Combatant {
  const sp = defs.species[spec.sid];
  if (!sp) throw new Error(`Missing species definition: ${spec.sid}`);
  const isShadow = String(spec.sid).endsWith('_shadow');
  const st = effectiveStats({ baseStats: sp.baseStats } as any, spec.a, spec.d, spec.s, spec.level, isShadow);
  return {
    uid: label,
    sid: spec.sid,
    name: label,
    types: sp.types,
    atk: st.atk,
    def: st.def,
    maxHp: st.hp,
    fast: toMove(spec.fast),
    charged1: toMove(spec.c1),
    charged2: toMove(spec.c2),
    usedCurrentMoves: true,
  };
}

function pvSignature(timeline: any[]): string[] {
  return timeline
    .filter((e) => e.t === 'fast' || e.t === 'charged' || e.t === 'shield')
    .map((e) => (e.t === 'shield' ? `${e.a === 0 ? 'A' : 'B'}:SHIELD` : `${e.a === 0 ? 'A' : 'B'}:${normMove(e.n)}`));
}

function fbSignature(trace: SimEvent[]): string[] {
  const out: string[] = [];
  for (const ev of trace) {
    if (ev.kind === 'charged' && ev.shielded) out.push(`${ev.side === 'A' ? 'B' : 'A'}:SHIELD`);
    out.push(`${ev.side}:${normMove(ev.moveId)}`);
  }
  return out;
}

function chargedSignature(sig: string[]): string[] {
  return sig.filter((x) => x.endsWith(':SHIELD') || !fastMoveIds.has(x.slice(x.indexOf(':') + 1)));
}

function firstActionDifference(a: string[], b: string[]): string {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return `index ${i}: Freebuff ${a[i] ?? '—'} vs PvPoke ${b[i] ?? '—'}`;
  }
  return 'none';
}

function classifyCrossDisagreement(fb: any, pv: any, fbSig: string[], pvSig: string[]): string {
  const cFb = chargedSignature(fbSig);
  const cPv = chargedSignature(pvSig);
  if (cFb.join('|') !== cPv.join('|')) {
    if ((fb.winner === 'tie') !== (pv.winner === 'tie')) {
      return 'close-battle tie/win edge: shield, CMP or final-turn ordering';
    }
    const diff = firstActionDifference(cFb, cPv);
    if (diff.includes('SHIELD')) return 'shield decision or ordering with charged move';
    return 'charged-move selection, energy timing or buff/debuff handling';
  }
  if (fbSig.join('|') !== pvSig.join('|')) return 'move timing or action order';
  if (fb.hpLeftA !== pv.hpA || fb.hpLeftB !== pv.hpB || fb.ratingA !== pv.ratingA) return 'damage, HP or buff/debuff calculation';
  if (Math.abs(fb.energyLeftA - pv.energyA) > 1 || Math.abs(fb.energyLeftB - pv.energyB) > 1) return 'energy handling';
  return 'other simulation detail';
}

function expectedStats(spec: any, stats: { atk: number; def: number; hp: number }) {
  if (!String(spec.sid).endsWith('_shadow')) return stats;
  return { atk: stats.atk * 1.2, def: stats.def / 1.2, hp: stats.hp };
}

console.log('Cross-league and cross-cup simulator validation against PvPoke\n');
console.log(`Shared fixture definitions: GameMaster ${defs.gameMasterTimestamp}; ${Object.keys(defs.species).length} species; ${Object.keys(defs.moves).length} moves`);

const formatSummaries: any[] = [];

for (const expected of FORMATS) {
  const fixture = JSON.parse(fs.readFileSync(path.join(fixturesDir, `pvpoke-${expected.id}-validation.json`), 'utf8'));
  const fmt = fixture.format;
  const matchups = fixture.matchups;
  console.log(`\n=== ${expected.title} (cup=${expected.cup}, CP cap=${expected.cp}) ===`);

  const checkFormat = (ok: boolean, msg: string) => check(ok, `${expected.title}: ${msg}`);

  checkFormat(fmt.id === expected.id && fmt.title === expected.title && fmt.cup === expected.cup && fmt.cp === expected.cp, `fixture format metadata matches cup ${expected.cup} and CP ${expected.cp}`);
  checkFormat(fmt.levelCap === 50, 'format level cap is 50');
  checkFormat(matchups.length === fixture.matchupCount && matchups.length >= 80, `${matchups.length} matchups present and matchups count matches metadata`);
  checkFormat(new Set(matchups.map((m: any) => m.id)).size === matchups.length, 'all matchup IDs are unique');

  let statsBad = 0;
  let cpBad = 0;
  let levelIvBad = 0;
  let moveLegalBad = 0;
  let deterministic = true;
  let winnerAgreement = 0;
  let exactSeq = 0;
  let chargedSeq = 0;
  let fastCountAgreement = 0;
  let ratingAbsSum = 0;
  let ratingMax = 0;
  let hpAAbsSum = 0;
  let hpBAbsSum = 0;
  let hpAMax = 0;
  let hpBMax = 0;
  let energyAAbsSum = 0;
  let energyBAbsSum = 0;
  let energyAMax = 0;
  let energyBMax = 0;
  const rows: any[] = [];

  const specs = new Map<string, any>();
  for (const m of matchups) {
    specs.set(m.member.sid + '|' + m.member.a + '/' + m.member.d + '/' + m.member.s + '/' + m.member.level + '/' + m.member.fast + '/' + m.member.c1 + '/' + m.member.c2, m.member);
    specs.set(m.opponent.sid + '|' + m.opponent.a + '/' + m.opponent.d + '/' + m.opponent.s + '/' + m.opponent.level + '/' + m.opponent.fast + '/' + m.opponent.c1 + '/' + m.opponent.c2, m.opponent);
  }

  // Format-specific input checks: CP/stat/level/IV/legality/shadow-form data.
  for (const spec of specs.values()) {
    const sp = defs.species[spec.sid];
    const spEntry = sp;
    if (!spEntry) {
      statsBad++;
      moveLegalBad++;
      continue;
    }
    if (spec.level < 1 || spec.level > 50 || [spec.a, spec.d, spec.s].some((iv) => iv < 0 || iv > 15)) levelIvBad++;
    const cp = computeCp(spEntry.baseStats, spec.a, spec.d, spec.s, spec.level);
    if (cp === null || cp < 10 || cp > expected.cp) cpBad++;
    for (const [kind, id, pool] of [
      ['fast', spec.fast, spEntry.fastMoves],
      ['charged', spec.c1, spEntry.chargedMoves],
      ['charged', spec.c2, spEntry.chargedMoves],
    ] as [string, string, string[]][]) {
      if (!defs.moves[id] || !Array.isArray(pool) || !pool.includes(id)) moveLegalBad++;
      if (kind === 'charged' && id === 'none') moveLegalBad++;
    }
  }

  for (const m of matchups) {
    const a = makeCombatant(m.member, `A:${m.member.sid}`);
    const b = makeCombatant(m.opponent, `B:${m.opponent.sid}`);
    const pv = m.pvpoke;
    const expA = expectedStats(m.member, pv.statsA);
    const expB = expectedStats(m.opponent, pv.statsB);
    if (
      Math.abs(a.atk - expA.atk) > 0.01 || Math.abs(a.def - expA.def) > 0.01 || a.maxHp !== expA.hp || a.maxHp !== pv.maxHpA ||
      Math.abs(b.atk - expB.atk) > 0.01 || Math.abs(b.def - expB.def) > 0.01 || b.maxHp !== expB.hp || b.maxHp !== pv.maxHpB
    ) {
      statsBad++;
    }
    const cpA = computeCp(defs.species[m.member.sid].baseStats, m.member.a, m.member.d, m.member.s, m.member.level);
    const cpB = computeCp(defs.species[m.opponent.sid].baseStats, m.opponent.a, m.opponent.d, m.opponent.s, m.opponent.level);
    if (cpA !== pv.cpA || cpB !== pv.cpB) cpBad++;
    if (cpA === null || cpB === null || cpA > expected.cp || cpB > expected.cp) cpBad++;

    const opts = {
      shieldsA: m.shields,
      shieldsB: m.shields,
      startEnergyA: m.startEnergyA,
      startEnergyB: m.startEnergyB,
      trace: true,
    };
    const fb = simulateMatchup(a, b, opts);
    const fb2 = simulateMatchup(a, b, opts);
    if (fb.winner !== fb2.winner || fb.ratingA !== fb2.ratingA || fb.hpLeftA !== fb2.hpLeftA || fb.hpLeftB !== fb2.hpLeftB || fb.energyLeftA !== fb2.energyLeftA || fb.energyLeftB !== fb2.energyLeftB) {
      deterministic = false;
    }

    if (fb.winner === pv.winner) winnerAgreement++;
    const fbSig = fbSignature(fb.trace || []);
    const pvSig = pvSignature(pv.timeline || []);
    if (fbSig.join('|') === pvSig.join('|')) exactSeq++;
    const fbCharged = chargedSignature(fbSig);
    const pvCharged = chargedSignature(pvSig);
    if (fbCharged.join('|') === pvCharged.join('|')) chargedSeq++;
    const fastCounts = (sig: string[]) => {
      const counts: Record<string, number> = {};
      for (const x of sig) if (!x.endsWith(':SHIELD') && fastMoveIds.has(x.slice(x.indexOf(':') + 1))) counts[x] = (counts[x] ?? 0) + 1;
      return JSON.stringify(Object.keys(counts).sort().map((k) => [k, counts[k]]));
    };
    if (fastCounts(fbSig) === fastCounts(pvSig)) fastCountAgreement++;

    const ratingDiff = Math.abs(fb.ratingA - pv.ratingA);
    ratingAbsSum += ratingDiff;
    ratingMax = Math.max(ratingMax, ratingDiff);
    const hpADiff = Math.abs(fb.hpLeftA - pv.hpA);
    const hpBDiff = Math.abs(fb.hpLeftB - pv.hpB);
    hpAAbsSum += hpADiff;
    hpBAbsSum += hpBDiff;
    hpAMax = Math.max(hpAMax, hpADiff);
    hpBMax = Math.max(hpBMax, hpBDiff);
    const enADiff = Math.abs(fb.energyLeftA - pv.energyA);
    const enBDiff = Math.abs(fb.energyLeftB - pv.energyB);
    energyAAbsSum += enADiff;
    energyBAbsSum += enBDiff;
    energyAMax = Math.max(energyAMax, enADiff);
    energyBMax = Math.max(energyBMax, enBDiff);

    rows.push({ m, fb, pv, fbSig, pvSig, fbCharged, pvCharged, winnerEq: fb.winner === pv.winner, ratingDiff, hpADiff, hpBDiff, enADiff, enBDiff });
  }

  const total = matchups.length;
  const pct = (x: number) => Math.round((x / total) * 1000) / 10;
  const specList = Array.from(specs.values());
  const specSids = Array.from(new Set(specList.map((s) => s.sid)));
  const types = new Set<string>();
  for (const sid of specSids) for (const t of defs.species[sid].types) if (t !== 'none') types.add(t);
  const rankValues = specList.map((s) => s.rank).filter((r) => typeof r === 'number');
  const shadows = specList.filter((s) => s.sid.endsWith('_shadow'));
  const nonShadows = specList.filter((s) => !s.sid.endsWith('_shadow'));
  const formSpecs = specList.filter((s) => /_alolan|_galarian|_origin|_crowned|_white|_complete|_hisuian|_paldean/.test(s.sid));
  const mirrorMatchups = rows.filter((r) => r.m.member.sid === r.m.opponent.sid).length;
  const closeCases = rows.filter((r) => Math.abs(r.pv.ratingA - 500) <= 75).length;
  const clearCases = rows.filter((r) => r.pv.ratingA >= 650 || r.pv.ratingA <= 350).length;
  const pvWinners = { A: 0, B: 0, tie: 0 } as Record<string, number>;
  for (const r of rows) pvWinners[r.pv.winner]++;
  const fastTurns = new Set<number>();
  const chargedCosts = new Set<number>();
  const usedMoves = new Set<string>();
  for (const spec of specList) {
    for (const id of [spec.fast, spec.c1, spec.c2]) usedMoves.add(id);
  }
  for (const id of usedMoves) {
    const mv = defs.moves[id];
    if (!mv) continue;
    if (Number(mv.energyGain ?? 0) > 0) fastTurns.add(Number(mv.turns));
    else chargedCosts.add(Number(mv.energy));
  }
  const buffMoves = { self: new Set<string>(), opponent: new Set<string>(), guaranteedSelf: new Set<string>(), guaranteedOpponent: new Set<string>() };
  for (const id of usedMoves) {
    const mv = defs.moves[id];
    if (!mv?.buffs || !mv.buffs.some((x: number) => x !== 0)) continue;
    if (mv.buffTarget === 'self') buffMoves.self.add(id);
    if (mv.buffTarget === 'opponent') buffMoves.opponent.add(id);
    if (Number(mv.buffApplyChance) === 1 && mv.buffTarget === 'self') buffMoves.guaranteedSelf.add(id);
    if (Number(mv.buffApplyChance) === 1 && mv.buffTarget === 'opponent') buffMoves.guaranteedOpponent.add(id);
  }
  const shieldValues = new Set(matchups.map((m: any) => m.shields));
  const startEnergyCases = matchups.filter((m: any) => m.startEnergyA > 0 || m.startEnergyB > 0).length;

  console.log(`Matchups: ${total}`);
  console.log(`Coverage: ${specList.length} specs (${specSids.length} species), ranks ${Math.min(...rankValues)}–${Math.max(...rankValues)}, ${types.size} types (${Array.from(types).sort().join('/')}), shadows ${shadows.length}, non-shadows ${nonShadows.length}, forms ${formSpecs.length}`);
  console.log(`  mirrors ${mirrorMatchups}, shields ${Array.from(shieldValues).sort().join('/')}, start-energy cases ${startEnergyCases}, fast turns ${Array.from(fastTurns).sort((a, b) => a - b).join('/')}, charged costs ${Array.from(chargedCosts).sort((a, b) => a - b).join('/')}`);
  console.log(`  buff/debuff moves: self ${buffMoves.self.size} (guaranteed ${buffMoves.guaranteedSelf.size}), opponent ${buffMoves.opponent.size} (guaranteed ${buffMoves.guaranteedOpponent.size}); close cases ${closeCases}, clear cases ${clearCases}; PvPoke winners A ${pvWinners.A}, B ${pvWinners.B}, ties ${pvWinners.tie}`);
  console.log(`Winner agreement: ${winnerAgreement}/${total} (${pct(winnerAgreement)}%)`);
  console.log(`Exact action-order agreement: ${exactSeq}/${total} (${pct(exactSeq)}%)`);
  console.log(`Charged-move/shield sequence agreement: ${chargedSeq}/${total} (${pct(chargedSeq)}%)`);
  console.log(`Fast-move count agreement: ${fastCountAgreement}/${total} (${pct(fastCountAgreement)}%)`);
  console.log(`Rating difference: mean ${(ratingAbsSum / total).toFixed(1)}, max ${ratingMax}`);
  console.log(`HP difference: mean A ${(hpAAbsSum / total).toFixed(1)}, B ${(hpBAbsSum / total).toFixed(1)}; max A ${hpAMax}, B ${hpBMax}`);
  console.log(`Energy difference: mean A ${(energyAAbsSum / total).toFixed(1)}, B ${(energyBAbsSum / total).toFixed(1)}; max A ${energyAMax}, B ${energyBMax}`);

  checkFormat(statsBad === 0, 'CP caps, levels, IVs, base stats and shadow-adjusted stats match PvPoke');
  checkFormat(cpBad === 0, `all CP values match PvPoke and stay within the ${expected.cp} cap`);
  checkFormat(levelIvBad === 0, 'all levels are in 1–50 and all IVs are in 0–15');
  checkFormat(moveLegalBad === 0, 'all selected fast and charged moves exist in each species legal PvPoke move pool');
  checkFormat(shadows.length > 0 && nonShadows.length > 0, 'fixture includes both Shadow and non-Shadow forms');
  checkFormat(formSpecs.length > 0, 'fixture includes regional/alternate/special forms with form-specific stats and moves');
  checkFormat(buffMoves.guaranteedSelf.size > 0 && buffMoves.opponent.size > 0 && buffMoves.guaranteedOpponent.size > 0, 'fixture covers guaranteed self buffs/debuffs and opponent debuffs');
  checkFormat(fastTurns.size >= 2 && chargedCosts.size >= 3, 'fixture covers different fast-move durations and charged-move energy costs');
  checkFormat(types.size >= 5, 'fixture covers varied typings and defensive type combinations');
  checkFormat(rankValues.some((r: number) => r <= 25) && rankValues.some((r: number) => r >= 60), 'fixture covers high-ranking and lower-ranking Pokémon');
  checkFormat(mirrorMatchups > 0, 'fixture includes mirror matchups');
  checkFormat(shieldValues.has(0) && shieldValues.has(1) && shieldValues.has(2), 'fixture covers 0, 1 and 2 shields');
  checkFormat(startEnergyCases > 0, 'fixture covers nonzero starting energy');
  checkFormat(closeCases > 0 && clearCases > 0 && pvWinners.A > 0 && pvWinners.B > 0, 'fixture covers close battles, clear wins and both sides winning');
  checkFormat(deterministic, 'Freebuff replay is deterministic');
  checkFormat(winnerAgreement >= Math.ceil(total * 0.9), `winner agreement is at least 90% (${pct(winnerAgreement)}%)`);
  checkFormat(exactSeq >= Math.ceil(total * 0.65), `exact action-order agreement is at least 65% (${pct(exactSeq)}%)`);
  checkFormat(ratingAbsSum / total < 25, `mean rating difference is below 25 (${(ratingAbsSum / total).toFixed(1)})`);

  const disagreements = rows.filter((r) => !r.winnerEq);
  console.log('Remaining winner disagreements:');
  for (const r of disagreements) {
    const cause = classifyCrossDisagreement(r.fb, r.pv, r.fbSig, r.pvSig);
    console.log(`  - ${r.m.id}: Freebuff ${r.fb.winner} rating ${r.fb.ratingA}, HP ${r.fb.hpLeftA}/${r.fb.hpLeftB}, energy ${r.fb.energyLeftA}/${r.fb.energyLeftB} | PvPoke ${r.pv.winner} rating ${r.pv.ratingA}, HP ${r.pv.hpA}/${r.pv.hpB}, energy ${r.pv.energyA}/${r.pv.energyB}`);
    console.log(`    cause: ${cause}; charged/shield first difference: ${firstActionDifference(r.fbCharged, r.pvCharged)}; Freebuff ${r.fbCharged.join(', ') || '(none)'} | PvPoke ${r.pvCharged.join(', ') || '(none)'}`);
  }
  if (disagreements.length === 0) console.log('  (none)');
  checkFormat(disagreements.every((r) => classifyCrossDisagreement(r.fb, r.pv, r.fbSig, r.pvSig).length > 0), 'every remaining disagreement has a cause classification');

  formatSummaries.push({
    id: expected.id,
    title: expected.title,
    total,
    winnerAgreement,
    exactSeq,
    chargedSeq,
    fastCountAgreement,
    ratingAbsSum,
    ratingMax,
    hpAAbsSum,
    hpBAbsSum,
    hpAMax,
    hpBMax,
    energyAAbsSum,
    energyBAbsSum,
    energyAMax,
    energyBMax,
    disagreements: disagreements.length,
  });
}

console.log('\n=== Combined cross-format result (for reference; per-format checks above remain required) ===');
const combined = formatSummaries.reduce(
  (acc, s) => {
    acc.total += s.total;
    acc.winners += s.winnerAgreement;
    acc.exactSeq += s.exactSeq;
    acc.chargedSeq += s.chargedSeq;
    acc.fastCount += s.fastCountAgreement;
    acc.ratingAbsSum += s.ratingAbsSum;
    acc.hpAAbsSum += s.hpAAbsSum;
    acc.hpBAbsSum += s.hpBAbsSum;
    acc.energyAAbsSum += s.energyAAbsSum;
    acc.energyBAbsSum += s.energyBAbsSum;
    return acc;
  },
  { total: 0, winners: 0, exactSeq: 0, chargedSeq: 0, fastCount: 0, ratingAbsSum: 0, hpAAbsSum: 0, hpBAbsSum: 0, energyAAbsSum: 0, energyBAbsSum: 0 },
);
const combinedPct = (x: number) => Math.round((x / combined.total) * 1000) / 10;
console.log(`Formats: ${formatSummaries.length}; matchups: ${combined.total}`);
for (const s of formatSummaries) {
  console.log(`  ${s.title}: winner ${s.winnerAgreement}/${s.total} (${Math.round((s.winnerAgreement / s.total) * 1000) / 10}%), exact order ${s.exactSeq}/${s.total} (${Math.round((s.exactSeq / s.total) * 1000) / 10}%), disagreements ${s.disagreements}`);
}
console.log(`Combined winner agreement: ${combined.winners}/${combined.total} (${combinedPct(combined.winners)}%)`);
console.log(`Combined exact action-order agreement: ${combined.exactSeq}/${combined.total} (${combinedPct(combined.exactSeq)}%)`);
console.log(`Combined charged-move/shield agreement: ${combined.chargedSeq}/${combined.total} (${combinedPct(combined.chargedSeq)}%)`);
console.log(`Combined fast-move count agreement: ${combined.fastCount}/${combined.total} (${combinedPct(combined.fastCount)}%)`);
console.log(`Combined rating difference: mean ${(combined.ratingAbsSum / combined.total).toFixed(1)}`);
console.log(`Combined HP difference: mean A ${(combined.hpAAbsSum / combined.total).toFixed(1)}, B ${(combined.hpBAbsSum / combined.total).toFixed(1)}`);
console.log(`Combined energy difference: mean A ${(combined.energyAAbsSum / combined.total).toFixed(1)}, B ${(combined.energyBAbsSum / combined.total).toFixed(1)}`);
check(combined.winners / combined.total >= 0.95, 'combined winner agreement is at least 95%');
check(formatSummaries.every((s) => s.winnerAgreement / s.total >= 0.9), 'every individual format has at least 90% winner agreement');
console.log('  Note: this is a sample validation across five formats. It does not claim universal PvPoke equivalence.');

console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
process.exit(fails ? 1 : 0);

/**
 * Tests for Weighted Matchup Quality, Meta Coverage, historical result stability,
 * UI terminology, and repeatable simulator validation against PvPoke reference data.
 *
 * Run: npx tsx scripts/test-pvp-metrics-simulator.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  effectiveStats,
  scorePrecomputedTriplePvPoke,
  simulateMatchup,
  type Combatant,
  type SimEvent,
  type SimMoveSpec,
} from '../src/engine/battleSim';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

const fixturesDir = path.resolve(import.meta.dirname, 'fixtures');
const history = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'holiday-lopunny-sableye-dunsparce-history.json'), 'utf8'));
const validationFixture = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'pvpoke-holiday-validation.json'), 'utf8'));
const defs = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'pvpoke-holiday-defs.json'), 'utf8'));
const expandedValidationFixture = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'pvpoke-holiday-expanded-validation.json'), 'utf8'));
const expandedDefs = JSON.parse(fs.readFileSync(path.join(fixturesDir, 'pvpoke-holiday-expanded-defs.json'), 'utf8'));
const allFastMoveIds = new Set<string>();
for (const moveSet of [defs.moves, expandedDefs.moves]) {
  for (const [id, m] of Object.entries<any>(moveSet)) {
    if (Number(m.energyGain ?? 0) > 0) allFastMoveIds.add(normMove(id));
  }
}

function opponentPerspectiveScore(oppRating: number, isMeta: boolean): number {
  let sc = oppRating > 500 ? 500 + Math.pow(oppRating - 500, 0.75) : oppRating / 2;
  if (sc > 500) sc += isMeta ? (1000 - sc) * 0.85 : -(sc - 500) * 0.15;
  return sc;
}

function makePre(rows: { name: string; sid: string; rank: number; weight: number; oppRatings: number[] }[], bulks: number[], safeties: number[], consistencies: number[]): any {
  return {
    metaPool: rows.map((r) => ({ name: r.name, sid: r.sid })),
    metaBaseSids: rows.map((r) => r.sid),
    metaRanks: rows.map((r) => r.rank),
    isMetaFlags: rows.map(() => true),
    metaWeights: rows.map((r) => r.weight),
    metaWeightSource: 'historical test fixture',
    metaWeightNote: 'historical test fixture',
    metaWeightActualUsage: false,
    oppRatings: [0, 1, 2].map((m) => Float64Array.from(rows.map((r) => r.oppRatings[m]))),
    oppScores: [0, 1, 2].map((m) => Float64Array.from(rows.map((r) => opponentPerspectiveScore(r.oppRatings[m], true)))),
    bulks,
    safeties,
    consistencies,
  };
}

function synPre(byOpponent: number[][], weights: number[]): any {
  const rows = byOpponent.map((ratings, i) => ({
    name: `Opp${i}`,
    sid: `opp${i}`,
    rank: i + 1,
    weight: weights[i],
    oppRatings: ratings,
  }));
  return makePre(rows, [100, 100, 100], [60, 60, 60], [60, 60, 60]);
}

function toMove(id: string, defsObj: any = defs): SimMoveSpec {
  const m = defsObj.moves[id];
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

function makeCombatant(spec: any, label: string, defsObj: any = defs): Combatant {
  const sp = defsObj.species[spec.sid];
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
    fast: toMove(spec.fast, defsObj),
    charged1: toMove(spec.c1, defsObj),
    charged2: toMove(spec.c2, defsObj),
    usedCurrentMoves: true,
  };
}

function normMove(name: string): string {
  return String(name)
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function pvSignature(timeline: any[]): string[] {
  return timeline
    .filter((ev) => ev.t === 'fast' || ev.t === 'charged' || ev.t === 'shield')
    .map((ev) => {
      if (ev.t === 'shield') return `${ev.a === 0 ? 'A' : 'B'}:SHIELD`;
      return `${ev.a === 0 ? 'A' : 'B'}:${normMove(ev.n)}`;
    });
}

function fbSignature(trace: SimEvent[]): string[] {
  const out: string[] = [];
  for (const ev of trace) {
    if (ev.kind === 'charged' && ev.shielded) {
      out.push(`${ev.side === 'A' ? 'B' : 'A'}:SHIELD`);
    }
    out.push(`${ev.side}:${normMove(ev.moveId)}`);
  }
  return out;
}

function chargedSignature(sig: string[]): string[] {
  return sig.filter((x) => {
    if (x.endsWith(':SHIELD')) return true;
    return !allFastMoveIds.has(x.slice(x.indexOf(':') + 1));
  });
}

function classifyDisagreement(fb: any, pv: any, fbSig: string[], pvSig: string[]): string {
  const cFb = chargedSignature(fbSig).join('|');
  const cPv = chargedSignature(pvSig).join('|');
  if (cFb !== cPv) {
    const hasShield = cFb.includes('SHIELD') || cPv.includes('SHIELD');
    return hasShield ? 'baiting / shield decision or charged-move choice' : 'energy threshold / charged-move choice';
  }
  if (fbSig.join('|') !== pvSig.join('|')) return 'move timing or action order';
  if (fb.hpLeftA !== pv.hpA || fb.hpLeftB !== pv.hpB || fb.ratingA !== pv.ratingA) return 'damage or HP calculation';
  if (Math.abs(fb.energyLeftA - pv.energyA) > 1 || Math.abs(fb.energyLeftB - pv.energyB) > 1) return 'energy handling';
  return 'other simulation detail';
}

function firstActionDifference(a: string[], b: string[]): string {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return `index ${i}: Freebuff ${a[i] ?? '—'} vs PvPoke ${b[i] ?? '—'}`;
  }
  return 'none';
}

function runExpandedSample() {
  const rows: any[] = [];
  let statsMatch = true;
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
  for (const m of expandedValidationFixture.matchups) {
    const a = makeCombatant(m.member, `A:${m.member.sid}`, expandedDefs);
    const b = makeCombatant(m.opponent, `B:${m.opponent.sid}`, expandedDefs);
    const pv = m.pvpoke;
    const expA = m.member.sid.endsWith('_shadow')
      ? { atk: pv.statsA.atk * 1.2, def: pv.statsA.def / 1.2, hp: pv.statsA.hp }
      : pv.statsA;
    const expB = m.opponent.sid.endsWith('_shadow')
      ? { atk: pv.statsB.atk * 1.2, def: pv.statsB.def / 1.2, hp: pv.statsB.hp }
      : pv.statsB;
    if (
      Math.abs(a.atk - expA.atk) > 0.01 || Math.abs(a.def - expA.def) > 0.01 || a.maxHp !== expA.hp ||
      Math.abs(b.atk - expB.atk) > 0.01 || Math.abs(b.def - expB.def) > 0.01 || b.maxHp !== expB.hp
    ) {
      statsMatch = false;
    }
    const opts = {
      shieldsA: m.shields,
      shieldsB: m.shields,
      startEnergyA: m.startEnergyA,
      startEnergyB: m.startEnergyB,
      trace: true,
    };
    const fb = simulateMatchup(a, b, opts);
    const fb2 = simulateMatchup(a, b, opts);
    if (fb.winner !== fb2.winner || fb.ratingA !== fb2.ratingA || fb.hpLeftA !== fb2.hpLeftA || fb.energyLeftA !== fb2.energyLeftA) {
      deterministic = false;
    }
    const winnerEq = fb.winner === pv.winner;
    if (winnerEq) winnerAgreement++;
    const fbSig = fbSignature(fb.trace || []);
    const pvSig = pvSignature(pv.timeline || []);
    const seqEq = fbSig.join('|') === pvSig.join('|');
    if (seqEq) exactSeq++;
    const fbCharged = chargedSignature(fbSig);
    const pvCharged = chargedSignature(pvSig);
    const chargedEq = fbCharged.join('|') === pvCharged.join('|');
    if (chargedEq) chargedSeq++;
    const countFast = (sig: string[]) => {
      const counts: Record<string, number> = {};
      for (const x of sig) if (!x.endsWith(':SHIELD') && allFastMoveIds.has(x.slice(x.indexOf(':') + 1))) counts[x] = (counts[x] ?? 0) + 1;
      return JSON.stringify(Object.keys(counts).sort().map((k) => [k, counts[k]]));
    };
    if (countFast(fbSig) === countFast(pvSig)) fastCountAgreement++;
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
    rows.push({ m, fb, pv, fbSig, pvSig, fbCharged, pvCharged, winnerEq, seqEq, chargedEq, ratingDiff, hpADiff, hpBDiff, enADiff, enBDiff });
  }
  return {
    rows,
    total: rows.length,
    statsMatch,
    deterministic,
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
  };
}

async function main() {
  console.log('1. Meta Coverage counts answers, ties and weights correctly');
  {
    const members: any[] = [
      { uid: 'a', name: 'A' },
      { uid: 'b', name: 'B' },
      { uid: 'c', name: 'C' },
    ];
    const pre = synPre(
      [
        [450, 600, 600], // 1 winning member
        [450, 450, 650], // 2 winning members
        [300, 300, 300], // 3 winning members
        [500, 500, 600], // 1 tie + 2 losses: no winning answer, not a shared weakness
        [700, 700, 700], // 3 losses: no winning answer, shared weakness
      ],
      [0.05, 0.05, 0.1, 0.3, 0.5],
    );
    const pv = scorePrecomputedTriplePvPoke([0, 1, 2], members, pre, 1500);
    check(pv.metaCoverageTotal === 5 && pv.metaCoverageAnswered === 3, '5 opponents with 3 answered');
    check(pv.metaCoverageUnanswered === 2, '2 opponents have no winning answer');
    check(pv.metaCoverageByAnswerCount.one === 1 && pv.metaCoverageByAnswerCount.two === 1 && pv.metaCoverageByAnswerCount.three === 1, 'counts one, two and three winning answers separately');
    check(pv.metaCoveragePct === 60, `unweighted Meta Coverage is 3/5 = 60% (${pv.metaCoveragePct}%)`);
    check(pv.weightedMetaCoveragePct === 20, `weighted Meta Coverage uses existing weights: (0.05+0.05+0.10) = 20% (${pv.weightedMetaCoveragePct}%)`);
    check(pv.answerCounts.fragile === 1 && pv.answerCounts.good === 1 && pv.answerCounts.excellent === 1 && pv.answerCounts.uncovered === 2, 'answer counts match Meta Coverage groups');
    check(pv.answerCounts.tie_matchups === 2 && pv.answerCounts.tie_rows === 1, 'ties are tracked separately and are not wins');
    check(pv.sharedWeaknesses.length === 1 && pv.sharedWeaknesses[0].name === 'Opp4', 'only the all-loss opponent is a shared weakness');
    check(pv.weightedMatchupQualityPct === pv.coveragePct && pv.weightedMatchupQualityGrade === pv.coverageGrade, 'legacy fields keep the same Weighted Matchup Quality values');

    const tieOnly = synPre([[500, 500, 500]], [1]);
    const tiePv = scorePrecomputedTriplePvPoke([0, 1, 2], members, tieOnly, 1500);
    check(tiePv.metaCoverageAnswered === 0 && tiePv.metaCoveragePct === 0 && tiePv.metaCoverageUnanswered === 1, 'a tie-only opponent has no winning answer');
  }

  console.log('\n2. Historical Holiday Cup team result is unchanged');
  {
    const members = history.team.members.map((m: any) => ({ uid: m.sid, name: m.name }));
    const pre = makePre(history.opponents, history.team.bulks, history.team.safeties, history.team.consistencies);
    const pv = scorePrecomputedTriplePvPoke([0, 1, 2], members, pre, 1500, 'holiday');
    const exp = history.expected;
    check(pv.weightedMatchupQualityPct === exp.weightedMatchupQualityPct, `Weighted Matchup Quality is still ${exp.weightedMatchupQualityPct}% (${pv.weightedMatchupQualityPct}%)`);
    check(pv.weightedMatchupQualityGrade === exp.weightedMatchupQualityGrade, `Weighted Matchup Quality grade is still ${exp.weightedMatchupQualityGrade}`);
    check(pv.score === exp.score, `overall score is still ${exp.score} (${pv.score})`);
    check(JSON.stringify(pv.answerCounts) === JSON.stringify(exp.answerCounts), 'answer counts and tie counts are unchanged');
    check(pv.sharedWeaknesses.length === exp.sharedWeaknesses, 'shared weaknesses are unchanged');
    check(pv.metaCoveragePct === exp.metaCoveragePct && pv.weightedMetaCoveragePct === exp.weightedMetaCoveragePct, `Meta Coverage is ${exp.metaCoveragePct}% unweighted / ${exp.weightedMetaCoveragePct}% weighted`);
    check(pv.metaCoverageAnswered === exp.metaCoverageAnswered && pv.metaCoverageUnanswered === exp.metaCoverageUnanswered && pv.metaCoverageTotal === exp.metaCoverageTotal, `Meta Coverage counts ${exp.metaCoverageAnswered}/${exp.metaCoverageTotal} answered, ${exp.metaCoverageUnanswered} not answered`);
    check(JSON.stringify(pv.metaCoverageByAnswerCount) === JSON.stringify(exp.metaCoverageByAnswerCount), 'Meta Coverage counts 7 beaten by one, 13 by two and 19 by all three');
  }

  console.log('\n3. UI and report labels distinguish the two metrics');
  {
    const ui = fs.readFileSync(path.resolve(import.meta.dirname, '../src/components/BattleTabs.tsx'), 'utf8');
    const engine = fs.readFileSync(path.resolve(import.meta.dirname, '../src/engine/teamsAndGrade.ts'), 'utf8');
    check(ui.includes('Weighted Matchup Quality'), 'UI uses Weighted Matchup Quality');
    check(ui.includes('Meta Coverage'), 'UI uses Meta Coverage');
    check(ui.includes('Grade F means low weighted win-margin quality'), 'UI explains that F is not poor conventional coverage');
    check(ui.includes('individual 1v1 simulations') && ui.includes('not complete 3v3 battles'), 'UI says shield results are individual 1v1 simulations, not 3v3 battles');
    check(!/Below recommended quality threshold · Coverage grade/.test(ui), 'UI no longer calls the margin metric Coverage grade');
    check(!/Individual 1v1 coverage — any member wins/.test(ui), 'UI no longer calls shield results Coverage');
    check(ui.includes('Unweighted') && ui.includes('Weighted') && ui.includes('No winning answer'), 'UI displays weighted, unweighted and unanswered Meta Coverage values');
    check(engine.includes('Weighted Matchup Quality'), 'report explanations use Weighted Matchup Quality');
    check(engine.includes('Meta Coverage'), 'report explanations include Meta Coverage');
    check(engine.includes('this is a weighted win-margin grade, not conventional matchup coverage'), 'report note explains the F grade correctly');
  }

  console.log('\n4. Repeatable simulator validation against PvPoke reference fixture');
  {
    check(validationFixture.matchupCount === validationFixture.matchups.length && validationFixture.matchups.length >= 20, `validation sample has ${validationFixture.matchups.length} matchups`);
    const shieldValues = new Set(validationFixture.matchups.map((m: any) => m.shields).filter((x: any) => typeof x === 'number'));
    check(shieldValues.has(0) && shieldValues.has(1) && shieldValues.has(2), 'validation sample covers 0, 1 and 2 shields');
    const rows: any[] = [];
    let statsMatch = true;
    let winnerAgreement = 0;
    let moveSequenceAgreement = 0;
    let chargedSequenceAgreement = 0;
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
    let deterministic = true;
    for (const m of validationFixture.matchups) {
      const a = makeCombatant(m.member, `A:${m.member.sid}`);
      const b = makeCombatant(m.opponent, `B:${m.opponent.sid}`);
      const pv = m.pvpoke;
      if (Math.abs(a.atk - pv.statsA.atk) > 0.002 || Math.abs(a.def - pv.statsA.def) > 0.002 || a.maxHp !== pv.statsA.hp || Math.abs(b.atk - pv.statsB.atk) > 0.002 || Math.abs(b.def - pv.statsB.def) > 0.002 || b.maxHp !== pv.statsB.hp) {
        statsMatch = false;
      }
      const opts = {
        shieldsA: m.shields,
        shieldsB: m.shields,
        startEnergyA: m.startEnergyA,
        startEnergyB: m.startEnergyB,
        trace: true,
      };
      const fb = simulateMatchup(a, b, opts);
      const fb2 = simulateMatchup(a, b, opts);
      if (fb.winner !== fb2.winner || fb.ratingA !== fb2.ratingA || fb.hpLeftA !== fb2.hpLeftA || fb.energyLeftA !== fb2.energyLeftA) deterministic = false;
      const winnerEq = fb.winner === pv.winner;
      if (winnerEq) winnerAgreement++;
      const fbSig = fbSignature(fb.trace || []);
      const pvSig = pvSignature(pv.timeline || []);
      const seqEq = fbSig.join('|') === pvSig.join('|');
      if (seqEq) moveSequenceAgreement++;
      const fbCharged = chargedSignature(fbSig);
      const pvCharged = chargedSignature(pvSig);
      const chargedEq = fbCharged.join('|') === pvCharged.join('|');
      if (chargedEq) chargedSequenceAgreement++;
      const countFast = (sig: string[]) => {
        const counts: Record<string, number> = {};
        for (const x of sig) if (!x.endsWith(':SHIELD') && !chargedSignature([x]).length) counts[x] = (counts[x] ?? 0) + 1;
        return JSON.stringify(Object.keys(counts).sort().map((k) => [k, counts[k]]));
      };
      const fastEq = countFast(fbSig) === countFast(pvSig);
      if (fastEq) fastCountAgreement++;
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
      rows.push({ m, fb, pv, fbSig, pvSig, fbCharged, pvCharged, winnerEq, seqEq, chargedEq, fastEq, ratingDiff, hpADiff, hpBDiff, enADiff, enBDiff });
    }
    const total = rows.length;
    const pct = (x: number) => Math.round((x / total) * 1000) / 10;
    console.log(`    Total matchups tested: ${total}`);
    console.log(`    Identical stats in both engines: ${statsMatch ? 'yes' : 'NO'}`);
    console.log(`    Deterministic replay: ${deterministic ? 'yes' : 'NO'}`);
    console.log(`    Winner agreement: ${winnerAgreement}/${total} (${pct(winnerAgreement)}%)`);
    console.log(`    Exact action-order agreement (including same-turn fast ordering): ${moveSequenceAgreement}/${total} (${pct(moveSequenceAgreement)}%)`);
    console.log(`    Charged-move/shield action sequence agreement: ${chargedSequenceAgreement}/${total} (${pct(chargedSequenceAgreement)}%)`);
    console.log(`    Fast-move count agreement: ${fastCountAgreement}/${total} (${pct(fastCountAgreement)}%)`);
    console.log(`    Rating difference: mean ${(ratingAbsSum / total).toFixed(1)}, max ${ratingMax}`);
    console.log(`    HP difference: mean A ${(hpAAbsSum / total).toFixed(1)}, B ${(hpBAbsSum / total).toFixed(1)}; max A ${hpAMax}, B ${hpBMax}`);
    console.log(`    Energy difference: mean A ${(energyAAbsSum / total).toFixed(1)}, B ${(energyBAbsSum / total).toFixed(1)}; max A ${energyAMax}, B ${energyBMax}`);
    const exactSeqRows = rows.filter((r) => r.seqEq);
    if (exactSeqRows.length > 0) {
      console.log('    Matchups with identical action sequence: ' + exactSeqRows.map((r) => `${r.m.id} (rating diff ${r.ratingDiff}, HP diff ${r.hpADiff}/${r.hpBDiff}, energy diff ${r.enADiff}/${r.enBDiff})`).join('; '));
    }
    check(statsMatch, 'IVs, levels, CP and species data produce identical battle stats');
    check(deterministic, 'Freebuff simulator replay is deterministic');
    check(winnerAgreement >= Math.ceil(total * 0.9), `winner agreement is at least 90% (${pct(winnerAgreement)}%)`);
    check(total === validationFixture.matchupCount, 'every fixture matchup was tested');
    const rowById = new Map(rows.map((r) => [r.m.id, r]));
    const knownFixedIds = [
      'sableye_vs_pyroar_0',
      'sableye_vs_pyroar_1',
      'sableye_vs_ninetales_alolan_1',
      'dunsparce_vs_doublade_0',
      'dunsparce_vs_doublade_1',
      'lopunny_vs_cetitan_1',
      'lopunny_vs_vigoroth_0',
      'dunsparce_vs_aurorus_1',
      'dunsparce_vs_doublade_2',
      'lopunny_vs_cetitan_2',
    ];
    check(knownFixedIds.every((id) => rowById.get(id)?.winnerEq), 'all 10 previously disagreeing matchups now agree on the winner');
    for (const id of ['sableye_vs_pyroar_0', 'dunsparce_vs_doublade_0']) {
      const r = rowById.get(id);
      check(
        Boolean(r && r.seqEq && r.ratingDiff === 0 && r.hpADiff === 0 && r.hpBDiff === 0 && r.enADiff === 0 && r.enBDiff === 0),
        `${id}: exact action order, rating, HP and energy match after decision-logic fix`,
      );
    }
    const mirrorOne = rowById.get('lopunny_vs_lopunny_1');
    check(Boolean(mirrorOne && mirrorOne.seqEq && mirrorOne.ratingDiff === 0), 'lopunny_vs_lopunny_1: self-buff shield-threshold regression stays exact');
    const mirrorTwo = rowById.get('lopunny_vs_lopunny_2');
    check(
      Boolean(mirrorTwo && mirrorTwo.winnerEq && mirrorTwo.ratingDiff <= 50 && mirrorTwo.enADiff === 0 && mirrorTwo.enBDiff === 0),
      'lopunny_vs_lopunny_2: two-shield self-buff regression keeps winner and energy',
    );
    const cetitanOne = rowById.get('lopunny_vs_cetitan_1');
    check(
      Boolean(cetitanOne && cetitanOne.winnerEq && cetitanOne.ratingDiff <= 15 && cetitanOne.enADiff === 0 && cetitanOne.enBDiff === 0),
      'lopunny_vs_cetitan_1: bait/shield regression keeps winner and energy',
    );
    console.log('\n    Specific winner disagreements:');
    const disagreements = rows.filter((r) => !r.winnerEq);
    for (const r of disagreements) {
      const cls = classifyDisagreement(r.fb, r.pv, r.fbSig, r.pvSig);
      console.log(`    - ${r.m.id}: Freebuff ${r.fb.winner} rating ${r.fb.ratingA}, HP ${r.fb.hpLeftA}/${r.fb.hpLeftB}, energy ${r.fb.energyLeftA}/${r.fb.energyLeftB} | PvPoke ${r.pv.winner} rating ${r.pv.ratingA}, HP ${r.pv.hpA}/${r.pv.hpB}, energy ${r.pv.energyA}/${r.pv.energyB} | cause: ${cls}`);
      console.log(`      Charged/shield actions — Freebuff: ${r.fbCharged.join(', ') || '(none)'} | PvPoke: ${r.pvCharged.join(', ') || '(none)'} | first charged/shield difference: ${firstActionDifference(r.fbCharged, r.pvCharged)}`);
    }
    if (disagreements.length === 0) console.log('    (none)');
    check(disagreements.every((r) => classifyDisagreement(r.fb, r.pv, r.fbSig, r.pvSig).length > 0), 'every disagreement has a cause classification');
    const causes = new Map<string, number>();
    for (const r of disagreements) {
      const c = classifyDisagreement(r.fb, r.pv, r.fbSig, r.pvSig);
      causes.set(c, (causes.get(c) ?? 0) + 1);
    }
    console.log(`    Disagreement causes: ${Array.from(causes.entries()).map(([k, v]) => `${k} (${v})`).join('; ') || 'none'}`);
    console.log(`    Note: this is a sample validation. It does not claim full PvPoke equivalence.`);
    (globalThis as any).__originalValidationSummary = {
      total,
      winnerAgreement,
      ratingAbsSum,
      hpAAbsSum,
      hpBAbsSum,
      energyAAbsSum,
      energyBAbsSum,
    };
  }

  console.log('\n5. Expanded Holiday Cup validation sample');
  {
    const exp = runExpandedSample();
    const total = exp.total;
    const pct = (x: number) => Math.round((x / total) * 1000) / 10;
    console.log(`    Total expanded matchups tested: ${total}`);
    console.log(`    Identical stats in both engines: ${exp.statsMatch ? 'yes' : 'NO'}`);
    console.log(`    Deterministic replay: ${exp.deterministic ? 'yes' : 'NO'}`);
    console.log(`    Winner agreement: ${exp.winnerAgreement}/${total} (${pct(exp.winnerAgreement)}%)`);
    console.log(`    Exact action-order agreement: ${exp.exactSeq}/${total} (${pct(exp.exactSeq)}%)`);
    console.log(`    Charged-move/shield action sequence agreement: ${exp.chargedSeq}/${total} (${pct(exp.chargedSeq)}%)`);
    console.log(`    Fast-move count agreement: ${exp.fastCountAgreement}/${total} (${pct(exp.fastCountAgreement)}%)`);
    console.log(`    Rating difference: mean ${(exp.ratingAbsSum / total).toFixed(1)}, max ${exp.ratingMax}`);
    console.log(`    HP difference: mean A ${(exp.hpAAbsSum / total).toFixed(1)}, B ${(exp.hpBAbsSum / total).toFixed(1)}; max A ${exp.hpAMax}, B ${exp.hpBMax}`);
    console.log(`    Energy difference: mean A ${(exp.energyAAbsSum / total).toFixed(1)}, B ${(exp.energyBAbsSum / total).toFixed(1)}; max A ${exp.energyAMax}, B ${exp.energyBMax}`);
    const members = new Set(exp.rows.map((r: any) => r.m.member.sid));
    const opponentIds = new Set(exp.rows.map((r: any) => r.m.opponent.sid));
    const shieldValues = new Set(exp.rows.map((r: any) => r.m.shields));
    const startEnergyCases = exp.rows.filter((r: any) => r.m.startEnergyA > 0 || r.m.startEnergyB > 0).length;
    const mirrorCases = exp.rows.filter((r: any) => r.m.member.sid === r.m.opponent.sid).length;
    const closeCases = exp.rows.filter((r: any) => Math.abs(r.pv.ratingA - 500) <= 75).length;
    const pvpokeAWins = exp.rows.filter((r: any) => r.pv.winner === 'A').length;
    const pvpokeBWins = exp.rows.filter((r: any) => r.pv.winner === 'B').length;
    const fastTurnCounts = new Set<number>();
    const chargedCosts = new Set<number>();
    for (const r of exp.rows) {
      for (const spec of [r.m.member, r.m.opponent]) {
        fastTurnCounts.add(Number(expandedDefs.moves[spec.fast].turns));
        chargedCosts.add(Number(expandedDefs.moves[spec.c1].energy));
        chargedCosts.add(Number(expandedDefs.moves[spec.c2].energy));
      }
    }
    console.log(`    Coverage: 3 team members; ${opponentIds.size} opponents; shields ${Array.from(shieldValues).sort().join('/')}; mirrors ${mirrorCases}; nonzero start-energy cases ${startEnergyCases}; close rating cases ${closeCases}; PvPoke A wins ${pvpokeAWins}, B wins ${pvpokeBWins}; fast-move turn counts ${Array.from(fastTurnCounts).sort((a, b) => a - b).join('/')}; charged-move costs ${Array.from(chargedCosts).sort((a, b) => a - b).join('/')}`);
    check(exp.statsMatch, 'expanded fixture uses identical IV, level, CP and shadow-adjusted stats in both engines');
    check(exp.deterministic, 'expanded simulator replay is deterministic');
    check(total === expandedValidationFixture.matchupCount && total >= 100, `expanded sample has ${total} matchups`);
    check(members.size === 3, 'expanded sample covers all three team members');
    check(opponentIds.size >= 15, 'expanded sample covers at least 15 different opponents');
    check(shieldValues.has(0) && shieldValues.has(1) && shieldValues.has(2), 'expanded sample covers 0, 1 and 2 shields');
    check(mirrorCases > 0 && startEnergyCases > 0, 'expanded sample covers mirror matches and nonzero starting energy');
    check(fastTurnCounts.size >= 2 && chargedCosts.size >= 3, 'expanded sample covers different fast-move durations and charged-move costs');
    check(closeCases > 0 && pvpokeAWins > 0 && pvpokeBWins > 0, 'expanded sample covers strong, weak and close matchups');
    check(exp.winnerAgreement >= Math.ceil(total * 0.9), `expanded winner agreement is at least 90% (${pct(exp.winnerAgreement)}%)`);
    check(exp.exactSeq >= Math.ceil(total * 0.5), `expanded exact action-order agreement is at least 50% (${pct(exp.exactSeq)}%)`);
    check(exp.ratingAbsSum / total < 25, `expanded mean rating difference is below 25 (${(exp.ratingAbsSum / total).toFixed(1)})`);
    const disagreements = exp.rows.filter((r: any) => !r.winnerEq);
    console.log('    Remaining winner disagreements:');
    for (const r of disagreements) {
      const cls = classifyDisagreement(r.fb, r.pv, r.fbSig, r.pvSig);
      console.log(`    - ${r.m.id}: Freebuff ${r.fb.winner} rating ${r.fb.ratingA}, HP ${r.fb.hpLeftA}/${r.fb.hpLeftB}, energy ${r.fb.energyLeftA}/${r.fb.energyLeftB} | PvPoke ${r.pv.winner} rating ${r.pv.ratingA}, HP ${r.pv.hpA}/${r.pv.hpB}, energy ${r.pv.energyA}/${r.pv.energyB} | cause: ${cls}`);
      console.log(`      Charged/shield actions — Freebuff: ${r.fbCharged.join(', ') || '(none)'} | PvPoke: ${r.pvCharged.join(', ') || '(none)'} | first difference: ${firstActionDifference(r.fbCharged, r.pvCharged)}`);
    }
    if (disagreements.length === 0) console.log('    (none)');
    check(disagreements.every((r: any) => classifyDisagreement(r.fb, r.pv, r.fbSig, r.pvSig).length > 0), 'every expanded disagreement has a cause classification');
    const orig = (globalThis as any).__originalValidationSummary;
    const combinedTotal = orig.total + total;
    const combinedWins = orig.winnerAgreement + exp.winnerAgreement;
    const combinedRatingMean = (orig.ratingAbsSum + exp.ratingAbsSum) / combinedTotal;
    console.log(
      `    Combined fixtures: ${combinedWins}/${combinedTotal} winner agreement (${Math.round((combinedWins / combinedTotal) * 1000) / 10}%), mean rating difference ${combinedRatingMean.toFixed(1)}`,
    );
    check(combinedWins / combinedTotal >= 0.92, 'combined winner agreement is at least 92%');
    check(combinedRatingMean < 25, 'combined mean rating difference is below 25');
    check(orig.winnerAgreement === orig.total, 'original 28-matchup fixture keeps 100% winner agreement');
  }

  console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

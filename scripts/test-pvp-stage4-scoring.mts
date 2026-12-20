/**
 * Stage 4 PvP scoring corrections tests:
 * score/grade consistency, unique base-species meta pool, Win/Tie/Loss outcomes,
 * quality thresholds, truthful affordable fallback, category diversity and coverage terms.
 * Run: POKESORT_FIXTURE=./PGSStats.json npx tsx scripts/test-pvp-stage4-scoring.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import { evaluateAllTeamTriples, pvpokeLetterGrade, scorePrecomputedTriplePvPoke } from '../src/engine/battleSim';
import {
  applyRecommendationDiversityPenalty,
  countSharedRecommendationMembers,
  isDiverseRecommendationPair,
  meetsRecommendationQuality,
  MAX_SHARED_RECOMMENDATION_MEMBERS,
  RECOMMENDATION_MIN_COVERAGE_PCT,
  RECOMMENDATION_MIN_SCORE,
} from '../src/engine/teamsAndGrade';
import { runFullAnalysis } from '../src/engine/sorterEngine';
import { generateSamplePgsStatsJson } from '../src/engine/sampleGenerator';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

function gather(report: any): { label: string; block: any; teams: any[] }[] {
  return [
    ...(report.teams || []).map((b: any) => ({ label: `league:${b.league}`, block: b, teams: b.teams || [] })),
    ...((report.grade?.sections?.pvp || [])
      .filter((s: any) => s.is_cup)
      .map((s: any) => ({ label: `cup:${s.league}`, block: s, teams: s.teams || [] }))),
  ];
}

function syntheticPre(byOpponent: number[][], weights: number[]): any {
  const nMem = 3;
  const mkRow = (memberIdx: number) => Float64Array.from(byOpponent.map((row) => row[memberIdx]));
  return {
    metaPool: byOpponent.map((_, i) => ({ name: `Opp${i}`, sid: `opp${i}` })),
    metaBaseSids: byOpponent.map((_, i) => `opp${i}`),
    metaRanks: byOpponent.map((_, i) => i + 1),
    isMetaFlags: byOpponent.map(() => true),
    metaWeights: weights,
    metaWeightSource: 'synthetic test',
    metaWeightNote: 'synthetic test',
    metaWeightActualUsage: false,
    oppRatings: Array.from({ length: nMem }, (_, m) => mkRow(m)),
    oppScores: Array.from({ length: nMem }, (_, m) => mkRow(m)),
    bulks: [100, 100, 100],
    safeties: [60, 60, 60],
    consistencies: [60, 60, 60],
  };
}

async function main() {
  const candidates = [
    process.env.POKESORT_FIXTURE ? path.resolve(process.env.POKESORT_FIXTURE) : '',
    path.resolve(import.meta.dirname, '../PGSStats.json'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  const raw: any = found ? JSON.parse(fs.readFileSync(found, 'utf8')) : generateSamplePgsStatsJson();
  console.log(found ? `Fixture: ${found}` : 'Fixture: generated sample');

  console.log('\n1. Score, diversity penalty and grade use the same final value');
  const scored = applyRecommendationDiversityPenalty(74, 2);
  check(scored.raw_score === 74 && scored.diversity_penalty === 12, 'raw score and diversity penalty are kept separately (74 − 12)');
  check(scored.final_score === 62, `diversity penalty materially changes the score (74 → ${scored.final_score})`);
  check(pvpokeLetterGrade(74, 100) === 'C' && scored.grade === 'D', 'diversity penalty can change the grade (C → D), and the grade uses the final score');
  check(scored.grade === pvpokeLetterGrade(scored.final_score, 100), 'grade equals the letter grade of the final score');
  const scored2 = applyRecommendationDiversityPenalty(61, 1);
  check(scored2.final_score === 55 && scored2.grade === 'F', 'a one-member share can move a 61 D team to a 55 F final grade');
  const scored0 = applyRecommendationDiversityPenalty(70, 0);
  check(scored0.diversity_penalty === 0 && scored0.final_score === 70 && scored0.grade === 'C', 'no shared members means no penalty');

  const { report }: any = await runFullAnalysis(raw, {}, { useOfflineFallbackOnly: true });
  const formats = gather(report);
  const allTeams = formats.flatMap((fmt) => fmt.teams.map((tm) => ({ fmt, tm })));
  check(allTeams.length > 0, `teams were produced for checking (${allTeams.length})`);
  for (const { fmt, tm } of allTeams) {
    const c = tm.cohesion;
    const rawScore = c.raw_score ?? tm.raw_score ?? tm.score;
    const penalty = c.diversity_penalty ?? tm.diversity_penalty ?? 0;
    check(tm.score === c.score, `${fmt.label} T${tm.n}: team score and cohesion score match (${tm.score})`);
    check(Math.abs(rawScore - penalty - tm.score) < 0.11, `${fmt.label} T${tm.n}: final = raw − diversity penalty (${rawScore} − ${penalty} = ${tm.score})`);
    check(c.grade === pvpokeLetterGrade(tm.score, 100), `${fmt.label} T${tm.n}: grade ${c.grade} matches final score ${tm.score}`);
  }

  console.log('\n2. One unique base-species meta pool is used for all team metrics');
  for (const fmt of formats) {
    const metaPoolSize = fmt.block.meta_pool_size;
    check(metaPoolSize > 0, `${fmt.label}: block reports meta pool size (${metaPoolSize})`);
    for (const tm of fmt.teams) {
      const c = tm.cohesion;
      const rows = c.answer_rows || [];
      const sids = rows.map((r: any) => r.sid);
      const weightSum = rows.reduce((s: number, r: any) => s + Number(r.weight || 0), 0);
      check(rows.length === metaPoolSize, `${fmt.label} T${tm.n}: answer rows cover the full unique pool (${rows.length}/${metaPoolSize})`);
      check(new Set(sids).size === sids.length, `${fmt.label} T${tm.n}: answer rows have no duplicate base species`);
      check(c.battle_pool_size === metaPoolSize, `${fmt.label} T${tm.n}: 0v0/1v1/2v2 coverage uses the same pool (${c.battle_pool_size})`);
      check(Math.abs(weightSum - 1) < 0.02, `${fmt.label} T${tm.n}: answer weights sum to 1 over the included opponents (${weightSum.toFixed(4)})`);
      check(
        tm.members.every((m: any) => !m.role_reason || !/Closer:/.test(m.role_reason) || m.role_reason.includes(`${metaPoolSize}-opponent`)),
        `${fmt.label} T${tm.n}: closer role reason names the same pool size`,
      );
    }
  }

  console.log('\n3. Rating 500 is a tie: not a win, not a loss, not a shared weakness');
  const members: any[] = [
    { uid: 'a', name: 'A' },
    { uid: 'b', name: 'B' },
    { uid: 'c', name: 'C' },
  ];
  const pre = syntheticPre(
    [
      [500, 600, 600], // one tie, two losses: uncovered but NOT a shared weakness
      [450, 450, 450], // three wins
      [500, 500, 500], // three ties: uncovered but NOT a shared weakness
      [700, 700, 700], // three losses: true shared weakness
    ],
    [0.25, 0.25, 0.25, 0.25],
  );
  const pv = scorePrecomputedTriplePvPoke([0, 1, 2], members, pre, 1500);
  check(pv.answerRows.length === 4, 'synthetic pool keeps all four unique opponents');
  check(pv.answerCounts.excellent === 1 && pv.answerCounts.uncovered === 3, 'answer counts treat tie-only rows as uncovered (no wins)');
  check(pv.answerCounts.tie_matchups === 4 && pv.answerCounts.tie_rows === 2, 'tie matchups and tie rows are counted separately (4 matchups, 2 rows)');
  check(pv.matchupBands.tie === 4, `matchup bands count all ties (${pv.matchupBands.tie})`);
  const rowOpp0 = pv.answerRows.find((r) => r.name === 'Opp0')!;
  const rowOpp2 = pv.answerRows.find((r) => r.name === 'Opp2')!;
  check(
    rowOpp0.ties === 1 && rowOpp0.losses === 2 && rowOpp0.answers === 0,
    'a 500 rating row records 1 tie, 2 losses and 0 answers',
  );
  check(
    rowOpp2.ties === 3 && rowOpp2.losses === 0 && rowOpp2.answers === 0,
    'three 500 ratings record 3 ties, 0 losses and 0 answers',
  );
  check(
    pv.sharedWeaknesses.length === 1 && pv.sharedWeaknesses[0].name === 'Opp3',
    `only the all-loss opponent is a shared weakness (${pv.sharedWeaknesses.map((s) => s.name).join(', ') || 'none'})`,
  );
  check(
    rowOpp0.members.every((mr) => mr.band === 'tie' || mr.band === 'close_loss') &&
      rowOpp2.members.every((mr) => mr.band === 'tie'),
    'member matchup bands use tie for exact 500 and loss bands for above 500',
  );
  check(
    rowOpp0.members.filter((mr) => mr.opponent_rating === 500).every((mr) => mr.winner === 'tie' && mr.band === 'tie'),
    'a rating of exactly 500 is never marked as a win or a loss',
  );

  console.log('\n4. Quality thresholds prevent F-coverage unrestricted recommendations');
  check(RECOMMENDATION_MIN_COVERAGE_PCT === 60 && RECOMMENDATION_MIN_SCORE === 60, 'minimum quality thresholds are coverage >= 60% and score >= 60');
  check(meetsRecommendationQuality(59.9, 95) === false, 'coverage below 60% (F grade) fails the quality threshold even with a high score');
  check(meetsRecommendationQuality(60, 59.9) === false, 'score below 60 fails the quality threshold even with 60% coverage');
  check(meetsRecommendationQuality(60, 60) === true, 'coverage 60% and score 60 meet the minimum quality threshold');
  const unrestrictedTags = new Set(['best_overall', 'best_balanced', 'best_abb', 'best_anti_meta', 'alternative']);
  for (const fmt of formats) {
    const notes: string[] = fmt.block.recommendation_notes || [];
    check(notes.length > 0, `${fmt.label}: recommendation notes explain missing categories`);
    const hasQualifyingUnrestricted = fmt.teams.some((tm) => {
      const c = tm.cohesion;
      const tags: string[] = c.recommendation_tags || tm.recommendation_tags || [];
      return Boolean(c.quality_threshold_met) && tags.some((tag) => unrestrictedTags.has(tag));
    });
    if (!hasQualifyingUnrestricted) {
      check(notes.some((n) => /no suitable team found/i.test(n)), `${fmt.label}: notes explicitly report when no suitable team was found`);
      check(notes.some((n) => /Best overall/i.test(n)), `${fmt.label}: Best overall has an explicit note when no team qualifies`);
    } else {
      console.log(`    ${fmt.label}: at least one unrestricted team qualifies; no-team wording is not required`);
    }
    for (const tm of fmt.teams) {
      const c = tm.cohesion;
      const tags: string[] = c.recommendation_tags || tm.recommendation_tags || [];
      if (tags.some((tag) => unrestrictedTags.has(tag))) {
        check(Boolean(c.quality_threshold_met), `${fmt.label} T${tm.n}: unrestricted category ${tags.join(',')} meets the quality threshold`);
        check(c.coverage_pct >= RECOMMENDATION_MIN_COVERAGE_PCT, `${fmt.label} T${tm.n}: unrestricted category is not F coverage (${c.coverage_pct}%)`);
        check(c.raw_score >= RECOMMENDATION_MIN_SCORE, `${fmt.label} T${tm.n}: unrestricted category raw score is at least ${RECOMMENDATION_MIN_SCORE}`);
      }
    }
  }

  console.log('\n5. Affordable fallback is truthful about being below the threshold');
  for (const fmt of formats) {
    for (const tm of fmt.teams) {
      const c = tm.cohesion;
      const tags: string[] = c.recommendation_tags || tm.recommendation_tags || [];
      const belowTag = tags.find((tag) => /below_threshold$/.test(tag));
      if (belowTag) {
        check(c.quality_threshold_met === false, `${fmt.label} T${tm.n}: below-threshold label matches quality_threshold_met=false`);
        check(!tags.includes('best_affordable'), `${fmt.label} T${tm.n}: below-threshold team is not labelled Best affordable`);
        check(c.pvpoke_grades?.coverage === 'F' || c.coverage_pct < RECOMMENDATION_MIN_COVERAGE_PCT, `${fmt.label} T${tm.n}: below-threshold team reports its coverage grade (${c.pvpoke_grades?.coverage}, ${c.coverage_pct}%)`);
        check(Array.isArray(c.shared_weaknesses), `${fmt.label} T${tm.n}: shared weaknesses are available for the below-threshold warning`);
      }
      if (tags.includes('best_affordable')) {
        check(Boolean(c.quality_threshold_met), `${fmt.label} T${tm.n}: Best affordable meets the quality threshold`);
        check(!c.elite_tm_required, `${fmt.label} T${tm.n}: Best affordable does not require an Elite TM`);
      }
    }
  }

  console.log('\n6. Category diversity allows at most one shared member');
  check(MAX_SHARED_RECOMMENDATION_MEMBERS === 1, 'maximum shared members between category recommendations is 1');
  check(countSharedRecommendationMembers(['a', 'b', 'c'], ['a', 'b', 'd']) === 2, 'shared member count detects two shared Pokémon');
  check(isDiverseRecommendationPair(['a', 'b', 'c'], ['a', 'b', 'd']) === false, 'two shared members is rejected');
  check(isDiverseRecommendationPair(['a', 'b', 'c'], ['a', 'd', 'e']) === true, 'one shared member is allowed');
  check(isDiverseRecommendationPair(['a', 'b', 'c'], ['d', 'e', 'f']) === true, 'zero shared members is allowed');
  for (const fmt of formats) {
    for (let i = 0; i < fmt.teams.length; i++) {
      for (let j = i + 1; j < fmt.teams.length; j++) {
        const keyOf = (m: any) => `${m.name}|${m.shadow ? 'shadow' : 'normal'}`;
        const a = fmt.teams[i].members.map(keyOf);
        const b = fmt.teams[j].members.map(keyOf);
        check(
          isDiverseRecommendationPair(a, b),
          `${fmt.label}: teams ${fmt.teams[i].n} and ${fmt.teams[j].n} share at most one member`,
        );
      }
    }
  }

  console.log('\n7. Weighted Matchup Quality and Meta Coverage terminology is distinct from 3v3');
  const uiSource = fs.readFileSync(path.resolve(import.meta.dirname, '../src/components/BattleTabs.tsx'), 'utf8');
  check(!/beats all 3/i.test(uiSource), 'UI no longer says a Pokémon beats all 3 when ties may exist');
  check(/all 3 members lose, ties excluded/i.test(uiSource), 'UI labels shared weaknesses as all-loss rows with ties excluded');
  check(/Weighted Matchup Quality/i.test(uiSource) || allTeams.some(({ tm }) => (tm.cohesion.why_it_works || []).some((l: string) => /Weighted Matchup Quality/i.test(l))), 'Weighted Matchup Quality is named explicitly');
  check(/Meta Coverage/i.test(uiSource) || allTeams.some(({ tm }) => (tm.cohesion.why_it_works || []).some((l: string) => /Meta Coverage/i.test(l))), 'Meta Coverage is named explicitly');
  check(!/Weighted meta coverage/i.test(uiSource) && !allTeams.some(({ tm }) => (tm.cohesion.why_it_works || []).some((l: string) => /Weighted meta coverage/i.test(l))), 'old ambiguous Weighted meta coverage label is removed from UI and explanations');
  check(/Not full 3v3/i.test(uiSource) || allTeams.some(({ tm }) => /Not full 3v3/i.test(tm.cohesion.shield_coverage_note || '')), 'UI/notes state that full 3v3 is not simulated');
  check(/Meta Coverage — at least one winning 1-shield individual 1v1 answer/i.test(uiSource), 'UI labels Meta Coverage as individual 1v1 answers');
  check(/individual 1v1 simulations/i.test(uiSource), 'UI labels 0v0/1v1/2v2 results as individual 1v1 simulations');
  for (const { tm } of allTeams) {
    const c = tm.cohesion;
    check((c.why_it_works || []).some((l: string) => /Weighted Matchup Quality/i.test(l)), `T${tm.n}: explanation uses Weighted Matchup Quality`);
    check((c.why_it_works || []).some((l: string) => /Meta Coverage/i.test(l)), `T${tm.n}: explanation includes Meta Coverage`);
    check(/Not full 3v3/i.test(c.shield_coverage_note || ''), `T${tm.n}: shield note says it is not full 3v3`);
    check(/Ties do not count as wins/i.test(c.shield_coverage_note || ''), `T${tm.n}: shield note says ties are not wins`);
  }

  console.log('\n8. Full eligible pool diagnostic lists every inventory Pokémon with an exact reason');
  for (const fmt of formats) {
    const diag: any = fmt.block.candidate_diagnostics;
    check(Boolean(diag), `${fmt.label}: candidate diagnostics exist in the report`);
    if (!diag) continue;
    const entries: any[] = diag.entries || [];
    check(diag.inventory_total === entries.length, `${fmt.label}: diagnostic covers every inventory Pokémon (${entries.length}/${diag.inventory_total})`);
    check(diag.cup_eligible_count === entries.filter((e) => e.cup_eligible).length, `${fmt.label}: cup-eligible count matches the entry list`);
    check(diag.pool_size === diag.qualified_count, `${fmt.label}: eligible pool equals all qualified specimens (${diag.pool_size})`);
    check(diag.candidate_limit === undefined, `${fmt.label}: no hard candidate limit remains in diagnostics`);
    const inPool = entries.filter((e) => e.in_candidate_pool);
    check(inPool.length === diag.pool_size, `${fmt.label}: full eligible pool count matches entries marked in the pool`);
    check(new Set(inPool.map((e) => e.pool_rank)).size === inPool.length, `${fmt.label}: eligible pool ranks are unique`);
    check(
      inPool.every((e) => e.exclusion_stage === 'included' && e.reason.length > 0 && (diag.pool_size < 3 || (e.in_team_evaluation && e.combination_count > 0))),
      `${fmt.label}: every eligible specimen is evaluated in viable team combinations when at least 3 exist`,
    );
    check(
      entries.every((e) => e.reason && e.reason.trim().length > 0 && (e.in_candidate_pool || e.exclusion_stage !== 'included')),
      `${fmt.label}: every entry has an exact reason and stage`,
    );
    check(
      entries.every((e) => !e.cup_eligible || Boolean(e.cup_rule_reason)),
      `${fmt.label}: every cup-eligible entry has a cup-rule reason`,
    );
    check(
      entries.filter((e) => e.exclusion_stage === 'entry_ineligible').every((e) => e.reason && e.reason.trim().length > 0),
      `${fmt.label}: entry-ineligible reasons explain the exact failed rule when available`,
    );
  }
  check(/Full eligible pool diagnostic/i.test(uiSource), 'UI shows the full eligible pool diagnostic list');
  check(/Every Pokémon in the export/i.test(uiSource), 'UI explains that the diagnostic covers every Pokémon in the export');

  console.log('\n9. Exhaustive fast search matches exact scoring and reports counts');
  const fastPre: any = {
    ...pre,
    roleWin0: [70, 70, 70],
    roleWinSwitch: [70, 70, 70],
  };
  const fastRes = evaluateAllTeamTriples(fastPre, [1, 2, 3], 1500, undefined, { keepTop: 10 });
  const exactPv = scorePrecomputedTriplePvPoke([0, 1, 2], members, pre, 1500);
  check(fastRes.stats.eligible_specimens === 3, 'fast search reports eligible specimens');
  check(fastRes.stats.combinations_considered === 1 && fastRes.stats.combinations_evaluated === 1 && fastRes.stats.combinations_skipped === 0, 'fast search considers and evaluates all one viable combination');
  check(fastRes.stats.role_arrangements_evaluated === 6, 'fast search evaluates all six role arrangements');
  check(fastRes.top.length === 1 && Math.abs(fastRes.top[0].score - exactPv.score) < 0.01 && Math.abs(fastRes.top[0].coveragePct - exactPv.coveragePct) < 0.01, `fast score matches exact score (${fastRes.top[0]?.score} vs ${exactPv.score})`);
  for (const fmt of formats) {
    const sd: any = fmt.block.search_diagnostics;
    check(Boolean(sd), `${fmt.label}: search diagnostics exist in the report`);
    if (!sd) continue;
    const n = fmt.block.candidate_diagnostics?.pool_size ?? 0;
    const total = n >= 3 ? (n * (n - 1) * (n - 2)) / 6 : 0;
    check(sd.eligible_specimens === n, `${fmt.label}: search uses every eligible specimen (${sd.eligible_specimens}/${n})`);
    check(sd.combinations_considered === total, `${fmt.label}: combinations considered equals all triples (${sd.combinations_considered}/${total})`);
    check(sd.combinations_evaluated + sd.combinations_skipped === sd.combinations_considered, `${fmt.label}: evaluated plus skipped equals considered`);
    check(sd.role_arrangements_evaluated === sd.combinations_evaluated * 6, `${fmt.label}: six role arrangements evaluated for each viable combination`);
    const skippedSum = (sd.skipped_reasons || []).reduce((s: number, r: any) => s + r.count, 0);
    check(skippedSum === sd.combinations_skipped, `${fmt.label}: skipped reasons sum to skipped combinations`);
    check((sd.skipped_reasons || []).every((r: any) => r.reason && r.count > 0), `${fmt.label}: every skipped combination has an exact reason`);
  }

  console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

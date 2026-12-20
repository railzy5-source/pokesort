/**
 * Stage 4 PvP scoring corrections tests:
 * score/grade consistency, unique base-species meta pool, Win/Tie/Loss outcomes,
 * quality thresholds, truthful affordable fallback, category diversity and coverage terms.
 * Run: POKESORT_FIXTURE=./PGSStats.json npx tsx scripts/test-pvp-stage4-scoring.mts
 */
import crypto from 'node:crypto';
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

  console.log('\n10. Cup eligibility, deliberate verdict exclusions and target-level rules are consistent');
  for (const fmt of formats) {
    const diag: any = fmt.block.candidate_diagnostics;
    const entries: any[] = diag?.entries || [];
    const inPool = entries.filter((e) => e.in_candidate_pool);
    check(
      inPool.every((e) => e.cup_eligible),
      `${fmt.label}: every candidate-pool entry is marked Cup eligible (${inPool.filter((e) => !e.cup_eligible).length} mismatches)`,
    );
    const outOfPlay = entries.filter((e) => e.exclusion_stage === 'out_of_play');
    check(
      outOfPlay.every((e) => /^deliberate exclusion: verdict /.test(e.reason || '') && (e.reason || '').includes(e.verdict)),
      `${fmt.label}: out-of-play exclusions state the deliberate verdict (${outOfPlay.length})`,
    );
    const verdictCounts = diag?.excluded_by_verdict || {};
    for (const v of ['TRADE', 'TRANSFER', 'REVIEW']) {
      check(
        (verdictCounts[v] || 0) === outOfPlay.filter((e) => e.verdict === v).length,
        `${fmt.label}: out-of-play verdict count for ${v} matches entries`,
      );
    }
    const cupExcl = diag?.cup_eligible_excluded;
    check(Boolean(cupExcl), `${fmt.label}: cup-eligible exclusion summary exists`);
    if (cupExcl) {
      const cupOut = entries.filter((e) => e.cup_eligible && !e.in_candidate_pool);
      check(cupExcl.total === cupOut.length, `${fmt.label}: cup-eligible exclusion total matches entries (${cupExcl.total})`);
      const stageSum = Object.values(cupExcl.by_stage || {}).reduce((s: number, n: any) => s + Number(n), 0);
      check(stageSum === cupExcl.total, `${fmt.label}: cup-eligible exclusion stages sum to total`);
      const verdictSum = Object.values(cupExcl.by_verdict || {}).reduce((s: number, n: any) => s + Number(n), 0);
      check(
        verdictSum === cupOut.filter((e) => e.exclusion_stage === 'out_of_play').length,
        `${fmt.label}: deliberate verdict exclusions equal cup-eligible out-of-play entries`,
      );
      check(
        Number(cupExcl.by_verdict?.TRADE || 0) + Number(cupExcl.by_verdict?.TRANSFER || 0) + Number(cupExcl.by_verdict?.REVIEW || 0) === verdictSum,
        `${fmt.label}: verdict exclusions use only TRADE / TRANSFER / REVIEW`,
      );
    }
    for (const e of entries.filter((x) => x.exclusion_stage === 'entry_ineligible')) {
      if (!/already L/.test(e.reason || '')) continue;
      const m = String(e.reason).match(/evolved form .* would be CP ([0-9]+)/);
      const capMatch = String(e.reason).match(/<=([0-9]+) CP/);
      check(
        Boolean(m && capMatch && Number(m[1]) > Number(capMatch[1])),
        `${fmt.label}: ${e.name}: target-level exclusion is an evolution that would exceed the CP cap (${e.reason})`,
      );
      check(
        !e.target_species || e.target_species !== e.species,
        `${fmt.label}: ${e.name}: target-level exclusion is for an evolution, not the current species under the cap`,
      );
    }
  }

  console.log('\n11. Search and recommendation funnel reports exact counts and reasons');
  for (const fmt of formats) {
    const sd: any = fmt.block.search_diagnostics;
    check(Boolean(sd), `${fmt.label}: search diagnostics exist for funnel checks`);
    if (!sd) continue;
    check(
      (sd.combinations_quality_passed ?? 0) + (sd.combinations_quality_failed ?? 0) === sd.combinations_evaluated,
      `${fmt.label}: quality pass + fail equals evaluated combinations`,
    );
    check(
      sd.quality_candidates_retained_for_selection === sd.combinations_quality_passed,
      `${fmt.label}: every quality-passing team is retained for recommendation selection (${sd.quality_candidates_retained_for_selection})`,
    );
    check(
      sd.detailed_candidates_scored === fmt.teams.length,
      `${fmt.label}: detailed scoring runs only on the selected teams (${sd.detailed_candidates_scored}/${fmt.teams.length})`,
    );
    const selectedQuality = fmt.teams.filter((t: any) => Boolean(t.cohesion?.quality_threshold_met)).length;
    check(
      selectedQuality + (sd.rejected_by_diversity ?? 0) + (sd.rejected_by_other ?? 0) ===
        sd.quality_candidates_retained_for_selection,
      `${fmt.label}: selected quality teams + diversity rejected + limit filled equals full quality set`,
    );
    check(sd.selected_recommendations === fmt.teams.length, `${fmt.label}: selected recommendations equal displayed teams (${fmt.teams.length})`);
    check(sd.selected_recommendations <= sd.recommendation_limit, `${fmt.label}: selected recommendations do not exceed the limit`);
    check(
      sd.recommendation_limit_filled === (sd.selected_recommendations >= sd.recommendation_limit),
      `${fmt.label}: recommendation limit filled flag matches selected versus limit`,
    );
    check(
      sd.unoccupied_recommendation_slots === Math.max(0, sd.recommendation_limit - sd.selected_recommendations),
      `${fmt.label}: unoccupied slots count is exact`,
    );
    check(
      sd.candidates_remaining_that_could_fill === 0,
      `${fmt.label}: no remaining candidate could fill an unoccupied slot (${sd.candidates_remaining_that_could_fill})`,
    );
    check(sd.rejected_by_cost === 0, `${fmt.label}: build cost / affordability rejects 0 teams`);
    check(sd.rejected_by_moves === 0, `${fmt.label}: missing or unavailable moves rejects 0 teams`);
    const rules: any[] = sd.rejected_by_other_rules || [];
    check(
      rules.some((r) => /quality threshold/.test(r.reason || '') && r.count === sd.combinations_quality_failed),
      `${fmt.label}: quality threshold rejection count is reported with its exact reason`,
    );
    check(
      rules.some((r) => /recommendation limit reached/.test(r.reason || '') && r.count === (sd.rejected_by_other ?? 0)),
      `${fmt.label}: recommendation-limit rejection is reported with its exact reason (or zero when filled exactly)`,
    );
    check(
      rules.some((r) => /build cost or affordability/.test(r.reason || '') && r.count === 0) &&
        rules.some((r) => /missing or unavailable moves/.test(r.reason || '') && r.count === 0),
      `${fmt.label}: cost and move rules are listed with zero rejections`,
    );
    check(Array.isArray(sd.funnel) && sd.funnel.length > 0, `${fmt.label}: funnel stages are listed`);
    const funnelStage = (name: string) => (sd.funnel || []).find((f: any) => f.stage === name)?.count;
    check(funnelStage('combinations_evaluated') === sd.combinations_evaluated, `${fmt.label}: funnel evaluated count matches diagnostics`);
    check(funnelStage('combinations_quality_passed') === sd.combinations_quality_passed, `${fmt.label}: funnel quality-passed count matches`);
    check(
      funnelStage('quality_candidates_retained_for_selection') === sd.quality_candidates_retained_for_selection,
      `${fmt.label}: funnel retained-for-selection count matches`,
    );
    check(funnelStage('diversity_rejected') === sd.rejected_by_diversity, `${fmt.label}: funnel diversity-rejected count matches`);
    check(funnelStage('detailed_candidates_scored') === sd.detailed_candidates_scored, `${fmt.label}: funnel detailed-scored count matches`);
    check(funnelStage('recommendations_selected') === fmt.teams.length, `${fmt.label}: funnel selected count matches displayed teams`);
    check(
      /Showing \d+ of up to \d+ recommendations from the full evaluated search/.test(sd.display_note || ''),
      `${fmt.label}: display note states selected versus limit from the full search (${sd.display_note})`,
    );
    check(
      /no top-20\/top-150 shortlist/.test(sd.display_note || '') &&
        /Recommendation limit filled: (yes|no); unoccupied slots: \d+; remaining candidates that could fill an unoccupied slot: \d+/.test(sd.display_note || ''),
      `${fmt.label}: display note explains full-search retention and limit state`,
    );
    check(
      /Build-cost\/affordability rejected 0 teams/.test(sd.display_note || '') &&
        /Missing or unavailable moves rejected 0 teams/.test(sd.display_note || ''),
      `${fmt.label}: display note states the zero cost/move rejections`,
    );
    const categories: any[] = sd.recommendation_categories || [];
    for (const tm of fmt.teams) {
      for (const tag of tm.cohesion?.recommendation_tags || tm.recommendation_tags || []) {
        check(
          categories.some((c) => c.tag === tag && c.count > 0),
          `${fmt.label} T${tm.n}: recommendation category ${tag} is reported in diagnostics`,
        );
      }
    }
  }

  console.log('\n12. Full quality-passing search can beat the old top-150/top-20 shortlist');
  const great = formats.find((f) => /league:Great/.test(f.label));
  check(Boolean(great), 'Great League format is present for full-search recommendation checks');
  if (great) {
    const sd: any = great.block.search_diagnostics;
    const ranks: number[] = sd?.selected_quality_ranks || [];
    check(
      sd?.quality_candidates_retained_for_selection > 20,
      `Great: more than 20 quality-passing teams were retained for selection (${sd?.quality_candidates_retained_for_selection})`,
    );
    check(
      ranks.length === great.teams.length && new Set(ranks).size === ranks.length,
      `Great: each selected team has a unique rank in the full quality set (${ranks.join(', ')})`,
    );
    check(
      ranks.some((r) => r > 20),
      `Great: a team outside the old top-20-per-list shortlist became a recommendation (ranks ${ranks.join(', ')})`,
    );
    check(
      ranks.every((r) => r >= 1 && r <= (sd?.quality_candidates_retained_for_selection || 0)),
      'Great: selected quality ranks are inside the full quality-passing candidate set',
    );
    check(
      great.teams.length > 2,
      `Great: diversity filtering found more than two teams (${great.teams.length})`,
    );
    check(
      great.teams.length === sd?.recommendation_limit && sd?.recommendation_limit_filled === true,
      `Great: recommendation limit was filled (${great.teams.length}/${sd?.recommendation_limit})`,
    );
    for (let i = 0; i < great.teams.length; i++) {
      for (let j = i + 1; j < great.teams.length; j++) {
        const keyOf = (m: any) => `${m.name}|${m.shadow ? 'shadow' : 'normal'}`;
        const shared = countSharedRecommendationMembers(
          great.teams[i].members.map(keyOf),
          great.teams[j].members.map(keyOf),
        );
        check(shared <= MAX_SHARED_RECOMMENDATION_MEMBERS, `Great: teams ${i + 1} and ${j + 1} share at most one member (${shared})`);
      }
    }
    check(
      (sd?.rejected_by_diversity ?? 0) > 0,
      `Great: diversity rejected lower-ranked teams after finding the limit (${sd?.rejected_by_diversity})`,
    );
  }
  const fantasy = formats.find((f) => /Fantasy Cup/.test(f.label));
  if (fantasy) {
    const sd: any = fantasy.block.search_diagnostics;
    check(sd?.recommendation_limit_filled === false && sd?.unoccupied_recommendation_slots > 0, 'Fantasy: unfilled slots are reported when no diverse team exists');
    check(sd?.candidates_remaining_that_could_fill === 0, 'Fantasy: no quality candidate remains that could fill an unoccupied slot');
    check(
      (sd?.rejected_by_diversity ?? 0) === Math.max(0, (sd?.quality_candidates_retained_for_selection ?? 0) - fantasy.teams.length),
      'Fantasy: every other quality-passing team is explicitly rejected by diversity',
    );
  }

  console.log('\n13. Read-only recommendation audit and funnel arithmetic');
  for (const fmt of formats) {
    const sd: any = fmt.block.search_diagnostics;
    const audit: any = sd?.recommendation_audit;
    check(Boolean(audit), `${fmt.label}: recommendation audit exists`);
    if (!sd || !audit) continue;
    check(
      sd.combinations_quality_failed ===
        (sd.combinations_failed_coverage ?? 0) +
          (sd.combinations_failed_score ?? 0) +
          (sd.combinations_failed_both ?? 0),
      `${fmt.label}: quality failures split without overlap into coverage-only + score-only + both (${sd.combinations_quality_failed})`,
    );
    check(
      Array.isArray(sd.score_bands) &&
        sd.score_bands.reduce((sum: number, b: any) => sum + b.count, 0) === sd.combinations_evaluated,
      `${fmt.label}: score bands account for every evaluated team (${sd.combinations_evaluated})`,
    );
    check(
      Array.isArray(sd.quality_score_bands) &&
        sd.quality_score_bands.reduce((sum: number, b: any) => sum + b.count, 0) === sd.combinations_quality_passed,
      `${fmt.label}: quality score bands account for every quality-passing team (${sd.combinations_quality_passed})`,
    );
    check(
      audit.quality_passing_teams === sd.combinations_quality_passed,
      `${fmt.label}: audit quality count matches funnel quality-passing count`,
    );
    check(
      audit.non_selected_quality_teams === audit.quality_passing_teams - audit.selected_quality_teams,
      `${fmt.label}: audit non-selected count equals quality minus selected`,
    );
    check(
      audit.conflict_with_any_selected + audit.no_conflict_selected_by_limit === audit.non_selected_quality_teams,
      `${fmt.label}: audit diversity-conflict and no-conflict counts reconcile without double-counting`,
    );
    check(
      audit.selected_quality_teams + audit.conflict_with_any_selected <= audit.quality_passing_teams,
      `${fmt.label}: selected teams are not double-counted as diversity conflicts`,
    );
    check(
      (audit.conflict_count_distribution || []).reduce((sum: number, d: any) => sum + d.count, 0) ===
        audit.conflict_with_any_selected,
      `${fmt.label}: conflict-count distribution sums to teams conflicting with at least one selected team`,
    );
    check(
      audit.conflicts_by_selected_team.length === audit.selected_quality_teams,
      `${fmt.label}: conflicts are reported per selected quality team`,
    );
    const pair = audit.pairwise_overlap_all_quality;
    check(
      pair.pairs_sharing_0 + pair.pairs_sharing_1 + pair.pairs_sharing_2 + pair.pairs_sharing_3 === pair.total_pairs,
      `${fmt.label}: pairwise overlap distribution sums to all quality-team pairs (${pair.total_pairs})`,
    );
    if (audit.quality_passing_teams > 0) {
      check(
        audit.strongest_relaxed.length > 0 && audit.strongest_relaxed[0].quality_rank === 1,
        `${fmt.label}: relaxed-rule audit starts at quality rank 1`,
      );
      check(
        audit.strongest_relaxed[0].already_selected === true,
        `${fmt.label}: top quality team is already selected`,
      );
    }
    for (const f of audit.member_frequency_quality || []) {
      check(f.teams <= audit.quality_passing_teams, `${fmt.label}: member frequency ${f.member} does not exceed quality team count`);
    }
  }
  if (great) {
    const audit: any = great.block.search_diagnostics?.recommendation_audit;
    check(audit?.quality_passing_teams === 686, `Great audit: 686 quality-passing teams (${audit?.quality_passing_teams})`);
    check(audit?.conflict_with_any_selected === 558, `Great audit: 558 non-selected teams share 2+ with a selected team (${audit?.conflict_with_any_selected})`);
    check(audit?.no_conflict_selected_by_limit === 123, `Great audit: 123 teams pass diversity but are hidden by the 5-slot limit (${audit?.no_conflict_selected_by_limit})`);
    check(audit?.distinct_member_sets_quality === 81, `Great audit: quality teams use 81 distinct fielded member sets (${audit?.distinct_member_sets_quality})`);
  }
  if (fantasy) {
    const audit: any = fantasy.block.search_diagnostics?.recommendation_audit;
    check(audit?.quality_passing_teams === 151, `Fantasy audit: 151 quality-passing teams (${audit?.quality_passing_teams})`);
    check(audit?.selected_quality_teams === 1, `Fantasy audit: 1 selected quality team (${audit?.selected_quality_teams})`);
    check(audit?.conflict_with_any_selected === 150, `Fantasy audit: all 150 remaining quality teams share 2+ with Team 1 (${audit?.conflict_with_any_selected})`);
    check(audit?.overlap_with_top_selected?.sharing_2 === 141 && audit?.overlap_with_top_selected?.sharing_3 === 9, 'Fantasy audit: other quality teams share 2 (141) or 3 (9) members with Team 1');
    check(audit?.distinct_member_sets_quality === 13, `Fantasy audit: 151 quality teams reduce to 13 distinct fielded member sets (${audit?.distinct_member_sets_quality})`);
    check(audit?.teams_with_duplicate_fielded_member === 12, `Fantasy audit: 12 quality teams repeat a fielded member (${audit?.teams_with_duplicate_fielded_member})`);
    const topFreq = audit?.member_frequency_quality || [];
    check(
      topFreq[0]?.teams === 151 && topFreq[1]?.teams === 151,
      'Fantasy audit: Empoleon and Galarian Stunfisk appear in all 151 quality teams',
    );
    const comp = audit?.composition_comparison;
    check(Boolean(comp), 'Fantasy audit: detailed composition comparison exists');
    if (comp) {
      check(comp.selected?.kind === 'selected', 'Fantasy composition: baseline entry is marked selected');
      check(comp.alternatives?.length === 5, `Fantasy composition: five different-set alternatives are compared (${comp.alternatives?.length})`);
      check(
        comp.same_set_specimen_example?.kind === 'same_set_specimen',
        'Fantasy composition: same-set specimen example is included',
      );
      if (comp.same_set_specimen_example && comp.selected) {
        const comparable = (e: any) => {
          const { kind, quality_rank, ...rest } = e;
          return rest;
        };
        check(
          JSON.stringify(comparable(comp.same_set_specimen_example)) ===
            JSON.stringify(comparable(comp.selected)),
          'Fantasy composition: same-set specimen example is identical to selected across all matchup and role metrics',
        );
      }
      const altMembers = (comp.alternatives || []).map((a: any) => a.members.map((m: any) => m.name));
      const thirdNames = altMembers.map((names: string[]) => names.find((n) => n !== 'Empoleon' && n !== 'Galarian Stunfisk'));
      check(
        thirdNames.join(',') === 'Azumarill,Registeel,Skarmory,Altaria,Alolan Sandslash',
        `Fantasy composition: alternatives use the five strongest different third members in order (${thirdNames.join(', ')})`,
      );
      for (let i = 0; i < comp.alternatives.length; i++) {
        const alt = comp.alternatives[i];
        const names = altMembers[i];
        check(
          names.includes('Empoleon') && names.includes('Galarian Stunfisk'),
          `Fantasy composition alt ${i + 1}: keeps the Empoleon + Galarian Stunfisk core`,
        );
        check(
          alt.role_total > comp.selected.role_total,
          `Fantasy composition alt ${i + 1}: role total (${alt.role_total}) exceeds selected (${comp.selected.role_total})`,
        );
        check(alt.kind === 'different_set', `Fantasy composition alt ${i + 1}: marked as a different member set`);
      }
      for (const third of ['Skarmory', 'Altaria', 'Alolan Sandslash']) {
        const alt = comp.alternatives.find((a: any) => altMembers[comp.alternatives.indexOf(a)].includes(third));
        check(
          alt?.meta_coverage_unanswered === 0 &&
            alt?.new_answers_vs_selected?.some((x: any) => x.name === 'Ferrothorn') &&
            (alt?.lost_answers_vs_selected || []).length === 0,
          `Fantasy composition ${third}: answers Ferrothorn without losing another selected answer`,
        );
      }
      for (const third of ['Azumarill', 'Registeel']) {
        const alt = comp.alternatives.find((a: any) => altMembers[comp.alternatives.indexOf(a)].includes(third));
        check(
          alt?.meta_coverage_unanswered === 1 && (alt?.new_answers_vs_selected || []).length === 0,
          `Fantasy composition ${third}: same meta hole (Ferrothorn) but different role and margin profile`,
        );
      }
    }
  }

  const stableHash = (value: unknown) =>
    crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const statsFingerprint = (sd: any) => ({
    combinations_evaluated: sd.combinations_evaluated,
    combinations_quality_passed: sd.combinations_quality_passed,
    combinations_quality_failed: sd.combinations_quality_failed,
    combinations_failed_coverage: sd.combinations_failed_coverage,
    combinations_failed_score: sd.combinations_failed_score,
    combinations_failed_both: sd.combinations_failed_both,
    score_bands: sd.score_bands,
    quality_score_bands: sd.quality_score_bands,
    selected_recommendations: sd.selected_recommendations,
    rejected_by_diversity: sd.rejected_by_diversity,
    rejected_by_other: sd.rejected_by_other,
  });
  if (great) {
    const sd: any = great.block.search_diagnostics;
    check(
      stableHash(sd?.recommendation_audit) === '1743da0b14275cd88095533c553cbca4cb20e7e3a3175945491c484388dab19f',
      'Great audit: full audit output matches pre-refactor regression fingerprint',
    );
    check(
      stableHash(statsFingerprint(sd)) === '481b58abdb1565f3d14e34c5875f60881eef04989f7480cf0f74485beae10b04',
      'Great audit: funnel, threshold and score-band stats match pre-refactor regression fingerprint',
    );
  }
  if (fantasy) {
    const sd: any = fantasy.block.search_diagnostics;
    check(
      stableHash(sd?.recommendation_audit) === '5f45d6d8716de2a1dd8b21c0e58b1f133e895b226c3d4027be14c3082926f445',
      'Fantasy audit: full audit output matches pre-refactor regression fingerprint',
    );
    check(
      stableHash(statsFingerprint(sd)) === '98905d329a751e05daee27fe272835ad8b9f0455f69961fa3acbd7515fff0b09',
      'Fantasy audit: funnel, threshold and score-band stats match pre-refactor regression fingerprint',
    );
  }

  console.log('\n14. Alternative Builds are separate, deduplicated and ordered');
  for (const fmt of formats) {
    const block: any = fmt.block;
    const sd: any = block.search_diagnostics;
    const alts: any[] = block.alternative_builds || [];
    check(Array.isArray(alts), `${fmt.label}: alternative_builds is an array`);
    check(alts.length <= 5, `${fmt.label}: alternative builds cap is respected (${alts.length})`);
    check(
      sd?.alternative_builds_displayed === alts.length && sd?.alternative_builds_limit === 5,
      `${fmt.label}: alternative diagnostics match displayed count and cap`,
    );
    check(
      (sd?.alternative_builds_available_distinct_sets ?? 0) >= alts.length,
      `${fmt.label}: available conflicting distinct set count is at least displayed alternatives`,
    );
    const funnelAltAvailable = (sd?.funnel || []).find((f: any) => f.stage === 'alternative_builds_available_distinct_sets')?.count;
    const funnelAltDisplayed = (sd?.funnel || []).find((f: any) => f.stage === 'alternative_builds_displayed')?.count;
    check(
      funnelAltAvailable === sd?.alternative_builds_available_distinct_sets &&
        funnelAltDisplayed === alts.length,
      `${fmt.label}: funnel alternative stages match diagnostics`,
    );
    check(
      /Alternative builds are separate from primary recommendations/.test(sd?.display_note || ''),
      `${fmt.label}: display note separates alternatives from primary recommendations`,
    );
    const fieldedKey = (members: any[]) =>
      members
        .map((m: any) => `${m.name}|${m.shadow ? 'shadow' : 'normal'}`)
        .sort()
        .join('||');
    const primaryKeys = new Set((block.teams || []).map((t: any) => fieldedKey(t.members)));
    const altKeys = alts.map((a) => fieldedKey(a.members));
    check(new Set(altKeys).size === altKeys.length, `${fmt.label}: alternatives are deduplicated by fielded member set`);
    check(altKeys.every((k) => !primaryKeys.has(k)), `${fmt.label}: alternatives do not duplicate a primary fielded member set`);
    for (let i = 0; i < alts.length; i++) {
      const a = alts[i];
      const primary = (block.teams || []).find((t: any) => t.n === a.primary_team_n);
      check(Boolean(primary), `${fmt.label} alt ${i + 1}: references an existing primary team`);
      check(a.shared_members.length === 2, `${fmt.label} alt ${i + 1}: shares exactly two members with its primary`);
      check(a.changed_members.length === 1 && a.replaced_members.length === 1, `${fmt.label} alt ${i + 1}: identifies one changed and one replaced Pokémon`);
      const primaryNames = (primary?.members || []).map((m: any) => m.name);
      const altNames = a.members.map((m: any) => m.name);
      check(
        a.shared_members.every((m: string) => primaryNames.includes(m)) &&
          a.changed_members.every((m: string) => !primaryNames.includes(m) && altNames.includes(m)) &&
          a.replaced_members.every((m: string) => primaryNames.includes(m) && !altNames.includes(m)),
        `${fmt.label} alt ${i + 1}: shared, changed and replaced members match the fielded teams`,
      );
      check(
        typeof a.score === 'number' &&
          typeof a.score_difference === 'number' &&
          Math.abs(a.score_difference - Math.round((a.score - a.primary_score) * 10) / 10) < 1e-9,
        `${fmt.label} alt ${i + 1}: score difference matches alternative minus primary score`,
      );
      check(
        a.members.length === 3 && a.members.every((m: any) => typeof m.role_score === 'number'),
        `${fmt.label} alt ${i + 1}: all three members show role scores`,
      );
    }
    const tier = (a: any) => (a.lost_answers.length > 0 ? 0 : a.new_answers.length > 0 ? 2 : 1);
    const shieldCmp = (a: any, b: any) =>
      b.battle_win_2v2 - a.battle_win_2v2 ||
      b.battle_win_1v1 - a.battle_win_1v1 ||
      b.battle_win_0v0 - a.battle_win_0v0;
    const ordered = alts
      .slice()
      .sort(
        (a, b) =>
          tier(b) - tier(a) ||
          b.weighted_matchup_quality_pct - a.weighted_matchup_quality_pct ||
          shieldCmp(a, b) ||
          b.role_total - a.role_total ||
          b.score - a.score ||
          a.quality_rank - b.quality_rank ||
          a.changed_members.join(',').localeCompare(b.changed_members.join(',')),
      );
    check(
      JSON.stringify(alts.map((a) => a.n)) === JSON.stringify(ordered.map((a) => a.n)),
      `${fmt.label}: alternative ordering follows coverage priority, matchup quality/shields, role fit, then score`,
    );
  }
  if (great) {
    const block: any = great.block;
    check(
      stableHash(block.teams) === 'b1584a4adf80c9e47200ae829cd28943365c759980cd99bb9fd5c05896ba373a',
      'Great primary teams match pre-Alternative-Builds regression fingerprint',
    );
    const alts: any[] = block.alternative_builds || [];
    check(alts.length === 5, `Great alternatives: 5 shown (${alts.length})`);
    check(
      alts.map((a) => a.changed_members.join('+')).join(',') ===
        'Alolan Marowak,Alolan Sandslash,Altaria,Dewgong,Lapras',
      `Great alternatives: prioritises useful distinct third members and puts Ferrothorn-loss warnings last (${alts
        .map((a) => a.changed_members.join('+'))
        .join(', ')})`,
    );
    check(
      alts.every((a) =>
        ['Galarian Stunfisk', 'Jellicent'].every((m) => a.shared_members.includes(m)),
      ),
      'Great alternatives: shared core is Galarian Stunfisk + Jellicent',
    );
    for (const third of ['Dewgong', 'Lapras']) {
      const alt = alts.find((a) => a.changed_members.includes(third));
      check(
        alt?.lost_answers?.some((x: any) => x.name === 'Ferrothorn') &&
          alt?.highlights?.some((h: string) => /^Warning: loses Ferrothorn/.test(h)),
        `Great alternative ${third}: clearly warns about losing the Ferrothorn answer`,
      );
    }
    const marowak = alts.find((a) => a.changed_members.includes('Alolan Marowak'));
    check(
      marowak?.highlights?.some((h: string) => /Highest weighted matchup quality/.test(h)) &&
        marowak?.highlights?.some((h: string) => /Best shield performance/.test(h)),
      'Great alternative Alolan Marowak: highlights weighted quality and shield performance',
    );
  }
  if (fantasy) {
    const block: any = fantasy.block;
    check(
      stableHash(block.teams) === '91a41c026565f0ae86bce60e30db3d44f3c07c6f19220ada83201d19555d8ec9',
      'Fantasy primary teams match pre-Alternative-Builds regression fingerprint',
    );
    const alts: any[] = block.alternative_builds || [];
    check(block.teams.length === 1 && block.teams[0].cohesion?.weighted_matchup_quality_pct === 61.9, 'Fantasy primary remains the Carbink team');
    check(alts.length === 5, `Fantasy alternatives: 5 shown (${alts.length})`);
    const thirds = alts.map((a) => a.changed_members[0]);
    check(
      new Set(thirds).size === 5 &&
        ['Azumarill', 'Registeel', 'Skarmory', 'Altaria', 'Alolan Sandslash'].every((n) => thirds.includes(n)),
      `Fantasy alternatives: five strongest distinct third members are present (${thirds.join(', ')})`,
    );
    check(
      alts.every((a) =>
        a.shared_members.length === 2 &&
        a.shared_members.includes('Empoleon') &&
        a.shared_members.includes('Galarian Stunfisk'),
      ),
      'Fantasy alternatives: shared core is Empoleon + Galarian Stunfisk',
    );
    const byThird = (name: string) => alts.find((a) => a.changed_members.includes(name));
    check(
      /Covers Ferrothorn/.test(byThird('Skarmory')?.highlights?.join(' ') || '') &&
        /Best role fit/.test(byThird('Skarmory')?.highlights?.join(' ') || ''),
      'Fantasy alternative Skarmory: highlights Ferrothorn coverage and role fit',
    );
    check(
      /Stronger closer than primary/.test(byThird('Azumarill')?.highlights?.join(' ') || ''),
      'Fantasy alternative Azumarill: highlights stronger closer',
    );
    check(
      /Best shield performance/.test(byThird('Altaria')?.highlights?.join(' ') || '') &&
        byThird('Altaria')?.battle_win_0v0 === 100,
      'Fantasy alternative Altaria: highlights shield performance',
    );
    check(
      /Highest weighted matchup quality/.test(byThird('Alolan Sandslash')?.highlights?.join(' ') || '') &&
        byThird('Alolan Sandslash')?.weighted_matchup_quality_pct === 65.4,
      'Fantasy alternative Alolan Sandslash: highlights weighted matchup quality',
    );
  }

  console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

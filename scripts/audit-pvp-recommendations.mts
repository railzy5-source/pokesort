/**
 * Read-only PvP recommendation audit.
 * Reports diversity, overlap, blocking members, relaxed-rule strong teams,
 * score distribution and threshold failure causes. It changes no rule.
 *
 * Run: POKESORT_FIXTURE=./PGSStats.json npx tsx scripts/audit-pvp-recommendations.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import { runFullAnalysis } from '../src/engine/sorterEngine';

function pct(n: number, d: number): string {
  return d > 0 ? `${((n / d) * 100).toFixed(1)}%` : '0.0%';
}

async function main() {
  const candidates = [
    process.env.POKESORT_FIXTURE ? path.resolve(process.env.POKESORT_FIXTURE) : '',
    path.resolve(import.meta.dirname, '../PGSStats.json'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  const raw: any = JSON.parse(fs.readFileSync(found || candidates[0], 'utf8'));
  const started = Date.now();
  const { report }: any = await runFullAnalysis(raw, {}, { useOfflineFallbackOnly: true });
  console.log(`Fixture: ${found}`);
  console.log(`Analysis time: ${Date.now() - started} ms`);

  const blocks: { label: string; block: any }[] = [
    ...(report.teams || []).map((b: any) => ({ label: `League: ${b.league}`, block: b })),
    ...((report.grade?.sections?.pvp || [])
      .filter((s: any) => s.is_cup)
      .map((s: any) => ({ label: `Cup: ${s.league}`, block: s }))),
  ];

  for (const { label, block } of blocks) {
    const sd: any = block.search_diagnostics;
    const audit: any = sd?.recommendation_audit;
    console.log(`\n${'='.repeat(78)}\n${label}\n${'='.repeat(78)}`);
    console.log('\n1) Funnel arithmetic');
    console.log(`  pool size: ${block.candidate_diagnostics?.pool_size}`);
    console.log(`  combinations considered: ${sd.combinations_considered}`);
    console.log(`  combinations skipped (same species): ${sd.combinations_skipped}`);
    console.log(`  combinations evaluated: ${sd.combinations_evaluated}`);
    console.log(`  quality passed: ${sd.combinations_quality_passed}`);
    console.log(`  quality failed: ${sd.combinations_quality_failed}`);
    console.log(
      `  failed coverage only: ${sd.combinations_failed_coverage}; failed score only: ${sd.combinations_failed_score}; failed both: ${sd.combinations_failed_both}`,
    );
    console.log(
      `  check evaluated = passed + failed: ${
        sd.combinations_evaluated === sd.combinations_quality_passed + sd.combinations_quality_failed ? 'OK' : 'MISMATCH'
      }`,
    );
    console.log(
      `  check failed = coverage-only + score-only + both: ${
        sd.combinations_quality_failed ===
        sd.combinations_failed_coverage + sd.combinations_failed_score + sd.combinations_failed_both
          ? 'OK'
          : 'MISMATCH'
      }`,
    );
    console.log(`  quality retained for selection: ${sd.quality_candidates_retained_for_selection}`);
    console.log(`  detailed scored: ${sd.detailed_candidates_scored}`);
    console.log(`  selected: ${sd.selected_recommendations} of ${sd.recommendation_limit}`);
    console.log(`  rejected by diversity (selection stage): ${sd.rejected_by_diversity}`);
    console.log(`  rejected by recommendation limit: ${sd.rejected_by_other}`);
    console.log(
      `  check selected + diversity + other = retained: ${
        sd.selected_recommendations + sd.rejected_by_diversity + sd.rejected_by_other ===
        sd.quality_candidates_retained_for_selection
          ? 'OK'
          : 'MISMATCH'
      }`,
    );
    console.log(`  limit filled: ${sd.recommendation_limit_filled}; unoccupied: ${sd.unoccupied_recommendation_slots}; could fill: ${sd.candidates_remaining_that_could_fill}`);

    console.log('\n2) Quality score distribution (all evaluated teams)');
    for (const b of sd.score_bands || []) {
      console.log(`  ${b.band}: ${b.count} (${pct(b.count, sd.combinations_evaluated)})`);
    }
    console.log('  Quality-passing score bands:');
    for (const b of sd.quality_score_bands || []) {
      if (b.count > 0) console.log(`  ${b.band}: ${b.count} (${pct(b.count, sd.combinations_quality_passed)})`);
    }

    if (!audit) {
      console.log('\nNo recommendation audit available.');
      continue;
    }

    console.log('\n3) Diversity audit (final selected set)');
    console.log(`  quality-passing teams: ${audit.quality_passing_teams}`);
    console.log(`  selected quality teams: ${audit.selected_quality_teams}`);
    console.log(`  non-selected quality teams: ${audit.non_selected_quality_teams}`);
    console.log(
      `  share 2+ members with at least one selected team: ${audit.conflict_with_any_selected} (${pct(
        audit.conflict_with_any_selected,
        audit.non_selected_quality_teams,
      )})`,
    );
    console.log(
      `  pass diversity vs final selected set but not shown (limit filled): ${audit.no_conflict_selected_by_limit}`,
    );
    console.log(
      `  check conflict + no-conflict = non-selected: ${
        audit.conflict_with_any_selected + audit.no_conflict_selected_by_limit === audit.non_selected_quality_teams
          ? 'OK'
          : 'MISMATCH'
      }`,
    );
    console.log('  conflict count distribution (non-selected team conflicts with N selected teams):');
    for (const d of audit.conflict_count_distribution) {
      console.log(`    ${d.conflicting_selected_teams} selected team(s): ${d.count}`);
    }
    console.log('  rejected teams per selected team:');
    for (const t of audit.conflicts_by_selected_team) {
      console.log(
        `    Team ${t.team_n} (quality rank ${t.quality_rank}) [${t.members.join(', ')}]: ${t.rejected_teams} teams share 2+`,
      );
    }
    console.log('  most common blocking members (appear in a 2+ overlap with a selected team):');
    for (const b of audit.most_common_blocking_members.slice(0, 10)) {
      console.log(`    ${b.member}: blocks ${b.rejected_teams} teams`);
    }
    console.log(
      `  distinct Pokemon in quality teams: ${audit.distinct_members_quality}; distinct member sets: ${audit.distinct_member_sets_quality}; duplicate member sets: ${audit.duplicate_member_sets}`,
    );
    console.log(
      `  quality teams with the same fielded member twice: ${audit.teams_with_duplicate_fielded_member}`,
    );
    console.log('  quality teams grouped by fielded member set (top 15):');
    for (const s of audit.member_set_distribution || []) {
      console.log(
        `    [${s.members.join(', ')}]: ${s.teams} team(s); best score ${s.best_score} (quality rank ${s.best_quality_rank})${
          s.already_selected ? '; contains a selected team' : ''
        }`,
      );
    }
    console.log('  overlap of selected Team 1 with all other quality teams:');
    if (audit.overlap_with_top_selected) {
      const o = audit.overlap_with_top_selected;
      console.log(
        `    shares 0: ${o.sharing_0}; 1: ${o.sharing_1}; 2: ${o.sharing_2}; 3: ${o.sharing_3}`,
      );
    }
    console.log('  pairwise overlap across all quality-passing teams:');
    const p = audit.pairwise_overlap_all_quality;
    console.log(
      `    total pairs: ${p.total_pairs}; share 0: ${p.pairs_sharing_0}; 1: ${p.pairs_sharing_1}; 2: ${p.pairs_sharing_2}; 3: ${p.pairs_sharing_3}; average shared members: ${p.average_shared_members}`,
    );
    console.log(
      `  check pairwise pair counts sum to total pairs: ${
        p.pairs_sharing_0 + p.pairs_sharing_1 + p.pairs_sharing_2 + p.pairs_sharing_3 === p.total_pairs
          ? 'OK'
          : 'MISMATCH'
      }`,
    );

    console.log('\n4) Member concentration');
    console.log('  Quality-passing teams (top 10 members):');
    for (const f of audit.member_frequency_quality.slice(0, 10)) {
      console.log(`    ${f.member}: ${f.teams} teams (${f.pct}%)`);
    }
    console.log('  All evaluated teams (top 10 members):');
    for (const f of audit.member_frequency_all_evaluated.slice(0, 10)) {
      console.log(`    ${f.member}: appears in ${f.teams} evaluated teams (${f.pct}%)`);
    }
    console.log('  Selected teams (members):');
    for (const f of audit.member_frequency_selected) {
      console.log(`    ${f.member}: ${f.selected_teams} selected team(s)`);
    }

    console.log('\n5) Strongest quality teams if diversity were relaxed (top 10, not a rule change)');
    for (const t of audit.strongest_relaxed) {
      console.log(
        `  #${t.quality_rank} score ${t.score} coverage ${t.coverage_pct}% [${t.members.join(', ')}] ${
          t.already_selected ? 'ALREADY SELECTED' : `shared vs selected: ${t.shared_with_selected.join('/')}`
        }`,
      );
    }

    const comp = audit.composition_comparison;
    if (comp) {
      const printEntry = (e: any, title: string) => {
        console.log(`\n  ${title}`);
        console.log(
          `    quality rank ${e.quality_rank ?? '-'}; score ${e.score} (W ${e.weighted_matchup_quality_pct}%); meta coverage ${e.meta_coverage_answered}/${e.meta_coverage_total} (${e.meta_coverage_pct}%), unanswered ${e.meta_coverage_unanswered}`,
        );
        console.log(
          `    battle wins: 0v0 ${e.battle_win_0v0}%, 1v1 ${e.battle_win_1v1}%, 2v2 ${e.battle_win_2v2}%; bulk ${e.bulk_pct}%, safety ${e.safety_score}, consistency ${e.consistency_score}; role total ${e.role_total}`,
        );
        console.log(
          `    shared weaknesses (${e.shared_weakness_count}): ${e.shared_weaknesses.map((w: any) => `${w.name} (#${w.rank})`).join(', ') || 'none'}`,
        );
        console.log(
          `    matchup bands: ${Object.entries(e.matchup_bands).map(([k, v]) => `${k}=${v}`).join(', ')}; answers: excellent=${e.answer_counts.excellent}, good=${e.answer_counts.good}, fragile=${e.answer_counts.fragile}, uncovered=${e.answer_counts.uncovered}`,
        );
        console.log(`    role order [lead | safe | closer]: ${e.role_order.join(' | ')}`);
        for (const m of e.members) {
          console.log(
            `      ${m.name}: ${m.role} (${m.role_score}) | 0v0 ${m.win_0v0}% 1v1 ${m.win_1v1}% switch ${m.win_switch}% | unique wins: ${m.unique_wins.join(', ') || 'none'}`,
          );
        }
        if (e.new_answers_vs_selected.length || e.lost_answers_vs_selected.length) {
          console.log(
            `    vs selected: new answers [${e.new_answers_vs_selected.map((x: any) => `${x.name} (#${x.rank})`).join(', ') || 'none'}]; lost answers [${e.lost_answers_vs_selected.map((x: any) => `${x.name} (#${x.rank})`).join(', ') || 'none'}]`,
          );
        }
      };
      console.log('\n6) Detailed composition comparison (read-only; same existing scoring functions)');
      printEntry(comp.selected, 'SELECTED TEAM');
      if (comp.same_set_specimen_example) {
        printEntry(comp.same_set_specimen_example, 'SAME-SET SPECIMEN EXAMPLE (same fielded members, different specimen triple)');
      }
      comp.alternatives.forEach((e: any, i: number) => {
        printEntry(e, `DIFFERENT-SET ALTERNATIVE ${i + 1}`);
      });
    }

    const altBuilds: any[] = block.alternative_builds || [];
    console.log('\n7) Alternative Builds (read-only, separate from primary recommendations)');
    console.log(
      `  conflicting distinct fielded sets: ${sd.alternative_builds_available_distinct_sets ?? 0}; displayed: ${altBuilds.length} of cap ${sd.alternative_builds_limit ?? 0}`,
    );
    for (const a of altBuilds) {
      console.log(
        `  #${a.n} for Team ${a.primary_team_n}: score ${a.score} (${a.score_difference >= 0 ? '+' : ''}${a.score_difference}); shared [${a.shared_members.join(' + ')}]; changed ${a.replaced_members.join(', ')} -> ${a.changed_members.join(', ')}`,
      );
      console.log(
        `    weighted quality ${a.weighted_matchup_quality_pct}%; meta coverage ${a.meta_coverage_answered}/${a.meta_coverage_total} (${a.meta_coverage_pct}%); shields ${a.battle_win_0v0}/${a.battle_win_1v1}/${a.battle_win_2v2}%; role total ${a.role_total}`,
      );
      console.log(
        `    uncovered: ${a.uncovered_meta_threats.map((x: any) => x.name).join(', ') || 'none'}; new answers: ${a.new_answers.map((x: any) => x.name).join(', ') || 'none'}; lost answers: ${a.lost_answers.map((x: any) => x.name).join(', ') || 'none'}`,
      );
      console.log(
        `    roles: ${a.members.map((m: any) => `${m.role} ${m.name} (${m.role_score})`).join(' | ')}; highlights: ${a.highlights.join('; ') || 'none'}`,
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

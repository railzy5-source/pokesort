/**
 * Stage 2 PvP team review tests: move plans, Elite flags, answer counts, shared weaknesses,
 * weighted meta source, role consistency, archetype evidence, costs and category tags.
 * Run: POKESORT_FIXTURE=./PGSStats.json npx tsx scripts/test-pvp-team-improvements.mts
 */
import fs from 'node:fs';
import path from 'node:path';
import { assignTeamRoles, pvpokeLetterGrade } from '../src/engine/battleSim';
import { classifyTeamArchetype } from '../src/engine/teamsAndGrade';
import { runFullAnalysis } from '../src/engine/sorterEngine';
import { generateSamplePgsStatsJson } from '../src/engine/sampleGenerator';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

function gather(report: any): { label: string; teams: any[] }[] {
  return [
    ...(report.teams || []).map((b: any) => ({ label: `league:${b.league}`, teams: b.teams || [] })),
    ...((report.grade?.sections?.pvp || [])
      .filter((s: any) => s.is_cup)
      .map((s: any) => ({ label: `cup:${s.league}`, teams: s.teams || [] }))),
  ];
}

async function main() {
  const candidates = [
    process.env.POKESORT_FIXTURE ? path.resolve(process.env.POKESORT_FIXTURE) : '',
    path.resolve(import.meta.dirname, '../PGSStats.json'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  const raw: any = found ? JSON.parse(fs.readFileSync(found, 'utf8')) : generateSamplePgsStatsJson();
  console.log(found ? `Fixture: ${found}` : 'Fixture: generated sample');

  const { report }: any = await runFullAnalysis(raw, {}, { useOfflineFallbackOnly: true });
  const formats = gather(report);
  check(formats.length >= 1, `PvP formats found (${formats.map((f) => f.label).join(', ')})`);
  check(found ? report.counts.verdicts.REVIEW === 302 || report.counts.verdicts.TRANSFER === 302 : true, 'baseline REVIEW/TRANSFER count is preserved');

  console.log('\n1. Team cards, answer rows, roles and costs are internally consistent');
  let teamCount = 0;
  for (const fmt of formats) {
    const seen = new Set<string>();
    for (const tm of fmt.teams) {
      teamCount++;
      const c = tm.cohesion;
      const names = tm.members.map((m: any) => m.name);
      const sig = [...names].sort().join('|');
      check(!seen.has(sig), `${fmt.label} team ${tm.n}: no exact duplicate team`);
      seen.add(sig);
      check(tm.members.length === 3, `${fmt.label} team ${tm.n}: has 3 members`);
      const roles = tm.members.map((m: any) => m.battle_role);
      check(
        JSON.stringify(roles) === JSON.stringify(['lead', 'safe_swap', 'closer']),
        `${fmt.label} team ${tm.n}: displayed order is lead -> safe_swap -> closer (${roles.join(', ')})`,
      );
      check(
        tm.members.every((m: any) => m.role === m.battle_role),
        `${fmt.label} team ${tm.n}: role text matches battle_role for every member`,
      );
      check(
        tm.members.every((m: any) => Boolean(m.recommended_moveset && m.move_plan && m.move_plan.moveset === m.recommended_moveset)),
        `${fmt.label} team ${tm.n}: every member has a move plan and display moveset`,
      );
      const plans = tm.members.map((m: any) => m.move_plan);
      const eliteReq = plans.some((p: any) => p.needs_elite_tm.length > 0);
      check(Boolean(c.elite_tm_required) === eliteReq, `${fmt.label} team ${tm.n}: Elite TM flag matches move plans`);
      check(
        tm.members.every((m: any) => {
          const p = m.move_plan;
          const eliteFromSources = p.sources.some((s: any) => s.source === 'elite_tm');
          return eliteFromSources === p.needs_elite_tm.length > 0 && p.move_ids.fastMoveId && p.move_ids.charged1Id;
        }),
        `${fmt.label} team ${tm.n}: strict move plan has fast and charged move ids`,
      );

      check(Array.isArray(c.answer_rows) && c.answer_rows.length > 0, `${fmt.label} team ${tm.n}: answer rows exist`);
      const counts = c.answer_counts;
      check(
        counts.excellent + counts.good + counts.fragile + counts.uncovered === c.answer_rows.length,
        `${fmt.label} team ${tm.n}: answer counts sum to row count`,
      );
      check(
        c.answer_rows.every((row: any) => {
          const wins = row.members.filter((mr: any) => mr.winner === 'member').length;
          const ties = row.members.filter((mr: any) => mr.winner === 'tie').length;
          const losses = row.members.filter((mr: any) => mr.winner === 'opponent').length;
          const expected = wins >= 3 ? 'excellent' : wins === 2 ? 'good' : wins === 1 ? 'fragile' : 'uncovered';
          return (
            row.answers === wins &&
            (row.ties ?? 0) === ties &&
            (row.losses ?? 0) === losses &&
            row.coverage === expected &&
            row.members.length === 3
          );
        }),
        `${fmt.label} team ${tm.n}: answer count and coverage band match member results (ties are not wins)`,
      );
      const sharedRows = c.answer_rows
        .filter((r: any) => r.answers === 0 && (r.ties ?? 0) === 0)
        .map((r: any) => r.name)
        .sort();
      const sharedField = (c.shared_weaknesses || []).map((s: any) => s.name).sort();
      check(
        JSON.stringify(sharedRows) === JSON.stringify(sharedField),
        `${fmt.label} team ${tm.n}: shared weaknesses are exactly the all-loss threats (ties excluded)`,
      );
      const rawScore = c.raw_score ?? tm.raw_score ?? tm.score;
      const diversityPenalty = c.diversity_penalty ?? tm.diversity_penalty ?? 0;
      check(tm.score === c.score, `${fmt.label} team ${tm.n}: displayed score matches cohesion score`);
      check(
        Math.abs(rawScore - diversityPenalty - tm.score) < 0.11,
        `${fmt.label} team ${tm.n}: raw score minus diversity penalty equals final score (${rawScore} - ${diversityPenalty} = ${tm.score})`,
      );
      check(
        c.grade === pvpokeLetterGrade(tm.score, 100),
        `${fmt.label} team ${tm.n}: grade uses the displayed final score (${tm.score} -> ${c.grade})`,
      );
      check(
        (c.holes || []).every((h: any) => sharedField.includes(h.name)),
        `${fmt.label} team ${tm.n}: old holes list uses true shared weaknesses only`,
      );
      const bandSum = Object.values(c.matchup_bands || {}).reduce((s: number, v: any) => s + Number(v), 0);
      check(bandSum === c.answer_rows.length * 3, `${fmt.label} team ${tm.n}: matchup band counts cover every member matchup`);
      check(
        Boolean(c.meta_weight_source) &&
          (c.meta_weight_actual_usage ? /actual usage/i.test(c.meta_weight_note) : /not actual usage/i.test(c.meta_weight_note)),
        `${fmt.label} team ${tm.n}: meta weighting source and honest usage label are shown`,
      );
      check(
        Boolean(c.archetype_code) && Array.isArray(c.archetype_reasons) && c.archetype_reasons.length > 0,
        `${fmt.label} team ${tm.n}: archetype has evidence (${c.archetype})`,
      );
      check(Boolean(c.team_cost), `${fmt.label} team ${tm.n}: build cost summary exists`);
      check(
        c.team_cost.fully_known === (c.team_cost.unknown_costs.length === 0),
        `${fmt.label} team ${tm.n}: unknown costs are never treated as known zero`,
      );
      check(
        (tm.recommendation_tags || []).length > 0,
        `${fmt.label} team ${tm.n}: team has a recommendation tag (${(tm.recommendation_tags || []).join(', ')})`,
      );
      if ((tm.recommendation_tags || []).includes('best_affordable')) {
        check(!c.elite_tm_required, `${fmt.label} team ${tm.n}: affordable team does not require an Elite TM`);
      }
      if ((tm.recommendation_tags || []).some((tag: string) => /below_threshold$/.test(tag))) {
        check(c.quality_threshold_met === false, `${fmt.label} team ${tm.n}: below-threshold team is marked as below threshold`);
        check(!c.elite_tm_required, `${fmt.label} team ${tm.n}: below-threshold fallback does not require an Elite TM`);
      }
      check(
        c.main_threats.length <= 6 && c.why_it_works.length > 0,
        `${fmt.label} team ${tm.n}: main threats and explanation are present`,
      );
    }
  }
  check(teamCount > 0, `at least one recommended team was checked (${teamCount} teams)`);

  console.log('\n2. Supplied BattleFlow usage is separate from PvPoke ranking weighting');
  const defaultTeam = formats[0].teams[0];
  check(defaultTeam.cohesion.meta_weight_actual_usage === false, 'without supplied data, weighting is not called actual usage');
  check(/PvPoke/i.test(defaultTeam.cohesion.meta_weight_source), 'fallback source names PvPoke ranking order/group data');
  const usageCfg = {
    pvp_teams: {
      battleflow_usage: { '1500': { umbreon: 100, jellicent: 1 } },
      battleflow_usage_source: 'BattleFlow test fixture',
    },
  };
  const { report: usageReport }: any = await runFullAnalysis(raw, usageCfg, { useOfflineFallbackOnly: true });
  const usageTeam = usageReport.teams?.[0]?.teams?.[0];
  check(usageTeam?.cohesion?.meta_weight_actual_usage === true, 'supplied usage marks weighting as actual usage');
  check(usageTeam?.cohesion?.meta_weight_source === 'BattleFlow test fixture', 'supplied usage keeps its own source label');
  check(/actual usage/i.test(usageTeam?.cohesion?.meta_weight_note || ''), 'supplied usage note explains actual usage');

  console.log('\n3. Role assignment checks all six orders and keeps labels aligned');
  const mkMember = (uid: string, name: string): any => ({
    uid,
    sid: uid,
    name,
    types: ['normal'],
    atk: 100,
    def: 100,
    maxHp: 100,
    fast: { moveId: 'TACKLE', name: 'Tackle', type: 'normal', power: 5, energy: 5, turns: 2 },
    charged1: { moveId: 'BODY_SLAM', name: 'Body Slam', type: 'normal', power: 50, energy: 35, turns: 1 },
    usedCurrentMoves: false,
  });
  const roleMembers = [mkMember('a', 'A'), mkMember('b', 'B'), mkMember('c', 'C')];
  const mkRow = (ratings: number[]) => Float64Array.from(ratings);
  const pre: any = {
    metaPool: [{ name: 'Lead1', sid: 'lead1' }, { name: 'Threat2', sid: 'threat2' }, { name: 'Threat3', sid: 'threat3' }] as any,
    metaBaseSids: ['lead1', 'threat2', 'threat3'],
    metaRanks: [1, 2, 3],
    metaWeights: [0.5, 0.3, 0.2],
    metaWeightSource: 'test',
    metaWeightNote: 'test',
    metaWeightActualUsage: false,
    isMetaFlags: [true, true, true],
    oppRatings: [mkRow([300, 450, 400]), mkRow([550, 350, 350]), mkRow([450, 520, 520])],
    oppScores: [mkRow([300, 450, 400]), mkRow([550, 350, 350]), mkRow([450, 520, 520])],
    bulks: [100, 100, 100],
    safeties: [60, 60, 60],
    consistencies: [60, 60, 60],
  };
  const metrics = new Map([
    ['a', { win0: 60, win1: 60, winSwitch: 50 }],
    ['b', { win0: 70, win1: 70, winSwitch: 80 }],
    ['c', { win0: 80, win1: 80, winSwitch: 60 }],
  ]);
  const rr = assignTeamRoles([0, 1, 2], roleMembers, pre, metrics);
  check(rr.assignments.length === 3 && new Set(rr.assignments.map((a) => a.uid)).size === 3, 'all three members receive one role');
  check(JSON.stringify(rr.assignments.map((a) => a.role)) === JSON.stringify(['lead', 'safe_swap', 'closer']), 'roles are lead, safe_swap, closer');
  check(rr.orderedPositions.length === 3 && new Set(rr.orderedPositions).size === 3, 'role order is a permutation of the team');
  check(rr.assignments.every((a) => a.role_reason.length > 0), 'each role has a reason');

  console.log('\n4. Archetype evidence distinguishes AAA, ABB and unsupported shared-type pair');
  const ac = [mkMember('lead', 'Lead'), mkMember('swap', 'Swap'), mkMember('close', 'Closer')];
  ac[0].types = ['fire'];
  ac[1].types = ['water'];
  ac[2].types = ['water'];
  const overview: any = {
    sharedWeaknesses: [
      {
        name: 'Grass Threat',
        sid: 'grass',
        rank: 1,
        weight: 1,
        members: [
          { uid: 'lead', name: 'Lead', opponent_rating: 520, winner: 'opponent', band: 'close_loss' },
          { uid: 'swap', name: 'Swap', opponent_rating: 450, winner: 'member', band: 'close_win' },
          { uid: 'close', name: 'Closer', opponent_rating: 520, winner: 'opponent', band: 'close_loss' },
        ],
      },
    ],
  };
  const abb = classifyTeamArchetype(ac, overview, { lead: 'lead', swap: 'safe_swap', close: 'closer' });
  check(abb.code === 'ABB' && abb.reasons.some((r) => /shared|backline|core/i.test(r)), `supported safe-swap/closer pair is ABB with evidence (${abb.code})`);
  const ac2 = [mkMember('lead', 'Lead'), mkMember('swap', 'Swap'), mkMember('close', 'Closer')];
  ac2[0].types = ['water'];
  ac2[1].types = ['water'];
  ac2[2].types = ['fire'];
  const abc = classifyTeamArchetype(ac2, overview, { lead: 'lead', swap: 'safe_swap', close: 'closer' });
  check(abc.code === 'ABC', 'shared-type pair outside the backline is not blindly called ABB');
  const aaaMembers = [mkMember('x', 'X'), mkMember('y', 'Y'), mkMember('z', 'Z')];
  aaaMembers.forEach((m) => (m.types = ['steel']));
  const aaa = classifyTeamArchetype(aaaMembers, { sharedWeaknesses: [] } as any, { x: 'lead', y: 'safe_swap', z: 'closer' });
  check(aaa.code === 'AAA' && aaa.reasons.length > 0, 'shared-type triple is AAA with evidence');

  console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

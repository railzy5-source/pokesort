import { buildRowCosts, secondMoveCost } from './costTables';
import { isOfflineFallbackSource } from './offlineFallback';
import { CPM } from './cpmTable';
import { maxWeightAssignment } from './assignment';
import { costBundleFor, familyKeysFor } from './investmentCost';
import { buildRoleInvestmentAdvisor, computeValueBasedPriority, scarcityWeightedCost } from './investmentAdvisor';
import { allocateQueue, buildLedger, emptyCost, summarizeLedger, type AllocationResult, type CostBundle, type Ledger } from './resourceLedger';
import { assessMegaForm, isDisposedVerdict, megaBaseSid, MEGA_INVEST_ORDER, MEGA_STATUS_LABEL, type MegaStatus } from './megaStatus';
import {
  BASE_CUPS,
  cleanSpeciesName,
  GMAX_MOVE_POWER,
  GRADE_TYPE_IMPORTANCE,
  GRADE_WEIGHTS,
  HOLD_LABELS,
  LEAGUE_NAMES,
  MAX_BATTLE_TYPES,
  MAX_MOVE_POWER,
  normStr,
  OUT_OF_PLAY,
  RAID_USEFUL_TYPES,
  SIZE_LABELS,
  VERDICT_ORDER,
} from './defaultConfig';
import {
  type CoverageState,
  getAux,
  type MonAux,
  type PlacementSummary,
} from './placementAndGates';
import { accField, displaySpecies, ingameSearch, ivStr, resolveAccount } from './pgsParser';
import {
  assessRaidMon,
  RAID_STATUS_ORDER,
  tmBagFrom,
  type RaidAssessment,
} from './raidMoveEval';
import { specimenPbScore, topRankingScore } from './pokebattlerRankings';
import {
  assignTeamRoles,
  auditSavedBattleParties,
  buildCombatant,
  type Combatant,
  compareTripleResults,
  evaluateAllTeamTriples,
  evaluatePvPokeTeamOverview,
  type EvaluatedTeamTriple,
  precomputePvPokeCandidateMatrix,
  pvpokeLetterGrade,
  type PvPokeTeamOverview,
  type PvPokeTeamPrecomputed,
  scorePrecomputedTriplePvPoke,
  scoreTeamBattleCoverage,
} from './battleSim';
import {
  analyzeEggs,
  buildBottleCapRecommendations,
  buildBuddyTracker,
  buildMassTransferChunks,
  buildSafeSearchChunks,
  buildTagAudit,
  buildTradeMatcher,
  evaluateTagConflicts,
  extractBagResources,
  requiredEvolutionItem,
} from './accountFeatures';
import { buildSearchStringExport } from './searchStringExport';
import {
  buildBattleMvps,
  buildBuddyPoffinPlan,
  buildEeveeTracker,
  buildGblSummary,
  buildItemsAndStorageAudit,
  buildLiveGymsData,
  buildMedalsHub,
  buildMegaOptimizer,
  buildOriginProtectionSummary,
  buildXpLevelPlan,
} from './accountHub';
import { buildCuratedMegaStatus, type CuratedMegaTypeRow } from './megaCurated';
import { buildCupReport, evaluateCupCandidate } from './cupEligibility';
import { CUP_DEFINITIONS, resolveCupBannedSpecies } from './cupDefinitions';
import {
  allEliteMoveIds,
  canJoinMaxBattle,
  currentFastType,
  currentMoves,
  Dex,
  estimatedMegaDps,
  estimatedRaidDps,
  maxMoveGainPct,
  moveIdent,
  moveLabel,
  movesNeeded,
  pickRaidMoveset,
  raidMovesetCandidates,
  readinessFields,
  readinessSummary,
  refDps,
  showcaseScore,
  type SizeContext,
  spName,
  typeEff,
} from './pveModel';
import type {
  AlternativeBuild,
  AlternativeBuildMember,
  AuditCheck,
  BagResources,
  BriefingData,
  BriefingEventItem,
  BuddyTrackerData,
  CupDef,
  CurrentMoveInfo,
  EliteTmRoiItem,
  EvolveItem,
  GradeComponent,
  HoldBucket,
  LastLookItem,
  LeagueTeamsBlock,
  CandidateDiagnosticEntry,
  CandidatePoolDiagnostic,
  LevelTheseItem,
  MaxTeamTypeBlock,
  MegaBoostEntry,
  MegaPriorityEntry,
  MonModel,
  PogoConfig,
  PriorityEntry,
  RaidEntryStatus,
  RaidTeamEntry,
  RaidTeamTypeBlock,
  RawPokemon,
  RemoteGameData,
  TeamSearchDiagnostics,
  ReportJson,
  ReportMon,
  ReviewTriageItem,
  SafeTransferBatch,
  ShowcaseRow,
  TeamAnswerRow,
  TeamCohesion,
  TeamCohesionHole,
  TeamCompositionAuditEntry,
  TeamCostSummary,
  TeamMemberReport,
  TeamMovePlan,
  TeamMoveSource,
  TeamSharedWeakness,
  TransferGroup,
  VerdictType,
  WishlistCopyBrief,
  WishlistRow,
} from './types';

function isOutOfPlay(m: MonModel): boolean {
  return OUT_OF_PLAY.has(m.verdict);
}

function cohesionLetter(score: number): string {
  return pvpokeLetterGrade(score, 100);
}

const SINGLE_CHARGED_DEX = new Set([132, 201, 202, 235, 360]);
const MAX_ALTERNATIVE_BUILDS = 5;

interface MemberCostInternal {
  summary: TeamCostSummary;
  bundle: CostBundle;
  familyKeys: string[];
}

function buildTeamMovePlan(
  m: MonModel,
  e: NonNullable<MonModel['best_pvp']>,
  dex: Dex,
  key: number | string,
  isCup: boolean,
): TeamMovePlan {
  const baseSid = e.sid.replace(/_shadow$/, '');
  const targetSp = dex.byId.get(baseSid) || m.species;
  const empty = (): TeamMovePlan => ({
    fast: '',
    charged: [],
    moveset: '',
    move_ids: {},
    sources: [],
    needs_tm: [],
    needs_elite_tm: [],
    elite_upgrades: [],
    needs_second_move: false,
    evolve_first: false,
    unknown: true,
    notes: ['Move data unavailable.'],
  });
  if (!targetSp) return empty();

  const metaMap = isCup ? dex.cupMeta.get(String(key)) : dex.pvpMeta.get(Number(key));
  const metaEntry =
    metaMap?.get(e.sid) ||
    metaMap?.get(baseSid) ||
    metaMap?.get(`${baseSid}_shadow`);
  const desiredIds = (metaEntry?.moveset || [])
    .slice(0, 3)
    .map((x) => String(x).toUpperCase())
    .filter(Boolean);
  const fastPool = (targetSp.fastMoves || []).map((x) => String(x).toUpperCase());
  const chargedPool = (targetSp.chargedMoves || []).map((x) => String(x).toUpperCase());
  const eliteSet = new Set([
    ...allEliteMoveIds(targetSp),
    ...allEliteMoveIds(m.species),
  ]);
  const preEvo = Boolean(m.species && targetSp.speciesId !== m.species.speciesId);
  const needsSecond =
    !m.has_third_move &&
    !SINGLE_CHARGED_DEX.has(m.dex) &&
    (chargedPool.length > 1 || desiredIds.length >= 3);
  const dataKnown = dex.pve.ok;
  const owned = new Map<string, CurrentMoveInfo>();
  if (dataKnown) {
    for (const cm of currentMoves(dex.pve, m)) {
      owned.set(cm.name.toLowerCase(), cm);
    }
  }
  const usedIds = new Set<string>();
  const usedNames = new Set<string>();
  const needsTm: string[] = [];
  const needsElite: string[] = [];
  const eliteUpgrades: string[] = [];
  const notes: string[] = [];
  const sources: TeamMoveSource[] = [];
  const picked: { fastMoveId?: string; charged1Id?: string; charged2Id?: string } = {};

  const getMove = (id: string) => dex.moves.get(id) || dex.moves.get(id.toUpperCase());
  const moveAvailable = (id: string) => getMove(id) !== undefined;
  const regularCandidates = (pool: string[]) =>
    pool.filter(
      (id) =>
        !eliteSet.has(id) &&
        id !== 'FRUSTRATION' &&
        moveAvailable(id) &&
        !usedIds.has(id),
    );
  const bestRegular = (pool: string[], kind: 'fast' | 'charged'): string | null => {
    const cands = regularCandidates(pool);
    if (cands.length === 0) return null;
    let bestId = cands[0];
    let bestScore = -1;
    for (const id of cands) {
      const mv = getMove(id);
      if (!mv) continue;
      const sc =
        kind === 'fast'
          ? (Number(mv.energyGain ?? 0) / Math.max(1, Number(mv.turns ?? 2))) * 10 + Number(mv.power ?? 0) * 0.05
          : Number(mv.power ?? 0) / Math.max(1, Math.abs(Number(mv.energy ?? 50)));
      if (sc > bestScore) {
        bestScore = sc;
        bestId = id;
      }
    }
    return bestId;
  };
  const ownedFromPool = (pool: string[]) =>
    pool.find((id) => owned.has(moveLabel(id).toLowerCase()) && !usedIds.has(id)) || null;

  const resolveSlot = (
    desired: string | undefined,
    pool: string[],
    kind: 'fast' | 'charged',
    slot: 'fast' | 'charged' | 'charged2',
  ): string | null => {
    const labelOf = (id: string) => moveLabel(id);
    const take = (
      id: string,
      source: TeamMoveSource['source'],
      opts: { elite?: boolean; reason?: string } = {},
    ): string => {
      usedIds.add(id);
      usedNames.add(labelOf(id).toLowerCase());
      sources.push({ slot, move: labelOf(id), move_id: id, source, elite: opts.elite });
      if (opts.reason) notes.push(opts.reason);
      return id;
    };
    const wanted = desired && moveAvailable(desired) ? desired : undefined;
    const wantedLabel = wanted ? labelOf(wanted).toLowerCase() : '';

    if (wanted && !preEvo && owned.has(wantedLabel)) {
      return take(wanted, 'owned', { elite: eliteSet.has(wanted) });
    }
    if (!dataKnown && wanted) {
      return take(wanted, 'unknown');
    }
    if (wanted) {
      if (eliteSet.has(wanted)) {
        const alt = bestRegular(pool, kind);
        if (alt) {
          eliteUpgrades.push(labelOf(wanted));
          return take(alt, preEvo ? 'after_evolution' : 'regular_tm', {
            reason: `Meta move ${labelOf(wanted)} requires an Elite TM; simulated with ${labelOf(alt)}.`,
          });
        }
        needsElite.push(labelOf(wanted));
        return take(wanted, 'elite_tm', { elite: true, reason: `Requires Elite TM: ${labelOf(wanted)}.` });
      }
      if (pool.includes(wanted)) {
        needsTm.push(labelOf(wanted));
        return take(wanted, preEvo ? 'after_evolution' : 'regular_tm');
      }
    }
    const ownAlt = preEvo ? null : ownedFromPool(pool);
    if (ownAlt) return take(ownAlt, 'owned', { elite: eliteSet.has(ownAlt) });
    const regAlt = bestRegular(pool, kind);
    if (regAlt) {
      if (!dataKnown) return take(regAlt, 'unknown');
      needsTm.push(labelOf(regAlt));
      return take(regAlt, preEvo ? 'after_evolution' : 'regular_tm');
    }
    const anyAlt = pool.find(
      (id) => id !== 'FRUSTRATION' && moveAvailable(id) && !usedIds.has(id),
    );
    if (anyAlt) {
      if (!dataKnown) return take(anyAlt, 'unknown');
      if (eliteSet.has(anyAlt)) {
        needsElite.push(labelOf(anyAlt));
        return take(anyAlt, 'elite_tm', { elite: true, reason: `Requires Elite TM: ${labelOf(anyAlt)}.` });
      }
      needsTm.push(labelOf(anyAlt));
      return take(anyAlt, preEvo ? 'after_evolution' : 'regular_tm');
    }
    return null;
  };

  const fastId = resolveSlot(desiredIds[0], fastPool, 'fast', 'fast');
  const c1 = resolveSlot(desiredIds[1], chargedPool, 'charged', 'charged');
  let c2 = resolveSlot(desiredIds[2], chargedPool, 'charged', 'charged2');
  if (!c2 && needsSecond) c2 = resolveSlot(undefined, chargedPool, 'charged', 'charged2');
  if (fastId) picked.fastMoveId = fastId;
  if (c1) picked.charged1Id = c1;
  if (c2) picked.charged2Id = c2;

  const chargedLabels = [c1, c2].filter((x): x is string => Boolean(x)).map(moveLabel);
  const fastLabel = fastId ? moveLabel(fastId) : '';
  const unknown = !dataKnown || !fastId || !c1;
  const unique = (arr: string[]) => Array.from(new Set(arr));
  return {
    fast: fastLabel,
    charged: chargedLabels,
    moveset: [fastLabel, ...chargedLabels].filter(Boolean).join(' / '),
    move_ids: picked,
    sources,
    needs_tm: unique(needsTm),
    needs_elite_tm: unique(needsElite),
    elite_upgrades: unique(eliteUpgrades),
    needs_second_move: needsSecond,
    evolve_first: preEvo,
    unknown,
    notes,
  };
}

function buildMemberTeamCost(
  m: MonModel,
  e: NonNullable<MonModel['best_pvp']>,
  plan: TeamMovePlan,
  dex: Dex,
): MemberCostInternal {
  const baseSid = e.sid.replace(/_shadow$/, '');
  const targetSp = dex.byId.get(baseSid) || m.species;
  const costMon = {
    ...m,
    verdict: 'BUILD_PVP' as VerdictType,
    evolve_to_sid: plan.evolve_first ? baseSid : null,
    power_up_to: e.target_level > m.level + 0.01 ? e.target_level : null,
  } as MonModel;
  const row = buildRowCosts(costMon, dex.byId);
  const bundle = emptyCost();
  bundle.stardust = row.dust;
  bundle.species_candy = row.candy;
  bundle.species_xl_candy = row.xl;
  if (row.evolve_estimated) bundle.estimated.push('Evolution Candy cost comes from the built-in table');
  if (row.evolve_item) bundle.unknown_costs.push(`Evolution item required: ${row.evolve_item}`);
  let secondMoveDust = 0;
  let secondMoveCandy = 0;
  if (plan.needs_second_move && targetSp) {
    const price = secondMoveCost(targetSp.speciesId, { isShadow: m.is_shadow, isPurified: m.is_purified });
    if (price) {
      bundle.stardust += price.dust;
      bundle.species_candy += price.candy;
      secondMoveDust = price.dust;
      secondMoveCandy = price.candy;
    } else {
      bundle.unknown_costs.push('Second charged move price (not available)');
    }
  }
  for (const src of plan.sources) {
    if (src.source === 'regular_tm' || src.source === 'after_evolution') {
      if (src.slot === 'fast') bundle.fast_tm++;
      else bundle.charged_tm++;
    } else if (src.source === 'elite_tm') {
      if (src.slot === 'fast') bundle.elite_fast_tm++;
      else bundle.elite_charged_tm++;
    }
  }
  if (bundle.fast_tm + bundle.charged_tm > 0) {
    bundle.estimated.push('Regular TMs are random re-rolls: more than one may be needed');
  }
  if (plan.unknown) bundle.unknown_costs.push('Move ownership or move data unavailable');
  if (
    m.is_shadow &&
    ((m.knows_moves || []).some((x) => Number(x) === 322 || String(x).toUpperCase() === 'FRUSTRATION') ||
      Number((m.raw as { move2?: number } | undefined)?.move2) === 322)
  ) {
    bundle.hard_blockers.push('Knows Frustration (wait for Rocket Takeover)');
  }
  const summary: TeamCostSummary = {
    stardust: bundle.stardust,
    candy: bundle.species_candy,
    xl_candy: bundle.species_xl_candy,
    second_move_dust: secondMoveDust,
    second_move_candy: secondMoveCandy,
    fast_tm: bundle.fast_tm,
    charged_tm: bundle.charged_tm,
    elite_fast_tm: bundle.elite_fast_tm,
    elite_charged_tm: bundle.elite_charged_tm,
    unknown_costs: Array.from(new Set(bundle.unknown_costs)),
    estimated: Array.from(new Set(bundle.estimated)),
    fully_known: bundle.unknown_costs.length === 0,
  };
  return { summary, bundle, familyKeys: familyKeysFor(m, dex) };
}

function aggregateTeamCost(items: MemberCostInternal[], ledger?: Ledger): TeamCostSummary {
  const out: TeamCostSummary = {
    stardust: 0,
    candy: 0,
    xl_candy: 0,
    second_move_dust: 0,
    second_move_candy: 0,
    fast_tm: 0,
    charged_tm: 0,
    elite_fast_tm: 0,
    elite_charged_tm: 0,
    unknown_costs: [],
    estimated: [],
    fully_known: true,
  };
  const unknown = new Set<string>();
  const estimated = new Set<string>();
  for (const it of items) {
    const c = it.summary;
    out.stardust += c.stardust;
    out.candy += c.candy;
    out.xl_candy += c.xl_candy;
    out.second_move_dust += c.second_move_dust;
    out.second_move_candy += c.second_move_candy;
    out.fast_tm += c.fast_tm;
    out.charged_tm += c.charged_tm;
    out.elite_fast_tm += c.elite_fast_tm;
    out.elite_charged_tm += c.elite_charged_tm;
    for (const u of c.unknown_costs) unknown.add(u);
    for (const e of c.estimated) estimated.add(e);
  }
  out.unknown_costs = Array.from(unknown);
  out.estimated = Array.from(estimated);
  out.fully_known = out.unknown_costs.length === 0;
  if (ledger && items.length > 0) {
    const results = allocateQueue(
      items.map((it, i) => ({ id: String(i), cost: it.bundle, familyKeys: it.familyKeys })),
      ledger,
      { allowRareCandy: false },
    );
    const statuses = results.map((r) => r.status);
    out.allocation_status = statuses.includes('NOT_AFFORDABLE')
      ? 'NOT_AFFORDABLE'
      : statuses.includes('BLOCKED')
      ? 'BLOCKED'
      : statuses.includes('CHECK')
      ? 'CHECK'
      : 'READY';
    out.blockers = Array.from(
      new Set(
        results.flatMap((r, i) =>
          r.lines
            .filter((l) => l.status !== 'ok')
            .map(
              (l) =>
                `${items[i].summary.unknown_costs[0] || `Member ${i + 1}`} ${l.label}: need ${l.need}, have ${
                  l.have === null ? 'unknown' : l.have
                }`,
            ),
        ),
      ),
    ).slice(0, 8);
  }
  return out;
}

function buildTeamCohesionFromPvPoke(
  members: { m: MonModel; e: NonNullable<MonModel['best_pvp']> }[],
  pv: PvPokeTeamOverview,
  threatsTotal: number,
  rolesByUid?: Record<string, string>,
): TeamCohesion {
  const seenTypes = new Set<string>();
  let sharedCount = 0;
  let totalTypeSlots = 0;
  const roleMap: Record<string, string> = { ...(rolesByUid || {}) };
  members.forEach((mem) => {
    for (const t of mem.m.species?.types || []) {
      const tl = t.toLowerCase();
      if (!tl || tl === 'none') continue;
      totalTypeSlots++;
      if (seenTypes.has(tl)) sharedCount++;
      seenTypes.add(tl);
    }
  });
  const typeOverlap = totalTypeSlots > 0 ? Math.round((100 * sharedCount) / totalTypeSlots) : 0;

  const holes: TeamCohesionHole[] = pv.sharedWeaknesses.map((sw) => {
    const beatenBy = sw.members.filter((mr) => mr.winner === 'opponent').map((mr) => mr.name);
    const beats = sw.members.filter((mr) => mr.winner === 'member').map((mr) => mr.name);
    return {
      name: sw.name,
      victims: beatenBy.length,
      threat_rank: sw.rank,
      beats,
      beaten_by: beatenBy,
    };
  });
  const sweep = pv.sharedWeaknesses.map((sw) => sw.name);

  const weightedMatchupQualityPct = pv.weightedMatchupQualityPct ?? pv.coveragePct;
  const weightedMatchupQualityGrade = pv.weightedMatchupQualityGrade ?? pv.coverageGrade;
  const metaCoverageNote =
    `Weighted Matchup Quality ${weightedMatchupQualityPct}% (${weightedMatchupQualityGrade}): this is a weighted win-margin grade, not conventional matchup coverage. ` +
    `Meta Coverage ${pv.metaCoveragePct}% unweighted / ${pv.weightedMetaCoveragePct}% weighted (${pv.metaCoverageAnswered}/${pv.metaCoverageTotal} opponents have at least one winning 1v1 answer).`;

  return {
    score: pv.score,
    grade: pv.grade,
    raw_score: pv.score,
    diversity_penalty: 0,
    coverage_pct: pv.coveragePct,
    coverage_known_pct: pv.coveragePct,
    covered: pv.coveragePct,
    known: 100,
    unknown: 0,
    threats: threatsTotal,
    backup_pct: pv.safetyScore,
    consistency: pv.consistencyScore,
    bulk_pct: pv.bulkPct,
    bulk_goal: pv.bulkGoal,
    type_overlap: typeOverlap,
    roles: roleMap,
    parts: {
      'Weighted Matchup Quality': Math.round((weightedMatchupQualityPct / 100) * 100) / 100,
      Bulk: Math.round((pv.bulkPct / 100) * 100) / 100,
      Safety: Math.round((pv.safetyScore / 98) * 100) / 100,
      Consistency: Math.round((pv.consistencyScore / 98) * 100) / 100,
    },
    holes: holes.slice(0, 8),
    sweep,
    coverage_note: metaCoverageNote,
    weighted_matchup_quality_pct: weightedMatchupQualityPct,
    weighted_matchup_quality_grade: weightedMatchupQualityGrade,
    weighted_matchup_quality_note: metaCoverageNote,
    meta_coverage_pct: pv.metaCoveragePct,
    meta_coverage_weighted_pct: pv.weightedMetaCoveragePct,
    meta_coverage_answered: pv.metaCoverageAnswered,
    meta_coverage_total: pv.metaCoverageTotal,
    meta_coverage_unanswered: pv.metaCoverageUnanswered,
    meta_coverage_by_answers: pv.metaCoverageByAnswerCount,
    threat_score: pv.threatScore,
    pvpoke_grades: {
      coverage: pv.coverageGrade,
      weighted_matchup_quality: weightedMatchupQualityGrade,
      bulk: pv.bulkGrade,
      safety: pv.safetyGrade,
      consistency: pv.consistencyGrade,
    },
    safety_score: pv.safetyScore,
    consistency_score: pv.consistencyScore,
    avg_bulk: pv.avgBulk,
    answer_rows: pv.answerRows,
    answer_counts: pv.answerCounts,
    shared_weaknesses: pv.sharedWeaknesses,
    matchup_bands: pv.matchupBands,
    weighted_coverage_pct: pv.weightedCoveragePct,
    shared_weakness_penalty: pv.sharedWeaknessPenalty,
    meta_weight_source: pv.metaWeightSource,
    meta_weight_note: pv.metaWeightNote,
    meta_weight_actual_usage: pv.metaWeightActualUsage,
  };
}

export function scoreTeamCohesion(
  members: { m: MonModel; e: NonNullable<MonModel['best_pvp']> }[],
  capOrCup: number | string,
  dex: Dex,
): TeamCohesion {
  const cap = typeof capOrCup === 'number' ? capOrCup : BASE_CUPS[capOrCup]?.cap ?? 1500;
  const combatants: Combatant[] = [];
  for (const mem of members) {
    const baseSid = mem.e.sid.replace(/_shadow$/, '');
    const sp = dex.byId.get(baseSid) || mem.m.species;
    if (!sp) continue;
    combatants.push(
      buildCombatant(sp, mem.m.a, mem.m.d, mem.m.s, mem.e.target_level, mem.m.is_shadow, dex, capOrCup, mem.m),
    );
  }
  const pv = evaluatePvPokeTeamOverview(combatants, capOrCup, cap, dex);
  const threats = dex.threats.get(capOrCup) || [];
  return buildTeamCohesionFromPvPoke(members, pv, threats.length);
}

export function classifyTeamArchetype(
  combatants: Combatant[],
  pv: PvPokeTeamOverview,
  rolesByUid: Record<string, string>,
): { code: 'AAA' | 'ABB' | 'ABC'; label: string; reasons: string[] } {
  const counts = new Map<string, string[]>();
  for (const c of combatants) {
    for (const t of new Set(c.types)) {
      if (!t || t === 'none') continue;
      const list = counts.get(t) || [];
      list.push(c.uid);
      counts.set(t, list);
    }
  }
  const reasons: string[] = [];
  const sharedAll = Array.from(counts.entries()).find(([, uids]) => uids.length >= 3);
  const backline = combatants
    .filter((c) => rolesByUid[c.uid] === 'safe_swap' || rolesByUid[c.uid] === 'closer')
    .map((c) => c.uid);
  const sharedWeak = pv.sharedWeaknesses;
  const backlineCounters = (pv.answerRows || []).filter((row) => {
    const backlineResults = row.members.filter((mr) => backline.includes(mr.uid));
    return backlineResults.length === 2 && backlineResults.every((mr) => mr.winner !== 'member');
  });
  const leadUid = combatants.find((c) => rolesByUid[c.uid] === 'lead')?.uid;
  const protectedCounters = leadUid
    ? backlineCounters.filter((row) => {
        const lead = row.members.find((mr) => mr.uid === leadUid);
        return Boolean(lead && lead.winner === 'member');
      }).length
    : 0;

  if (sharedAll) {
    const [type, uids] = sharedAll;
    reasons.push(`All three members share the ${type} type.`);
    reasons.push('The team uses a same-type core instead of three separate defensive roles.');
    return { code: 'AAA', label: `AAA (${type.toUpperCase()} core)`, reasons };
  }

  const pairs = Array.from(counts.entries()).filter(([, uids]) => uids.length >= 2);
  for (const [type, uids] of pairs) {
    const pairIsBackline = uids.length === 2 && uids.every((uid) => backline.includes(uid));
    const coveredWeak = sharedWeak.filter((sw) =>
      sw.members.some((mr) => uids.includes(mr.uid) && mr.winner === 'member'),
    ).length;
    const pairCoversWeakness = sharedWeak.length === 0 || coveredWeak >= Math.ceil(sharedWeak.length * 0.5);
    if (pairIsBackline && pairCoversWeakness) {
      reasons.push(`Two members share the ${type} type and form the safe-switch/closer core.`);
      reasons.push(
        sharedWeak.length === 0
          ? 'No shared weakness blocks the shared-type pair.'
          : `The pair covers ${coveredWeak}/${sharedWeak.length} shared weaknesses.`,
      );
      if (backlineCounters.length > 0) {
        reasons.push(
          `Backline common counters: ${backlineCounters.slice(0, 3).map((sw) => sw.name).join(', ')} (lead covers ${protectedCounters}/${backlineCounters.length}).`,
        );
      }
      return { code: 'ABB', label: `ABB (${type.charAt(0).toUpperCase() + type.slice(1)} core)`, reasons };
    }
    reasons.push(
      `A shared ${type} type pair exists, but it does not form a supported safe-switch/closer core or cover enough shared weaknesses.`,
    );
  }
  if (sharedWeak.length > 0) {
    reasons.push(`Shared weaknesses: ${sharedWeak.slice(0, 4).map((sw) => sw.name).join(', ')}.`);
  } else {
    reasons.push('No threat beats all three members in the evaluated meta pool.');
  }
  if (backlineCounters.length > 0) {
    reasons.push(`Backline common counters: ${backlineCounters.slice(0, 3).map((sw) => sw.name).join(', ')}.`);
  }
  reasons.push('Members cover three separate roles with no evidence-backed same-type core.');
  return { code: 'ABC', label: 'ABC Balanced', reasons };
}

export const RECOMMENDATION_MIN_COVERAGE_PCT = 60;
export const RECOMMENDATION_MIN_SCORE = 60;
export const MAX_SHARED_RECOMMENDATION_MEMBERS = 1;
export const DIVERSITY_PENALTY_PER_SHARED_MEMBER = 6;
export const BELOW_THRESHOLD_READY_TAG = 'cheapest_ready_below_threshold';

export function meetsRecommendationQuality(coveragePct: number, rawScore: number): boolean {
  return coveragePct >= RECOMMENDATION_MIN_COVERAGE_PCT && rawScore >= RECOMMENDATION_MIN_SCORE;
}

export function countSharedRecommendationMembers(a: string[], b: string[]): number {
  const bSet = new Set(b);
  return Array.from(new Set(a)).filter((id) => bSet.has(id)).length;
}

export function isDiverseRecommendationPair(a: string[], b: string[]): boolean {
  return countSharedRecommendationMembers(a, b) <= MAX_SHARED_RECOMMENDATION_MEMBERS;
}

export function applyRecommendationDiversityPenalty(
  rawScore: number,
  sharedMemberCount: number,
): { raw_score: number; diversity_penalty: number; final_score: number; grade: string } {
  const raw = Math.round(rawScore * 10) / 10;
  const diversityPenalty = Math.max(0, sharedMemberCount) * DIVERSITY_PENALTY_PER_SHARED_MEMBER;
  const finalScore = Math.max(0, Math.round((raw - diversityPenalty) * 10) / 10);
  return {
    raw_score: raw,
    diversity_penalty: diversityPenalty,
    final_score: finalScore,
    grade: pvpokeLetterGrade(finalScore, 100),
  };
}

function deliberateOutOfPlayReason(verdict: string): string {
  const why: Record<string, string> = {
    TRADE: 'marked for trading away',
    TRANSFER: 'marked safe to transfer',
    REVIEW: 'marked for manual review',
  };
  return `deliberate exclusion: verdict ${verdict} (${why[verdict] || 'out of play'}); team building only uses Pokémon that are not marked REVIEW, TRANSFER or TRADE`;
}

/** Cup legality for the fielded form of a specimen (itself or an allowed evolution). */
function evaluateSpecimenCupLegal(
  m: MonModel,
  entry: NonNullable<MonModel['best_pvp']> | undefined,
  key: number | string,
  dex: Dex,
  banned: Set<string>,
): { ok: boolean; reason: string } {
  const def = CUP_DEFINITIONS[String(key)];
  if (!def) return { ok: false, reason: `no cup rules found for ${String(key)}` };
  const targetSid = entry ? entry.sid.replace(/_shadow$/, '') : undefined;
  const targetSp = (targetSid && dex.byId.get(targetSid)) || m.species || undefined;
  return evaluateCupCandidate(m, { banned, def, dex }, { species: targetSp });
}

function buildCandidatePoolDiagnostics(
  mons: MonModel[],
  dex: Dex,
  key: number | string,
  leagueLabel: string,
  cap: number,
  isCup: boolean,
  pool: { m: MonModel; e: NonNullable<MonModel['best_pvp']> }[],
): CandidatePoolDiagnostic {
  const cupSpec = isCup ? BASE_CUPS[String(key)] : undefined;
  const cupDef = isCup ? CUP_DEFINITIONS[String(key)] : undefined;
  const openGlTopSids = (dex.pvpRows.get(1500) || []).map(([sid]) => sid);
  const banned = cupDef
    ? resolveCupBannedSpecies(
        { banned_species: cupDef.banned_species || [], ban_top_open_gl: cupDef.ban_top_open_gl },
        openGlTopSids,
      )
    : new Set<string>();

  const poolRankByUid = new Map<string, number>();
  pool.forEach((x, i) => poolRankByUid.set(x.m.uid, i + 1));
  const dexCounts = new Map<number, number>();
  for (const item of pool) dexCounts.set(item.m.dex, (dexCounts.get(item.m.dex) || 0) + 1);
  const sameDexPairsOther = new Map<number, number>();
  let totalSamePairs = 0;
  for (const [d, count] of dexCounts) {
    const pairs = (count * (count - 1)) / 2;
    totalSamePairs += pairs;
    sameDexPairsOther.set(d, pairs);
  }
  const comboCountForItem = (item: { m: MonModel }): number => {
    if (pool.length < 3) return 0;
    const same = dexCounts.get(item.m.dex) || 1;
    const different = pool.length - same;
    if (different < 2) return 0;
    const pairs = (different * (different - 1)) / 2;
    const ownPairs = sameDexPairsOther.get(item.m.dex) || 0;
    return Math.max(0, pairs - (totalSamePairs - ownPairs));
  };

  const entries: CandidateDiagnosticEntry[] = mons.map((m) => {
    const name = displaySpecies(m);
    const species = cleanSpeciesName(m.species?.speciesName || `Dex ${m.dex}`);
    const base = {
      id: m.uid,
      name,
      species,
      shadow: m.is_shadow,
      cp: m.cp,
      iv: ivStr(m),
      level: Math.round(m.level * 10) / 10,
      verdict: m.verdict,
    };

    const entry = isCup ? m.cup_pvp.find((e) => e.cup === key) : m.pvp.find((e) => e.cap === key);

    let cupEligible = false;
    let cupRuleReason = '';
    if (!m.species) {
      cupRuleReason = 'species data not found';
    } else if (isCup && cupDef) {
      // Use the fielded form (the specimen or its allowed evolution) so the report and pool agree.
      const res = evaluateSpecimenCupLegal(m, entry, key, dex, banned);
      cupEligible = res.ok;
      cupRuleReason = res.reason;
    } else {
      cupEligible = m.cp <= cap;
      cupRuleReason = cupEligible ? `CP ${m.cp} <= ${cap}` : `CP ${m.cp} > ${cap}`;
    }
    const metaFields = entry
      ? {
          target_species: entry.name,
          species_rank: entry.species_rank,
          iv_rank: entry.iv_rank,
          composite: entry.composite,
        }
      : {};
    const exclude = (
      stage: CandidateDiagnosticEntry['exclusion_stage'],
      reason: string,
      extra: Partial<CandidateDiagnosticEntry> = {},
    ): CandidateDiagnosticEntry => ({
      ...base,
      ...metaFields,
      cup_eligible: cupEligible,
      cup_rule_reason: cupRuleReason,
      in_candidate_pool: false,
      in_team_evaluation: false,
      exclusion_stage: stage,
      reason,
      ...extra,
    });

    if (!m.species) return exclude('species_data', 'species data not found');
    if (isOutOfPlay(m)) {
      return exclude('out_of_play', deliberateOutOfPlayReason(m.verdict));
    }
    if (isCup && !cupEligible) {
      return exclude('cup_rules', cupRuleReason || `not eligible for ${leagueLabel}`);
    }
    if (!entry) {
      if (isCup) {
        const desc = dex.descendants(m.species.speciesId);
        const allowedDesc = cupSpec ? desc.filter((d) => dex.cupAllows(d, cupSpec)) : [];
        if (allowedDesc.length === 0) {
          return exclude('cup_rules', `no evolution form of ${species} is allowed in ${leagueLabel}`);
        }
        return exclude(
          'no_ranking_entry',
          `no ${leagueLabel} ranking entry for ${species} or allowed evolution form(s): ${allowedDesc.join(', ')}`,
        );
      }
      return exclude('no_ranking_entry', `no ${leagueLabel} ranking entry for ${species} or its evolutions`);
    }
    if (!entry.eligible) {
      let why = entry.ineligible_reason || '';
      if (!why) {
        if (m.cp > cap) why = `CP ${m.cp} > ${cap}`;
        else if (m.level > entry.target_level + 0.01) why = `already L${m.level} > target L${entry.target_level}`;
        else why = `not eligible for ${leagueLabel}`;
      }
      return exclude('entry_ineligible', why);
    }
    const poolRank = poolRankByUid.get(m.uid);
    if (poolRank === undefined) {
      return exclude('cup_rules', 'excluded from the team search by the eligibility filters');
    }
    const combinations = comboCountForItem({ m });
    return exclude(
      'included',
      combinations > 0
        ? `included in the full eligible pool at rank #${poolRank} of ${pool.length}; evaluated in ${combinations} team combinations`
        : `included in the full eligible pool at rank #${poolRank} of ${pool.length}; fewer than 3 eligible Pokémon, so no team combinations were evaluated`,
      {
        in_candidate_pool: true,
        in_team_evaluation: combinations > 0,
        pool_rank: poolRank,
        combination_count: combinations,
      },
    );
  });

  const excludedByStage: Record<string, number> = {};
  const excludedByVerdict: Record<string, number> = { TRADE: 0, TRANSFER: 0, REVIEW: 0 };
  const cupExcludedByStage: Record<string, number> = {};
  const cupExcludedByVerdict: Record<string, number> = { TRADE: 0, TRANSFER: 0, REVIEW: 0 };
  let cupExcludedTotal = 0;
  for (const e of entries) {
    excludedByStage[e.exclusion_stage] = (excludedByStage[e.exclusion_stage] || 0) + 1;
    if (e.exclusion_stage === 'out_of_play') {
      excludedByVerdict[e.verdict] = (excludedByVerdict[e.verdict] || 0) + 1;
    }
    if (e.cup_eligible && !e.in_candidate_pool) {
      cupExcludedTotal++;
      cupExcludedByStage[e.exclusion_stage] = (cupExcludedByStage[e.exclusion_stage] || 0) + 1;
      if (e.exclusion_stage === 'out_of_play') {
        cupExcludedByVerdict[e.verdict] = (cupExcludedByVerdict[e.verdict] || 0) + 1;
      }
    }
  }

  return {
    inventory_total: mons.length,
    cup_eligible_count: entries.filter((e) => e.cup_eligible).length,
    qualified_count: pool.length,
    pool_size: pool.length,
    entries,
    excluded_by_stage: excludedByStage,
    excluded_by_verdict: excludedByVerdict,
    cup_eligible_excluded: {
      total: cupExcludedTotal,
      by_stage: cupExcludedByStage,
      by_verdict: cupExcludedByVerdict,
    },
  };
}

function buildTeamsForKey(
  mons: MonModel[],
  dex: Dex,
  cfg: PogoConfig,
  key: number | string,
  leagueLabel: string,
  cap: number,
  isCup: boolean,
  ledger?: Ledger,
): LeagueTeamsBlock {
  const ptCfg = cfg.pvp_teams;
  const perLeague = Math.max(0, Number(ptCfg.top_n ?? 5));

  // Every owned, in-play specimen that passes the real format rules is eligible.
  // IV rank and species rank are scoring inputs, never hard eligibility gates.
  const cupDef = isCup ? CUP_DEFINITIONS[String(key)] : undefined;
  const openGlTopSids = (dex.pvpRows.get(1500) || []).map(([sid]) => sid);
  const poolBanned = cupDef
    ? resolveCupBannedSpecies(
        { banned_species: cupDef.banned_species || [], ban_top_open_gl: cupDef.ban_top_open_gl },
        openGlTopSids,
      )
    : new Set<string>();
  const pool: { m: MonModel; e: NonNullable<MonModel['best_pvp']> }[] = [];
  for (const m of mons) {
    if (isOutOfPlay(m) || !m.species) continue;
    const entries = isCup ? m.cup_pvp : m.pvp;
    const hit = entries.find((e) => (isCup ? e.cup === key : e.cap === key) && e.eligible);
    if (!hit) continue;
    // A cup specimen is legal only when its fielded form (itself or an allowed evolution) passes the cup rules.
    if (isCup && cupDef) {
      const legal = evaluateSpecimenCupLegal(m, hit, key, dex, poolBanned);
      if (!legal.ok) continue;
    }
    pool.push({ m, e: hit });
  }
  pool.sort((a, b) => a.e.composite - b.e.composite || b.m.cp - a.m.cp);

  // Keep every eligible specimen for evaluation; same-species specimens are distinct specimens.
  const candidateDiagnostics = buildCandidatePoolDiagnostics(mons, dex, key, leagueLabel, cap, isCup, pool);
  const planByUid = new Map<string, TeamMovePlan>();
  for (const item of pool) {
    planByUid.set(item.m.uid, buildTeamMovePlan(item.m, item.e, dex, key, isCup));
  }
  const topCombatants: Combatant[] = pool.map((item) => {
    const baseSid = item.e.sid.replace(/_shadow$/, '');
    const sp = dex.byId.get(baseSid) || item.m.species!;
    const plan = planByUid.get(item.m.uid)!;
    const usePlan = Boolean(plan.move_ids.fastMoveId && plan.move_ids.charged1Id);
    return buildCombatant(
      sp,
      item.m.a,
      item.m.d,
      item.m.s,
      item.e.target_level,
      item.m.is_shadow,
      dex,
      key,
      item.m,
      usePlan ? plan.move_ids : undefined,
      usePlan,
    );
  });
  const costByUid = new Map<string, MemberCostInternal>();
  for (const item of pool) {
    const plan = planByUid.get(item.m.uid)!;
    costByUid.set(item.m.uid, buildMemberTeamCost(item.m, item.e, plan, dex));
  }

  const pre = pool.length >= 3 ? precomputePvPokeCandidateMatrix(topCombatants, key, dex, 40, dex.getThreatWeights(key)) : null;
  const threatsTotal = (dex.threats.get(key) || []).length;
  const cupKey = isCup ? String(key) : undefined;
  const search = pre
    ? evaluateAllTeamTriples(
        pre,
        pool.map((x) => x.m.dex),
        cap,
        cupKey,
        {
          keepTop: Math.max(150, perLeague * 25),
          qualityMinCoveragePct: RECOMMENDATION_MIN_COVERAGE_PCT,
          qualityMinScore: RECOMMENDATION_MIN_SCORE,
        },
      )
    : {
        top: [] as EvaluatedTeamTriple[],
        topQuality: [] as EvaluatedTeamTriple[],
        quality: [] as EvaluatedTeamTriple[],
        stats: {
          eligible_specimens: pool.length,
          combinations_considered: 0,
          combinations_evaluated: 0,
          combinations_skipped: 0,
          skipped_reasons: [],
          role_arrangements_evaluated: 0,
          combinations_quality_passed: 0,
          combinations_quality_failed: 0,
          combinations_failed_coverage: 0,
          combinations_failed_score: 0,
          combinations_failed_both: 0,
          score_bands: [],
          quality_score_bands: [],
          top_performance_retained: 0,
          top_quality_retained: 0,
        },
      };
  const searchDiagnostics: TeamSearchDiagnostics = {
    ...search.stats,
    best_performance_score: search.top[0]?.score,
    best_performance_coverage_pct: search.top[0]?.coveragePct,
    best_performance_weighted_matchup_quality_pct: search.top[0]?.coveragePct,
  };
  const memberKeyAt = (idx: number) =>
    `${cleanSpeciesName(pool[idx]?.e.name || '')}|${pool[idx]?.m.is_shadow ? 'shadow' : 'normal'}`;
  const tripleTypeIds = (ev: EvaluatedTeamTriple) => [ev.i, ev.j, ev.k].map(memberKeyAt);
  const tripleIsDiverse = (ev: EvaluatedTeamTriple, picks: EvaluatedTeamTriple[]) =>
    picks.every((p) => isDiverseRecommendationPair(tripleTypeIds(ev), tripleTypeIds(p)));
  // Every quality-passing team from the complete evaluated search competes for recommendation slots.
  const qualityTriples = (search.quality || []).slice().sort(compareTripleResults);
  interface SelectedTriple {
    ev: EvaluatedTeamTriple;
    tag: string;
    qualityMet: boolean;
    qualityRank?: number;
  }
  const selectedTriples: SelectedTriple[] = [];
  let rejectedByDiversity = 0;
  let selectedFromQuality = 0;
  if (perLeague > 0) {
    for (let qi = 0; qi < qualityTriples.length; qi++) {
      if (selectedTriples.length >= perLeague) break;
      const ev = qualityTriples[qi];
      if (!tripleIsDiverse(ev, selectedTriples.map((s) => s.ev))) {
        rejectedByDiversity++;
        continue;
      }
      selectedTriples.push({
        ev,
        tag: selectedTriples.length === 0 ? 'best_overall' : 'alternative',
        qualityMet: true,
        qualityRank: qi + 1,
      });
      selectedFromQuality++;
    }
  }
  const belowThresholdFallback =
    perLeague > 0 && selectedFromQuality === 0 && qualityTriples.length === 0;
  if (belowThresholdFallback) {
    const fallbackTriples = (search.top || []).slice().sort(compareTripleResults);
    for (const ev of fallbackTriples) {
      if (selectedTriples.length >= perLeague) break;
      if (!tripleIsDiverse(ev, selectedTriples.map((s) => s.ev))) continue;
      selectedTriples.push({
        ev,
        tag: selectedTriples.length === 0 ? 'top_performance_below_threshold' : 'alternative_below_threshold',
        qualityMet: false,
      });
    }
  }
  const qualityCandidatesRetained = qualityTriples.length;
  const rejectedByLimitFilled = Math.max(
    0,
    qualityCandidatesRetained - selectedFromQuality - rejectedByDiversity,
  );
  const limitFilled = selectedTriples.length >= perLeague;
  const unoccupiedSlots = Math.max(0, perLeague - selectedTriples.length);
  const selectedTripleKeys = new Set(selectedTriples.map((s) => `${s.ev.i}|${s.ev.j}|${s.ev.k}`));
  const candidatesRemainingThatCouldFill =
    unoccupiedSlots > 0
      ? qualityTriples.filter(
          (ev) =>
            !selectedTripleKeys.has(`${ev.i}|${ev.j}|${ev.k}`) &&
            tripleIsDiverse(ev, selectedTriples.map((s) => s.ev)),
        ).length
      : 0;

  const candidates: { team: LeagueTeamsBlock['teams'][number]; pv: PvPokeTeamOverview; archetypeCode: 'AAA' | 'ABB' | 'ABC' }[] = [];
  for (let t = 0; t < selectedTriples.length && pre; t++) {
    const ev = selectedTriples[t].ev;
    const bestIndices: [number, number, number] = [ev.i, ev.j, ev.k];
    const bestTriple = bestIndices.map((idx) => pool[idx]);
    const trioCombatants = bestIndices.map((idx) => topCombatants[idx]);
    const bestOverview = scorePrecomputedTriplePvPoke(bestIndices, trioCombatants, pre, cap, cupKey);
    const simCov = scoreTeamBattleCoverage(
      bestTriple.map((x) => ({
        m: x.m,
        targetSid: x.e.sid,
        targetLvl: x.e.target_level,
        movePlan: planByUid.get(x.m.uid),
      })),
      key,
      dex,
      pre.metaPool,
    );
    const roleRes = assignTeamRoles(bestIndices, trioCombatants, pre, simCov.memberMetrics);
    const rolesByUid: Record<string, string> = {};
    const roleInfoByUid = new Map(roleRes.assignments.map((a) => [a.uid, a]));
    for (const a of roleRes.assignments) rolesByUid[a.uid] = a.role;
    const bestCohesion = buildTeamCohesionFromPvPoke(bestTriple, bestOverview, threatsTotal, rolesByUid);
    const arch = classifyTeamArchetype(trioCombatants, bestOverview, rolesByUid);
    bestCohesion.archetype = arch.label;
    bestCohesion.archetype_code = arch.code;
    bestCohesion.archetype_reasons = arch.reasons;
    bestCohesion.battle_win_0v0 = simCov.win0v0;
    bestCohesion.battle_win_1v1 = simCov.win1v1;
    bestCohesion.battle_win_2v2 = simCov.win2v2;
    bestCohesion.shield_coverage_note =
      `Individual 1v1 simulations (0v0/1v1/2v2 shields): percentage of the ${simCov.poolSize}-opponent unique base-species meta pool where at least one team member wins. Ties do not count as wins. Not full 3v3 performance.`;
    bestCohesion.battle_pool_size = simCov.poolSize;

    const costItems = bestTriple.map((x) => costByUid.get(x.m.uid)!);
    const teamCost = aggregateTeamCost(costItems, ledger);
    bestCohesion.team_cost = teamCost;
    const eliteMoves = Array.from(
      new Set(bestTriple.flatMap((x) => planByUid.get(x.m.uid)?.needs_elite_tm || [])),
    );
    bestCohesion.elite_tm_required = eliteMoves.length > 0;
    bestCohesion.elite_tm_moves = eliteMoves;

    const members: TeamMemberReport[] = bestTriple.map((x, idx) => {
      const plan = planByUid.get(x.m.uid)!;
      const info = roleInfoByUid.get(x.m.uid);
      const memberCost = costByUid.get(x.m.uid)!.summary;
      return {
        id: x.m.uid,
        name: cleanSpeciesName(x.e.name),
        cp: x.m.cp,
        iv: ivStr(x.m),
        sp_rank: x.e.species_rank,
        iv_rank: x.e.iv_rank,
        level: x.e.target_level,
        target_cp: x.e.target_cp,
        shadow: x.m.is_shadow,
        mega: x.m.is_mega_capable,
        evolve_from:
          x.m.species && x.e.sid.replace(/_shadow$/, '') !== x.m.species.speciesId
            ? cleanSpeciesName(x.m.species.speciesName)
            : null,
        role: info?.role || 'flex',
        roles: dex.roleScores(key, x.e.sid),
        battle_role: info?.role,
        switch_win_rate: info?.switch_win_rate ?? simCov.memberMetrics.get(x.m.uid)?.winSwitch,
        role_reason: info?.role_reason,
        recommended_moveset: plan.moveset,
        move_plan: plan,
        team_cost: memberCost,
        elite_tm_required: plan.needs_elite_tm.length > 0,
      };
    });
    const roleOrder = { lead: 0, safe_swap: 1, closer: 2 };
    members.sort((a, b) => (roleOrder[a.battle_role || 'closer'] ?? 2) - (roleOrder[b.battle_role || 'closer'] ?? 2));

    const why: string[] = [];
    const counts = bestOverview.answerCounts;
    why.push(
      `Weighted Matchup Quality ${bestOverview.weightedMatchupQualityPct}% — margin-weighted individual 1v1 quality, not full 3v3 performance. Meta Coverage: ${bestOverview.metaCoverageAnswered}/${bestOverview.metaCoverageTotal} opponents have at least one winning 1v1 answer (${bestOverview.metaCoveragePct}% unweighted, ${bestOverview.weightedMetaCoveragePct}% weighted); ${bestOverview.metaCoverageUnanswered} have no winning answer. Opponent answers: ${bestOverview.metaCoverageByAnswerCount.three} beaten by all three, ${bestOverview.metaCoverageByAnswerCount.two} beaten by two, ${bestOverview.metaCoverageByAnswerCount.one} beaten by one, ${counts.uncovered} with no winning answer; ${counts.tie_matchups ?? 0} tied member matchup(s).`,
    );
    why.push(
      `Grades: Weighted Matchup Quality ${bestOverview.weightedMatchupQualityGrade}, bulk ${bestOverview.bulkGrade}, safety ${bestOverview.safetyGrade}, consistency ${bestOverview.consistencyGrade}.`,
    );
    if (bestOverview.sharedWeaknesses.length > 0) {
      why.push(`Shared weaknesses: ${bestOverview.sharedWeaknesses.slice(0, 4).map((sw) => sw.name).join(', ')}.`);
    } else {
      why.push('No opponent in the evaluated meta pool beats all three members.');
    }
    if (eliteMoves.length > 0) why.push(`Requires Elite TM: ${eliteMoves.join(', ')}.`);
    why.push(...arch.reasons.slice(0, 2));
    bestCohesion.why_it_works = why;
    bestCohesion.main_threats = (bestOverview.sharedWeaknesses.length > 0
      ? bestOverview.sharedWeaknesses
      : bestOverview.topThreats.map((th) => ({ name: th.name, sid: th.sid, rank: th.rank, weight: th.weight ?? 0, members: [] }))
    )
      .slice(0, 6)
      .map((t) => t.name);

    candidates.push({
      team: {
        n: t + 1,
        members,
        score: Math.round(bestOverview.score * 10) / 10,
        raw_score: Math.round(bestOverview.score * 10) / 10,
        diversity_penalty: 0,
        cohesion: bestCohesion,
        recommendation_tags: [],
      },
      pv: bestOverview,
      archetypeCode: arch.code,
    });
  }

  const selected: typeof candidates = [];
  const recommendationNotes: string[] = [];
  const meetsQuality = (c: (typeof candidates)[number]) =>
    meetsRecommendationQuality(c.pv.coveragePct, c.pv.score);
  // Count shared species as shared members, so different specimens of the same species do not fill the list.
  const typeIds = (c: (typeof candidates)[number]) =>
    c.team.members.map((m) => `${m.name}|${m.shadow ? 'shadow' : 'normal'}`);
  const sharedMembers = (a: (typeof candidates)[number], b: (typeof candidates)[number]) =>
    countSharedRecommendationMembers(typeIds(a), typeIds(b));
  const finalizePick = (picked: (typeof candidates)[number], tag: string, qualityMet: boolean) => {
    const sharedTotal = selected.reduce((sum, s) => sum + sharedMembers(picked, s), 0);
    const scored = applyRecommendationDiversityPenalty(picked.pv.score, sharedTotal);
    picked.team.raw_score = scored.raw_score;
    picked.team.diversity_penalty = scored.diversity_penalty;
    picked.team.score = scored.final_score;
    picked.team.recommendation_tags = Array.from(new Set([...(picked.team.recommendation_tags || []), tag]));
    const cohesion = picked.team.cohesion!;
    cohesion.raw_score = scored.raw_score;
    cohesion.diversity_penalty = scored.diversity_penalty;
    cohesion.score = scored.final_score;
    cohesion.grade = scored.grade;
    cohesion.quality_threshold_met = qualityMet;
    cohesion.recommendation_tags = picked.team.recommendation_tags;
    selected.push(picked);
  };
  const costUnitsOf = (c: (typeof candidates)[number]) => {
    const cost = c.team.cohesion?.team_cost;
    if (!cost) return Infinity;
    return (
      cost.stardust / 10000 +
      cost.candy / 50 +
      cost.xl_candy / 25 +
      cost.fast_tm * 2 +
      cost.charged_tm * 2 +
      cost.unknown_costs.length * 1000
    );
  };
  // Detailed scoring runs only on the teams chosen from the full quality-passing set.
  for (let i = 0; i < selectedTriples.length; i++) {
    const picked = candidates[i];
    if (!picked) continue;
    finalizePick(picked, selectedTriples[i].tag, selectedTriples[i].qualityMet);
  }

  if (belowThresholdFallback && selected.length > 0) {
    recommendationNotes.push(
      `Best balanced: no suitable team met the recommended quality threshold (Weighted Matchup Quality at least ${RECOMMENDATION_MIN_COVERAGE_PCT}% and overall score at least ${RECOMMENDATION_MIN_SCORE}). The highest-performance teams from the full eligible search are shown below the threshold with a warning; affordability is labelled separately and did not replace stronger teams.`,
    );
  }
  if (qualityCandidatesRetained === 0) {
    recommendationNotes.push(
      `Best overall: no suitable team found. No team met the minimum quality threshold (Weighted Matchup Quality at least ${RECOMMENDATION_MIN_COVERAGE_PCT}% and overall score at least ${RECOMMENDATION_MIN_SCORE}).`,
    );
  } else if (limitFilled) {
    if (rejectedByLimitFilled > 0) {
      recommendationNotes.push(
        `Recommendation limit reached: selected ${selected.length} of ${perLeague}; ${rejectedByLimitFilled} other quality-passing team${rejectedByLimitFilled === 1 ? '' : 's'} were not shown because the limit is ${perLeague}.`,
      );
    } else {
      recommendationNotes.push(
        `Recommendation limit filled: selected ${selected.length} of ${perLeague} recommendations.`,
      );
    }
  } else if (selected.length < perLeague) {
    recommendationNotes.push(
      `Additional recommendation: no sufficiently different team is available (maximum ${MAX_SHARED_RECOMMENDATION_MEMBERS} shared member with earlier recommendations).`,
    );
  }
  if (belowThresholdFallback && selected.length > 0 && selected.length < perLeague) {
    recommendationNotes.push(
      `Alternative: no sufficiently different team is available (maximum ${MAX_SHARED_RECOMMENDATION_MEMBERS} shared member with earlier recommendations).`,
    );
  }
  // Affordability is a separate label. It never changes the performance order or removes a stronger team.
  const statusRankOf = (c: (typeof candidates)[number]) => {
    const status = c.team.cohesion?.team_cost?.allocation_status;
    return status === 'READY' ? 0 : status === 'CHECK' ? 1 : status === undefined ? 2 : status === 'NOT_AFFORDABLE' ? 3 : 4;
  };
  let bestAffordableIdx = -1;
  for (let i = 0; i < selected.length; i++) {
    const c = selected[i];
    if (c.team.cohesion?.elite_tm_required) continue;
    if (bestAffordableIdx < 0) {
      bestAffordableIdx = i;
      continue;
    }
    const best = selected[bestAffordableIdx];
    const rank = statusRankOf(c);
    const bestRank = statusRankOf(best);
    if (rank < bestRank || (rank === bestRank && costUnitsOf(c) < costUnitsOf(best))) bestAffordableIdx = i;
  }
  const anyQualitySelected = selected.some((c) => meetsQuality(c));
  if (bestAffordableIdx >= 0) {
    const c = selected[bestAffordableIdx];
    const affordTag = anyQualitySelected ? 'best_affordable' : 'lowest_cost_below_threshold';
    c.team.recommendation_tags = Array.from(new Set([...(c.team.recommendation_tags || []), affordTag]));
    if (c.team.cohesion) c.team.cohesion.recommendation_tags = c.team.recommendation_tags;
  } else if (selected.length > 0) {
    recommendationNotes.push('Affordability: none of the selected teams avoids Elite TM; affordability did not replace any stronger team.');
  }
  // Performance rank comes first for the final recommendation order.
  selected.sort((a, b) => b.pv.score - a.pv.score || b.pv.coveragePct - a.pv.coveragePct);
  const teams: LeagueTeamsBlock['teams'] = selected.slice(0, perLeague).map((c, i) => ({
    ...c.team,
    n: i + 1,
  }));

  // Exact selection funnel: the full evaluated search competes for recommendation slots.
  const detailedCandidatesScored = candidates.length;
  const detailedQualityPassed = candidates.filter(meetsQuality).length;
  const detailedQualityFailed = detailedCandidatesScored - detailedQualityPassed;
  const qualityThresholdFailed = search.stats.combinations_quality_failed ?? 0;
  const categoryCounts = new Map<string, number>();
  for (const c of selected) {
    for (const tag of c.team.recommendation_tags || []) {
      categoryCounts.set(tag, (categoryCounts.get(tag) || 0) + 1);
    }
  }
  const recommendationCategories = Array.from(categoryCounts, ([tag, count]) => ({ tag, count }));
  const rejectedByOtherRules: { reason: string; count: number }[] = [
    {
      reason: `did not meet the quality threshold (Weighted Matchup Quality at least ${RECOMMENDATION_MIN_COVERAGE_PCT}% and overall score at least ${RECOMMENDATION_MIN_SCORE})`,
      count: qualityThresholdFailed,
    },
  ];
  rejectedByOtherRules.push({
    reason: `recommendation limit reached (${perLeague})`,
    count: rejectedByLimitFilled,
  });
  rejectedByOtherRules.push({
    reason: 'build cost or affordability (shown as a label, not a filter)',
    count: 0,
  });
  rejectedByOtherRules.push({
    reason: 'missing or unavailable moves (planned and labelled, not a filter)',
    count: 0,
  });
  const funnel: NonNullable<TeamSearchDiagnostics['funnel']> = [
    { stage: 'inventory_specimens', count: mons.length },
    { stage: 'cup_eligible_specimens', count: candidateDiagnostics.cup_eligible_count },
    { stage: 'eligible_pool', count: pool.length },
    { stage: 'combinations_considered', count: search.stats.combinations_considered },
    { stage: 'combinations_skipped_same_species', count: search.stats.combinations_skipped },
    { stage: 'combinations_evaluated', count: search.stats.combinations_evaluated },
    { stage: 'combinations_quality_passed', count: search.stats.combinations_quality_passed ?? 0 },
    { stage: 'combinations_quality_failed', count: qualityThresholdFailed },
    {
      stage: 'quality_candidates_retained_for_selection',
      count: qualityCandidatesRetained,
      note: 'all quality-passing teams from the full evaluated search; no top-20/top-150 shortlist',
    },
    {
      stage: 'diversity_rejected',
      count: rejectedByDiversity,
      note: `more than ${MAX_SHARED_RECOMMENDATION_MEMBERS} shared member with an earlier recommendation`,
    },
    {
      stage: 'not_selected_limit_filled',
      count: rejectedByLimitFilled,
      note: `recommendation limit is ${perLeague}`,
    },
    {
      stage: 'detailed_candidates_scored',
      count: detailedCandidatesScored,
      note: 'only the selected teams are detailed-scored',
    },
    { stage: 'recommendations_selected', count: teams.length, note: `limit ${perLeague}` },
  ];
  const displayParts: string[] = [
    `Showing ${teams.length} of up to ${perLeague} recommendations from the full evaluated search.`,
    `${search.stats.combinations_evaluated} combinations evaluated; ${search.stats.combinations_quality_passed ?? 0} met the quality threshold and remained eligible for selection (no top-20/top-150 shortlist). ${detailedCandidatesScored} selected team${detailedCandidatesScored === 1 ? ' was' : 's were'} detailed-scored.`,
  ];
  if (rejectedByDiversity > 0) {
    displayParts.push(
      `${rejectedByDiversity} quality-passing team${rejectedByDiversity === 1 ? ' was' : 's were'} rejected by diversity filtering (maximum ${MAX_SHARED_RECOMMENDATION_MEMBERS} shared member with earlier recommendations).`,
    );
  }
  if (rejectedByLimitFilled > 0) {
    displayParts.push(
      `${rejectedByLimitFilled} quality-passing team${rejectedByLimitFilled === 1 ? ' was' : 's were'} not selected because the recommendation limit (${perLeague}) was filled.`,
    );
  }
  displayParts.push(
    `Recommendation limit filled: ${limitFilled ? 'yes' : 'no'}; unoccupied slots: ${unoccupiedSlots}; remaining candidates that could fill an unoccupied slot: ${candidatesRemainingThatCouldFill}.`,
  );
  displayParts.push(
    `Quality threshold rejected ${qualityThresholdFailed} evaluated combination${qualityThresholdFailed === 1 ? '' : 's'} (Weighted Matchup Quality at least ${RECOMMENDATION_MIN_COVERAGE_PCT}% and overall score at least ${RECOMMENDATION_MIN_SCORE}).`,
  );
  displayParts.push('Build-cost/affordability rejected 0 teams (it is shown as a label, not a filter).');
  displayParts.push(
    'Missing or unavailable moves rejected 0 teams (moves are planned and labelled with TM or Elite TM requirements, not used to remove teams).',
  );
  searchDiagnostics.quality_candidates_retained_for_selection = qualityCandidatesRetained;
  searchDiagnostics.detailed_candidates_scored = detailedCandidatesScored;
  searchDiagnostics.detail_candidates_evaluated = detailedCandidatesScored;
  searchDiagnostics.detail_candidates_quality_passed = detailedQualityPassed;
  searchDiagnostics.detail_candidates_quality_failed = detailedQualityFailed;
  searchDiagnostics.rejected_by_quality_threshold = qualityThresholdFailed;
  searchDiagnostics.rejected_by_diversity = rejectedByDiversity;
  searchDiagnostics.rejected_by_cost = 0;
  searchDiagnostics.rejected_by_moves = 0;
  searchDiagnostics.rejected_by_other = rejectedByLimitFilled;
  searchDiagnostics.rejected_by_other_rules = rejectedByOtherRules;
  searchDiagnostics.selected_recommendations = teams.length;
  searchDiagnostics.recommendation_limit = perLeague;
  searchDiagnostics.recommendation_limit_filled = limitFilled;
  searchDiagnostics.unoccupied_recommendation_slots = unoccupiedSlots;
  searchDiagnostics.candidates_remaining_that_could_fill = candidatesRemainingThatCouldFill;
  searchDiagnostics.max_shared_recommendation_members = MAX_SHARED_RECOMMENDATION_MEMBERS;
  searchDiagnostics.recommendation_categories = recommendationCategories;
  searchDiagnostics.selected_quality_ranks = selectedTriples
    .filter((s) => s.qualityRank !== undefined)
    .map((s) => s.qualityRank as number);
  searchDiagnostics.funnel = funnel;
  searchDiagnostics.display_note = displayParts.join(' ');

  // Read-only audit of diversity, overlap and relaxed-rule candidates. It changes no selection rule.
  const choose2 = (x: number) => (x >= 2 ? (x * (x - 1)) / 2 : 0);
  const labelByKey = new Map<string, string>();
  for (let idx = 0; idx < pool.length; idx++) {
    labelByKey.set(
      memberKeyAt(idx),
      `${cleanSpeciesName(pool[idx]?.e.name || '')}${pool[idx]?.m.is_shadow ? ' (Shadow)' : ''}`,
    );
  }
  const labelOfKey = (k: string) =>
    labelByKey.get(k) ||
    `${k.replace(/\|shadow$/, ' (Shadow)').replace(/\|normal$/, '')}`;
  const tripleKey = (ev: EvaluatedTeamTriple) => `${ev.i}|${ev.j}|${ev.k}`;

  const dexCounts = new Map<number, number>();
  for (const x of pool) dexCounts.set(x.m.dex, (dexCounts.get(x.m.dex) || 0) + 1);
  const e3 = (counts: Iterable<number>) => {
    let s1 = 0;
    let s2 = 0;
    let s3 = 0;
    for (const c of counts) {
      s1 += c;
      s2 += c * c;
      s3 += c * c * c;
    }
    return (s1 * s1 * s1 - 3 * s1 * s2 + 2 * s3) / 6;
  };
  const evaluatedTotal = search.stats.combinations_evaluated;
  const keyDexCounts = new Map<string, Map<number, number>>();
  for (let i = 0; i < pool.length; i++) {
    const k = memberKeyAt(i);
    let m = keyDexCounts.get(k);
    if (!m) {
      m = new Map();
      keyDexCounts.set(k, m);
    }
    const d = pool[i].m.dex;
    m.set(d, (m.get(d) || 0) + 1);
  }
  const evalFreq = new Map<string, number>();
  for (const [k, kd] of keyDexCounts) {
    const adjusted: number[] = [];
    for (const [d, c] of dexCounts) adjusted.push(c - (kd.get(d) || 0));
    evalFreq.set(k, Math.max(0, evaluatedTotal - e3(adjusted)));
  }

  const uniqueTripleKeys = (ev: EvaluatedTeamTriple) => Array.from(new Set(tripleTypeIds(ev)));
  const selectedQualityEntries = selectedTriples
    .map((s, idx) => ({ s, idx }))
    .filter(({ s }) => s.qualityMet && s.qualityRank !== undefined);
  const selectedQualityTripleKeys = new Set(selectedQualityEntries.map(({ s }) => tripleKey(s.ev)));
  const selectedKeysList = selectedQualityEntries.map(({ s }) => tripleTypeIds(s.ev));
  const selectedEvForAudit = selectedQualityEntries[0]?.s.ev;
  const selectedTripleKeyForAudit = selectedEvForAudit ? tripleKey(selectedEvForAudit) : '';
  const selectedSetKeyForAudit = selectedEvForAudit
    ? uniqueTripleKeys(selectedEvForAudit).slice().sort().join('||')
    : '';

  const qualityFreq = new Map<string, number>();
  const pairMemberCounts = new Map<string, number>();
  interface MemberSetAuditInfo {
    sorted: string[];
    teams: number;
    bestScore: number;
    bestRank: number;
    hasSelected: boolean;
    bestEv: EvaluatedTeamTriple;
  }
  const memberSetInfo = new Map<string, MemberSetAuditInfo>();
  let teamsWithDuplicateFieldedMember = 0;
  let sameSetSpecimenEv: { ev: EvaluatedTeamTriple; rank: number } | undefined;
  for (let qi = 0; qi < qualityTriples.length; qi++) {
    const ev = qualityTriples[qi];
    const keys = uniqueTripleKeys(ev);
    if (keys.length < 3) teamsWithDuplicateFieldedMember++;
    for (const k of keys) qualityFreq.set(k, (qualityFreq.get(k) || 0) + 1);
    const sorted = keys.slice().sort();
    for (let a = 0; a < sorted.length; a++) {
      for (let b = a + 1; b < sorted.length; b++) {
        const pk = `${sorted[a]}||${sorted[b]}`;
        pairMemberCounts.set(pk, (pairMemberCounts.get(pk) || 0) + 1);
      }
    }
    const sk = sorted.join('||');
    const tk = tripleKey(ev);
    const existing = memberSetInfo.get(sk);
    if (!existing) {
      memberSetInfo.set(sk, {
        sorted,
        teams: 1,
        bestScore: ev.score,
        bestRank: qi + 1,
        hasSelected: selectedQualityTripleKeys.has(tk),
        bestEv: ev,
      });
    } else {
      existing.teams++;
      if (selectedQualityTripleKeys.has(tk)) existing.hasSelected = true;
    }
    if (!sameSetSpecimenEv && sk === selectedSetKeyForAudit && tk !== selectedTripleKeyForAudit) {
      sameSetSpecimenEv = { ev, rank: qi + 1 };
    }
  }
  let pairSharedIncidences = 0;
  for (const c of qualityFreq.values()) pairSharedIncidences += choose2(c);
  let pairs3 = 0;
  for (const info of memberSetInfo.values()) {
    if (info.sorted.length === 3) pairs3 += choose2(info.teams);
  }
  let pairPairIncidences = 0;
  for (const c of pairMemberCounts.values()) pairPairIncidences += choose2(c);
  const pairs2 = Math.max(0, pairPairIncidences - 3 * pairs3);
  const pairs1 = Math.max(0, pairSharedIncidences - 2 * pairs2 - 3 * pairs3);
  const totalPairs = choose2(qualityTriples.length);
  const pairs0 = Math.max(0, totalPairs - pairs1 - pairs2 - pairs3);

  const conflictDistribution = new Map<number, number>();
  const conflictsByTeam = selectedQualityEntries.map(() => 0);
  const blockCounts = new Map<string, number>();
  let conflictWithAnySelected = 0;
  let noConflictSelectedByLimit = 0;
  for (const ev of qualityTriples) {
    if (selectedQualityTripleKeys.has(tripleKey(ev))) continue;
    const keys = tripleTypeIds(ev);
    const conflictIdxs: number[] = [];
    const sharedSet = new Set<string>();
    for (let si = 0; si < selectedKeysList.length; si++) {
      const shared = countSharedRecommendationMembers(keys, selectedKeysList[si]);
      if (shared > MAX_SHARED_RECOMMENDATION_MEMBERS) {
        conflictIdxs.push(si);
        for (const k of keys) if (selectedKeysList[si].includes(k)) sharedSet.add(k);
      }
    }
    if (conflictIdxs.length > 0) {
      conflictWithAnySelected++;
      conflictDistribution.set(conflictIdxs.length, (conflictDistribution.get(conflictIdxs.length) || 0) + 1);
      for (const si of conflictIdxs) conflictsByTeam[si]++;
      for (const k of sharedSet) blockCounts.set(k, (blockCounts.get(k) || 0) + 1);
    } else {
      noConflictSelectedByLimit++;
    }
  }

  const selectedMemberFreq = new Map<string, number>();
  for (const keys of selectedKeysList) {
    for (const k of new Set(keys)) selectedMemberFreq.set(k, (selectedMemberFreq.get(k) || 0) + 1);
  }
  const sortedCountEntries = (map: Map<string, number>) =>
    Array.from(map.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const freqList = (map: Map<string, number>, total: number) =>
    sortedCountEntries(map)
      .slice(0, 15)
      .map(([k, teams]) => ({
        member: labelOfKey(k),
        teams,
        pct: total > 0 ? Math.round((teams / total) * 1000) / 10 : 0,
      }));

  let overlapWithTopSelected: {
    team_n: number;
    sharing_0: number;
    sharing_1: number;
    sharing_2: number;
    sharing_3: number;
  } | null = null;
  if (selectedQualityEntries.length > 0) {
    const firstKeys = selectedKeysList[0];
    const firstKey = tripleKey(selectedQualityEntries[0].s.ev);
    const sharing = [0, 0, 0, 0];
    for (const ev of qualityTriples) {
      if (tripleKey(ev) === firstKey) continue;
      const shared = countSharedRecommendationMembers(tripleTypeIds(ev), firstKeys);
      sharing[Math.min(3, shared)]++;
    }
    overlapWithTopSelected = {
      team_n: 1,
      sharing_0: sharing[0],
      sharing_1: sharing[1],
      sharing_2: sharing[2],
      sharing_3: sharing[3],
    };
  }

  const strongestRelaxed = qualityTriples.slice(0, 10).map((ev, i) => {
    const keys = tripleTypeIds(ev);
    return {
      quality_rank: i + 1,
      score: ev.score,
      coverage_pct: ev.coveragePct,
      members: keys.map(labelOfKey),
      already_selected: selectedQualityTripleKeys.has(tripleKey(ev)),
      shared_with_selected: selectedKeysList.map((sk) => countSharedRecommendationMembers(keys, sk)),
    };
  });

  searchDiagnostics.recommendation_audit = {
    quality_passing_teams: qualityTriples.length,
    selected_quality_teams: selectedQualityEntries.length,
    non_selected_quality_teams: qualityTriples.length - selectedQualityEntries.length,
    conflict_with_any_selected: conflictWithAnySelected,
    no_conflict_selected_by_limit: noConflictSelectedByLimit,
    conflict_count_distribution: Array.from(conflictDistribution.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([conflicting_selected_teams, count]) => ({ conflicting_selected_teams, count })),
    conflicts_by_selected_team: selectedQualityEntries.map(({ s }, si) => ({
      team_n: si + 1,
      quality_rank: s.qualityRank as number,
      members: selectedKeysList[si].map(labelOfKey),
      rejected_teams: conflictsByTeam[si],
    })),
    most_common_blocking_members: sortedCountEntries(blockCounts)
      .slice(0, 15)
      .map(([k, rejected_teams]) => ({ member: labelOfKey(k), rejected_teams })),
    member_frequency_quality: freqList(qualityFreq, qualityTriples.length),
    member_frequency_all_evaluated: freqList(evalFreq, evaluatedTotal),
    member_frequency_selected: sortedCountEntries(selectedMemberFreq).map(([k, selected_teams]) => ({
      member: labelOfKey(k),
      selected_teams,
    })),
    distinct_members_quality: qualityFreq.size,
    distinct_member_sets_quality: memberSetInfo.size,
    duplicate_member_sets: qualityTriples.length - memberSetInfo.size,
    teams_with_duplicate_fielded_member: teamsWithDuplicateFieldedMember,
    member_set_distribution: Array.from(memberSetInfo.values())
      .sort((a, b) => b.teams - a.teams || b.bestScore - a.bestScore)
      .slice(0, 15)
      .map((x) => ({
        members: x.sorted.map(labelOfKey),
        teams: x.teams,
        best_score: x.bestScore,
        best_quality_rank: x.bestRank,
        already_selected: x.hasSelected,
      })),
    overlap_with_top_selected: overlapWithTopSelected,
    pairwise_overlap_all_quality: {
      pairs_sharing_0: pairs0,
      pairs_sharing_1: pairs1,
      pairs_sharing_2: pairs2,
      pairs_sharing_3: pairs3,
      total_pairs: totalPairs,
      average_shared_members: totalPairs > 0 ? Math.round((pairSharedIncidences / totalPairs) * 100) / 100 : 0,
    },
    strongest_relaxed: strongestRelaxed,
  };

  let alternativeBuilds: AlternativeBuild[] = [];
  let alternativeAvailableDistinctSets = 0;

  // Read-only detailed matchup and role comparison for distinct member sets and specimen-only variants.
  if (pre && selectedEvForAudit) {
    const selectedSetKey = selectedSetKeyForAudit;
    const uniqueSetBest = Array.from(memberSetInfo.entries())
      .sort((a, b) => a[1].bestRank - b[1].bestRank)
      .map(([setKey, info]) => ({ ev: info.bestEv, bestRank: info.bestRank, setKey }));
    const roleOrder = ['lead', 'safe_swap', 'closer'];
    interface InspectedTripleBase {
      measured: Omit<
        TeamCompositionAuditEntry,
        'kind' | 'quality_rank' | 'new_answers_vs_selected' | 'lost_answers_vs_selected'
      >;
      answerRows: TeamAnswerRow[];
    }
    const inspectedCache = new Map<string, InspectedTripleBase>();

    const inspectTriple = (ev: EvaluatedTeamTriple, kind: TeamCompositionAuditEntry['kind'], qualityRank?: number) => {
      const cacheKey = tripleKey(ev);
      let base = inspectedCache.get(cacheKey);
      if (!base) {
        const indices: [number, number, number] = [ev.i, ev.j, ev.k];
        const triple = indices.map((idx) => pool[idx]);
        const combatants = indices.map((idx) => topCombatants[idx]);
        const ov = scorePrecomputedTriplePvPoke(indices, combatants, pre, cap, cupKey);
        const simCov = scoreTeamBattleCoverage(
          triple.map((x) => ({
            m: x.m,
            targetSid: x.e.sid,
            targetLvl: x.e.target_level,
            movePlan: planByUid.get(x.m.uid),
          })),
          key,
          dex,
          pre.metaPool,
        );
        const roleRes = assignTeamRoles(indices, combatants, pre, simCov.memberMetrics);
        const sortedRoles = roleRes.assignments
          .slice()
          .sort((a, b) => roleOrder.indexOf(a.role) - roleOrder.indexOf(b.role));
        const roleByUid = new Map(roleRes.assignments.map((a) => [a.uid, a]));
        const uniqueWinsByUid = new Map<string, string[]>();
        for (const row of ov.answerRows) {
          const winners = row.members.filter((m) => m.winner === 'member');
          if (winners.length === 1) {
            const uid = winners[0].uid;
            const list = uniqueWinsByUid.get(uid) || [];
            list.push(row.name);
            uniqueWinsByUid.set(uid, list);
          }
        }
        const memberRows = indices.map((idx, pos) => {
          const x = pool[idx];
          const uid = x.m.uid;
          const role = roleByUid.get(uid);
          const metrics = simCov.memberMetrics.get(uid);
          const roleName = role?.role || 'flex';
          return {
            roleRank: roleOrder.indexOf(roleName),
            pos,
            member: {
              name: labelOfKey(memberKeyAt(idx)),
              shadow: x.m.is_shadow,
              role: roleName,
              role_score: role?.score ?? 0,
              role_reason: role?.role_reason || '',
              win_0v0: metrics?.win0 ?? 0,
              win_1v1: metrics?.win1 ?? 0,
              win_switch: metrics?.winSwitch ?? 0,
              unique_wins: uniqueWinsByUid.get(uid) || [],
            },
          };
        });
        memberRows.sort((a, b) => a.roleRank - b.roleRank || a.pos - b.pos);
        base = {
          measured: {
            score: ov.score,
            coverage_pct: ov.coveragePct,
            weighted_matchup_quality_pct: ov.weightedMatchupQualityPct,
            meta_coverage_pct: ov.metaCoveragePct,
            meta_coverage_answered: ov.metaCoverageAnswered,
            meta_coverage_total: ov.metaCoverageTotal,
            meta_coverage_unanswered: ov.metaCoverageUnanswered,
            meta_coverage_by_answers: { ...ov.metaCoverageByAnswerCount },
            bulk_pct: ov.bulkPct,
            safety_score: ov.safetyScore,
            consistency_score: ov.consistencyScore,
            battle_win_0v0: simCov.win0v0,
            battle_win_1v1: simCov.win1v1,
            battle_win_2v2: simCov.win2v2,
            shared_weakness_count: ov.sharedWeaknesses.length,
            shared_weaknesses: ov.sharedWeaknesses.map((sw) => ({ name: sw.name, rank: sw.rank })),
            role_total: ev.roleTotal,
            role_order: sortedRoles.map((a) => a.name),
            members: memberRows.map((row) => row.member),
            matchup_bands: { ...ov.matchupBands },
            answer_counts: { ...ov.answerCounts },
          },
          answerRows: ov.answerRows,
        };
        inspectedCache.set(cacheKey, base);
      }
      const measured = base.measured;
      const entry: TeamCompositionAuditEntry = {
        kind,
        quality_rank: qualityRank,
        score: measured.score,
        coverage_pct: measured.coverage_pct,
        weighted_matchup_quality_pct: measured.weighted_matchup_quality_pct,
        meta_coverage_pct: measured.meta_coverage_pct,
        meta_coverage_answered: measured.meta_coverage_answered,
        meta_coverage_total: measured.meta_coverage_total,
        meta_coverage_unanswered: measured.meta_coverage_unanswered,
        meta_coverage_by_answers: { ...measured.meta_coverage_by_answers },
        bulk_pct: measured.bulk_pct,
        safety_score: measured.safety_score,
        consistency_score: measured.consistency_score,
        battle_win_0v0: measured.battle_win_0v0,
        battle_win_1v1: measured.battle_win_1v1,
        battle_win_2v2: measured.battle_win_2v2,
        shared_weakness_count: measured.shared_weakness_count,
        shared_weaknesses: measured.shared_weaknesses.map((sw) => ({ ...sw })),
        role_total: measured.role_total,
        role_order: measured.role_order.slice(),
        members: measured.members.map((m) => ({ ...m, unique_wins: m.unique_wins.slice() })),
        matchup_bands: { ...measured.matchup_bands },
        answer_counts: { ...measured.answer_counts },
        new_answers_vs_selected: [],
        lost_answers_vs_selected: [],
      };
      return { entry, answerRows: base.answerRows };
    };

    const baseline = inspectTriple(selectedEvForAudit, 'selected', selectedQualityEntries[0].s.qualityRank);
    const baselineAnswers = new Map(baseline.answerRows.map((r) => [r.sid, r.answers]));
    const addComparison = (entry: TeamCompositionAuditEntry, rows: TeamAnswerRow[]) => {
      entry.new_answers_vs_selected = rows
        .filter((r) => r.answers >= 1 && (baselineAnswers.get(r.sid) || 0) === 0)
        .map((r) => ({ name: r.name, rank: r.rank }));
      entry.lost_answers_vs_selected = rows
        .filter((r) => r.answers === 0 && (baselineAnswers.get(r.sid) || 0) >= 1)
        .map((r) => ({ name: r.name, rank: r.rank }));
      return entry;
    };
    const alternatives: TeamCompositionAuditEntry[] = [];
    for (const item of uniqueSetBest) {
      if (item.setKey === selectedSetKey) continue;
      if (alternatives.length >= MAX_ALTERNATIVE_BUILDS) break;
      const inspected = inspectTriple(item.ev, 'different_set', item.bestRank);
      alternatives.push(addComparison(inspected.entry, inspected.answerRows));
    }
    let sameSetSpecimen: TeamCompositionAuditEntry | undefined;
    if (sameSetSpecimenEv) {
      const inspected = inspectTriple(sameSetSpecimenEv.ev, 'same_set_specimen', sameSetSpecimenEv.rank);
      sameSetSpecimen = addComparison(inspected.entry, inspected.answerRows);
    }
    searchDiagnostics.recommendation_audit.composition_comparison = {
      selected: baseline.entry,
      alternatives,
      same_set_specimen_example: sameSetSpecimen,
    };

    // Separate Alternative Builds. This is read-only and does not affect primary selection or ranking.
    interface PrimaryAlternativeInfo {
      n: number;
      rawScore: number;
      shields: [number, number, number];
      keys: string[];
      keySet: Set<string>;
      answerRows: TeamAnswerRow[];
      roleTotal?: number;
      roleEntries: { name: string; role: string; role_score: number }[];
    }
    const primaryInfos: PrimaryAlternativeInfo[] = teams.map((team) => {
      const keys = Array.from(
        new Set(team.members.map((m) => `${m.name}|${m.shadow ? 'shadow' : 'normal'}`)),
      );
      const keySet = new Set(keys);
      const matchesBaseline = selectedSetKeyForAudit === keys.slice().sort().join('||');
      return {
        n: team.n,
        rawScore: team.cohesion?.raw_score ?? team.raw_score ?? team.score,
        shields: [
          team.cohesion?.battle_win_0v0 ?? 0,
          team.cohesion?.battle_win_1v1 ?? 0,
          team.cohesion?.battle_win_2v2 ?? 0,
        ],
        keys,
        keySet,
        answerRows: team.cohesion?.answer_rows || [],
        roleTotal: matchesBaseline ? baseline.entry.role_total : undefined,
        roleEntries: matchesBaseline
          ? baseline.entry.members.map((m) => ({ name: m.name, role: m.role, role_score: m.role_score }))
          : [],
      };
    });
    const primarySetKeys = new Set(primaryInfos.map((p) => p.keys.slice().sort().join('||')));
    interface ConflictingSetCandidate {
      info: MemberSetAuditInfo;
      bestRank: number;
      primary: PrimaryAlternativeInfo;
      sharedKeys: string[];
      changedKeys: string[];
      replacedKeys: string[];
    }
    const conflictingCandidates: ConflictingSetCandidate[] = [];
    for (const [setKey, info] of memberSetInfo) {
      if (info.sorted.length !== 3 || primarySetKeys.has(setKey)) continue;
      let matchedPrimary: PrimaryAlternativeInfo | undefined;
      let sharedKeys: string[] = [];
      for (const primary of primaryInfos) {
        const shared = info.sorted.filter((k) => primary.keySet.has(k));
        if (shared.length > MAX_SHARED_RECOMMENDATION_MEMBERS && shared.length <= 2) {
          matchedPrimary = primary;
          sharedKeys = shared;
          break;
        }
      }
      if (!matchedPrimary) continue;
      const candidateKeySet = new Set(info.sorted);
      conflictingCandidates.push({
        info,
        bestRank: info.bestRank,
        primary: matchedPrimary,
        sharedKeys,
        changedKeys: info.sorted.filter((k) => !matchedPrimary!.keySet.has(k)),
        replacedKeys: matchedPrimary.keys.filter((k) => !candidateKeySet.has(k)),
      });
    }
    conflictingCandidates.sort((a, b) => a.bestRank - b.bestRank);
    alternativeAvailableDistinctSets = conflictingCandidates.length;

    const altDrafts: {
      build: AlternativeBuild;
      closerNote?: { name: string; score: number; primaryName: string; primaryScore: number };
    }[] = [];
    for (const cand of conflictingCandidates.slice(0, MAX_ALTERNATIVE_BUILDS)) {
      const inspected = inspectTriple(cand.info.bestEv, 'different_set', cand.bestRank);
      const entry = inspected.entry;
      const primaryAnswerMap = new Map(cand.primary.answerRows.map((r) => [r.sid, r.answers]));
      const newAnswers = inspected.answerRows
        .filter((r) => r.answers >= 1 && (primaryAnswerMap.get(r.sid) || 0) === 0)
        .map((r) => ({ name: r.name, rank: r.rank }));
      const lostAnswers = inspected.answerRows
        .filter((r) => r.answers === 0 && (primaryAnswerMap.get(r.sid) || 0) >= 1)
        .map((r) => ({ name: r.name, rank: r.rank }));
      const memberLookup = new Map<string, (typeof pool)[number]>();
      for (const idx of [cand.info.bestEv.i, cand.info.bestEv.j, cand.info.bestEv.k]) {
        memberLookup.set(labelOfKey(memberKeyAt(idx)), pool[idx]);
      }
      const members: AlternativeBuildMember[] = entry.members.map((m) => {
        const x = memberLookup.get(m.name);
        return {
          id: x?.m.uid || '',
          name: m.name,
          shadow: m.shadow,
          cp: x?.m.cp ?? 0,
          iv: x ? ivStr(x.m) : '',
          level: x?.e.target_level ?? null,
          role: m.role,
          role_score: m.role_score,
          role_reason: m.role_reason,
          win_0v0: m.win_0v0,
          win_1v1: m.win_1v1,
          win_switch: m.win_switch,
          unique_wins: m.unique_wins.slice(),
          recommended_moveset: x ? planByUid.get(x.m.uid)?.moveset || '' : '',
        };
      });
      const build: AlternativeBuild = {
        n: 0,
        primary_team_n: cand.primary.n,
        quality_rank: cand.bestRank,
        score: entry.score,
        primary_score: cand.primary.rawScore,
        score_difference: Math.round((entry.score - cand.primary.rawScore) * 10) / 10,
        members,
        shared_members: cand.sharedKeys.map(labelOfKey),
        changed_members: cand.changedKeys.map(labelOfKey),
        replaced_members: cand.replacedKeys.map(labelOfKey),
        uncovered_meta_threats: entry.shared_weaknesses.map((sw) => ({ ...sw })),
        new_answers: newAnswers,
        lost_answers: lostAnswers,
        weighted_matchup_quality_pct: entry.weighted_matchup_quality_pct,
        meta_coverage_pct: entry.meta_coverage_pct,
        meta_coverage_answered: entry.meta_coverage_answered,
        meta_coverage_total: entry.meta_coverage_total,
        meta_coverage_unanswered: entry.meta_coverage_unanswered,
        battle_win_0v0: entry.battle_win_0v0,
        battle_win_1v1: entry.battle_win_1v1,
        battle_win_2v2: entry.battle_win_2v2,
        role_total: entry.role_total,
        role_order: entry.role_order.slice(),
        highlights: [],
        shared_weakness_count: entry.shared_weakness_count,
        shared_weaknesses: entry.shared_weaknesses.map((sw) => ({ ...sw })),
        matchup_bands: { ...entry.matchup_bands },
        answer_counts: { ...entry.answer_counts },
      };
      if (newAnswers.length > 0 && lostAnswers.length === 0) {
        build.highlights.push(
          `Covers ${newAnswers.map((x) => x.name).join(', ')} without losing an existing answer`,
        );
      } else if (newAnswers.length > 0) {
        build.highlights.push(`Adds ${newAnswers.map((x) => x.name).join(', ')} answer`);
      }
      if (lostAnswers.length > 0) {
        build.highlights.push(
          `Warning: loses ${lostAnswers.map((x) => x.name).join(', ')} answer${lostAnswers.length === 1 ? '' : 's'}`,
        );
      }
      let closerNote: { name: string; score: number; primaryName: string; primaryScore: number } | undefined;
      const altCloser = members.find((m) => m.role === 'closer');
      const primaryCloser = cand.primary.roleEntries.find((m) => m.role === 'closer');
      if (altCloser && primaryCloser && altCloser.role_score > primaryCloser.role_score) {
        closerNote = {
          name: altCloser.name,
          score: altCloser.role_score,
          primaryName: primaryCloser.name,
          primaryScore: primaryCloser.role_score,
        };
      }
      altDrafts.push({ build, closerNote });
    }

    const coverageTier = (b: AlternativeBuild) =>
      b.lost_answers.length > 0 ? 0 : b.new_answers.length > 0 ? 2 : 1;
    const compareShieldDesc = (a: AlternativeBuild, b: AlternativeBuild) =>
      b.battle_win_2v2 - a.battle_win_2v2 ||
      b.battle_win_1v1 - a.battle_win_1v1 ||
      b.battle_win_0v0 - a.battle_win_0v0;
    altDrafts.sort(
      (a, b) =>
        coverageTier(b.build) - coverageTier(a.build) ||
        b.build.weighted_matchup_quality_pct - a.build.weighted_matchup_quality_pct ||
        compareShieldDesc(a.build, b.build) ||
        b.build.role_total - a.build.role_total ||
        b.build.score - a.build.score ||
        a.build.quality_rank - b.build.quality_rank ||
        a.build.changed_members.join(',').localeCompare(b.build.changed_members.join(',')),
    );
    if (altDrafts.length > 0) {
      altDrafts.forEach((draft, i) => {
        draft.build.n = i + 1;
      });
      const maxWmq = Math.max(...altDrafts.map((d) => d.build.weighted_matchup_quality_pct));
      const bestShield = altDrafts
        .map((d) => d.build)
        .slice()
        .sort((a, b) => compareShieldDesc(a, b))[0];
      const maxRole = Math.max(...altDrafts.map((d) => d.build.role_total));
      const closerDrafts = altDrafts.filter((d) => d.closerNote);
      const maxCloser = closerDrafts.length
        ? Math.max(...closerDrafts.map((d) => d.closerNote!.score))
        : undefined;
      for (const draft of altDrafts) {
        const b = draft.build;
        if (b.weighted_matchup_quality_pct === maxWmq) {
          b.highlights.push(`Highest weighted matchup quality among alternatives (${b.weighted_matchup_quality_pct}%)`);
        }
        if (compareShieldDesc(b, bestShield) === 0) {
          b.highlights.push(
            `Best shield performance among alternatives (${b.battle_win_0v0}/${b.battle_win_1v1}/${b.battle_win_2v2}%)`,
          );
        }
        if (b.role_total === maxRole) {
          b.highlights.push(`Best role fit among alternatives (role total ${b.role_total})`);
        }
        if (draft.closerNote && draft.closerNote.score === maxCloser) {
          b.highlights.push(
            `Stronger closer than primary (${draft.closerNote.name} ${draft.closerNote.score} vs ${draft.closerNote.primaryName} ${draft.closerNote.primaryScore})`,
          );
        }
      }
      alternativeBuilds = altDrafts.map((d) => d.build);
    }
  }

  searchDiagnostics.alternative_builds_available_distinct_sets = alternativeAvailableDistinctSets;
  searchDiagnostics.alternative_builds_displayed = alternativeBuilds.length;
  searchDiagnostics.alternative_builds_limit = MAX_ALTERNATIVE_BUILDS;
  funnel.push({
    stage: 'alternative_builds_available_distinct_sets',
    count: alternativeAvailableDistinctSets,
    note: 'read-only conflicting quality-passing fielded sets after deduplication; not primary recommendations',
  });
  funnel.push({
    stage: 'alternative_builds_displayed',
    count: alternativeBuilds.length,
    note: `separate from ${teams.length} primary recommendation${teams.length === 1 ? '' : 's'}; cap ${MAX_ALTERNATIVE_BUILDS}`,
  });
  displayParts.push(
    `Alternative builds are separate from primary recommendations: ${alternativeBuilds.length} shown from ${alternativeAvailableDistinctSets} conflicting distinct fielded set${alternativeAvailableDistinctSets === 1 ? '' : 's'}; they do not affect primary selection or ranking.`,
  );
  searchDiagnostics.display_note = displayParts.join(' ');

  return {
    league: leagueLabel,
    cap,
    teams,
    alternative_builds: alternativeBuilds,
    threats: (dex.threats.get(key) || []).slice(0, 20).map(([sid, rank]) => ({
      species: spName(dex, sid, sid),
      rank,
    })),
    threat_source: dex.matchupSource.get(key) || 'rankings',
    threat_note: '',
    meta_weight_source: pre?.metaWeightSource || dex.getThreatWeights(key).source,
    meta_weight_note: pre?.metaWeightNote || dex.getThreatWeights(key).note,
    meta_weight_actual_usage: pre?.metaWeightActualUsage ?? dex.getThreatWeights(key).actualUsage,
    meta_pool_size: pre?.metaPool.length ?? 0,
    recommendation_notes: recommendationNotes,
    candidate_diagnostics: candidateDiagnostics,
    search_diagnostics: searchDiagnostics,
  };
}

export function buildPvpTeams(
  mons: MonModel[],
  dex: Dex,
  cfg: PogoConfig,
  caps: number[],
  ledger?: Ledger,
): LeagueTeamsBlock[] {
  return caps.map((cap) => buildTeamsForKey(mons, dex, cfg, cap, LEAGUE_NAMES[cap] || `${cap}`, cap, false, ledger));
}

export function buildCupTeams(
  mons: MonModel[],
  dex: Dex,
  cfg: PogoConfig,
  cups: Record<string, CupDef>,
  ledger?: Ledger,
): Record<string, LeagueTeamsBlock> {
  const out: Record<string, LeagueTeamsBlock> = {};
  for (const [cupName, spec] of Object.entries(cups)) {
    out[cupName] = buildTeamsForKey(mons, dex, cfg, cupName, spec.title || cupName, spec.cap, true, ledger);
  }
  return out;
}

interface MegaTeamCandidate {
  mon: MonModel;
  megaSid: string;
  name: string;
  cp: number;
  iv: string;
  dps: number;
  active: boolean;
  from: string;
  /** True ONLY when this exact specimen has Mega Evolved into this exact form. */
  unlocked: boolean;
  status: MegaStatus;
  /** May occupy an actual Mega slot (unlocked, kept, not Shadow). */
  slotEligible: boolean;
  evidence: string;
}

function findMegaCandidatesForType(
  mons: MonModel[],
  dex: Dex,
  atype: string,
  opts: { minIvPct?: number; minAtkIv?: number } = {},
): MegaTeamCandidate[] {
  const cands: MegaTeamCandidate[] = [];
  for (const m of mons) {
    if (isOutOfPlay(m) || m.is_shadow || !m.species) continue;
    const sidPool = Array.from(
      new Set(
        [m.mega_sid, ...dex.familyMegaInfo(m.species.speciesId)].filter(
          (x): x is string => Boolean(x),
        ),
      ),
    );
    for (const megaSid of sidPool) {
      // A form the game data does not list does not exist, so it can never be a candidate.
      if (!dex.megaSpecies.has(megaSid)) continue;
      const boosts = dex.megaBoostTypes(megaSid);
      if (!boosts.includes(atype)) continue;
      const dps = estimatedMegaDps(m, dex, atype, megaSid) ?? 0;
      if (dps <= 0) continue;
      const assessment = assessMegaForm(m, megaSid, dex, opts);
      cands.push({
        mon: m,
        megaSid,
        name: spName(dex, megaSid),
        cp: m.cp,
        iv: ivStr(m),
        dps,
        active: m.is_currently_mega,
        from: cleanSpeciesName(m.species.speciesName),
        unlocked: assessment.status === 'UNLOCKED' || assessment.status === 'ACTIVE',
        status: assessment.status,
        slotEligible: assessment.slotEligible,
        evidence: assessment.evidence,
      });
    }
  }
  cands.sort(compareMegaCandidates);
  return cands;
}

function compareMegaCandidates(a: MegaTeamCandidate, b: MegaTeamCandidate): number {
  const aUn = a.unlocked ? 1 : 0;
  const bUn = b.unlocked ? 1 : 0;
  // Among Pokémon that are not unlocked yet, the one closest to being a Mega comes first.
  if (!aUn && !bUn && MEGA_INVEST_ORDER[a.status] !== MEGA_INVEST_ORDER[b.status]) {
    return MEGA_INVEST_ORDER[a.status] - MEGA_INVEST_ORDER[b.status];
  }
  const aReady = a.mon.level >= 25 ? 1 : 0;
  const bReady = b.mon.level >= 25 ? 1 : 0;
  return (
    bUn - aUn ||
    b.mon.mega_level - a.mon.mega_level ||
    b.dps * (1 + bReady * 0.04) - a.dps * (1 + aReady * 0.04) ||
    b.mon.iv_pct - a.mon.iv_pct
  );
}

function findMegaCandidateForType(mons: MonModel[], dex: Dex, atype: string): MegaTeamCandidate | null {
  return findMegaCandidatesForType(mons, dex, atype)[0] ?? null;
}

/**
 * Choose the Mega for each raid type.
 *
 *  - ONLY a Pokémon that has really Mega Evolved into that exact form, that you are keeping, may occupy a Mega slot.
 *    A candidate that still needs evolving or its first Mega Evolution never takes a slot (see `pickMegaInvestments`).
 *  - With `requireReady` (View A / View C base), the Mega must also be READY now: current moves usable at the current
 *    level (assessRaidMon status 'ready'). A Mega that needs a TM, is blocked or needs a power-up never takes a slot;
 *    it is listed as a suggestion instead. View B (theoretical L40) calls this without `requireReady`.
 *  - Each type gets at most one Mega and each Pokémon serves at most one type.
 *  - The best OVERALL combination is found with an optimal assignment, not a greedy "best option first" pass.
 *    Greedy could give a Pokémon to the type where it looked best on its own and leave another type empty, even when a
 *    different split filled both.
 */
function assignMegaSlots(
  mons: MonModel[],
  dex: Dex,
  types: string[],
  takenUids: ReadonlySet<string> = new Set(),
  cfg?: PogoConfig,
  opts: { requireReady?: boolean } = {},
): Map<string, MegaTeamCandidate> {
  const tmBag = tmBagFrom(null);
  const gate = { minIvPct: cfg?.mega?.min_iv_pct, minAtkIv: cfg?.mega?.min_atk_iv };

  // One entry per (type, Pokémon): the best form of that Pokémon for that type.
  interface Edge { cand: MegaTeamCandidate; weight: number }
  const monIndex = new Map<string, number>();
  const monsList: string[] = [];
  const edges: (Edge | null)[][] = [];
  for (const atype of types) {
    const list = findMegaCandidatesForType(mons, dex, atype, gate).filter((c) => {
      if (!c.slotEligible || takenUids.has(c.mon.uid)) return false;
      if (!opts.requireReady) return true;
      // View A strict: the Mega itself must be ready right now with current moves at current level.
      const megaSp = dex.byId.get(c.megaSid) || c.mon.species;
      if (!megaSp || !cfg) return false;
      const a = assessRaidMon({ mon: c.mon, species: megaSp, dex, cfg, teamType: atype, tmBag, isMega: true });
      return Boolean(a && a.status === 'ready');
    });
    const best = Math.max(...list.map((c) => c.dps), 1e-9);
    const row = new Map<string, Edge>();
    for (const cand of list) {
      const megaSp = dex.byId.get(cand.megaSid) || cand.mon.species;
      let ready = 0;
      if (megaSp && cfg) {
        const a = assessRaidMon({ mon: cand.mon, species: megaSp, dex, cfg, teamType: atype, tmBag, isMega: true });
        if (a && a.status === 'ready') ready = 1;
      }
      const primary = megaSp && (megaSp.types || [])[0]?.toLowerCase() === atype ? 1 : 0;
      // Value of using this Pokémon here: relative strength first, then "already ready", then small tie-breakers.
      const weight =
        100 * (cand.dps / best) + 20 * ready + 5 * primary + 3 * Math.min(3, cand.mon.mega_level) + cand.mon.iv_pct / 100;
      const prev = row.get(cand.mon.uid);
      if (!prev || weight > prev.weight) row.set(cand.mon.uid, { cand, weight });
      if (!monIndex.has(cand.mon.uid)) {
        monIndex.set(cand.mon.uid, monsList.length);
        monsList.push(cand.mon.uid);
      }
    }
    edges.push(types.indexOf(atype) >= 0 ? Array.from(row.values()) : []);
  }

  const matrix: number[][] = types.map(() => new Array(monsList.length).fill(0));
  const lookup: (Edge | undefined)[][] = types.map(() => new Array(monsList.length).fill(undefined));
  edges.forEach((row, ti) => {
    for (const e of row) {
      const mi = monIndex.get(e!.cand.mon.uid)!;
      matrix[ti][mi] = e!.weight;
      lookup[ti][mi] = e!;
    }
  });

  const picked = maxWeightAssignment(matrix);
  const byType = new Map<string, MegaTeamCandidate>();
  picked.forEach((mi, ti) => {
    if (mi >= 0 && lookup[ti][mi]) byType.set(types[ti], lookup[ti][mi]!.cand);
  });
  return byType;
}

/** Plain-language list of what a Mega candidate still needs. Mega Energy is never in the export, so it is always UNKNOWN. */
function megaNeedsFor(c: MegaTeamCandidate, dex: Dex): string[] {
  switch (c.status) {
    case 'NEEDS_EVOLVE':
      return [`Evolve into ${spName(dex, megaBaseSid(c.megaSid))}`, 'First Mega Evolution'];
    case 'NEEDS_FIRST_MEGA':
      return ['First Mega Evolution'];
    case 'FORM_UNCONFIRMED':
      return ['Open it in-game to confirm which Mega form it has unlocked'];
    case 'BASE_OWNED':
      return ['A better specimen (the one you own has low IVs)'];
    default:
      return [];
  }
}

/**
 * For each type WITHOUT an unlocked Mega: the best Pokémon you own that could become one, and exactly what is missing.
 * These are investment suggestions only. They never fill a Mega slot and never count as Mega coverage.
 */
function pickMegaInvestments(
  mons: MonModel[],
  dex: Dex,
  types: string[],
  filled: ReadonlyMap<string, MegaTeamCandidate>,
  takenUids: ReadonlySet<string>,
  cfg?: PogoConfig,
): Map<string, MegaTeamCandidate> {
  const gate = { minIvPct: cfg?.mega?.min_iv_pct, minAtkIv: cfg?.mega?.min_atk_iv };
  const usedUids = new Set<string>(Array.from(filled.values()).map((c) => c.mon.uid));
  const out = new Map<string, MegaTeamCandidate>();
  for (const atype of types) {
    if (filled.has(atype)) continue;
    const list = findMegaCandidatesForType(mons, dex, atype, gate).filter(
      (c) =>
        !c.slotEligible &&
        !takenUids.has(c.mon.uid) &&
        !usedUids.has(c.mon.uid) &&
        !c.mon.is_shadow &&
        // a Pokémon marked TRANSFER / TRADE / REVIEW is not something to invest in
        !isDisposedVerdict(c.mon.verdict) &&
        c.status !== 'NO_SPECIMEN',
    );
    if (list.length > 0) out.set(atype, list[0]);
  }
  return out;
}

export function findMegaForType(mons: MonModel[], dex: Dex, atype: string): RaidTeamTypeBlock['mega'] {
  const top = findMegaCandidateForType(mons, dex, atype);
  if (!top) return null;
  return {
    id: top.mon.uid,
    name: top.name,
    cp: top.cp,
    iv: top.iv,
    dps: Math.round(top.dps * 100) / 100,
    active: top.active,
    from: top.from,
  };
}

function raidSlotOrderScore(m: MonModel, dps: number, targetSid: string | null): number {
  const isEvolved = Boolean(m.species && (!targetSid || targetSid === m.species.speciesId));
  const evoFactor = isEvolved ? 1.08 : 1.0;
  // Heavy penalty below L20 so underleveled glass (e.g. L2 Galarian Articuno) cannot outrank real attackers.
  const lvFactor =
    m.level >= 35 ? 1.08 : m.level >= 25 ? 1.04 : m.level >= 20 ? 1.0 : m.level >= 15 ? 0.55 : 0.25;
  return dps * evoFactor * lvFactor;
}

export function buildRaidTeams(
  mons: MonModel[],
  dex: Dex,
  cfg: PogoConfig,
  bag?: BagResources | null,
  takenUids: ReadonlySet<string> = new Set(),
  ledger?: Ledger,
): RaidTeamTypeBlock[] {
  const teamSize = Number(cfg.raid.keep_per_type ?? 6);
  const backupSize = Number(cfg.raid.reserve_keep ?? 2);
  const tmBag = tmBagFrom(bag);
  // Spares / TM backfill must still be a real attacker: at least this % of the best of the type.
  const spareFloor = Number(cfg.raid.spare_min_pct ?? 65);
  // How deep into the species ranking of a type an owned Pokémon is still considered.
  const speciesRankCap = Math.max(30, Number(cfg.raid.top_n_species ?? 20));
  const teamMinLevel = Number(cfg.raid.team_min_level ?? cfg.raid.min_level ?? 20);
  const maxSameSpecies = Math.max(1, Number(cfg.raid.max_same_species_per_type ?? 6));
  const speciesKey = (sid: string) =>
    sid.replace(/_shadow$|_purified$/i, '').replace(/_mega(_[xy])?$|_primal$/i, '');

  // One team per Mega Pokémon (see assignMegaSlots), decided once for all types.
  // View A/C base: only a READY Mega (current moves, current level) may occupy the Mega slot.
  const megaByType = assignMegaSlots(mons, dex, RAID_USEFUL_TYPES, takenUids, cfg, { requireReady: true });
  // View B (theoretical L40) still allows every unlocked Mega, ready or not.
  const megaAllByType = assignMegaSlots(mons, dex, RAID_USEFUL_TYPES, takenUids, cfg);
  const allMegaUids = new Set(
    [...Array.from(megaByType.values()), ...Array.from(megaAllByType.values())].map((c) => c.mon.uid),
  );
  // Unlocked Megas that are NOT ready now (needs TM / blocked / needs power-up): suggestions, never a View A slot.
  // They can enter View C only when an affordable fix (TM / power-up from the bag) makes them READY.
  const unreadyMegaByType = new Map<string, MegaTeamCandidate>();
  {
    const megaGate = { minIvPct: cfg.mega?.min_iv_pct, minAtkIv: cfg.mega?.min_atk_iv };
    const usedReadyUids = new Set(Array.from(megaByType.values()).map((c) => c.mon.uid));
    for (const atype of RAID_USEFUL_TYPES) {
      if (megaByType.has(atype)) continue;
      const withAssess = findMegaCandidatesForType(mons, dex, atype, megaGate)
        .filter((c) => c.slotEligible && !takenUids.has(c.mon.uid) && !usedReadyUids.has(c.mon.uid))
        .map((c) => {
          const megaSp = dex.byId.get(c.megaSid) || c.mon.species;
          const a = megaSp
            ? assessRaidMon({ mon: c.mon, species: megaSp, dex, cfg, teamType: atype, tmBag, isMega: true })
            : null;
          return { c, status: a?.status ?? 'blocked' };
        })
        .filter((x) => x.status !== 'ready');
      if (withAssess.length === 0) continue;
      const order = (s: string) => (s === 'needs_tm' ? 0 : s === 'needs_powerup' ? 1 : 2);
      withAssess.sort(
        (x, y) =>
          order(x.status) - order(y.status) ||
          y.c.mon.mega_level - x.c.mon.mega_level ||
          y.c.dps - x.c.dps ||
          y.c.mon.iv_pct - x.c.mon.iv_pct,
      );
      unreadyMegaByType.set(atype, withAssess[0].c);
    }
  }
  // Types with no unlocked Mega: the closest candidate and what it still needs (investment only, never a slot).
  const megaInvestByType = pickMegaInvestments(mons, dex, RAID_USEFUL_TYPES, megaByType, takenUids, cfg);
  // A type with an unlocked-but-unready Mega is not "no unlocked Mega": that Mega is listed as a suggestion instead.
  for (const atype of unreadyMegaByType.keys()) megaInvestByType.delete(atype);
  // A Pokémon that holds a Max Battle slot may also compete for a raid team, but ONLY when its current Fast Attack
  // matches that raid team's type. Off-type Max holders stay Max-only.
  const maxHolderUids = new Set(
    mons.filter((m) => m.max_type && !m.max_reject && canJoinMaxBattle(m)).map((m) => m.uid),
  );

  // ======================================================================
  // PASS 1 - for every type: its Mega, and every Pokémon that could attack for it (with the moves it knows now, or after a TM).
  // ======================================================================
  interface AttackerCand {
    mon: MonModel;
    sid: string;
    a: RaidAssessment;
    score: number;
    /** Secondary ordering when scores are equal: prefers evolved / higher-level specimens. */
    tie: number;
    /** Where `score` comes from: Pokébattler points or the internal formula. Never mixed inside one type. */
    source: 'pokebattler' | 'internal';
    pct: number;
    /** Score at the power-up target level, for the separate after-power-up tier. */
    powerUpScore: number;
    /** Score usable RIGHT NOW with current moves at current level (strict View A). */
    viewAScore: number;
    /** View A percentage of the type reference. */
    pctA: number;
    /** Assessment of this Pokémon as its OWN current species (no evolution), for View B and View C weak fill. */
    selfA: RaidAssessment | null;
    primary: boolean;
    speciesPbPoints: number;
  }
  interface TypeCtx {
    atype: string;
    megaCand: MegaTeamCandidate | null;
    ref: number;
    cands: AttackerCand[];
  }

  // Each type is scored from ITS OWN source: Pokébattler points only for types that really have Pokébattler data,
  // the internal formula for the rest. The two are never mixed inside one type.
  const typeUsesPb = (t: string) => dex.raidTypeSource.get(t) === 'pokebattler';

  const ctxs: TypeCtx[] = RAID_USEFUL_TYPES.map((atype) => {
    const megaCand = megaByType.get(atype) ?? null;
    // Reference = top ranking score (Pokébattler points when live, else formula refDps).
    const usePb = typeUsesPb(atype);
    const ref = usePb
      ? topRankingScore(dex.raidRankings, atype) || 1
      : refDps(dex, dex.raidRankings, atype, true) || 1;
    const cands: AttackerCand[] = [];
    for (const m of mons) {
      // A Mega Pokémon belongs to exactly one team, so it is never also a regular attacker on another team.
      if (isOutOfPlay(m) || allMegaUids.has(m.uid) || !m.species) continue;
      const isDualMax = maxHolderUids.has(m.uid);
      if (isDualMax && currentFastType(dex, m) !== atype) continue;
      let best: AttackerCand | null = null;
      let selfA: RaidAssessment | null = null;
      for (const d of dex.descendants(m.species.speciesId)) {
        const hit = dex.raidPos.get(atype)?.get(d);
        if (!hit || hit[0] > speciesRankCap) continue;
        const sp = dex.byId.get(d);
        if (!sp) continue;
        const a = assessRaidMon({ mon: m, species: sp, dex, cfg, teamType: atype, tmBag, dualRoleMax: isDualMax });
        if (!a || a.dps <= 0) continue;
        if (d === m.species.speciesId) selfA = a;

        // Real moveset DPS scaling: ratio of assessed moveset DPS to species' best attainable moveset DPS
        // at the SAME level (current level for ready/moveset candidates).
        const sameLevelDps = a.status === 'needs_powerup' ? a.dpsNow : a.dps;
        const movesetRatio =
          a.pbMovesetDps > 0 ? Math.max(0.05, Math.min(1.05, sameLevelDps / a.pbMovesetDps)) : 1.0;
        const powerUpTargetLevel = Math.max(
          m.level,
          Number(cfg.raid?.power_level ?? 40),
          Number(cfg.coverage?.build_target_level ?? 0),
        );

        let score: number;
        let powerUpScore: number;
        if (usePb) {
          // Pokébattler points for this species, scaled by real CPM, real ATK IV, and real moveset DPS ratio.
          score = specimenPbScore(hit[1], m.level, m.a, sp.baseStats.atk, movesetRatio);
          powerUpScore = specimenPbScore(hit[1], powerUpTargetLevel, m.a, sp.baseStats.atk, movesetRatio);
        } else {
          // Internal formula: rank by the real DPS of the moves it has (or would have), exactly as displayed.
          score = a.dps;
          powerUpScore = a.dpsTarget;
        }

        const viewAScore = usePb ? score : a.status === 'needs_powerup' ? a.dpsNow : a.dps;
        const cand: AttackerCand = {
          mon: m,
          sid: d,
          a,
          score,
          powerUpScore,
          viewAScore,
          pctA: (100 * viewAScore) / (ref || 1),
          selfA: null,
          tie: raidSlotOrderScore(m, a.dps, d),
          source: usePb ? 'pokebattler' : 'internal',
          pct: (100 * score) / (ref || 1),
          primary: m.raid_type === atype,
          speciesPbPoints: usePb ? hit[1] : 0,
        };
        if (
          !best ||
          RAID_STATUS_ORDER[a.status] < RAID_STATUS_ORDER[best.a.status] ||
          (a.status === best.a.status && (cand.score > best.score || (cand.score === best.score && cand.tie > best.tie)))
        ) {
          best = cand;
        }
      }
      if (best) {
        if (!selfA && m.species) {
          selfA = assessRaidMon({ mon: m, species: m.species, dex, cfg, teamType: atype, tmBag, dualRoleMax: isDualMax });
        }
        best.selfA = selfA;
        cands.push(best);
      }
    }
    return { atype, megaCand, ref, cands };
  });

  // ======================================================================
  // PASS 2 - give every Pokémon exactly ONE team. Nobody is a team spot, a reserve spot or a build spot on two types.
  // ======================================================================
  const slotCap = (c: TypeCtx) => teamSize + backupSize - (c.megaCand ? 1 : 0);
  const teamCapNoMega = (c: TypeCtx) => teamSize - (c.megaCand ? 1 : 0);
  const taken = new Set<string>(allMegaUids);
  const readyBy = new Map<string, AttackerCand[]>(ctxs.map((c) => [c.atype, []]));
  const buildBy = new Map<string, AttackerCand[]>(ctxs.map((c) => [c.atype, []]));
  const ctxOf = new Map(ctxs.map((c) => [c.atype, c]));
  const filled = (atype: string) => readyBy.get(atype)!.length + buildBy.get(atype)!.length;
  // Per-type species counts for diversity (max_same_species_per_type).
  const speciesCount = new Map<string, Map<string, number>>();
  for (const t of RAID_USEFUL_TYPES) speciesCount.set(t, new Map());
  const countSpecies = (atype: string, sid: string) => speciesCount.get(atype)!.get(speciesKey(sid)) || 0;
  const bumpSpecies = (atype: string, sid: string) => {
    const k = speciesKey(sid);
    const m = speciesCount.get(atype)!;
    m.set(k, (m.get(k) || 0) + 1);
  };
  // Strongest (relative to the best of its type) first, so a Pokémon goes where it is closest to the best attacker there.
  const byRelative = (x: { c: AttackerCand }, y: { c: AttackerCand }) =>
    y.c.pct - x.c.pct || y.c.a.dps - x.c.a.dps || Number(y.c.primary) - Number(x.c.primary) || y.c.mon.iv_pct - x.c.mon.iv_pct;

  // 2a - Pokémon that can attack RIGHT NOW with the moves they know.
  // Hard level floor: below team_min_level cannot take a team/reserve slot (fixes L2 Galarian Articuno).
  // Species cap: at most max_same_species_per_type copies of the same species per type team.
  // STRICT View A: current level and current moves only. needs_powerup means the moves ARE usable now, so it
  // belongs here at its current level. needs_tm / evolution / blocked candidates are excluded from slots.
  const readyPairs: { atype: string; c: AttackerCand }[] = [];
  for (const ctx of ctxs) {
    for (const c of ctx.cands) {
      if (c.a.status === 'ready' || c.a.status === 'needs_powerup') readyPairs.push({ atype: ctx.atype, c });
    }
  }
  // Types still under 6: scan the rest of the box for current-level, current-moves attackers that the ranking cap missed.
  for (const ctx of ctxs) {
    const cap = teamCapNoMega(ctx);
    const have = readyPairs.filter((p) => p.atype === ctx.atype && p.c.mon.level >= teamMinLevel).length;
    if (have >= cap) continue;
    const seen = new Set(readyPairs.filter((p) => p.atype === ctx.atype).map((p) => p.c.mon.uid));
    for (const m of mons) {
      if (isOutOfPlay(m) || allMegaUids.has(m.uid) || !m.species || seen.has(m.uid)) continue;
      if (m.level < teamMinLevel) continue;
      const isDualMax = maxHolderUids.has(m.uid);
      if (isDualMax && currentFastType(dex, m) !== ctx.atype) continue;
      const a = assessRaidMon({
        mon: m,
        species: m.species,
        dex,
        cfg,
        teamType: ctx.atype,
        tmBag,
        dualRoleMax: isDualMax,
      });
      if (!a || (a.status !== 'ready' && a.status !== 'needs_powerup') || a.evolveFirst) continue;
      const viewAScore = a.dpsNow;
      const candA: AttackerCand = {
        mon: m,
        sid: m.species.speciesId,
        a,
        score: viewAScore,
        powerUpScore: a.dpsTarget,
        viewAScore,
        pctA: (100 * viewAScore) / (ctx.ref || 1),
        selfA: a,
        tie: viewAScore,
        source: typeUsesPb(ctx.atype) ? 'pokebattler' : 'internal',
        pct: (100 * viewAScore) / (ctx.ref || 1),
        primary: m.raid_type === ctx.atype,
        speciesPbPoints: 0,
      };
      readyPairs.push({ atype: ctx.atype, c: candA });
      seen.add(m.uid);
    }
  }
  const byRelativeA = (x: { c: AttackerCand }, y: { c: AttackerCand }) =>
    y.c.pctA - x.c.pctA || y.c.a.dpsNow - x.c.a.dpsNow || Number(y.c.primary) - Number(x.c.primary) || y.c.mon.iv_pct - x.c.mon.iv_pct;
  readyPairs.sort(byRelativeA);
  for (const { atype, c } of readyPairs) {
    const ctx = ctxOf.get(atype)!;
    if (taken.has(c.mon.uid) || filled(atype) >= slotCap(ctx)) continue;
    if (c.mon.level < teamMinLevel) continue;
    if (countSpecies(atype, c.sid) >= maxSameSpecies) continue;
    // Reserve spots must clear the DPS floor so a weak off-meta Pokémon can't squat one.
    if (filled(atype) >= teamCapNoMega(ctx) && c.pctA < spareFloor) continue;
    taken.add(c.mon.uid);
    readyBy.get(atype)!.push(c);
    bumpSpecies(atype, c.sid);
  }

  // 2b removed: Pokémon that need a TM are NEVER placed in View A slots. They are listed as separate suggestions.
  const isDualMaxFix = (atype: string, c: AttackerCand) =>
    c.a.status === 'needs_tm' && maxHolderUids.has(c.mon.uid) && currentFastType(dex, c.mon) === atype;

  // Order inside each team: View A by current-level DPS. Build spots stay empty (kept for compatibility).
  const byCombat = (x: AttackerCand, y: AttackerCand) =>
    y.score - x.score || y.tie - x.tie || y.a.dps - x.a.dps || y.mon.iv_pct - x.mon.iv_pct;
  const byCombatA = (x: AttackerCand, y: AttackerCand) =>
    y.a.dpsNow - x.a.dpsNow || y.viewAScore - x.viewAScore || y.mon.iv_pct - x.mon.iv_pct;
  for (const ctx of ctxs) {
    readyBy.get(ctx.atype)!.sort(byCombatA);
    buildBy.get(ctx.atype)!.sort(byCombat);
  }

  // ======================================================================
  // PASS 3 - "Could improve a team with a TM": ONLY Pokémon that are on no team, and whose DPS after the TM would beat the
  // weakest team spot of that type. Each such Pokémon is listed under ONE type (where it would be strongest).
  // ======================================================================
  const teamFloorScore = new Map<string, number>();
  const teamUnderfilled = new Map<string, boolean>();
  for (const ctx of ctxs) {
    const placed = [...readyBy.get(ctx.atype)!, ...buildBy.get(ctx.atype)!];
    const teamSpots = placed.slice(0, teamCapNoMega(ctx));
    const under = teamSpots.length < teamCapNoMega(ctx);
    teamUnderfilled.set(ctx.atype, under);
    // Open team spot = anything worth fixing can improve it (compare combat score, not formula-only dps)
    teamFloorScore.set(
      ctx.atype,
      under ? 0 : Math.min(...teamSpots.map((c) => (c.a.status === 'needs_powerup' ? c.viewAScore : c.score))),
    );
  }
  const fixPairs: { atype: string; c: AttackerCand }[] = [];
  for (const ctx of ctxs) {
    for (const c of ctx.cands) {
      if (taken.has(c.mon.uid) || c.a.status === 'ready' || c.a.status === 'needs_powerup') continue;
      if (c.pct < spareFloor && !teamUnderfilled.get(ctx.atype) && !isDualMaxFix(ctx.atype, c)) continue;
      if (c.score <= (teamFloorScore.get(ctx.atype) ?? 0)) continue; // would not improve this team
      fixPairs.push({ atype: ctx.atype, c });
    }
  }
  fixPairs.sort(byRelative);
  const fixBy = new Map<string, AttackerCand[]>(ctxs.map((c) => [c.atype, []]));
  const fixTaken = new Set<string>();
  for (const { atype, c } of fixPairs) {
    if (fixTaken.has(c.mon.uid)) continue;
    fixTaken.add(c.mon.uid);
    fixBy.get(atype)!.push(c);
  }

  // ======================================================================
  // PASS 4 (View B) - Resource-limited "After Investment" simulation using allocateQueue
  // ======================================================================
  const effectiveLedger: Ledger | null =
    ledger ??
    (bag
      ? {
          stardust: { state: 'known', value: bag.stardust, basis: 'listed' },
          rare_candy: { state: 'known', value: bag.rare_candy, basis: 'listed' },
          rare_candy_xl: { state: 'known', value: bag.rare_candy_xl, basis: 'listed' },
          fast_tm: { state: 'known', value: bag.fast_tms, basis: 'listed' },
          charged_tm: { state: 'known', value: bag.charged_tms, basis: 'listed' },
          elite_fast_tm: { state: 'known', value: bag.elite_fast_tms, basis: 'listed' },
          elite_charged_tm: { state: 'known', value: bag.elite_charged_tms, basis: 'listed' },
          max_particles: { state: 'known', value: bag.mp, basis: 'listed' },
          species_candy: { state: 'unknown', reason: 'not in PGSStats export.' },
          species_xl_candy: { state: 'unknown', reason: 'not in PGSStats export.' },
          mega_energy: { state: 'unknown', reason: 'not in export' },
          items: {},
        }
      : null);

  interface ViewBProposal {
    id: string;
    atype: string;
    isMega?: boolean;
    megaCand?: MegaTeamCandidate;
    cand?: AttackerCand;
    upgradedDps: number;
    upgradedScore: number;
    upgradedLevel: number;
    appliedSteps: string[];
    cost: CostBundle;
    familyKeys: string[];
    valuePerCost: number;
  }

  const proposalsByUid = new Map<string, ViewBProposal>();
  const pveTargetLv = Math.max(teamMinLevel, Number(cfg.raid?.power_level ?? 30));

  for (const ctx of ctxs) {
    const floorScore = teamFloorScore.get(ctx.atype) ?? 0;
    const usePb = typeUsesPb(ctx.atype);
    const inv = !ctx.megaCand ? megaInvestByType.get(ctx.atype) : undefined;
    if (inv) {
      const m = inv.mon;
      const targetLv = Math.max(m.level, teamMinLevel);
      const evoSid = inv.status === 'NEEDS_EVOLVE' ? megaBaseSid(inv.megaSid) : null;
      const rowCost = buildRowCosts(
        { ...m, evolve_to_sid: evoSid, power_up_to: targetLv > m.level ? targetLv : null },
        dex.byId,
      );
      const cost: CostBundle = {
        ...emptyCost(),
        stardust: rowCost.dust,
        species_candy: rowCost.candy,
        species_xl_candy: rowCost.xl,
        mega_energy: inv.status === 'NEEDS_EVOLVE' || inv.status === 'NEEDS_FIRST_MEGA' ? 200 : null,
      };
      const steps: string[] = [];
      if (evoSid) steps.push(`Evolve → ${spName(dex, evoSid)}`);
      steps.push(`First Mega Evolution → ${inv.name}`);
      if (targetLv > m.level + 0.1) steps.push(`Power up → L${targetLv}`);
      const gain = inv.dps;
      const vpc = gain / scarcityWeightedCost(cost, effectiveLedger ?? undefined);
      const prev = proposalsByUid.get(m.uid);
      if (!prev || vpc > prev.valuePerCost) {
        proposalsByUid.set(m.uid, {
          id: m.uid,
          atype: ctx.atype,
          isMega: true,
          megaCand: inv,
          upgradedDps: inv.dps,
          upgradedScore: inv.dps,
          upgradedLevel: targetLv,
          appliedSteps: steps,
          cost,
          familyKeys: familyKeysFor(m, dex),
          valuePerCost: vpc,
        });
      }
    }

    // Unlocked but unready Mega: a View C candidate only if its affordable TM / power-up fixes are READY.
    const unreadyMega = !ctx.megaCand ? unreadyMegaByType.get(ctx.atype) : undefined;
    if (unreadyMega) {
      const m = unreadyMega.mon;
      const megaSp = dex.byId.get(unreadyMega.megaSid) || m.species;
      const a = megaSp
        ? assessRaidMon({ mon: m, species: megaSp, dex, cfg, teamType: ctx.atype, tmBag, isMega: true })
        : null;
      if (a && a.status !== 'ready') {
        const needsPowerUp = a.status === 'needs_powerup';
        const targetLv = needsPowerUp ? Math.max(m.level, a.powerUpTargetLevel || pveTargetLv) : m.level;
        const rowCost = buildRowCosts(
          { ...m, evolve_to_sid: null, power_up_to: targetLv > m.level ? targetLv : null },
          dex.byId,
        );
        const cost: CostBundle = {
          ...emptyCost(),
          stardust: rowCost.dust,
          species_candy: rowCost.candy,
          species_xl_candy: rowCost.xl,
          fast_tm: a.status === 'needs_tm' && a.needsFastTm ? 1 : 0,
          charged_tm: a.status === 'needs_tm' && a.needsChargedTm ? 1 : 0,
          elite_fast_tm: a.needsEliteFastTm ? 1 : 0,
          elite_charged_tm: a.needsEliteChargedTm ? 1 : 0,
          hard_blockers: a.blocker === 'frustration' ? ['Knows Frustration'] : [],
        };
        const steps: string[] = [];
        if (targetLv > m.level + 0.1) steps.push(`Power up L${Math.round(m.level * 10) / 10} → L${targetLv}`);
        if (a.tmActions.length > 0) steps.push(...a.tmActions);
        const upgradedDps = needsPowerUp ? a.dpsTarget ?? a.dps : a.dps;
        proposalsByUid.set(m.uid, {
          id: m.uid,
          atype: ctx.atype,
          isMega: true,
          megaCand: unreadyMega,
          upgradedDps,
          upgradedScore: upgradedDps,
          upgradedLevel: targetLv,
          appliedSteps: steps,
          cost,
          familyKeys: familyKeysFor(m, dex),
          valuePerCost: upgradedDps / scarcityWeightedCost(cost, effectiveLedger ?? undefined),
        });
      }
    }

    for (const c of ctx.cands) {
      const m = c.mon;
      const needsPowerUp = c.a.status === 'needs_powerup';
      const needsFix = c.a.status !== 'ready' || c.a.evolveFirst || m.level < teamMinLevel;
      const optionalChTm =
        c.a.status === 'ready' &&
        !c.a.evolveFirst &&
        c.a.afterRegularTmDps > c.a.dps * 1.05;
      if (!needsFix && !optionalChTm) continue;

      const sp = dex.byId.get(c.sid) || m.species!;
      // Keep TM-only fixes free of unknown-candy level-ups so finite TM bag allocation resolves deterministically.
      const tmOnlyFix = !needsPowerUp && ((c.a.status === 'needs_tm' && !c.a.evolveFirst) || optionalChTm);
      const targetLv = needsPowerUp
        ? Math.max(m.level, c.a.powerUpTargetLevel || pveTargetLv)
        : !tmOnlyFix && m.level < teamMinLevel
        ? pveTargetLv
        : m.level;
      const rowCost = buildRowCosts(
        {
          ...m,
          evolve_to_sid: c.a.evolveFirst ? c.sid : null,
          power_up_to: targetLv > m.level ? targetLv : null,
        },
        dex.byId,
      );
      const needFastTm = c.a.status === 'needs_tm' && c.a.needsFastTm ? 1 : 0;
      const needChTm =
        (c.a.status === 'needs_tm' && c.a.needsChargedTm) || optionalChTm ? 1 : 0;
      const needEFast = c.a.needsEliteFastTm ? 1 : 0;
      const needECh = c.a.needsEliteChargedTm ? 1 : 0;
      const cost: CostBundle = {
        ...emptyCost(),
        stardust: rowCost.dust,
        species_candy: rowCost.candy,
        species_xl_candy: rowCost.xl,
        fast_tm: needFastTm,
        charged_tm: needChTm,
        elite_fast_tm: needEFast,
        elite_charged_tm: needECh,
        hard_blockers: c.a.blocker === 'frustration' ? ['Knows Frustration'] : [],
      };

      const targetDps = needsPowerUp
        ? (c.a.dpsTarget ?? c.a.dps)
        : optionalChTm
        ? c.a.afterRegularTmDps
        : c.a.dps;
      const lvlRatio = needsPowerUp
        ? 1
        : targetLv > m.level
        ? (CPM[targetLv] ?? CPM[30]) / (CPM[Math.round(m.level * 2) / 2] ?? CPM[20])
        : 1;
      const ratioDps = needsPowerUp
        ? (c.a.dpsNow ?? c.a.dps)
        : optionalChTm
        ? c.a.afterRegularTmDps
        : c.a.dps;
      const movesRatio = c.a.pbMovesetDps > 0 ? Math.max(0.05, Math.min(1.05, ratioDps / c.a.pbMovesetDps)) : 1;
      const upgradedScore = usePb
        ? specimenPbScore(c.speciesPbPoints, targetLv, m.a, sp.baseStats.atk, movesRatio)
        : targetDps * lvlRatio;

      if (upgradedScore <= floorScore && m.level >= teamMinLevel && c.a.status === 'ready') continue;
      const steps: string[] = [];
      if (c.a.evolveFirst) steps.push(`Evolve → ${spName(dex, c.sid)}`);
      if (targetLv > m.level + 0.1) steps.push(`Power up L${Math.round(m.level * 10) / 10} → L${targetLv}`);
      if (optionalChTm) steps.push(`Charged TM upgrade (+${Math.round((100 * (targetDps - c.a.dps)) / Math.max(1, c.a.dps))}%)`);
      else if (c.a.tmActions.length > 0 && !c.a.evolveFirst) steps.push(...c.a.tmActions);

      const gain = Math.max(0, upgradedScore - floorScore) + (c.primary ? 5 : 0);
      const vpc = gain / scarcityWeightedCost(cost, effectiveLedger ?? undefined);
      const prev = proposalsByUid.get(m.uid);
      if (!prev || vpc > prev.valuePerCost) {
        proposalsByUid.set(m.uid, {
          id: m.uid,
          atype: ctx.atype,
          cand: c,
          upgradedDps: Math.round(targetDps * 100) / 100,
          upgradedScore,
          upgradedLevel: targetLv,
          appliedSteps: steps,
          cost,
          familyKeys: familyKeysFor(m, dex),
          valuePerCost: vpc,
        });
      }
    }
  }

  const sortedProposals = Array.from(proposalsByUid.values()).sort((a, b) => b.valuePerCost - a.valuePerCost);
  const allocResultById = new Map<string, AllocationResult>();
  const allowRareCandy = Boolean(cfg.allow_rare_candy_substitute);
  if (effectiveLedger && sortedProposals.length > 0) {
    const allocs = allocateQueue(
      sortedProposals.map((p) => ({ id: p.id, cost: p.cost, familyKeys: p.familyKeys })),
      effectiveLedger,
      { allowRareCandy },
    );
    sortedProposals.forEach((p, idx) => allocResultById.set(p.id, allocs[idx]));
  }

  // View C placement: current usable entries + affordable upgrades. Future Mega/Primal proposals NEVER take a slot.
  // An unlocked but unready Mega joins View C only when its affordable fix was allocated as READY.
  const viewBMegaByType = new Map(megaByType);
  for (const [atype, cand] of unreadyMegaByType) {
    if (viewBMegaByType.has(atype)) continue;
    const prop = proposalsByUid.get(cand.mon.uid);
    const alloc = allocResultById.get(cand.mon.uid);
    if (prop?.isMega && prop.atype === atype && alloc?.status === 'READY') {
      viewBMegaByType.set(atype, cand);
    }
  }
  const viewBMegaUids = new Set(Array.from(viewBMegaByType.values()).map((c) => c.mon.uid));
  const viewBTaken = new Set<string>(viewBMegaUids);
  const viewBEntriesByType = new Map<string, AttackerCand[]>(ctxs.map((c) => [c.atype, []]));
  const viewBSpeciesCount = new Map<string, Map<string, number>>();
  for (const t of RAID_USEFUL_TYPES) viewBSpeciesCount.set(t, new Map());

  const viewBPairs: { atype: string; c: AttackerCand; applied: string[]; invStatus: 'ALREADY_READY' | 'READY'; effLv: number }[] = [];
  for (const ctx of ctxs) {
    for (const c of ctx.cands) {
      if (viewBMegaUids.has(c.mon.uid)) continue;
      const alloc = allocResultById.get(c.mon.uid);
      const prop = proposalsByUid.get(c.mon.uid);
      const isUpgraded = alloc?.status === 'READY' && prop && prop.atype === ctx.atype;
      // Ready now = current moves usable at current level (no TM, no evolution, no power-up needed).
      const readyNow = (c.a.status === 'ready' || c.a.status === 'needs_powerup') && !c.a.evolveFirst;
      if (!readyNow && !isUpgraded) continue;

      const effLv = isUpgraded ? prop.upgradedLevel : c.mon.level;
      const readyA: RaidAssessment =
        c.a.status === 'needs_powerup'
          ? {
              ...c.a,
              status: 'ready',
              statusLabel: 'Ready (current level)',
              dps: c.a.dpsNow,
              basis: 'current',
              moveset: c.a.currentMoveset,
              tmActions: [],
            }
          : c.a;
      const effCand: AttackerCand = isUpgraded
        ? {
            ...c,
            score: prop.upgradedScore,
            pct: (100 * prop.upgradedScore) / (ctx.ref || 1),
            a: { ...c.a, status: 'ready', statusLabel: 'Ready (after bag fix)', dps: prop.upgradedDps, tmActions: [] },
          }
        : {
            ...c,
            score: c.viewAScore,
            pct: c.pctA,
            a: readyA,
          };
      viewBPairs.push({
        atype: ctx.atype,
        c: effCand,
        applied: isUpgraded ? prop.appliedSteps : [],
        invStatus: isUpgraded ? 'READY' : 'ALREADY_READY',
        effLv,
      });
    }
  }
  viewBPairs.sort((x, y) => y.c.pct - x.c.pct || y.c.a.dps - x.c.a.dps || y.c.mon.iv_pct - x.c.mon.iv_pct);
  const viewBMetaByUid = new Map<
    string,
    { applied: string[]; invStatus: 'ALREADY_READY' | 'READY'; effLv: number; weak?: boolean }
  >();
  for (const item of viewBPairs) {
    const ctx = ctxOf.get(item.atype)!;
    const megaLocked = viewBMegaByType.has(item.atype);
    const mainCap = teamSize - (megaLocked ? 1 : 0);
    const list = viewBEntriesByType.get(item.atype)!;
    if (viewBTaken.has(item.c.mon.uid) || list.length >= mainCap) continue;
    const spMap = viewBSpeciesCount.get(item.atype)!;
    const sk = speciesKey(item.c.sid);
    if ((spMap.get(sk) || 0) >= maxSameSpecies) continue;
    viewBTaken.add(item.c.mon.uid);
    list.push(item.c);
    viewBMetaByUid.set(item.c.mon.uid, { applied: item.applied, invStatus: item.invStatus, effLv: item.effLv });
    spMap.set(sk, (spMap.get(sk) || 0) + 1);
  }

  // View C weak fill: if fewer than 6 slots are Ready/Upgraded, include Pokémon with weak/bad current movesets,
  // clearly flagged, instead of silently showing low DPS as full strength.
  const weakPairs: { atype: string; c: AttackerCand; usable: boolean }[] = [];
  for (const ctx of ctxs) {
    for (const c of ctx.cands) {
      if (viewBTaken.has(c.mon.uid) || !c.selfA || !c.mon.species) continue;
      const selfUsable = (c.selfA.status === 'ready' || c.selfA.status === 'needs_powerup') && !c.selfA.evolveFirst;
      if (selfUsable) continue;
      if (c.selfA.currentDps <= 0 && c.selfA.currentL40Dps <= 0) continue;
      const weakCand: AttackerCand = {
        ...c,
        sid: c.mon.species.speciesId,
        a: c.selfA,
        score: c.selfA.currentDps,
        pct: c.selfA.currentDps,
        primary: c.mon.raid_type === ctx.atype,
      };
      weakPairs.push({ atype: ctx.atype, c: weakCand, usable: false });
    }
  }
  // Scan the rest of the box for any type that still has fewer than 6 View C entries.
  for (const ctx of ctxs) {
    const megaLocked = viewBMegaByType.has(ctx.atype);
    const mainCap = teamSize - (megaLocked ? 1 : 0);
    const listLen = viewBEntriesByType.get(ctx.atype)!.length;
    if (listLen >= mainCap) continue;
    const seenW = new Set<string>([
      ...viewBTaken,
      ...ctx.cands.map((c) => c.mon.uid),
      ...weakPairs.filter((p) => p.atype === ctx.atype).map((p) => p.c.mon.uid),
    ]);
    for (const m of mons) {
      if (isOutOfPlay(m) || allMegaUids.has(m.uid) || !m.species || seenW.has(m.uid)) continue;
      const isDualMax = maxHolderUids.has(m.uid);
      if (isDualMax && currentFastType(dex, m) !== ctx.atype) continue;
      const a = assessRaidMon({
        mon: m,
        species: m.species,
        dex,
        cfg,
        teamType: ctx.atype,
        tmBag,
        dualRoleMax: isDualMax,
      });
      if (!a || (a.currentDps <= 0 && a.currentL40Dps <= 0)) continue;
      const usable = (a.status === 'ready' || a.status === 'needs_powerup') && !a.evolveFirst;
      const aEff: RaidAssessment = usable
        ? a.status === 'needs_powerup'
          ? { ...a, status: 'ready', statusLabel: 'Ready (current level)', dps: a.dpsNow, basis: 'current', moveset: a.currentMoveset, tmActions: [] }
          : a
        : a;
      const candC: AttackerCand = {
        mon: m,
        sid: m.species.speciesId,
        a: aEff,
        score: usable ? a.dpsNow : a.currentDps,
        powerUpScore: a.dpsTarget,
        viewAScore: a.dpsNow,
        pctA: a.dpsNow,
        selfA: a,
        tie: a.currentDps,
        source: 'internal',
        pct: usable ? a.dpsNow : a.currentDps,
        primary: m.raid_type === ctx.atype,
        speciesPbPoints: 0,
      };
      weakPairs.push({ atype: ctx.atype, c: candC, usable });
      seenW.add(m.uid);
    }
  }
  weakPairs.sort(
    (x, y) =>
      Number(y.usable) - Number(x.usable) ||
      y.c.a.currentDps - x.c.a.currentDps ||
      y.c.a.currentL40Dps - x.c.a.currentL40Dps ||
      Number(y.c.primary) - Number(x.c.primary) ||
      y.c.mon.iv_pct - x.c.mon.iv_pct,
  );
  for (const { atype, c, usable } of weakPairs) {
    const megaLocked = viewBMegaByType.has(atype);
    const mainCap = teamSize - (megaLocked ? 1 : 0);
    const list = viewBEntriesByType.get(atype)!;
    if (viewBTaken.has(c.mon.uid) || list.length >= mainCap) continue;
    const spMap = viewBSpeciesCount.get(atype)!;
    const sk = speciesKey(c.sid);
    if ((spMap.get(sk) || 0) >= maxSameSpecies) continue;
    viewBTaken.add(c.mon.uid);
    list.push(c);
    viewBMetaByUid.set(c.mon.uid, { applied: [], invStatus: 'ALREADY_READY', effLv: c.mon.level, weak: !usable });
    spMap.set(sk, (spMap.get(sk) || 0) + 1);
  }

  // Separate after-power-up tier: moves-ready Pokémon below the target level. They are NOT ready now.
  const powerUpPairs: { atype: string; c: AttackerCand }[] = [];
  for (const ctx of ctxs) {
    for (const c of ctx.cands) {
      if (c.a.status !== 'needs_powerup') continue;
      if (c.mon.level < teamMinLevel) continue;
      powerUpPairs.push({ atype: ctx.atype, c });
    }
  }
  powerUpPairs.sort(
    (x, y) =>
      y.c.powerUpScore - x.c.powerUpScore ||
      y.c.a.dpsTarget - x.c.a.dpsTarget ||
      Number(y.c.primary) - Number(x.c.primary) ||
      y.c.mon.iv_pct - x.c.mon.iv_pct,
  );
  const powerUpBy = new Map<string, AttackerCand[]>(ctxs.map((c) => [c.atype, []]));
  const powerUpTaken = new Set<string>(taken);
  const powerUpSpeciesCount = new Map<string, Map<string, number>>();
  for (const t of RAID_USEFUL_TYPES) powerUpSpeciesCount.set(t, new Map());
  for (const { atype, c } of powerUpPairs) {
    if (powerUpTaken.has(c.mon.uid)) continue;
    const list = powerUpBy.get(atype)!;
    if (list.length >= teamSize) continue;
    const spMap = powerUpSpeciesCount.get(atype)!;
    const sk = speciesKey(c.sid);
    if ((spMap.get(sk) || 0) >= maxSameSpecies) continue;
    powerUpTaken.add(c.mon.uid);
    list.push(c);
    spMap.set(sk, (spMap.get(sk) || 0) + 1);
  }

  // ======================================================================
  // View B: theoretical LEVEL 40 ceiling using CURRENT moves only (no TM, no evolution, ignores power-up cost)
  // ======================================================================
  // View B allows every unlocked Mega (ready or not): it ignores current power-up / TM readiness by design.
  const viewBL40MegaByType = new Map(megaAllByType);
  const viewBL40MegaUids = new Set(Array.from(viewBL40MegaByType.values()).map((c) => c.mon.uid));
  const viewBL40Taken = new Set<string>(viewBL40MegaUids);
  const viewBL40ByType = new Map<string, AttackerCand[]>(ctxs.map((c) => [c.atype, []]));
  const viewBL40SpeciesCount = new Map<string, Map<string, number>>();
  for (const t of RAID_USEFUL_TYPES) viewBL40SpeciesCount.set(t, new Map());
  const viewBAllPairs: { atype: string; c: AttackerCand; l40: number }[] = [];
  for (const ctx of ctxs) {
    for (const c of ctx.cands) {
      if (!c.selfA || !c.mon.species) continue;
      if (viewBL40MegaUids.has(c.mon.uid)) continue;
      const l40 = c.selfA.currentL40Dps;
      if (!(l40 > 0)) continue;
      const candB: AttackerCand = {
        ...c,
        sid: c.mon.species.speciesId,
        a: c.selfA,
        score: l40,
        pct: l40,
        primary: c.mon.raid_type === ctx.atype,
      };
      viewBAllPairs.push({ atype: ctx.atype, c: candB, l40 });
    }
  }
  // Fill any type that still has fewer than 6 candidates: scan the rest of the box for a current-moves L40 score.
  for (const ctx of ctxs) {
    const megaLocked = viewBL40MegaByType.has(ctx.atype);
    const cap = teamSize - (megaLocked ? 1 : 0);
    const have = viewBAllPairs.filter((p) => p.atype === ctx.atype).length;
    if (have >= cap) continue;
    const seen = new Set(viewBAllPairs.filter((p) => p.atype === ctx.atype).map((p) => p.c.mon.uid));
    for (const m of mons) {
      if (isOutOfPlay(m) || allMegaUids.has(m.uid) || !m.species || seen.has(m.uid)) continue;
      const isDualMax = maxHolderUids.has(m.uid);
      if (isDualMax && currentFastType(dex, m) !== ctx.atype) continue;
      const a = assessRaidMon({
        mon: m,
        species: m.species,
        dex,
        cfg,
        teamType: ctx.atype,
        tmBag,
        dualRoleMax: isDualMax,
      });
      if (!a || !(a.currentL40Dps > 0)) continue;
      const candB: AttackerCand = {
        mon: m,
        sid: m.species.speciesId,
        a,
        score: a.currentL40Dps,
        powerUpScore: a.currentL40Dps,
        viewAScore: a.dpsNow,
        pctA: a.dpsNow,
        selfA: a,
        tie: a.currentL40Dps,
        source: 'internal',
        pct: a.currentL40Dps,
        primary: m.raid_type === ctx.atype,
        speciesPbPoints: 0,
      };
      viewBAllPairs.push({ atype: ctx.atype, c: candB, l40: a.currentL40Dps });
      seen.add(m.uid);
    }
  }
  viewBAllPairs.sort(
    (x, y) =>
      y.l40 - x.l40 ||
      Number(y.c.primary) - Number(x.c.primary) ||
      y.c.mon.iv_pct - x.c.mon.iv_pct,
  );
  for (const { atype, c } of viewBAllPairs) {
    const megaLocked = viewBL40MegaByType.has(atype);
    const mainCap = teamSize - (megaLocked ? 1 : 0);
    const list = viewBL40ByType.get(atype)!;
    if (viewBL40Taken.has(c.mon.uid) || list.length >= mainCap) continue;
    const spMap = viewBL40SpeciesCount.get(atype)!;
    const sk = speciesKey(c.sid);
    if ((spMap.get(sk) || 0) >= maxSameSpecies) continue;
    viewBL40Taken.add(c.mon.uid);
    list.push(c);
    spMap.set(sk, (spMap.get(sk) || 0) + 1);
  }

  // ======================================================================
  // Build the output for each type
  // ======================================================================
  return ctxs.map((ctx) => {
    const { atype, megaCand } = ctx;
    // `mega` stays the owned unlocked Mega metadata for this type (also used by advisors); it is NOT a slot.
    // Slot placement comes from megaCand (ready-only) / View B / View C entries.
    const megaMetaCand = megaAllByType.get(atype) ?? null;
    const mega = megaMetaCand
      ? {
          id: megaMetaCand.mon.uid,
          name: megaMetaCand.name,
          cp: megaMetaCand.cp,
          iv: megaMetaCand.iv,
          dps: Math.round(megaMetaCand.dps * 100) / 100,
          active: megaMetaCand.active,
          from: megaMetaCand.from,
        }
      : null;

    const inv = !megaCand ? megaInvestByType.get(atype) : undefined;
    const mega_candidate: RaidTeamTypeBlock['mega_candidate'] = inv
      ? {
          id: inv.mon.uid,
          name: inv.name,
          from: inv.from,
          cp: inv.cp,
          iv: inv.iv,
          dps: Math.round(inv.dps * 100) / 100,
          status: inv.status,
          status_label: MEGA_STATUS_LABEL[inv.status],
          evidence: inv.evidence,
          needs: megaNeedsFor(inv, dex),
          mega_energy: 'UNKNOWN',
        }
      : undefined;

    const entries: RaidTeamEntry[] = [];

    // Slot 1 MUST be the Mega (if owned) so its Mega eDPS counts toward team damage
    if (megaCand) {
      const m = megaCand.mon;
      const megaSp = dex.byId.get(megaCand.megaSid) || m.species;
      const a = megaSp
        ? assessRaidMon({ mon: m, species: megaSp, dex, cfg, teamType: atype, tmBag, isMega: true })
        : null;
      let megaMoveSuggested = m.moveset || '';
      let megaMoveNote = m.moveset_note || '';
      if (a) {
        megaMoveSuggested = a.moveset;
        megaMoveNote = a.tmActions.join(' · ') || a.upgradeHint;
      } else if (megaSp) {
        const [mv, note] = pickRaidMoveset(dex.pve, m, dex, megaSp, atype, false, cfg);
        if (mv) megaMoveSuggested = mv;
        megaMoveNote = note;
      }
      const evoTargetSid = m.is_mega_pre_evo
        ? megaCand.megaSid.replace(/_mega(_x|_y)?$|_primal$/, '')
        : null;
      const evoTargetName = evoTargetSid ? spName(dex, evoTargetSid) : '';

      entries.push({
        id: m.uid,
        slot: 'team',
        slot_num: 1,
        is_mega: true,
        name: megaCand.name,
        cp: m.cp,
        iv: ivStr(m),
        dps: Math.round((a ? a.dps : megaCand.dps) * 100) / 100,
        level: Math.round(m.level * 10) / 10,
        shadow: false,
        moveset: currentMoves(dex.pve, m).map((mv) => mv.name).join(' / ') || megaMoveSuggested || '—',
        moveset_suggested: megaMoveSuggested,
        moveset_note: megaMoveNote,
        verdict: m.verdict,
        from: megaCand.from,
        evolve_to: evoTargetName,
        status: a?.status,
        status_label: a?.statusLabel,
        blocker: a?.blocker ?? null,
        tm_in_bag: a?.tmInBag,
        tm_actions: a?.tmActions,
        dps_moveset: a?.moveset,
        dps_basis: a?.basis,
        upgrade_hint: a?.upgradeHint || undefined,
        current_dps: a?.currentDps,
        best_attainable_dps: a?.bestAttainableDps,
        after_regular_tm_dps: a?.afterRegularTmDps,
        after_elite_tm_dps: a?.afterEliteTmDps,
        fast_tm_worthwhile: a?.fastTmWorthwhile,
        charged_tm_optional: a?.chargedTmOptional,
        evolve_first: a?.evolveFirst,
      });
    }

    // View A entries: STRICT current level + current moves only. No TM / evolution / power-up placeholders.
    const placed = readyBy.get(atype)!;
    for (const c of placed) {
      const slotNum = entries.length + 1;
      entries.push(
        raidEntryFrom(c, slotNum <= teamSize ? 'team' : 'backup', slotNum, dex, {
          view: 'A',
          forceReadyCurrent: true,
        }),
      );
    }
    if (entries[0]?.is_mega) entries[0].view = 'A';

    // Underneath: Pokémon on no team that a TM would turn into an upgrade for this one. TM in the bag first is NOT
    // considered here: the list is ordered by DPS after the fix. These are SUGGESTIONS, never View A team members.
    const fixList = fixBy.get(atype)!;
    const fixable = fixList.filter((c) => c.a.status === 'needs_tm').sort(byCombat).slice(0, 12);
    const stuck = fixList.filter((c) => c.a.status === 'blocked').sort(byCombat).slice(0, 4);
    const fixQueue = [...fixable, ...stuck].map((c) => raidEntryFrom(c, 'backup', 0, dex, { view: 'A' }));
    // An unlocked but unready Mega is a suggestion, not a View A member.
    const unreadyMega = unreadyMegaByType.get(atype);
    if (unreadyMega) {
      const sp = dex.byId.get(unreadyMega.megaSid) || unreadyMega.mon.species;
      const a = sp
        ? assessRaidMon({ mon: unreadyMega.mon, species: sp, dex, cfg, teamType: atype, tmBag, isMega: true })
        : null;
      if (a && a.status !== 'ready') {
        const c: AttackerCand = {
          mon: unreadyMega.mon,
          sid: unreadyMega.megaSid,
          a,
          score: a.dps,
          powerUpScore: a.dpsTarget,
          viewAScore: a.dpsNow,
          pctA: 0,
          selfA: null,
          tie: a.dps,
          source: 'internal',
          pct: 0,
          primary: false,
          speciesPbPoints: 0,
        };
        const sug = raidEntryFrom(c, 'backup', 0, dex, { view: 'A' });
        sug.is_mega = true;
        sug.name = unreadyMega.name;
        sug.from = unreadyMega.from;
        sug.evolve_to = '';
        fixQueue.push(sug);
      }
    }

    // View C (after affordable investments) Mega for this type
    const viewBMegaCand = viewBMegaByType.get(atype) ?? null;
    const viewBMegaIsAlreadyReady =
      Boolean(viewBMegaCand) && megaByType.get(atype)?.mon.uid === viewBMegaCand!.mon.uid;
    const viewBMegaAssessment = viewBMegaCand
      ? (() => {
          const sp = dex.byId.get(viewBMegaCand.megaSid) || viewBMegaCand.mon.species;
          return sp
            ? assessRaidMon({ mon: viewBMegaCand.mon, species: sp, dex, cfg, teamType: atype, tmBag, isMega: true })
            : null;
        })()
      : null;
    // Real status decides the label: ALREADY_READY only when the Mega is ready right now (needs_tm / blocked never are).
    const viewBMegaInvStatus: 'ALREADY_READY' | 'READY' =
      viewBMegaIsAlreadyReady && viewBMegaAssessment?.status === 'ready' ? 'ALREADY_READY' : 'READY';
    const viewBMegaProp = viewBMegaCand ? proposalsByUid.get(viewBMegaCand.mon.uid) : undefined;
    const viewBMega = viewBMegaCand
      ? {
          id: viewBMegaCand.mon.uid,
          name: viewBMegaCand.name,
          cp: viewBMegaCand.cp,
          iv: viewBMegaCand.iv,
          dps: Math.round(
            (viewBMegaIsAlreadyReady ? viewBMegaCand.dps : viewBMegaProp?.upgradedDps ?? viewBMegaCand.dps) * 100,
          ) / 100,
          active: viewBMegaCand.active,
          from: viewBMegaCand.from,
        }
      : null;
    const viewBEntries: RaidTeamEntry[] = [];
    if (viewBMega && viewBMegaCand) {
      const baseEntry = viewBMegaIsAlreadyReady
        ? entries.find((e) => e.is_mega && e.id === viewBMega.id)
        : undefined;
      if (baseEntry) {
        viewBEntries.push({
          ...baseEntry,
          slot: 'team',
          slot_num: 1,
          is_mega: true,
          view: 'C',
          view_label: viewBMegaInvStatus === 'ALREADY_READY' ? 'Ready' : 'Upgraded',
          investment_status: viewBMegaInvStatus,
          investment_applied: viewBMegaInvStatus === 'READY' ? viewBMegaProp?.appliedSteps : undefined,
        });
      } else if (viewBMegaAssessment) {
        // Upgraded unready Mega: its affordable fix was allocated as READY.
        const a = viewBMegaAssessment;
        const upgradedDps = viewBMegaProp?.upgradedDps ?? a.dps;
        const c: Pick<AttackerCand, 'mon' | 'sid' | 'a' | 'score' | 'source'> = {
          mon: viewBMegaCand.mon,
          sid: viewBMegaCand.megaSid,
          a: {
            ...a,
            status: 'ready',
            statusLabel: 'Ready (after bag fix)',
            dps: upgradedDps,
            tmActions: [],
          },
          score: viewBMegaProp?.upgradedScore ?? upgradedDps,
          source: 'internal',
        };
        const entry = raidEntryFrom(c, 'team', 1, dex, { view: 'C' });
        entry.is_mega = true;
        entry.name = viewBMega.name;
        entry.from = viewBMegaCand.from;
        entry.dps = Math.round(upgradedDps * 100) / 100;
        entry.level = Math.round((viewBMegaProp?.upgradedLevel ?? viewBMegaCand.mon.level) * 10) / 10;
        entry.status = 'ready';
        entry.status_label = 'Ready (after bag fix)';
        entry.view_label = 'Upgraded';
        entry.investment_status = 'READY';
        entry.investment_applied = viewBMegaProp?.appliedSteps;
        entry.evolve_to = '';
        viewBEntries.push(entry);
      } else {
        viewBEntries.push({
          id: viewBMega.id,
          slot: 'team',
          slot_num: 1,
          is_mega: true,
          name: viewBMega.name,
          cp: viewBMega.cp,
          iv: viewBMega.iv,
          dps: viewBMega.dps,
          level: Math.round(viewBMegaCand.mon.level * 10) / 10,
          shadow: false,
          moveset: '—',
          moveset_suggested: '—',
          moveset_note: '',
          verdict: viewBMegaCand.mon.verdict,
          from: viewBMega.from,
          evolve_to: '',
          view: 'C',
          view_label: viewBMegaInvStatus === 'ALREADY_READY' ? 'Ready' : 'Upgraded',
          investment_status: viewBMegaInvStatus,
          investment_applied: viewBMegaProp?.appliedSteps,
        });
      }
    }
    const vbPlaced = viewBEntriesByType.get(atype)!;
    let upgradesApplied = 0;
    const vbOrdered = [...vbPlaced].sort((x, y) => {
      const wx = viewBMetaByUid.get(x.mon.uid)?.weak ? 1 : 0;
      const wy = viewBMetaByUid.get(y.mon.uid)?.weak ? 1 : 0;
      if (wx !== wy) return wx - wy;
      return byCombat(x, y);
    });
    for (const c of vbOrdered) {
      const slotNum = viewBEntries.length + 1;
      const entry = raidEntryFrom(c, slotNum <= teamSize ? 'team' : 'backup', slotNum, dex, { view: 'C' });
      const meta = viewBMetaByUid.get(c.mon.uid);
      if (meta) {
        entry.level = Math.round(meta.effLv * 10) / 10;
        if (meta.weak) {
          entry.weak_moveset = true;
          entry.investment_status = undefined;
          entry.view_label = 'Needs TM / weak moveset';
          entry.status = c.a.status === 'blocked' ? 'blocked' : 'needs_tm';
          entry.status_label = 'Needs TM / weak moveset';
          entry.dps = Math.round(c.a.currentDps * 100) / 100;
          entry.moveset = c.a.currentMoveset;
          entry.dps_moveset = c.a.currentMoveset;
          entry.dps_basis = 'current';
          entry.tm_actions = c.a.tmActions;
          entry.upgrade_hint = c.a.upgradeHint || undefined;
          entry.moveset_suggested = c.a.moveset;
          entry.moveset_note = c.a.tmActions.join(' · ') || c.a.upgradeHint;
        } else {
          entry.investment_status = meta.invStatus;
          entry.view_label = meta.invStatus === 'READY' ? 'Upgraded' : 'Ready';
          if (meta.applied.length > 0) {
            entry.investment_applied = meta.applied;
            upgradesApplied++;
          }
        }
      }
      viewBEntries.push(entry);
    }
    const vbMainDps = viewBEntries.filter((e) => e.slot === 'team').map((e) => e.dps);
    const vbAvgDps = vbMainDps.length
      ? Math.round((vbMainDps.reduce((s, v) => s + v, 0) / vbMainDps.length) * 10) / 10
      : 0;
    const checkCands = sortedProposals
      .filter((p) => p.atype === atype && allocResultById.get(p.id)?.status === 'CHECK')
      .slice(0, 4)
      .map((p) => {
        const res = allocResultById.get(p.id)!;
        const unknownNames = res.lines.filter((l) => l.status === 'unknown').map((l) => l.label);
        return {
          id: p.id,
          name: p.isMega ? p.megaCand!.name : displaySpecies(p.cand!.mon),
          dps: p.upgradedDps,
          reason: unknownNames.length ? `Verify ${unknownNames.join(', ')} in-game` : 'Check resource balance in-game',
        };
      });

    // View B: theoretical LEVEL 40 ceiling using CURRENT moves only (no TM, no evolution, ignores power-up cost).
    const viewBMegaCandL40 = viewBL40MegaByType.get(atype) ?? null;
    const viewBMegaL40 = viewBMegaCandL40
      ? {
          id: viewBMegaCandL40.mon.uid,
          name: viewBMegaCandL40.name,
          cp: viewBMegaCandL40.cp,
          iv: viewBMegaCandL40.iv,
          dps: Math.round(viewBMegaCandL40.dps * 100) / 100,
          active: viewBMegaCandL40.active,
          from: viewBMegaCandL40.from,
        }
      : null;
    const viewBL40Entries: RaidTeamEntry[] = [];
    if (viewBMegaCandL40) {
      const megaSp = dex.byId.get(viewBMegaCandL40.megaSid) || viewBMegaCandL40.mon.species;
      const a = megaSp
        ? assessRaidMon({ mon: viewBMegaCandL40.mon, species: megaSp, dex, cfg, teamType: atype, tmBag, isMega: true })
        : null;
      const weakMega = !a || a.status !== 'ready';
      const megaStatus: RaidEntryStatus = weakMega ? (a?.status === 'blocked' ? 'blocked' : 'needs_tm') : 'ready';
      const base = entries.find((e) => e.is_mega && e.id === viewBMegaCandL40.mon.uid);
      const viewL40MegaEntry: RaidTeamEntry = base
        ? {
            ...base,
            view: 'B',
            view_label: 'Mega (L40 theoretical)',
            level: 40,
            slot: 'team',
            slot_num: 1,
            is_mega: true,
            weak_moveset: weakMega,
            status: megaStatus,
            status_label: weakMega ? 'Needs TM / weak moveset' : 'Ready at L40',
          }
        : {
            id: viewBMegaCandL40.mon.uid,
            slot: 'team',
            slot_num: 1,
            is_mega: true,
            name: viewBMegaCandL40.name,
            cp: viewBMegaCandL40.cp,
            iv: viewBMegaCandL40.iv,
            dps: Math.round((a?.currentL40Dps || viewBMegaCandL40.dps) * 100) / 100,
            level: 40,
            shadow: false,
            moveset:
              currentMoves(dex.pve, viewBMegaCandL40.mon).map((mv) => mv.name).join(' / ') ||
              a?.currentMoveset ||
              '—',
            moveset_suggested: a?.moveset || '—',
            moveset_note: a ? a.tmActions.join(' · ') || a.upgradeHint : '',
            verdict: viewBMegaCandL40.mon.verdict,
            from: viewBMegaCandL40.from,
            evolve_to: '',
            view: 'B',
            view_label: 'Mega (L40 theoretical)',
            weak_moveset: weakMega,
            status: megaStatus,
            status_label: weakMega ? 'Needs TM / weak moveset' : 'Ready at L40',
            tm_actions: a?.tmActions,
            upgrade_hint: a?.upgradeHint || undefined,
          };
      viewBL40Entries.push(viewL40MegaEntry);
    }
    const viewBEntryFrom = (c: AttackerCand, slotNum: number): RaidTeamEntry => {
      const m = c.mon;
      const a = c.a;
      const usable = (a.status === 'ready' || a.status === 'needs_powerup') && !a.evolveFirst;
      const e = raidEntryFrom(c, 'team', slotNum, dex, { view: 'B' });
      e.name = displaySpecies(m);
      e.level = 40;
      e.dps = Math.round(a.currentL40Dps * 100) / 100;
      e.dps_current = Math.round(a.currentDps * 100) / 100;
      e.dps_target = Math.round(a.currentL40Dps * 100) / 100;
      e.power_up_to = m.level < 40 ? 40 : undefined;
      e.moveset = a.currentMoveset;
      e.moveset_suggested = a.moveset;
      e.moveset_note = a.tmActions.join(' · ') || a.upgradeHint;
      e.dps_moveset = a.currentMoveset;
      e.dps_basis = 'current';
      e.status = usable ? 'ready' : a.status === 'blocked' ? 'blocked' : 'needs_tm';
      e.status_label = usable ? 'Ready at L40' : 'Needs TM / weak moveset';
      e.view_label = usable ? 'Ready at L40 (current moves)' : 'Needs TM / weak moveset';
      e.weak_moveset = !usable;
      e.tm_actions = usable ? [] : a.tmActions;
      e.tm_in_bag = a.tmInBag;
      e.upgrade_hint = a.upgradeHint || undefined;
      e.evolve_to = '';
      e.from = '';
      e.tier = usable ? 'ready_now' : undefined;
      e.investment_status = undefined;
      return e;
    };
    for (const c of viewBL40ByType.get(atype)!) {
      const slotNum = viewBL40Entries.length + 1;
      if (slotNum > teamSize) break;
      viewBL40Entries.push(viewBEntryFrom(c, slotNum));
    }
    const vbL40Filled = viewBL40Entries.filter((e) => e.slot === 'team').length;
    const vbL40DpsList = viewBL40Entries.filter((e) => e.slot === 'team').map((e) => e.dps);
    const vbL40Avg = vbL40DpsList.length
      ? Math.round((vbL40DpsList.reduce((s, v) => s + v, 0) / vbL40DpsList.length) * 10) / 10
      : 0;

    // Future Mega/Primal candidates not yet unlocked: separate line, never a slot in any view.
    const megaLocked = new Map<string, NonNullable<RaidTeamTypeBlock['mega_candidates_not_unlocked']>[number]>();
    if (mega_candidate) {
      megaLocked.set(mega_candidate.id, {
        id: mega_candidate.id,
        name: mega_candidate.name,
        from: mega_candidate.from,
        cp: mega_candidate.cp,
        iv: mega_candidate.iv,
        dps: mega_candidate.dps,
        status: mega_candidate.status,
        status_label: mega_candidate.status_label,
        needs: mega_candidate.needs,
      });
    }
    // An unlocked but unready Mega is listed here with its real readiness status (not a slot in View A).
    if (unreadyMega) {
      const sp = dex.byId.get(unreadyMega.megaSid) || unreadyMega.mon.species;
      const a = sp
        ? assessRaidMon({ mon: unreadyMega.mon, species: sp, dex, cfg, teamType: atype, tmBag, isMega: true })
        : null;
      const uid = unreadyMega.mon.uid;
      if (a && a.status !== 'ready' && !megaLocked.has(uid)) {
        megaLocked.set(uid, {
          id: uid,
          name: unreadyMega.name,
          from: unreadyMega.from,
          cp: unreadyMega.cp,
          iv: unreadyMega.iv,
          dps: Math.round(unreadyMega.dps * 100) / 100,
          status: a.status,
          status_label: a.statusLabel,
          needs: a.tmActions.length > 0 ? a.tmActions : a.upgradeHint ? [a.upgradeHint] : [],
        });
      }
    }
    for (const p of sortedProposals) {
      if (p.atype !== atype || !p.isMega || !p.megaCand) continue;
      if (allocResultById.get(p.id)?.status === 'READY') continue;
      if (megaLocked.has(p.id)) continue;
      megaLocked.set(p.id, {
        id: p.id,
        name: p.megaCand.name,
        from: p.megaCand.from,
        cp: p.megaCand.cp,
        iv: p.megaCand.iv,
        dps: Math.round(p.megaCand.dps * 100) / 100,
        status: p.megaCand.status,
        status_label: MEGA_STATUS_LABEL[p.megaCand.status],
        needs: megaNeedsFor(p.megaCand, dex),
      });
    }
    const megaCandidatesNotUnlocked = Array.from(megaLocked.values());

    const vaFilled = entries.filter((e) => e.slot === 'team').length;
    const viewA = {
      entries,
      filled: vaFilled,
      total: teamSize,
      needs_tm_suggestions: fixQueue,
    };
    const viewB = {
      entries: viewBL40Entries,
      mega: viewBMegaL40,
      filled: vbL40Filled,
      total: teamSize,
      avg_team_dps: vbL40Avg,
      label: 'Theoretical L40, ignores current power-up cost.',
    };

    const buildSpots = buildBy.get(atype)!.length;
    return {
      type: atype,
      mega,
      mega_candidate,
      entries,
      view_a: viewA,
      view_b: viewB,
      mega_candidates_not_unlocked: megaCandidatesNotUnlocked,
      fix_queue: fixQueue,
      status_counts: {
        ready: readyBy.get(atype)!.length,
        needs_tm: buildSpots + fixList.filter((c) => c.a.status === 'needs_tm').length,
        blocked: fixList.filter((c) => c.a.status === 'blocked').length,
        needs_powerup: powerUpBy.get(atype)!.length,
      },
      after_powerup: powerUpBy.get(atype)!.map((c) => raidEntryFrom(c, 'backup', 0, dex)),
      after_investment: {
        entries: viewBEntries,
        mega: viewBMega,
        avg_team_dps: vbAvgDps,
        upgrades_applied: upgradesApplied,
        filled: viewBEntries.filter((e) => e.slot === 'team').length,
        total: teamSize,
        weak_moveset_count: viewBEntries.filter((e) => e.weak_moveset).length,
        check_candidates: checkCands,
      },
    };
  });
}

/** Plain-language lines explaining why an investment is not READY. */
function affordabilityBlockers(res: AllocationResult): string[] {
  const out: string[] = [];
  for (const l of res.lines) {
    if (l.status === 'short') {
      out.push(`Short on ${l.label}: need ${l.need.toLocaleString()}, have ${(l.have ?? 0).toLocaleString()}${l.note ? ` (${l.note})` : ''}`);
    } else if (l.status === 'unknown') {
      out.push(`Unknown: ${l.label}${l.need > 0 ? ` (needs ${l.need.toLocaleString()})` : ''}. ${l.note || 'check in-game'}`);
    }
  }
  if (res.status === 'BLOCKED' && res.blocked_by.length > 0) out.push('Earlier investments in your queue use the resources this one needs');
  for (const n of res.notes) if (!out.includes(n)) out.push(n);
  return out;
}

function raidEntryFrom(
  c: {
    mon: MonModel;
    sid: string;
    a: RaidAssessment;
    score?: number;
    source?: 'pokebattler' | 'internal';
  },
  slotKind: 'team' | 'backup',
  slotNum: number,
  dex: Dex,
  opts?: { view?: 'A' | 'B' | 'C'; forceReadyCurrent?: boolean },
): RaidTeamEntry {
  const m = c.mon;
  const evolveTo =
    m.species && c.sid && c.sid !== m.species.speciesId ? spName(dex, c.sid) : m.evolve_to;
  const note = c.a.tmActions.join(' · ') || c.a.upgradeHint;
  const forceReady = Boolean(opts?.forceReadyCurrent && (c.a.status === 'needs_powerup' || c.a.status === 'ready'));
  const displayDps = forceReady ? c.a.dpsNow : c.a.dps;
  return {
    id: m.uid,
    slot: slotKind,
    slot_num: slotNum || undefined,
    is_mega: false,
    name: evolveTo || displaySpecies(m),
    cp: m.cp,
    iv: ivStr(m),
    dps: Math.round(displayDps * 100) / 100,
    dps_current: Math.round((c.a.dpsNow ?? c.a.dps) * 100) / 100,
    dps_target: Math.round((c.a.dpsTarget ?? c.a.dps) * 100) / 100,
    power_up_to: forceReady
      ? undefined
      : c.a.powerUpTargetLevel > m.level
      ? Math.round(c.a.powerUpTargetLevel * 10) / 10
      : undefined,
    tier: forceReady
      ? 'ready_now'
      : c.a.status === 'needs_powerup'
      ? 'after_powerup'
      : c.a.status === 'ready'
      ? 'ready_now'
      : undefined,
    rank_score: c.score !== undefined ? Math.round(c.score * 100) / 100 : undefined,
    score_source: c.source,
    level: Math.round(m.level * 10) / 10,
    shadow: m.is_shadow,
    moveset: c.a.currentMoveset,
    moveset_suggested: c.a.moveset,
    moveset_note: note,
    verdict: m.verdict,
    from: evolveTo && m.species ? cleanSpeciesName(m.species.speciesName) : '',
    evolve_to: evolveTo,
    status: forceReady ? 'ready' : c.a.status,
    status_label: forceReady ? 'Ready (current level)' : c.a.statusLabel,
    blocker: c.a.blocker,
    tm_in_bag: c.a.tmInBag,
    tm_actions: forceReady ? [] : c.a.tmActions,
    dps_moveset: forceReady ? c.a.currentMoveset : c.a.moveset,
    dps_basis: forceReady ? 'current' : c.a.basis,
    view: opts?.view,
    upgrade_hint: c.a.upgradeHint || undefined,
    fast_lock_note: c.a.fastLockNote,
    moves_note: c.a.movesNote,
    current_dps: c.a.currentDps,
    best_attainable_dps: c.a.bestAttainableDps,
    after_regular_tm_dps: c.a.afterRegularTmDps,
    after_elite_tm_dps: c.a.afterEliteTmDps,
    fast_tm_worthwhile: c.a.fastTmWorthwhile,
    charged_tm_optional: c.a.chargedTmOptional,
    evolve_first: c.a.evolveFirst,
  };
}

export function buildMaxTeams(mons: MonModel[], dex: Dex, cfg: PogoConfig): MaxTeamTypeBlock[] {
  const teamSize = Number(cfg.max_battle.keep_per_type ?? 4);
  return MAX_BATTLE_TYPES.map((atype) => {
    const cands = mons
      .filter(
        (m) =>
          !isOutOfPlay(m) &&
          !m.max_reject &&
          (m.is_dynamax || m.is_gigantamax) &&
          m.max_type === atype &&
          m.max_dps > 0,
      )
      .sort((a, b) => b.max_dps - a.max_dps || b.iv_pct - a.iv_pct);

    const entries = cands.slice(0, teamSize).map((m) => {
      const fastSet = dex.maxSets.get(`${m.max_sid || m.species?.speciesId}|${atype}`);
      // Dynamax: show the Fast Attack the Pokémon really has when it already produces this Max type.
      const haveFast = m.is_gigantamax
        ? null
        : currentMoves(dex.pve, m).find((x) => x.slot === 'fast' && x.type.toLowerCase() === atype) || null;
      return {
        id: m.uid,
        name: m.evolve_to || displaySpecies(m),
        cp: m.cp,
        iv: ivStr(m),
        iv_pct: m.iv_pct,
        dps: Math.round(m.max_dps * 100) / 100,
        gmax: m.is_gigantamax,
        fast: haveFast ? haveFast.name : fastSet?.[0] ? moveLabel(fastSet[0]) : 'Max Attack',
      };
    });

    return { type: atype, entries };
  });
}

export function maxSupportPicks(mons: MonModel[], dex: Dex): ReportJson['max_battle'] {
  const dmax = mons.filter((m) => !isOutOfPlay(m) && (m.is_dynamax || m.is_gigantamax) && m.species);
  const gmaxCount = dmax.filter((m) => m.is_gigantamax).length;
  let guardUnlocked = 0;
  let spiritUnlocked = 0;
  const attLevels: Record<string, number> = { '1': 0, '2': 0, '3': 0 };
  const attackers = dmax.filter((m) => m.max_type);
  let below3 = 0;
  let gainSum = 0;

  for (const m of dmax) {
    if (m.max_guard_level > 0) guardUnlocked++;
    if (m.max_spirit_level > 0) spiritUnlocked++;
  }
  for (const m of attackers) {
    const lv = Math.min(3, Math.max(1, m.max_attack_level || 1));
    attLevels[String(lv)] = (attLevels[String(lv)] || 0) + 1;
    if (lv < 3) {
      below3++;
      gainSum += maxMoveGainPct(m);
    }
  }

  const scored = dmax.map((m) => {
    const desc = dex.descendants(m.species!.speciesId);
    let bestTarget = m.species!;
    let bestBulk = (bestTarget.baseStats.def + m.d) * (bestTarget.baseStats.hp + m.s);
    for (const d of desc) {
      if (!dex.canDynamax(d)) continue;
      const sp = dex.byId.get(d);
      if (!sp) continue;
      const b = (sp.baseStats.def + m.d) * (sp.baseStats.hp + m.s);
      if (b > bestBulk) {
        bestBulk = b;
        bestTarget = sp;
      }
    }
    const maxHp = Math.round((bestTarget.baseStats.hp + m.s) * 0.79);
    const evoTarget =
      bestTarget.speciesId !== m.species!.speciesId ? cleanSpeciesName(bestTarget.speciesName) : '';
    return { m, bestBulk, maxHp, evoTarget };
  });

  scored.sort((a, b) => b.bestBulk - a.bestBulk);
  const topBulk = scored[0]?.bestBulk || 1;
  const topHp = Math.max(...scored.map((x) => x.maxHp), 1);

  const tanks = scored.slice(0, 6).map((x) => ({
    id: x.m.uid,
    species: displaySpecies(x.m),
    evolves_to: x.evoTarget,
    iv: ivStr(x.m),
    cp: x.m.cp,
    level: Math.round(x.m.level * 10) / 10,
    verdict: x.m.verdict,
    unlocked: x.m.max_guard_level > 0,
    move_level: x.m.max_guard_level,
    score: Math.round(x.bestBulk),
    pct_of_best: Math.round((100 * x.bestBulk) / topBulk),
    need: x.m.max_guard_level > 0 ? '' : 'Unlock Max Guard',
  }));

  const byHp = [...scored].sort((a, b) => b.maxHp - a.maxHp);
  const healers = byHp.slice(0, 6).map((x) => ({
    id: x.m.uid,
    species: displaySpecies(x.m),
    evolves_to: x.evoTarget,
    iv: ivStr(x.m),
    cp: x.m.cp,
    level: Math.round(x.m.level * 10) / 10,
    verdict: x.m.verdict,
    unlocked: x.m.max_spirit_level > 0,
    move_level: x.m.max_spirit_level,
    score: Math.round(x.maxHp),
    pct_of_best: Math.round((100 * x.maxHp) / topHp),
    need: x.m.max_spirit_level > 0 ? '' : 'Unlock Max Spirit',
  }));

  return {
    dynamax: dmax.length,
    gigantamax: gmaxCount,
    attack_levels: attLevels,
    guard_unlocked: guardUnlocked,
    spirit_unlocked: spiritUnlocked,
    gain_pct: below3 > 0 ? Math.round((gainSum / below3) * 10) / 10 : 0,
    attackers: attackers.length,
    attackers_below_3: below3,
    tanks,
    healers,
    power_table: {
      max: MAX_MOVE_POWER,
      gmax: GMAX_MOVE_POWER,
    },
  };
}

export function buildMegaSection(
  mons: MonModel[],
  dex: Dex,
  auxMap: Map<string, MonAux>,
): { priority: MegaPriorityEntry[]; boost: MegaBoostEntry[] } {
  const priority: MegaPriorityEntry[] = [];
  const boostByType = new Map<string, MegaBoostEntry>();

  const megas = mons
    .filter((m) => !isOutOfPlay(m) && (getAux(auxMap, m).mega_home || m.verdict === 'BUILD_MEGA') && m.mega_sid)
    .sort((a, b) => {
      const aUn = a.has_mega_unlocked ? 1 : 0;
      const bUn = b.has_mega_unlocked ? 1 : 0;
      return bUn - aUn || b.mega_level - a.mega_level || b.iv_pct - a.iv_pct;
    });

  for (const m of megas) {
    const form = spName(dex, m.mega_sid);
    const boostTypes = dex.megaBoostTypes(m.mega_sid);
    const tags: string[] = [];
    if (m.has_mega_unlocked) {
      tags.push(`Mega Lv${Math.max(1, m.mega_level)}`);
      if (m.mega_forms.length > 0 && (m.dex === 6 || m.dex === 150)) {
        const xy = m.mega_forms.map((f) => (f === 2 ? 'X' : f === 3 ? 'Y' : String(f))).join('/');
        tags.push(`Form ${xy}`);
      }
    } else tags.push('Ready to Mega');
    if (boostTypes.length > 0) tags.push(`boosts ${boostTypes.join(' / ')}`);

    priority.push({
      id: m.uid,
      form,
      mine: displaySpecies(m),
      cp: m.cp,
      iv: ivStr(m),
      iv_pct: m.iv_pct,
      tags,
    });

    const dps = Math.round((estimatedMegaDps(m, dex) ?? 0) * 10) / 10;
    for (const bt of boostTypes) {
      const cur = boostByType.get(bt);
      if (!cur || dps > cur.dps) {
        boostByType.set(bt, { type: bt, form, cp: m.cp, iv: ivStr(m), dps });
      }
    }
  }

  return {
    priority: priority.slice(0, 40),
    boost: RAID_USEFUL_TYPES.filter((t) => boostByType.has(t)).map((t) => boostByType.get(t)!),
  };
}

export function buildShowcase(mons: MonModel[], sizeCtx: SizeContext): ReportJson['showcase'] {
  const rows: ShowcaseRow[] = [];
  let xxlCount = 0;
  let accurateCount = 0;
  let activeContestCount = 0;
  let legacyUnknownCount = 0;

  for (const m of mons) {
    if (m.raw.size === 5) xxlCount++;
    if (m.in_contest) activeContestCount++;
    if (m.legacy_size_unknown) legacyUnknownCount++;
    const res = showcaseScore(sizeCtx, m);
    if (!res) continue;
    if (res.accurate) accurateCount++;
    rows.push({
      id: m.uid,
      species: displaySpecies(m),
      dex: m.dex,
      score: res.score,
      height_score: res.height_score,
      weight_score: res.weight_score,
      iv_score: res.iv_score,
      xxl_bonus: res.xxl_bonus,
      height: Number(m.raw.heightM || 0),
      weight: Number(m.raw.weightKg || 0),
      size: m.legacy_size_unknown ? 'Legacy?' : SIZE_LABELS[Number(m.raw.size || 0)] || 'Normal',
      size_code: Number(m.raw.size || 0),
      iv: ivStr(m),
      cp: m.cp,
      verdict: m.verdict,
      accurate: res.accurate,
      k: res.k,
      pct_of_max: Math.min(100, Math.round((100 * res.score) / 1178)),
      in_contest: m.in_contest,
      contest_end_ms: m.contest_end_ms,
      legacy_size_unknown: m.legacy_size_unknown,
    });
  }

  rows.sort((a, b) => Number(Boolean(b.in_contest)) - Number(Boolean(a.in_contest)) || b.score - a.score);
  const bySpMap = new Map<string, ShowcaseRow>();
  for (const r of rows) {
    if (!bySpMap.has(r.species)) bySpMap.set(r.species, r);
  }

  return {
    enabled: true,
    formula: 'Height(800) + Weight(150) + IV(50) + XXL Bonus(178)',
    max_score: 1178,
    size_table_ok: sizeCtx.ok,
    accurate_count: accurateCount,
    xxl_count: xxlCount,
    scored_count: rows.length,
    active_contest_count: activeContestCount,
    legacy_unknown_count: legacyUnknownCount,
    rows: rows.slice(0, 120),
    best_per_species: Array.from(bySpMap.values()).slice(0, 60),
  };
}

function lookFlags(m: MonModel, monsByDex: Map<number, MonModel[]>): [string[], string[]] {
  const triggers: string[] = [];
  const notes: string[] = [];
  if (m.iv_pct >= 93) triggers.push(`high IV (${m.iv_pct}%)`);
  if (m.level >= 30) triggers.push(`high level (L${m.level})`);
  if (m.is_shadow) triggers.push('Shadow');
  if (m.is_purified) triggers.push('Purified');
  if (m.has_third_move) triggers.push('3rd move unlocked');
  if (m.year !== null && m.year <= 2019) triggers.push(`old (${m.year})`);
  const gymTotal = m.battles_attacked + m.battles_defended;
  if (gymTotal >= 10) triggers.push(`${gymTotal} gym/raid battles`);
  if (m.pvp_battles >= 5) triggers.push(`${m.pvp_battles} PvP battles`);
  if (m.caught_in_party) triggers.push('caught in party');
  const peers = monsByDex.get(m.dex) || [];
  if (peers.filter((p) => !isOutOfPlay(p)).length === 0) {
    triggers.push('only copy of species');
    notes.push('Transferring this removes your last copy of this species.');
  }
  return [triggers, notes];
}

export function buildTransferBlock(mons: MonModel[], cfg: PogoConfig): ReportJson['transfer'] {
  const monsByDex = new Map<number, MonModel[]>();
  for (const m of mons) {
    const arr = monsByDex.get(m.dex) || [];
    arr.push(m);
    monsByDex.set(m.dex, arr);
  }

  const protectedCount = mons.filter((m) => m.verdict !== 'TRANSFER').length;
  const transferMons = mons.filter((m) => m.verdict === 'TRANSFER');

  const groupsMap = new Map<string, TransferGroup>();
  const lastLook: LastLookItem[] = [];

  for (const m of transferMons) {
    const spLabel = m.species ? cleanSpeciesName(m.species.speciesName) : `Dex #${m.dex}`;
    let g = groupsMap.get(spLabel);
    if (!g) {
      g = { species: spLabel, dex: m.dex, count: 0, search: String(m.dex), rows: [] };
      groupsMap.set(spLabel, g);
    }
    g.count++;
    const search = ingameSearch(m, spLabel);
    g.rows.push({
      id: m.uid,
      cp: m.cp,
      iv: ivStr(m),
      iv_pct: m.iv_pct,
      level: Math.round(m.level * 10) / 10,
      search,
      warn: m.warnings.join('; '),
    });

    const [triggers, notes] = lookFlags(m, monsByDex);
    if (triggers.length > 0) {
      const comparators = (monsByDex.get(m.dex) || [])
        .filter((k) => !isOutOfPlay(k))
        .sort((a, b) => b.iv_pct - a.iv_pct || b.cp - a.cp)
        .slice(0, 3)
        .map((k) => ({ id: k.uid, iv: ivStr(k), iv_pct: k.iv_pct, verdict: k.verdict }));
      lastLook.push({
        id: m.uid,
        species: spLabel,
        cp: m.cp,
        iv: ivStr(m),
        iv_pct: m.iv_pct,
        level: Math.round(m.level * 10) / 10,
        search,
        triggers,
        notes,
        kept_comparators: comparators,
      });
    }
  }

  const groups = Array.from(groupsMap.values())
    .map((g) => {
      const cpOr = Array.from(new Set(g.rows.map((r) => `cp${r.cp}`))).join(',');
      const dexPrefix = g.dex ? `${g.dex}&` : '';
      return {
        ...g,
        search: `!shiny&!lucky&!favorite&!4*&${dexPrefix}${cpOr}`,
      };
    })
    .sort((a, b) => b.count - a.count || a.species.localeCompare(b.species));

  const collisions: ReportJson['transfer']['collisions'] = {};
  const bySearch = new Map<string, MonModel[]>();
  for (const m of mons) {
    const spLabel = m.species ? cleanSpeciesName(m.species.speciesName) : `Dex #${m.dex}`;
    const key = ingameSearch(m, spLabel);
    const arr = bySearch.get(key) || [];
    arr.push(m);
    bySearch.set(key, arr);
  }
  for (const [k, arr] of bySearch.entries()) {
    if (arr.some((x) => x.verdict === 'TRANSFER') && arr.some((x) => x.verdict !== 'TRANSFER')) {
      collisions[k] = arr
        .filter((x) => x.verdict !== 'TRANSFER')
        .map((x) => ({ id: x.uid, iv: ivStr(x), iv_pct: x.iv_pct, verdict: x.verdict }));
    }
  }

  const triageCfg = cfg.review_triage;
  const confirmed = new Set(triageCfg.confirmed_transfer_ids || []);
  const keepPct = Number(triageCfg.keep_iv_pct ?? 90);
  const transferPct = Number(triageCfg.transfer_iv_pct ?? 70);

  const probably_keep: ReviewTriageItem[] = [];
  const probably_transfer: ReviewTriageItem[] = [];
  const uncertain: ReviewTriageItem[] = [];

  for (const m of mons) {
    if (m.verdict !== 'REVIEW') continue;
    const spLabel = displaySpecies(m);
    let bucket: ReviewTriageItem['bucket'] = 'uncertain';
    let advice = 'Decide manually based on your candy and team needs.';
    if (m.iv_pct >= keepPct || m.is_shadow) {
      bucket = 'probably_keep';
      advice = 'High IV or Shadow potential — worth holding unless crowded.';
    } else if (m.iv_pct <= transferPct) {
      bucket = 'probably_transfer';
      advice = 'Below IV threshold with a better copy or stronger role already covered.';
    }
    const item: ReviewTriageItem = {
      id: m.uid,
      species: spLabel,
      cp: m.cp,
      iv: ivStr(m),
      iv_pct: m.iv_pct,
      level: Math.round(m.level * 10) / 10,
      search: ingameSearch(m, spLabel),
      bucket,
      reasons: m.review_reasons.length ? m.review_reasons : [m.why_keep],
      advice,
      confirmed_transfer: confirmed.has(m.uid),
    };
    if (bucket === 'probably_keep') probably_keep.push(item);
    else if (bucket === 'probably_transfer') probably_transfer.push(item);
    else uncertain.push(item);
  }

  const mass_search_chunks = buildMassTransferChunks(transferMons, collisions, mons);

  // Features 2 & 10: Mutually Exclusive Safe Mass-Nuke Batches + 2x Transfer Candy Bin
  const RARE_CANDY_HOLD_DEX = new Set([
    113, 143, 147, 148, 149, 242, 246, 247, 248, 371, 372, 373, 374, 375, 376,
    440, 443, 444, 445, 446, 447, 448, 610, 611, 612, 633, 634, 635, 636, 637,
    704, 705, 706, 782, 783, 784, 808, 809, 885, 886, 887, 996, 997, 998,
  ]);
  const isDoubleCandyTarget = (m: MonModel) =>
    Boolean(
      m.species?.tags?.some((t) => t === 'legendary' || t === 'ultrabeast' || t === 'mythical') ||
        RARE_CANDY_HOLD_DEX.has(m.dex),
    );

  const waitDoubleCandyMons: MonModel[] = [];
  const commonJunkMons: MonModel[] = [];
  const redundantDupeMons: MonModel[] = [];

  for (const m of transferMons) {
    if (isDoubleCandyTarget(m)) {
      waitDoubleCandyMons.push(m);
    } else if (
      !m.is_shadow &&
      m.iv_pct < 67 &&
      m.level < 30 &&
      !(m.year !== null && m.year <= 2019) &&
      !m.has_third_move &&
      m.battles_attacked + m.battles_defended < 5
    ) {
      commonJunkMons.push(m);
    } else {
      redundantDupeMons.push(m);
    }
  }

  const STD_SAFE_GUARD =
    '!shiny&!lucky&!xxl&!xxs&!favorite&!4*&!dynamax&!gigantamax&!background&!#trade';
  const DOUBLE_CANDY_GUARD = '!shiny&!lucky&!4*&!favorite&!background';

  const topSpeciesSummary = (list: MonModel[]): string[] => {
    const counts = new Map<string, number>();
    for (const m of list) {
      const nm = m.species ? cleanSpeciesName(m.species.speciesName) : `Dex #${m.dex}`;
      counts.set(nm, (counts.get(nm) || 0) + 1);
    }
    return Array.from(counts.entries())
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 5)
      .map(([nm, n]) => `${nm} (${n})`);
  };

  const makeBatch = (
    key: SafeTransferBatch['key'],
    title: string,
    subtitle: string,
    safety_note: string,
    list: MonModel[],
    guard: string,
  ): SafeTransferBatch => {
    const batchChunks = buildSafeSearchChunks(list, mons, guard, 1950);
    const covered = batchChunks.reduce((s, c) => s + c.count, 0);
    return {
      key,
      title,
      subtitle,
      total: list.length,
      safety_note,
      chunks: batchChunks,
      excluded_collisions: Math.max(0, list.length - covered),
      sample_species: topSpeciesSummary(list),
    };
  };

  const safe_batches: SafeTransferBatch[] = [
    makeBatch(
      'common_junk',
      'Batch 1 · Zero-Regret 0★/1★ Trash',
      'Low IV (<67%), under Level 30, non-Shadow, non-legacy catches safe to grind right away.',
      'Guarded against Shiny, Lucky, 4★, XXL/XXS, Favorite, Dynamax, Background, and #trade.',
      commonJunkMons,
      STD_SAFE_GUARD,
    ),
    makeBatch(
      'wait_double_candy',
      'Batch 2 · Hold for 2× Transfer Candy Tuesday',
      'Surplus Legendaries, Ultra Beasts, Meltan & pseudo-legendary/rare XL families worth saving for 2× Candy Spotlight Hour.',
      'Tag #2xCandy now and transfer together during the next 2× Transfer Candy hour (note: turn on Expanded Group Transfer in Settings for Legendaries).',
      waitDoubleCandyMons,
      DOUBLE_CANDY_GUARD,
    ),
    makeBatch(
      'redundant_dupes',
      'Batch 3 · Redundant High-IV & Surplus Dupes',
      'Spare L30+, Shadows, and surplus mid/high-IV copies where you already hold strictly stronger specimens.',
      'Always double-check Last Look below before mass transferring high-level or Shadow dupes.',
      redundantDupeMons,
      STD_SAFE_GUARD,
    ),
  ];

  return {
    protected: protectedCount,
    total: transferMons.length,
    double_candy_count: waitDoubleCandyMons.length,
    groups,
    last_look: lastLook.slice(0, 60),
    collisions,
    mass_search_chunks,
    safe_batches,
    review_triage: {
      enabled: triageCfg.enabled !== false,
      probably_keep,
      probably_transfer,
      uncertain,
    },
  };
}

function gradeLetter(pct: number): string {
  if (pct >= 93) return 'A+';
  if (pct >= 88) return 'A';
  if (pct >= 82) return 'A-';
  if (pct >= 76) return 'B+';
  if (pct >= 70) return 'B';
  if (pct >= 64) return 'B-';
  if (pct >= 58) return 'C+';
  if (pct >= 52) return 'C';
  if (pct >= 45) return 'C-';
  if (pct >= 35) return 'D';
  return 'F';
}

function ownerIndex(mons: MonModel[], dex: Dex) {
  const bySid = new Map<string, MonModel[]>();
  const undecidedBySid = new Map<string, MonModel[]>();

  for (const m of mons) {
    if (!m.species || m.verdict === 'TRANSFER' || m.verdict === 'TRADE') continue;
    const target = m.verdict === 'REVIEW' ? undecidedBySid : bySid;
    const sid = m.species.speciesId;
    const list = target.get(sid) || [];
    list.push(m);
    target.set(sid, list);
  }
  return { bySid, undecidedBySid };
}

function copyBrief(m: MonModel, pct?: number): WishlistCopyBrief {
  return {
    id: m.uid,
    species: m.species ? cleanSpeciesName(m.species.speciesName) : undefined,
    iv: ivStr(m),
    iv_pct: m.iv_pct,
    cp: m.cp,
    level: Math.round(m.level * 10) / 10,
    shadow: m.is_shadow,
    pct,
    dynamax: m.is_dynamax || m.is_gigantamax,
    max_level: m.max_attack_level,
    mega_level: m.mega_level,
    unlocked: m.has_mega_unlocked,
  };
}

function buildWishlistRaid(
  dex: Dex,
  owners: ReturnType<typeof ownerIndex>,
  raidTeams: RaidTeamTypeBlock[],
  coverageList: ReportJson['coverage'],
): ReportJson['grade']['wishlist_all']['raid'] {
  const out: ReportJson['grade']['wishlist_all']['raid'] = {};
  const covMap = new Map(coverageList.map((c) => [c.type, c]));

  for (const t of RAID_USEFUL_TYPES) {
    const rt = raidTeams.find((r) => r.type === t);
    const cov = covMap.get(t);
    const team = (rt?.entries || [])
      .filter((e) => e.slot === 'team')
      .map((e) => ({ name: e.name, dps: e.dps, iv: e.iv, shadow: e.shadow }));
    const bestHave = team.reduce((mx, e) => Math.max(mx, e.dps), 0);
    const weakest = team.length >= 6 ? team.reduce((mn, e) => Math.min(mn, e.dps), Infinity) : 0;
    const ranked = dex.raidRankings.get(t) || [];
    const topSid = ranked[0]?.[0] || '';
    const topDps = Math.round(refDps(dex, dex.raidRankings, t, true) * 100) / 100 || 1;
    const topSpecies = spName(dex, topSid, t);

    const rows: WishlistRow[] = ranked.slice(0, 10).map(([sid, coeff], i) => {
      const sp = dex.byId.get(sid);
      const perfDps = sp ? (sp.baseStats.atk + 15) * 0.7903 * coeff * 1.15 : topDps * 0.9;
      const ownedList = owners.bySid.get(sid) || [];
      const reviewList = owners.undecidedBySid.get(sid) || [];
      let status: WishlistRow['status'] = 'HUNT';
      let best: WishlistCopyBrief | null = null;
      const why: string[] = [];

      if (ownedList.length > 0) {
        const b = [...ownedList].sort((a, b) => b.iv_pct - a.iv_pct || b.cp - a.cp)[0];
        best = copyBrief(b, Math.round(b.iv_pct));
        if (b.iv_pct >= 89) {
          status = 'HAVE';
          why.push(`Strong copy owned (${ivStr(b)}, ${b.iv_pct}%).`);
        } else {
          status = 'UPGRADE';
          why.push(`Owned (${b.iv_pct}% IV) — higher IV upgrade worth catching.`);
        }
      } else if (reviewList.length > 0) {
        const b = [...reviewList].sort((a, b) => b.iv_pct - a.iv_pct)[0];
        best = copyBrief(b, b.iv_pct);
        status = 'DECIDE';
        why.push('Owned in REVIEW — settle verdict first.');
      } else {
        why.push(`Ranked #${i + 1} ${t} raid attacker.`);
      }

      const tags = (sp?.tags || []).filter((x) => ['legendary', 'mythical', 'ultrabeast'].includes(x));

      return {
        rank: i + 1,
        species: sp ? cleanSpeciesName(sp.speciesName) : sid,
        sid,
        status,
        best,
        why,
        tags,
        dps: Math.round(perfDps * 10) / 10,
        pct_of_top: Math.round((100 * perfDps) / topDps),
        fixes_gap: (cov?.usable ?? 0) < 3,
      };
    });

    const usable = cov?.usable ?? 0;
    const status: 'OK' | 'THIN' | 'GAP' = usable >= 3 ? 'OK' : usable > 0 ? 'THIN' : 'GAP';
    out[t] = {
      type: t,
      usable,
      need: 3,
      status,
      team,
      best_have: Math.round(bestHave * 10) / 10,
      weakest: Math.round(weakest * 10) / 10,
      top_species: topSpecies,
      top_dps: Math.round(topDps * 10) / 10,
      have_pct: Math.min(100, Math.round((100 * bestHave) / topDps)),
      rows,
    };
  }
  return out;
}

function buildWishlistPvp(
  dex: Dex,
  owners: ReturnType<typeof ownerIndex>,
  caps: number[],
): ReportJson['grade']['wishlist_all']['pvp'] {
  return caps.map((cap) => {
    const rows: WishlistRow[] = (dex.pvpRows.get(cap) || []).slice(0, 10).map(([sid, sc], i) => {
      const baseSid = sid.replace(/_shadow$/, '');
      const sp = dex.byId.get(baseSid) || dex.byId.get(sid);
      const isSh = sid.endsWith('_shadow');
      const owned = (owners.bySid.get(baseSid) || []).filter((m) => !isSh || m.is_shadow);
      const rev = (owners.undecidedBySid.get(baseSid) || []).filter((m) => !isSh || m.is_shadow);

      let status: WishlistRow['status'] = 'HUNT';
      let best: WishlistCopyBrief | null = null;
      const why: string[] = [];

      if (owned.length > 0) {
        const eligible = owned.filter((m) => m.pvp.some((p) => p.cap === cap && p.eligible));
        const pick = (eligible.length ? eligible : owned).sort((a, b) => b.iv_pct - a.iv_pct)[0];
        const pEntry = pick.pvp.find((p) => p.cap === cap);
        best = { ...copyBrief(pick), iv_rank: pEntry?.iv_rank };
        if (eligible.length > 0 && pEntry && (cap >= 10000 || pEntry.iv_rank <= 50)) {
          status = 'HAVE';
          why.push(`Have eligible build (IV rank #${pEntry.iv_rank}).`);
        } else {
          status = 'UPGRADE';
          why.push('Owned copy is over cap or outside top 50 PvP IV rank.');
        }
      } else if (rev.length > 0) {
        best = copyBrief(rev[0]);
        status = 'DECIDE';
        why.push('Owned in REVIEW — check before transferring.');
      } else {
        why.push(`Meta rank #${i + 1} in ${LEAGUE_NAMES[cap] || cap}.`);
      }

      return {
        rank: i + 1,
        species: sp ? cleanSpeciesName(sp.speciesName) : sid,
        sid,
        status,
        best,
        why,
        tags: [],
        score: Math.round(sc * 10) / 10,
        shadow: isSh,
      };
    });
    return { league: LEAGUE_NAMES[cap] || `${cap}`, cap, rows };
  });
}

function buildWishlistMega(
  dex: Dex,
  owners: ReturnType<typeof ownerIndex>,
  cfg?: PogoConfig,
): ReportJson['grade']['wishlist_all']['mega'] {
  const out: ReportJson['grade']['wishlist_all']['mega'] = {};
  const gate = { minIvPct: cfg?.mega?.min_iv_pct, minAtkIv: cfg?.mega?.min_atk_iv };
  for (const t of RAID_USEFUL_TYPES) {
    const ranked = dex.megaRankings.get(t) || [];
    let ownedCount = 0;
    const rows: WishlistRow[] = ranked.slice(0, 6).map(([megaSid], i) => {
      const base = megaBaseSid(megaSid);
      const sp = dex.byId.get(megaSid);
      // Every kept Pokémon of this family (the base Pokémon AND its pre-evolutions) is judged for this exact form.
      const familySids = new Set<string>([base]);
      for (const sid of [...owners.bySid.keys(), ...owners.undecidedBySid.keys()]) {
        if (sid !== base && dex.familyMegaInfo(sid).includes(megaSid)) familySids.add(sid);
      }
      const familyOwned = (map: Map<string, MonModel[]>) =>
        Array.from(familySids)
          .flatMap((sid) => map.get(sid) || [])
          .filter((m) => !m.is_shadow);
      const judged = familyOwned(owners.bySid)
        .map((m) => ({ m, st: assessMegaForm(m, megaSid, dex, gate) }))
        .sort(
          (x, y) =>
            MEGA_INVEST_ORDER[x.st.status] - MEGA_INVEST_ORDER[y.st.status] ||
            y.m.mega_level - x.m.mega_level ||
            y.m.iv_pct - x.m.iv_pct ||
            y.m.cp - x.m.cp,
        );
      const rev = familyOwned(owners.undecidedBySid);
      let status: WishlistRow['status'] = 'HUNT';
      let best: WishlistCopyBrief | null = null;
      const why: string[] = [];

      if (judged.length > 0) {
        const { m: pick, st } = judged[0];
        best = copyBrief(pick);
        // HAVE means a Pokémon that has REALLY Mega Evolved into this form. An ordinary specimen never counts, however good its IVs.
        if (st.status === 'UNLOCKED' || st.status === 'ACTIVE') {
          ownedCount++;
          status = 'HAVE';
          why.push(`Mega Lv${Math.max(1, pick.mega_level)}.`);
        } else if (st.status === 'NEEDS_EVOLVE') {
          status = 'EVOLVE FIRST';
          why.push(`${st.evidence}; then its first Mega Evolution.`);
        } else if (st.status === 'NEEDS_FIRST_MEGA' || st.status === 'FORM_UNCONFIRMED') {
          status = 'CANDIDATE';
          why.push(`${st.evidence}.`);
        } else {
          status = 'UPGRADE';
          why.push('Only a low-IV copy is owned: catch a better Mega base.');
        }
      } else if (rev.length > 0) {
        best = copyBrief(rev[0]);
        status = 'DECIDE';
        why.push('Copy sits in REVIEW.');
      } else {
        why.push(`Top ${t} Mega boost candidate.`);
      }

      return {
        rank: i + 1,
        species: sp ? cleanSpeciesName(sp.speciesName) : megaSid,
        sid: megaSid,
        status,
        best,
        why,
        tags: [],
        boosts: dex.megaBoostTypes(megaSid),
      };
    });
    out[t] = { type: t, rows, owned: ownedCount };
  }
  return out;
}

function buildWishlistMax(
  dex: Dex,
  owners: ReturnType<typeof ownerIndex>,
  maxTeams: MaxTeamTypeBlock[],
): ReportJson['grade']['wishlist_all']['max'] {
  const out: ReportJson['grade']['wishlist_all']['max'] = {};
  for (const t of MAX_BATTLE_TYPES) {
    const mt = maxTeams.find((x) => x.type === t);
    const team = (mt?.entries || []).map((e) => ({
      id: e.id,
      name: e.name,
      cp: e.cp,
      dps: e.dps,
      iv: e.iv,
    }));
    const bestHave = team[0]?.dps ?? 0;
    const topDps = Math.round(refDps(dex, dex.maxRankings, t, false) * 100) / 100 || 1;
    const ranked = dex.maxRankings.get(t) || [];
    const rows: WishlistRow[] = ranked.slice(0, 6).map(([sid], i) => {
      const sp = dex.byId.get(sid);
      const ownedDmax = (owners.bySid.get(sid) || []).filter((m) => m.is_dynamax || m.is_gigantamax);
      const ownedPlain = owners.bySid.get(sid) || [];
      let status: WishlistRow['status'] = 'HUNT';
      let best: WishlistCopyBrief | null = null;
      const why: string[] = [];

      if (ownedDmax.length > 0) {
        const pick = [...ownedDmax].sort((a, b) => b.iv_pct - a.iv_pct)[0];
        best = copyBrief(pick);
        if (pick.iv_pct >= 80) {
          status = 'HAVE';
          why.push('Dynamax attacker owned.');
        } else {
          status = 'UPGRADE';
          why.push('Owned Dynamax copy has low IV.');
        }
      } else if (ownedPlain.length > 0) {
        best = copyBrief(ownedPlain[0]);
        status = 'NO DYNAMAX';
        why.push('Only non-Dynamax copies owned.');
      } else {
        why.push(`Top ${t} Max attacker.`);
      }

      return {
        rank: i + 1,
        species: sp ? cleanSpeciesName(sp.speciesName) : sid,
        sid,
        status,
        best,
        why,
        tags: [],
        gmax: Boolean(sp && dex.gmaxType.get(sp.dex) === t),
      };
    });

    out[t] = {
      type: t,
      rows,
      team,
      best_have: Math.round(bestHave * 10) / 10,
      top_dps: Math.round(topDps * 10) / 10,
      have_pct: Math.min(100, Math.round((100 * bestHave) / topDps)),
    };
  }
  return out;
}

function buildHoldSummary(mons: MonModel[], auxMap: Map<string, MonAux>): HoldBucket[] {
  const counts: Record<string, number> = {
    build: 0,
    mega_reserve: 0,
    variant: 0,
    protect_other: 0,
    trade: 0,
    review: 0,
    transfer: 0,
  };
  for (const m of mons) {
    if (m.verdict === 'TRANSFER') counts.transfer++;
    else if (m.verdict === 'TRADE') counts.trade++;
    else if (m.verdict === 'REVIEW') counts.review++;
    else if (m.verdict.startsWith('BUILD_')) counts.build++;
    else if (getAux(auxMap, m).mega_home) counts.mega_reserve++;
    else if (m.variant_keep) counts.variant++;
    else counts.protect_other++;
  }
  return Object.entries(HOLD_LABELS)
    .filter(([key]) => key !== 'review' || counts.review > 0)
    .map(([key, [label, explain, lever]]) => ({
      key,
      label,
      explain,
      lever,
      count: counts[key] || 0,
    }));
}

export function computeGradeAndDetails(
  mons: MonModel[],
  reportMons: ReportMon[],
  dex: Dex,
  caps: number[],
  cups: Record<string, CupDef>,
  teams: LeagueTeamsBlock[],
  cupTeams: Record<string, LeagueTeamsBlock>,
  raidTeams: RaidTeamTypeBlock[],
  maxTeams: MaxTeamTypeBlock[],
  megaSection: { priority: MegaPriorityEntry[]; boost: MegaBoostEntry[] },
  coverage: ReportJson['coverage'],
  bagResources?: BagResources,
  curatedMegas?: CuratedMegaTypeRow[],
  cfg?: PogoConfig,
  ledger?: Ledger,
): ReportJson['grade'] {
  let raidWeightSum = 0;
  let raidWeighted = 0;
  for (const c of coverage) {
    const imp = GRADE_TYPE_IMPORTANCE[c.type] ?? 1.0;
    const pts = c.usable >= 3 ? 1.0 : c.usable === 2 ? 0.7 : c.usable === 1 ? 0.4 : 0.0;
    raidWeightSum += imp;
    raidWeighted += imp * pts;
  }
  const raidPct = raidWeightSum > 0 ? Math.round((1000 * raidWeighted) / raidWeightSum) / 10 : 0;

  const stdLeagues = teams.filter((t) => caps.includes(t.cap));
  const maxTeamsTotal = Math.max(1, stdLeagues.length * 5);
  const actualTeamsTotal = stdLeagues.reduce((s, t) => s + Math.min(5, t.teams.length), 0);
  const teamVarietyPct = (100 * actualTeamsTotal) / maxTeamsTotal;

  const pvpBuilds = reportMons.filter((m) => m.verdict === 'BUILD_PVP');
  let compSum = 0;
  for (const b of pvpBuilds) {
    if (b.build_status === 'Ready') compSum += 1.0;
    else if (b.build_status === 'Usable (not optimal)') compSum += 0.9;
    else if (b.build_status === 'Needs power-up') compSum += 0.85;
    else if (b.build_status === 'Needs TM' || b.build_status === 'Needs second charged move') compSum += 0.8;
    else if (b.build_status === 'Needs evolution') compSum += 0.65;
    else if (b.build_status === 'Needs Elite TM') compSum += 0.4;
    else compSum += 0.5;
  }
  const completionPct = pvpBuilds.length > 0 ? (100 * compSum) / pvpBuilds.length : 0;
  const pvpPct = Math.round((teamVarietyPct * 0.6 + completionPct * 0.4) * 10) / 10;

  const coveredMegaTypes = new Set<string>();
  for (const p of megaSection.priority) {
    for (const tag of p.tags) {
      if (tag.startsWith('boosts ')) {
        tag.slice(7).split('/').map((x) => x.trim()).filter(Boolean).forEach((x) => coveredMegaTypes.add(x));
      }
    }
  }
  const megaPct = Math.round((1000 * coveredMegaTypes.size) / RAID_USEFUL_TYPES.length) / 10;
  const coveredMaxTypes = maxTeams.filter((t) => t.entries.length > 0).length;
  const maxPct = Math.round((1000 * coveredMaxTypes) / MAX_BATTLE_TYPES.length) / 10;

  const hundos = mons.filter((m) => m.iv_pct >= 100 && m.verdict !== 'TRANSFER');
  const uniqueSpecies = new Set(mons.filter((m) => m.verdict !== 'TRANSFER').map((m) => m.dex)).size;
  const anchors = reportMons
    .filter((r) => r.verdict !== 'TRANSFER' && r.pvp.some((p) => p.eligible && p.iv_rank <= 10))
    .slice(0, 40);
  const hundoPct = Math.min(100, Math.round((100 * hundos.length) / 25));
  const speciesPct = Math.min(100, Math.round((100 * uniqueSpecies) / 300));
  const anchorPct = Math.min(100, Math.round((100 * anchors.length) / 30));
  const depthPct = Math.round((hundoPct * 0.35 + speciesPct * 0.35 + anchorPct * 0.3) * 10) / 10;

  const overall =
    Math.round(
      (raidPct * GRADE_WEIGHTS.raid_coverage +
        pvpPct * GRADE_WEIGHTS.pvp_readiness +
        megaPct * GRADE_WEIGHTS.mega_coverage +
        maxPct * GRADE_WEIGHTS.max_battle +
        depthPct * GRADE_WEIGHTS.collection_depth) *
        10,
    ) / 10;

  const components: Record<string, GradeComponent> = {
    raid_coverage: {
      pct: raidPct,
      weight: Math.round(GRADE_WEIGHTS.raid_coverage * 100),
      weighted: Math.round(raidPct * GRADE_WEIGHTS.raid_coverage * 10) / 10,
      explain: `${coverage.filter((c) => c.usable >= 3).length} of ${coverage.length} raid types have 3+ usable attackers.`,
    },
    pvp_readiness: {
      pct: pvpPct,
      weight: Math.round(GRADE_WEIGHTS.pvp_readiness * 100),
      weighted: Math.round(pvpPct * GRADE_WEIGHTS.pvp_readiness * 10) / 10,
      explain: `60% team variety (${actualTeamsTotal}/${maxTeamsTotal} teams) + 40% finished builds (${Math.round(completionPct)}%).`,
    },
    mega_coverage: {
      pct: megaPct,
      weight: Math.round(GRADE_WEIGHTS.mega_coverage * 100),
      weighted: Math.round(megaPct * GRADE_WEIGHTS.mega_coverage * 10) / 10,
      explain: `Megas boost ${coveredMegaTypes.size} of ${RAID_USEFUL_TYPES.length} raid types.`,
    },
    max_battle: {
      pct: maxPct,
      weight: Math.round(GRADE_WEIGHTS.max_battle * 100),
      weighted: Math.round(maxPct * GRADE_WEIGHTS.max_battle * 10) / 10,
      explain: `Dynamax/G-Max attackers cover ${coveredMaxTypes} of ${MAX_BATTLE_TYPES.length} types.`,
    },
    collection_depth: {
      pct: depthPct,
      weight: Math.round(GRADE_WEIGHTS.collection_depth * 100),
      weighted: Math.round(depthPct * GRADE_WEIGHTS.collection_depth * 10) / 10,
      explain: `${hundos.length} hundos, ${uniqueSpecies} distinct species, and ${anchors.length} PvP top-10 IV anchors.`,
    },
  };

  const owners = ownerIndex(mons, dex);
  const raidWish = buildWishlistRaid(dex, owners, raidTeams, coverage);
  const pvpWish = buildWishlistPvp(dex, owners, caps);
  const megaWish = buildWishlistMega(dex, owners, cfg);
  const maxWish = buildWishlistMax(dex, owners, maxTeams);

  const flexByType = new Map<string, ReportJson['grade']['sections']['raid'][0]['flex']>();
  for (const t of RAID_USEFUL_TYPES) flexByType.set(t, []);
  for (const m of mons) {
    if (isOutOfPlay(m) || !m.species) continue;
    for (const d of dex.descendants(m.species.speciesId)) {
      for (const t of RAID_USEFUL_TYPES) {
        if (t === m.raid_type) continue;
        const hit = dex.raidPos.get(t)?.get(d);
        if (!hit || hit[0] > 12) continue;
        const ref = refDps(dex, dex.raidRankings, t, true) || 1;
        const est = (dex.byId.get(d)!.baseStats.atk + m.a) * 0.7903 * hit[1];
        const pct = Math.round((100 * est) / ref);
        if (pct >= 65) {
          flexByType.get(t)!.push({
            id: m.uid,
            name: displaySpecies(m),
            to: d !== m.species.speciesId ? spName(dex, d) : '',
            iv: ivStr(m),
            level: Math.round(m.level * 10) / 10,
            verdict: m.verdict,
            shadow: m.is_shadow,
            assigned: m.raid_type || m.role,
            assigned_score: m.raid_dps || null,
            score: Math.round(est * 10) / 10,
            pct,
          });
        }
      }
    }
  }

  const raidSections: ReportJson['grade']['sections']['raid'] = RAID_USEFUL_TYPES.map((t) => {
    const rw = raidWish[t];
    const rt = raidTeams.find((x) => x.type === t);
    const fillPicks = mons
      .filter((m) => !isOutOfPlay(m) && m.raid_type === t && m.level < 25)
      .sort((a, b) => b.raid_dps - a.raid_dps)
      .slice(0, 3)
      .map((m) => ({
        name: displaySpecies(m),
        cp: m.cp,
        level: Math.round(m.level * 10) / 10,
        iv: ivStr(m),
        dps: Math.round(m.raid_dps * 10) / 10,
        dust: 31000,
        evolve_to: m.evolve_to || '',
      }));
    const flex = (flexByType.get(t) || []).sort((a, b) => b.pct - a.pct).slice(0, 5);
    const teamDpsList = rw.team.map((e) => e.dps);
    const avgTeamDps = teamDpsList.length
      ? Math.round((teamDpsList.reduce((s, v) => s + v, 0) / teamDpsList.length) * 10) / 10
      : 0;
    return {
      type: t,
      status: rw.status,
      usable: rw.usable,
      need: 3,
      team: rt?.entries || [],
      fix_queue: rt?.fix_queue || [],
      status_counts: rt?.status_counts,
      view_a: rt?.view_a,
      view_b: rt?.view_b,
      mega_candidates_not_unlocked: rt?.mega_candidates_not_unlocked,
      after_powerup: rt?.after_powerup,
      after_investment: rt?.after_investment,
      mega: rt?.mega || null,
      mega_candidate: rt?.mega_candidate,
      best_dps: rw.best_have,
      top_species: rw.top_species,
      top_dps: rw.top_dps,
      strength_pct: rw.have_pct,
      avg_team_dps: avgTeamDps,
      letter: gradeLetter(rw.have_pct),
      fill_picks: fillPicks,
      flex,
      wish: rw.rows.filter((r) => r.status !== 'HAVE').slice(0, 5),
    };
  });

  const monByUid = new Map(mons.map((m) => [m.uid, m]));
  const pvpSections: ReportJson['grade']['sections']['pvp'] = [
    ...teams.map((blk) => {
      const rel = reportMons.filter((r) => {
        if (OUT_OF_PLAY.has(r.verdict) || r.verdict !== 'BUILD_PVP') return false;
        if (r.role.startsWith(blk.league)) return true;
        const m = monByUid.get(r.id);
        return Boolean(
          m?.best_pvp &&
            m.best_pvp.cap === blk.cap &&
            m.pvp.some(
              (p) => p.cap === blk.cap && p.eligible && p.sid === m.best_pvp!.sid && p.species_rank <= 200,
            ),
        );
      });
      const pw = pvpWish.find((w) => w.cap === blk.cap);
      const teamPct = Math.round((100 * Math.min(5, blk.teams.length)) / 5);
      const bestG = blk.teams[0]?.cohesion?.grade || gradeLetter(teamPct);
      return {
        league: blk.league,
        cap: blk.cap,
        is_cup: false,
        distinct_teams: blk.teams.length,
        team_score_pct: teamPct,
        completion_pct: Math.round(completionPct),
        best_grade: bestG,
        threat_source: blk.threat_source,
        threat_note: blk.threat_note,
        meta_pool_size: blk.meta_pool_size,
        recommendation_notes: blk.recommendation_notes,
        candidate_diagnostics: blk.candidate_diagnostics,
        search_diagnostics: blk.search_diagnostics,
        teams: blk.teams,
        alternative_builds: blk.alternative_builds,
        builds: rel.slice(0, 20).map((b) => ({
          id: b.id,
          species: b.species,
          cp: b.cp,
          iv: b.iv,
          role: b.role,
          status: b.build_status || 'Unknown',
          needs: b.needs_moves || [],
          needs_second_move: Boolean(b.needs_second_move) || b.build_status === 'Needs second charged move',
          search: b.search,
        })),
        wish: (pw?.rows || []).slice(0, 10),
      };
    }),
    ...Object.entries(cupTeams).map(([cupKey, blk]) => ({
      league: blk.league || cupKey,
      cap: blk.cap,
      is_cup: true,
      distinct_teams: blk.teams.length,
      team_score_pct: Math.round((100 * Math.min(5, blk.teams.length)) / 5),
      completion_pct: 100,
      best_grade: blk.teams[0]?.cohesion?.grade || 'B',
      threat_source: blk.threat_source,
      threat_note: blk.threat_note,
      meta_pool_size: blk.meta_pool_size,
      recommendation_notes: blk.recommendation_notes,
      candidate_diagnostics: blk.candidate_diagnostics,
      search_diagnostics: blk.search_diagnostics,
      teams: blk.teams,
      alternative_builds: blk.alternative_builds,
      builds: reportMons
        .filter((r) => {
          if (r.verdict !== 'BUILD_PVP') return false;
          if (r.role.toLowerCase().includes(cupKey)) return true;
          const m = monByUid.get(r.id);
          return Boolean(
            m?.best_pvp &&
              m.best_pvp.cap === blk.cap &&
              m.cup_pvp.some(
                (c) => c.cup === cupKey && c.eligible && c.sid === m.best_pvp!.sid && c.species_rank <= 200,
              ),
          );
        })
        .slice(0, 15)
        .map((b) => ({
          id: b.id,
          species: b.species,
          cp: b.cp,
          iv: b.iv,
          role: b.role,
          status: b.build_status || 'Unknown',
          needs: b.needs_moves || [],
          needs_second_move: Boolean(b.needs_second_move) || b.build_status === 'Needs second charged move',
          search: b.search,
        })),
      wish: [],
    })),
  ];

  const megaSections: ReportJson['grade']['sections']['mega'] = {
    covered: coveredMegaTypes.size,
    total: RAID_USEFUL_TYPES.length,
    priority: megaSection.priority,
    curated: curatedMegas,
    types: RAID_USEFUL_TYPES.map((t) => {
      const forms = megaSection.priority
        .filter((p) => p.tags.some((tg) => tg.includes(t)))
        .map((p) => p.form);
      const all = megaWish[t]?.rows || [];
      return {
        type: t,
        covered: forms.length > 0,
        forms,
        wish: all.filter((r) => r.status !== 'HAVE').slice(0, 5),
        all,
      };
    }),
  };

  const maxSections: ReportJson['grade']['sections']['max'] = {
    covered: coveredMaxTypes,
    total: MAX_BATTLE_TYPES.length,
    types: MAX_BATTLE_TYPES.map((t) => {
      const mw = maxWish[t];
      return {
        type: t,
        covered: mw.team.length > 0,
        have_pct: mw.have_pct,
        team: mw.team,
        wish: mw.rows.filter((r) => r.status !== 'HAVE').slice(0, 5),
        all: mw.rows,
      };
    }),
  };

  const hundoMap = new Map<string, number>();
  for (const h of hundos) {
    const n = displaySpecies(h);
    hundoMap.set(n, (hundoMap.get(n) || 0) + 1);
  }
  const hundoList = Array.from(hundoMap.entries())
    .map(([species, count]) => ({ species, count }))
    .sort((a, b) => b.count - a.count || a.species.localeCompare(b.species));

  const gapSet = new Set(coverage.filter((c) => c.status === 'GAP').map((c) => c.type));
  const hasBuildAction = (r: ReportMon): boolean =>
    r.cost_dust > 0 ||
    r.cost_candy > 0 ||
    r.cost_xl > 0 ||
    Boolean(r.needs_second_move) ||
    r.build_status === 'Needs second charged move' ||
    (r.needs_moves?.length || 0) > 0 ||
    (r.needs_elite_moves?.length || 0) > 0 ||
    Boolean(r.evolve_to);

  const bundles = new Map<string, CostBundle>();
  const families = new Map<string, string[]>();
  const allLevelThese: LevelTheseItem[] = reportMons
    .filter((r) => r.verdict.startsWith('BUILD_') && hasBuildAction(r))
    .map((r) => {
      const m = monByUid.get(r.id);

      // Raid coverage gap bonus applies ONLY to PvE Raid / Mega builds (never PvP or Gym)
      let isGap = '';
      if (r.verdict === 'BUILD_RAID' && r.raid_type && gapSet.has(r.raid_type)) {
        isGap = r.raid_type;
      } else if (r.verdict === 'BUILD_MEGA') {
        const boosts = m?.mega_sid ? dex.megaBoostTypes(m.mega_sid) : [];
        if (r.mega_type && gapSet.has(r.mega_type)) isGap = r.mega_type;
        else {
          const boostedGap = boosts.find((bt) => gapSet.has(bt));
          if (boostedGap) isGap = boostedGap;
        }
      }

      // Value-based priority: marginal gain over current role floor divided by scarcity-weighted resource cost,
      // with shared action merging (e.g. Mega + Raid, ML + Raid) and explicit advisor warnings.
      const formatTmTyped = (t: { name: string; slot: 'fast' | 'charged'; elite: boolean }) =>
        `${t.elite ? 'Elite ' : ''}${t.slot === 'fast' ? 'Fast' : 'Charged'} TM: ${t.name}`;
      const typedNeeds = r.needs_typed || [];
      const item: LevelTheseItem = {
        id: r.id,
        species: r.species,
        verdict: r.verdict,
        role: r.role,
        cp: r.cp,
        iv: r.iv,
        level: r.level,
        power_up_to: r.power_up_to,
        evolve_to: r.evolve_to,
        gap_fix: isGap,
        impact: 50,
        cost: { dust: r.cost_dust, candy: r.cost_candy, xl: r.cost_xl },
        moves: r.moves,
        tm_needed:
          typedNeeds.length > 0
            ? typedNeeds.map(formatTmTyped)
            : [
                ...(r.needs_moves || []),
                ...(r.needs_elite_moves || []).map((mv) => `${mv} (Elite)`),
              ],
        tm_typed: typedNeeds,
        needs_second_move: Boolean(r.needs_second_move) || r.build_status === 'Needs second charged move',
        why: [r.why, r.status_reason || ''].filter(Boolean),
        search: r.search,
      };
      const bundle = costBundleFor(item, m, r, dex);
      const evalPri = computeValueBasedPriority({
        r,
        mon: m,
        bundle,
        dex,
        cfg: cfg!,
        raidTeams,
        maxTeams,
        teams,
        gapSet,
        ledger,
      });
      item.impact = evalPri.impact;
      item.shared_roles = evalPri.sharedRoles;
      item.gain_pct = evalPri.marginalGainPct;
      item.weakest_in_role = evalPri.weakestInRole;
      item.advisor_messages = evalPri.advisorMessages;

      if (ledger) {
        const fams = familyKeysFor(m, dex);
        bundles.set(item.id, bundle);
        families.set(item.id, fams);
        // Carried in the report so the browser can re-run the SAME allocation when you change the order
        item.cost_bundle = bundle;
        item.family_keys = fams;
      }
      return item;
    });

  const sortedByImpact = allLevelThese.sort(
    (a, b) => b.impact - a.impact || a.cost.dust - b.cost.dust,
  );

  // Allocate the ranked queue ONE AFTER ANOTHER: what an earlier investment uses is gone for the next one.
  if (ledger) {
    const results = allocateQueue(
      sortedByImpact.map((it) => ({ id: it.id, cost: bundles.get(it.id)!, familyKeys: families.get(it.id) || [] })),
      ledger,
      { allowRareCandy: Boolean(cfg?.allow_rare_candy_substitute) },
    );
    const byId = new Map(reportMons.map((rm) => [rm.id, rm]));
    sortedByImpact.forEach((it, i) => {
      const res = results[i];
      it.affordability = res;
      // READY = proven; CHECK = nothing known is short but something is unknown (never claimed as ready)
      it.can_build_now = res.status === 'READY' ? true : res.status === 'CHECK' ? undefined : false;
      it.blockers = affordabilityBlockers(res);
      const rm = byId.get(it.id);
      if (rm) {
        rm.build_ready_now = res.status === 'READY';
        rm.build_blockers = it.blockers;
        rm.build_affordability = res.status;
      }
    });
  }
  const readySlice = sortedByImpact.filter((x) => x.can_build_now !== false).slice(0, 35);
  const blockedSlice = sortedByImpact.filter((x) => x.can_build_now === false).slice(0, 25);
  const levelThese: LevelTheseItem[] = [...readySlice, ...blockedSlice];

  const formatTmSummary = (r: ReportMon) =>
    (r.needs_typed || []).length > 0
      ? (r.needs_typed || [])
          .map((t) => `${t.elite ? 'Elite ' : ''}${t.slot === 'fast' ? 'Fast' : 'Charged'} TM: ${t.name}`)
          .join(' · ')
      : [...(r.needs_moves || []), ...(r.needs_elite_moves || []).map((mv) => `${mv} (Elite)`)].join(', ');

  const regularTm = reportMons
    .filter(
      (r) =>
        r.verdict.startsWith('BUILD_') &&
        (r.build_status === 'Needs TM' ||
          (r.build_status === 'Needs second charged move' && (r.needs_typed?.length || 0) > 0)),
    )
    .slice(0, 20)
    .map((r) => ({
      id: r.id,
      species: r.species,
      needs: formatTmSummary(r),
      needs_typed: r.needs_typed || [],
      needs_second_move: Boolean(r.needs_second_move) || r.build_status === 'Needs second charged move',
      role: r.role,
      cp: r.cp,
      iv: r.iv,
      level: r.level,
      search: r.search,
      moves: r.moves,
    }));

  const eliteWorth = reportMons
    .filter((r) => r.verdict === 'BUILD_PVP' && r.build_status === 'Needs Elite TM')
    .slice(0, 10)
    .map((r) => ({
      id: r.id,
      species: r.species,
      needs: formatTmSummary(r),
      needs_typed: r.needs_typed || [],
      needs_second_move: Boolean(r.needs_second_move) || r.build_status === 'Needs second charged move',
      role: r.role,
      cp: r.cp,
      iv: r.iv,
      level: r.level,
      search: r.search,
      moves: r.moves,
    }));

  const eliteSkipCount = reportMons.filter(
    (r) => r.verdict !== 'BUILD_PVP' && r.build_status === 'Needs Elite TM',
  ).length;

  // Feature 4: Elite TM ROI Ranker ("Who Deserves My Elite TM?")
  const eliteRoi: EliteTmRoiItem[] = [];
  for (const r of reportMons) {
    if (OUT_OF_PLAY.has(r.verdict)) continue;
    const eliteMoves = r.needs_elite_moves || [];
    if (eliteMoves.length === 0) continue;
    const m = monByUid.get(r.id);
    if (!m) continue;

    const targetSid = (m.evolve_to_sid || m.raid_sid || m.mega_sid || m.species?.speciesId || '').replace(/_shadow$/, '');
    const targetSp = dex.byId.get(targetSid) || m.species;
    let dpsGainPct: number | null = null;

    if (targetSp && (m.raid_type || m.mega_type)) {
      const atype = m.raid_type || m.mega_type || (targetSp.types?.[0]?.toLowerCase() || 'normal');
      const spTypes = new Set((targetSp.types || []).map((t) => t.toLowerCase()));
      const cands = raidMovesetCandidates(
        dex.pve,
        spTypes,
        dex.moves,
        targetSp.fastMoves || [],
        targetSp.chargedMoves || [],
        atype,
        false,
      );
      const eliteSet = new Set(allEliteMoveIds(targetSp));
      const bestWith = cands[0]?.[0] ?? 0;
      const bestWithout =
        cands.find((c) => !eliteSet.has(c[1].toUpperCase()) && !eliteSet.has(c[2].toUpperCase()))?.[0] ?? 0;
      if (bestWith > 0 && bestWithout > 0) {
        dpsGainPct = Math.round(((bestWith / bestWithout - 1) * 1000)) / 10;
      }
    }

    const pvpRank = m.best_pvp && (r.verdict === 'BUILD_PVP' || m.best_pvp.species_rank <= 50)
      ? m.best_pvp.species_rank
      : null;

    let roiScore = 25;
    if (r.verdict === 'BUILD_PVP') {
      roiScore = 82 - Math.min(45, (pvpRank ?? 100) * 0.45) + (m.best_pvp && m.best_pvp.iv_rank <= 15 ? 12 : 0);
      if (dpsGainPct !== null) roiScore += Math.min(12, dpsGainPct * 0.6);
    } else if (r.verdict === 'BUILD_MEGA' || r.verdict === 'BUILD_RAID') {
      roiScore = 40 + (dpsGainPct !== null ? Math.min(48, dpsGainPct * 2.2) : 10) + (m.iv_pct >= 93 ? 8 : 0);
    } else if (dpsGainPct !== null) {
      roiScore = 20 + Math.min(30, dpsGainPct * 1.4);
    }
    if (r.wait_cd_move) roiScore -= 18;
    roiScore = Math.max(5, Math.min(99, Math.round(roiScore)));

    const roiTier: EliteTmRoiItem['roi_tier'] =
      roiScore >= 72 ? 'HIGH' : roiScore >= 48 ? 'MEDIUM' : 'LOW';
    const recommendation: EliteTmRoiItem['recommendation'] =
      roiTier === 'HIGH' ? 'WORTH ELITE TM' : roiTier === 'MEDIUM' ? 'OPTIONAL' : 'SKIP — SAVE TM';

    const reasonParts: string[] = [];
    if (r.wait_cd_move) {
      reasonParts.push(`Pre-evolution can wait for a free Community Day / Legacy event (${r.wait_cd_move})`);
    }
    if (dpsGainPct !== null) {
      reasonParts.push(
        dpsGainPct >= 10
          ? `+${dpsGainPct}% Raid DPS over best non-legacy move`
          : `Only +${dpsGainPct}% Raid DPS over non-legacy move`,
      );
    }
    if (pvpRank !== null) {
      reasonParts.push(`${m.best_pvp?.league} #${pvpRank} meta requires legacy move`);
    }
    if (reasonParts.length === 0) {
      reasonParts.push('Non-core collection build — regular TM alternatives are plenty.');
    }

    eliteRoi.push({
      id: r.id,
      species: r.species,
      cp: r.cp,
      iv: r.iv,
      level: r.level,
      role: r.role,
      verdict: r.verdict,
      elite_moves: eliteMoves,
      dps_gain_pct: dpsGainPct,
      pvp_rank: pvpRank,
      roi_score: roiScore,
      roi_tier: roiTier,
      recommendation,
      reason: reasonParts.join(' · '),
      search: r.search,
    });
  }
  eliteRoi.sort((a, b) => b.roi_score - a.roi_score || (b.dps_gain_pct ?? 0) - (a.dps_gain_pct ?? 0));

  const reviewActions = mons
    .filter((m) => m.verdict === 'REVIEW')
    .slice(0, 60)
    .map((m) => {
      const rs = m.review_reasons.join(' ').toLowerCase();
      let action = 'keep';
      let label = 'Keep as collection';
      if (rs.includes('resolve')) {
        action = 'bug';
        label = 'Fix needed';
      } else if (rs.includes('below raid.min_iv_pct') || rs.includes('below gym')) {
        action = 'transfer';
        label = 'Safe to transfer';
      } else if (rs.includes('atk')) {
        action = 'hunt_atk';
        label = 'Hunt a 12+ ATK copy';
      } else if (rs.includes('master') || rs.includes('great') || rs.includes('ultra')) {
        action = 'hunt_spread';
        label = 'Hunt a better IV spread';
      }
      return {
        id: m.uid,
        action,
        label,
        species: displaySpecies(m),
        cp: m.cp,
        iv: ivStr(m),
        detail: m.review_reasons[0] || m.why_keep,
      };
    });

  const cupReadiness: ReportJson['grade']['cup_readiness'] = {};
  for (const [cupKey, spec] of Object.entries(cups)) {
    const legal = mons.filter((m) => !isOutOfPlay(m) && m.cup_pvp.some((c) => c.cup === cupKey)).length;
    const qualified = mons.filter(
      (m) => !isOutOfPlay(m) && m.cup_pvp.some((c) => c.cup === cupKey && c.eligible),
    ).length;
    const built = reportMons.filter((r) => {
      if (r.verdict !== 'BUILD_PVP') return false;
      if (r.role.toLowerCase().includes(cupKey)) return true;
      const m = monByUid.get(r.id);
      return Boolean(
        m?.best_pvp &&
          m.best_pvp.cap === spec.cap &&
          m.cup_pvp.some(
            (c) => c.cup === cupKey && c.eligible && c.sid === m.best_pvp!.sid && c.species_rank <= 200,
          ),
      );
    }).length;
    cupReadiness[cupKey] = {
      title: spec.title || cupKey,
      cap: spec.cap,
      legal,
      qualified,
      built,
      top_builds: [],
    };
  }

  const gapCount = coverage.filter((c) => c.status === 'GAP').length;
  const zeroTypes = coverage.filter((c) => c.usable === 0).map((c) => c.type);
  const keepCounts: Record<string, number> = {};
  for (const r of reportMons) {
    if (!OUT_OF_PLAY.has(r.verdict)) {
      keepCounts[r.verdict] = (keepCounts[r.verdict] || 0) + 1;
    }
  }

  const flatWishlist: ReportJson['grade']['wishlist'] = [];
  for (const t of RAID_USEFUL_TYPES) {
    const rw = raidWish[t];
    if (rw.status === 'OK') continue;
    const top = rw.rows.find((r) => r.status !== 'HAVE');
    if (top) {
      flatWishlist.push({
        species: top.species,
        species_sid: top.sid,
        is_shadow: Boolean(top.shadow),
        fixes: t,
        rank_in_type: top.rank,
        cheap: false,
        urgency: rw.usable === 0 ? 10 : 5,
        status: top.status,
        gain_vs_weakest: null,
        reason: top.why[0] || `fills ${t} raid gap`,
      });
    }
  }

  const investmentAdvisor = buildRoleInvestmentAdvisor({
    mons,
    reportMons,
    dex,
    cfg: cfg!,
    caps,
    raidTeams,
    maxTeams,
    teams,
    bagResources,
    ledger,
    levelThese,
  });

  return {
    overall_pct: overall,
    letter: gradeLetter(overall),
    components,
    wishlist_all: {
      raid: raidWish,
      pvp: pvpWish,
      mega: megaWish,
      max: maxWish,
    },
    wishlist: flatWishlist.slice(0, 12),
    sections: {
      raid: raidSections,
      pvp: pvpSections,
      mega: megaSections,
      max: maxSections,
      depth: {
        hundos: hundos.length,
        hundo_target: 25,
        hundo_list: hundoList.slice(0, 40),
        species: uniqueSpecies,
        species_target: 300,
        pvp_ranked: pvpBuilds.length,
        pvp_total: mons.length,
        pvp_pct: Math.round((100 * pvpBuilds.length) / Math.max(1, mons.length)),
        anchors: anchors.map((a) => {
          const hit = a.pvp.find((p) => p.eligible && p.iv_rank <= 10);
          return {
            species: a.species,
            cp: a.cp,
            iv: a.iv,
            league: hit?.league || 'PvP',
            iv_rank: hit?.iv_rank || 1,
            verdict: a.verdict,
          };
        }),
        parts: [
          { label: 'Hundos (100% IV)', weight: 35, pct: hundoPct, text: `${hundos.length} hundos held` },
          { label: 'Unique Species', weight: 35, pct: speciesPct, text: `${uniqueSpecies} distinct Dex species` },
          { label: 'PvP Top-10 Anchors', weight: 30, pct: anchorPct, text: `${anchors.length} top-10 spreads` },
        ],
      },
    },
    keep_summary: {
      counts: keepCounts,
      total_protected: mons.filter((m) => m.verdict !== 'TRANSFER').length,
      total: mons.length,
    },
    level_these: levelThese,
    investment_advisor: investmentAdvisor,
    tm_here: {
      regular: regularTm,
      elite_worth: eliteWorth,
      elite_skip: {
        count: eliteSkipCount,
        summary: `${eliteSkipCount} non-priority Elite TM flags skipped — regular TMs cover 90%+ DPS.`,
      },
      elite_roi: eliteRoi.slice(0, 30),
    },
    review_actions: reviewActions,
    cup_readiness: cupReadiness,
    coverage: coverage.map((c) => ({
      type: c.type,
      status: c.usable >= 3 ? 'OK' : c.usable > 0 ? 'THIN' : 'GAP',
      usable: c.usable,
      need: 3,
      names: c.names,
    })),
    narrative: {
      headline: `Your collection scores ${overall}% (${gradeLetter(overall)}) overall.`,
      body:
        zeroTypes.length > 0
          ? `${gapCount} raid types are short; ${zeroTypes.join(', ')} currently have zero level 25+ attackers.`
          : gapCount > 0
          ? `${gapCount} raid types need 1–2 more attackers to hit full 3-attacker coverage.`
          : 'All 18 raid types have strong coverage! Focus on PvP cohesion and Max/Mega depth.',
    },
  };
}

function eventWeaknesses(types: string[]): { type: string; x: number }[] {
  const out: { type: string; x: number }[] = [];
  for (const att of RAID_USEFUL_TYPES) {
    const mult = typeEff(att, types);
    if (mult > 1.05) out.push({ type: att, x: Math.round(mult * 100) / 100 });
  }
  return out.sort((a, b) => b.x - a.x);
}

export function buildBriefing(
  rawData: Record<string, unknown>,
  mons: MonModel[],
  dex: Dex,
  remote: RemoteGameData,
  raidTeams: RaidTeamTypeBlock[],
  megaPriority: MegaPriorityEntry[],
  transferTotal: number,
  levelThese: LevelTheseItem[],
  bag: BagResources,
  buddyTracker: BuddyTrackerData,
  exportRefMs: number,
): BriefingData {
  const accRaw = resolveAccount(rawData);
  const playerObj = (accField<Record<string, unknown>>(rawData, 'player') || {}) as Record<string, unknown>;
  const stardust = bag.stardust;

  const stored = mons.length;
  const cap = Number(accRaw.maxPokemonStorage ?? rawData.maxPokemonStorage ?? Math.max(stored + 100, 1000));
  const now = new Date();

  const buddyCand = mons
    .filter((m) => !isOutOfPlay(m) && (m.verdict === 'BUILD_MEGA' || m.has_mega_unlocked || m.verdict === 'BUILD_RAID'))
    .sort((a, b) => b.iv_pct - a.iv_pct || b.cp - a.cp);

  const buddy = buddyCand[0]
    ? {
        id: buddyCand[0].uid,
        name: displaySpecies(buddyCand[0]),
        cp: buddyCand[0].cp,
        iv_pct: buddyCand[0].iv_pct,
        mega_level: buddyCand[0].mega_level,
        why: buddyCand[0].has_mega_unlocked
          ? `Walk for Mega Energy + XL candy (${buddyCand[0].iv_pct}% IV).`
          : `Top priority candidate (${buddyCand[0].iv_pct}% IV) for buddy XL candy.`,
        already: buddyTracker.active_buddy?.id === buddyCand[0].uid,
      }
    : null;

  const runnerUp = buddyCand[1]
    ? {
        id: buddyCand[1].uid,
        name: displaySpecies(buddyCand[1]),
        cp: buddyCand[1].cp,
        iv_pct: buddyCand[1].iv_pct,
        mega_level: buddyCand[1].mega_level,
        why: buddyCand[1].why_keep,
        already: buddyTracker.active_buddy?.id === buddyCand[1].uid,
      }
    : null;

  const evList: BriefingEventItem[] = (remote.events || []).slice(0, 12).map((ev, idx) => {
    const startDt = ev.start ? new Date(ev.start) : null;
    const endDt = ev.end ? new Date(ev.end) : null;
    let status: BriefingEventItem['status'] = 'later';
    if (startDt && endDt && startDt <= now && endDt >= now) status = 'live';
    else if (startDt && startDt > now && startDt.getTime() - now.getTime() < 7 * 86400_000) status = 'soon';
    else if (!ev.start) status = 'tbd';

    const extra = (ev.extraData || {}) as {
      raids?: { bosses?: (string | { name?: string })[] };
      spawns?: (string | { name?: string })[];
      bonuses?: { text?: string }[];
    };
    const rawBosses = extra.raids?.bosses || extra.spawns || [];
    const spRows = rawBosses.slice(0, 4).map((b) => {
      const nameStr = typeof b === 'string' ? b : b.name || 'Boss';
      const sidGuess = normStr(nameStr);
      let spMatch = null;
      for (const s of dex.byId.values()) {
        if (normStr(s.speciesName) === sidGuess) {
          spMatch = s;
          break;
        }
      }
      const types = (spMatch?.types || ['normal']).map((t) => t.toLowerCase());
      const weak = eventWeaknesses(types);
      const bestWeakType = weak[0]?.type || types[0] || 'dragon';
      const rt = raidTeams.find((r) => r.type === bestWeakType);
      const squad = (rt?.entries || []).slice(0, 3).map((e) => ({
        id: e.id,
        name: e.name,
        from: e.from || undefined,
        shadow: e.shadow,
        moveset: e.moveset,
        iv: e.iv,
        cp: e.cp,
        level: e.level,
        eff: weak[0]?.x ?? 1.0,
        type: bestWeakType,
        src: 'raid_teams' as const,
      }));
      const owned = spMatch ? mons.filter((m) => m.dex === spMatch.dex && !isOutOfPlay(m)) : [];
      return {
        name: cleanSpeciesName(nameStr),
        sid: spMatch?.speciesId || sidGuess,
        known: Boolean(spMatch),
        mega: nameStr.toLowerCase().includes('mega'),
        shadow: nameStr.toLowerCase().includes('shadow'),
        types,
        weak: weak.slice(0, 4),
        status: {
          owned: owned.length,
          best_iv: owned.length ? Math.max(...owned.map((m) => m.iv_pct)) : 0,
          best_cp: owned.length ? Math.max(...owned.map((m) => m.cp)) : 0,
          hundo: owned.some((m) => m.iv_pct >= 100),
          shiny: owned.some((m) => m.is_shiny),
          shadow: owned.filter((m) => m.is_shadow).length,
          to_transfer: spMatch ? mons.filter((m) => m.dex === spMatch.dex && m.verdict === 'TRANSFER').length : 0,
        },
        squad,
        mega_slot: rt?.mega
          ? { name: rt.mega.name, boosts: bestWeakType, eff: weak[0]?.x ?? 1.0 }
          : null,
      };
    });

    const bonuses = Array.isArray(extra.bonuses)
      ? extra.bonuses.map((b) => b.text || '').filter(Boolean)
      : [];

    return {
      id: ev.eventID || `ev-${idx}`,
      name: ev.name || 'Event',
      type: ev.eventType || 'event',
      heading: ev.heading || ev.eventType || 'Event',
      when: ev.start ? `${ev.start.slice(0, 10)}${ev.end ? ' → ' + ev.end.slice(0, 10) : ''}` : 'TBD',
      start: ev.start || null,
      end: ev.end || null,
      status,
      link: ev.link || '',
      skip: '',
      score: status === 'live' ? 90 : status === 'soon' ? 75 : 50,
      bonuses,
      notes: [],
      wish_notes: spRows.length ? [`Counters ready using ${spRows[0].squad[0]?.type || 'top'} raid squad.`] : [],
      matches: [],
      species: spRows,
    };
  });

  const liveCount = evList.filter((e) => e.status === 'live').length;
  const soonCount = evList.filter((e) => e.status === 'soon').length;

  const focus: BriefingData['focus'] = [];
  if (transferTotal > 0) {
    focus.push({
      score: 95,
      kind: 'cleanup',
      tab: 'out',
      title: `Transfer ${transferTotal} safe surplus Pokémon`,
      when: 'Today',
      lines: ['Free up bag space and earn candy using pre-checked in-game search strings.'],
    });
  }
  if (levelThese[0]) {
    focus.push({
      score: 90,
      kind: 'build',
      tab: 'plan',
      title: `Priority build: ${levelThese[0].species} (${levelThese[0].iv})`,
      when: levelThese[0].can_build_now ? 'Ready Now' : 'Next build',
      lines: [levelThese[0].role, levelThese[0].why[0] || ''].filter(Boolean),
    });
  }
  for (const ev of evList.filter((e) => e.status === 'live' || e.status === 'soon').slice(0, 2)) {
    focus.push({
      score: ev.score,
      kind: ev.type,
      tab: 'today',
      title: ev.name,
      when: ev.when,
      lines: ev.bonuses.slice(0, 2),
      event: ev.name,
    });
  }

  const exportIso =
    rawData.exportTime
      ? String(rawData.exportTime)
      : new Date(exportRefMs || Date.now()).toISOString().slice(0, 10);

  return {
    now: now.toISOString(),
    date: now.toISOString().slice(0, 10),
    events_ok: remote.eventsOk && evList.length > 0,
    feed_age_hours: remote.feedAgeHours,
    headline: {
      buddy,
      runner_up: runnerUp,
      current_buddy: buddyTracker.active_buddy
        ? { name: buddyTracker.active_buddy.name, cp: buddyTracker.active_buddy.cp }
        : null,
      mega_push: megaPriority[0]
        ? { name: megaPriority[0].form, event: evList[0]?.name || 'Daily Raid Rotation', unlocked: true, level: 2 }
        : null,
      do_first:
        transferTotal > 0
          ? `Clear ${transferTotal} safe transfers, then power up ${levelThese[0]?.species || 'your top raid counters'}.`
          : `Focus on ${levelThese[0]?.species || 'closing raid coverage gaps'}.`,
      live: liveCount,
      soon: soonCount,
    },
    focus,
    events: evList,
    skip: [],
    storage: {
      stored,
      cap,
      pct: Math.round((100 * stored) / Math.max(1, cap)),
      free: Math.max(0, cap - stored),
      after_transfer: Math.max(0, stored - transferTotal),
      to_transfer: transferTotal,
    },
    account: {
      stored,
      cap,
      free: Math.max(0, cap - stored),
      stardust,
      rare_candy_xl: bag.rare_candy_xl,
      rare_candy: bag.rare_candy,
      premium_passes: bag.premium_passes,
      remote_passes: bag.remote_passes,
      charged_tms: bag.charged_tms,
      fast_tms: bag.fast_tms,
      lucky_eggs: bag.lucky_eggs,
      golden_razz: bag.golden_razz,
      star_pieces: bag.star_pieces,
      master_balls: bag.master_balls,
      level: Number(playerObj.level ?? accRaw.level ?? 40),
      km: Math.round(Number(playerObj.kmWalked ?? accRaw.kmWalked ?? 0)),
      hundos: mons.filter((m) => m.iv_pct >= 100).length,
      shinies: mons.filter((m) => m.is_shiny).length,
      lucky: mons.filter((m) => m.is_lucky).length,
      shadow: mons.filter((m) => m.is_shadow).length,
      purified: mons.filter((m) => m.is_purified).length,
      export_time: exportIso,
    },
    dust_plan: {
      dust: stardust,
      spend: levelThese.slice(0, 5).reduce((s, r) => s + r.cost.dust, 0),
      xl: levelThese.slice(0, 5).reduce((s, r) => s + r.cost.xl, 0),
      queue_total: levelThese.length,
      first_cost: levelThese[0]?.cost.dust || 0,
      targets: levelThese.slice(0, 4).map((r) => ({ species: r.species, iv: r.iv, dust: r.cost.dust })),
    },
  };
}

export function buildPriorityLists(
  reportMons: ReportMon[],
  byUid: Map<string, MonModel>,
  stardust: number | null,
): { priority: ReportJson['priority']; evolve: EvolveItem[] } {
  const gl: PriorityEntry[] = [];
  const glul: PriorityEntry[] = [];
  const dn: PriorityEntry[] = [];
  const evolve: EvolveItem[] = [];

  for (const r of reportMons) {
    const m = byUid.get(r.id);
    if (!m) continue;

    if (r.evolve_to && !isOutOfPlay(m)) {
      const evoReq = requiredEvolutionItem(r.evolve_to, r.evolve_to_sid);
      const evoLow = r.evolve_to.toLowerCase();
      let itemLabel = evoReq?.label || '';
      if (!itemLabel && m.dex === 888 && evoLow.includes('crowned')) itemLabel = '1,000 Sword Energy';
      else if (!itemLabel && m.dex === 889 && evoLow.includes('crowned')) itemLabel = '1,000 Shield Energy';
      else if (!itemLabel && m.dex === 800 && (evoLow.includes('dusk') || evoLow.includes('dawn'))) itemLabel = '1,000 Fusion Energy';
      else if (!itemLabel && m.dex === 646 && (evoLow.includes('black') || evoLow.includes('white'))) itemLabel = '1,000 Fusion Energy';
      evolve.push({
        id: r.id,
        species: r.species,
        cp: r.cp,
        iv: r.iv,
        iv_pct: r.iv_pct,
        target: r.evolve_to,
        candy: r.cost_candy,
        item: itemLabel,
        via: null,
        role: r.role,
        wait_cd_move: r.wait_cd_move || null,
        wait_cd_reason: r.wait_cd_reason,
        search: r.search,
      });
    }

    if (isOutOfPlay(m)) continue;

    if (r.verdict === 'BUILD_PVP' && m.best_pvp) {
      const needsInvestment =
        r.cost_dust > 0 || r.cost_candy > 0 || r.cost_xl > 0 || Boolean(r.evolve_to);
      if (!needsInvestment) continue;
      const e = m.best_pvp;
      const entry: PriorityEntry = {
        id: r.id,
        league: e.league,
        species: r.evolve_to ? `${r.species} → ${r.evolve_to}` : r.species,
        cp: r.cp,
        iv: r.iv,
        iv_rank: e.iv_rank,
        species_rank: e.species_rank,
        combined: e.composite,
        from: Math.round(r.level * 10) / 10,
        to: e.target_level,
        target_cp: e.target_cp,
        dust: r.cost_dust,
        candy: r.cost_candy,
        xl: r.cost_xl,
        tag: `${e.league} #${e.species_rank}`,
        shadow: m.is_shadow,
        needs_second_move: Boolean(r.needs_second_move) || r.build_status === 'Needs second charged move',
      };
      if (e.cap === 1500) {
        gl.push(entry);
        glul.push(entry);
      }
    } else if (m.pvp.some((p) => !p.eligible && p.ineligible_reason)) {
      const bad = m.pvp.find((p) => !p.eligible && p.ineligible_reason)!;
      dn.push({
        id: r.id,
        league: bad.league,
        species: r.species,
        cp: r.cp,
        iv: r.iv,
        iv_rank: bad.iv_rank,
        species_rank: bad.species_rank,
        combined: bad.composite,
        from: Math.round(r.level * 10) / 10,
        to: bad.target_level,
        target_cp: bad.target_cp,
        dust: 0,
        candy: 0,
        xl: 0,
        tag: 'Over cap / low IV',
        hint: bad.ineligible_reason,
      });
    }
  }

  gl.sort((a, b) => a.combined - b.combined);
  glul.sort((a, b) => a.combined - b.combined);
  const spendFirst = [...glul]
    .filter((x) => !stardust || x.dust <= stardust)
    .sort((a, b) => a.dust - b.dust || a.combined - b.combined)
    .slice(0, 12);

  return {
    priority: {
      gl: gl.slice(0, 40),
      glul: glul.slice(0, 40),
      dn: dn.slice(0, 30),
      spend_first: spendFirst,
      dust_budget: stardust ?? undefined,
    },
    evolve: evolve.slice(0, 40),
  };
}

export function auditReport(report: ReportJson): AuditCheck[] {
  const outIds = new Set(report.mons.filter((m) => OUT_OF_PLAY.has(m.verdict)).map((m) => m.id));
  const checks: AuditCheck[] = [];

  const checkIds = (label: string, ids: (string | undefined)[]) => {
    const leaks = ids.filter((id) => id && outIds.has(id));
    checks.push({
      check: label,
      ok: leaks.length === 0,
      detail: leaks.length === 0 ? 'clean' : `${leaks.length} out-of-play id(s) leaked`,
    });
  };

  checkIds(
    'raid_teams exclude TRADE/REVIEW/TRANSFER',
    report.raid_teams.flatMap((t) => [t.mega?.id, ...t.entries.map((e) => e.id)]),
  );
  checkIds(
    'max_teams exclude TRADE/REVIEW/TRANSFER',
    report.max_teams.flatMap((t) => t.entries.map((e) => e.id)),
  );
  checkIds(
    'pvp_teams exclude TRADE/REVIEW/TRANSFER',
    report.teams.flatMap((lg) => lg.teams.flatMap((tm) => tm.members.map((m) => m.id))),
  );
  checkIds('mega_priority excludes TRADE/REVIEW/TRANSFER', report.mega.priority.map((p) => p.id));
  checkIds('build_plan excludes TRADE/REVIEW/TRANSFER', (report.grade.level_these || []).map((x) => x.id));
  checkIds('max_support excludes TRADE/REVIEW/TRANSFER', [
    ...(report.max_battle?.tanks || []),
    ...(report.max_battle?.healers || []),
  ].map((x) => x.id));

  const holdSum = (report.holding || []).reduce((s, h) => s + h.count, 0);
  checks.push({
    check: 'holding totals match box count',
    ok: holdSum === report.mons.length,
    detail: `${holdSum} == ${report.mons.length}`,
  });

  const wishLeaks: string[] = [];
  const checkWishRows = (rows: WishlistRow[]) => {
    for (const r of rows) {
      if ((r.status === 'HAVE' || r.status === 'UPGRADE') && r.best?.id && outIds.has(r.best.id)) {
        wishLeaks.push(`${r.species}:${r.status}`);
      }
    }
  };
  Object.values(report.grade.wishlist_all.raid).forEach((b) => checkWishRows(b.rows));
  report.grade.wishlist_all.pvp.forEach((b) => checkWishRows(b.rows));
  Object.values(report.grade.wishlist_all.mega).forEach((b) => checkWishRows(b.rows));
  Object.values(report.grade.wishlist_all.max).forEach((b) => checkWishRows(b.rows));
  checks.push({
    check: 'wishlists never mark TRADE/REVIEW/TRANSFER as HAVE or UPGRADE',
    ok: wishLeaks.length === 0,
    detail: wishLeaks.length === 0 ? 'clean' : wishLeaks.slice(0, 5).join(', '),
  });

  const raidDupes: string[] = [];
  const raidBadCaps: string[] = [];
  for (const rt of report.raid_teams) {
    const seen = new Set<string>();
    let teamCount = 0;
    let backupCount = 0;
    for (const e of rt.entries) {
      if (seen.has(e.id)) raidDupes.push(`${rt.type}:${e.name}`);
      seen.add(e.id);
      if (e.slot === 'team') teamCount++;
      else backupCount++;
    }
    if (teamCount > 6 || backupCount > 2) {
      raidBadCaps.push(`${rt.type}(${teamCount}t/${backupCount}b)`);
    }
    const megaInTeam = rt.entries.find((e) => e.is_mega);
    if (rt.mega && (!megaInTeam || megaInTeam.slot !== 'team' || megaInTeam.slot_num !== 1)) {
      raidBadCaps.push(`${rt.type}(mega_not_slot1)`);
    }
  }
  checks.push({
    check: 'raid_teams slot Mega #1 + 5 team + 2 spares without duplicates',
    ok: raidDupes.length === 0 && raidBadCaps.length === 0,
    detail:
      raidDupes.length === 0 && raidBadCaps.length === 0
        ? 'clean'
        : [...raidDupes, ...raidBadCaps].slice(0, 5).join(', '),
  });

  return checks;
}

export function buildFullReport(params: {
  rawData: Record<string, unknown>;
  mons: MonModel[];
  eggRecords?: RawPokemon[];
  exportRefMs?: number;
  dex: Dex;
  sizeCtx: SizeContext;
  cfg: PogoConfig;
  remote: RemoteGameData;
  caps: number[];
  cups: Record<string, CupDef>;
  auxMap: Map<string, MonAux>;
  placementRaid: PlacementSummary;
  placementMax: PlacementSummary;
  eggs: number;
  covState: CoverageState;
}): ReportJson {
  const {
    rawData,
    mons,
    eggRecords = [],
    exportRefMs = Date.now(),
    dex,
    sizeCtx,
    cfg,
    remote,
    caps,
    cups,
    auxMap,
    placementRaid,
    placementMax,
    eggs,
    covState,
  } = params;

  const byUid = new Map(mons.map((m) => [m.uid, m]));
  const bagResources = extractBagResources(rawData, mons);
  const tagSummary = evaluateTagConflicts(mons, rawData, cfg);
  const tagAudit = buildTagAudit(mons);
  const buddyTracker = buildBuddyTracker(rawData, mons);
  const tradeMatcher = buildTradeMatcher(mons, rawData, dex, cfg, exportRefMs);
  const eggsSummary = analyzeEggs(eggRecords, mons, dex);
  const bottleCaps = buildBottleCapRecommendations(mons, dex, bagResources);
  const savedParties = auditSavedBattleParties(rawData, mons, dex);
  const gblSummary = buildGblSummary(rawData);
  const battleMvps = buildBattleMvps(mons);
  const originProtection = buildOriginProtectionSummary(rawData, mons, exportRefMs);
  const eeveeTracker = buildEeveeTracker(rawData, mons);
  const megaOptimizer = buildMegaOptimizer(mons, dex, exportRefMs);
  const curatedMegas = buildCuratedMegaStatus(mons, dex);
  const resourceLedger = buildLedger(rawData);
  const buddyPlanner = buildBuddyPoffinPlan(rawData, mons, bagResources);
  const itemsAudit = buildItemsAndStorageAudit(rawData, mons, bagResources, exportRefMs);
  const liveGyms = buildLiveGymsData(rawData, mons, exportRefMs);
  const medalsHub = buildMedalsHub(rawData);
  const xpPlanner = buildXpLevelPlan(rawData, mons, bagResources, dex);
  const manualKeepSet = new Set(cfg.manual_keep_ids || []);
  const manualTransferSet = new Set(
    (cfg.manual_transfer_ids || []).filter((id) => !manualKeepSet.has(id)),
  );

  const reportMons: ReportMon[] = mons.map((m) => {
    const spLabel = displaySpecies(m);
    const costs = buildRowCosts(m, dex.byId);
    const moves = currentMoves(dex.pve, m);
    const { fields } = readinessFields(dex.pve, m, dex, m.verdict, cfg);
    const flags: string[] = [];
    if (m.is_shadow) flags.push('Shadow');
    if (m.is_purified) flags.push('Purified');
    if (m.is_shiny) flags.push('Shiny');
    if (m.is_lucky) flags.push('Lucky');
    if (m.is_dynamax) flags.push('Dynamax');
    if (m.is_gigantamax) flags.push('Gigantamax');
    if (m.has_mega_unlocked) flags.push(`Mega Lv${Math.max(1, m.mega_level)}`);
    if (m.is_costume) flags.push('Costume');
    if (m.location_card) flags.push('BG');
    if (manualKeepSet.has(m.uid) || manualTransferSet.has(m.uid)) flags.push('Manual Override');

    // Feature 3: Community Day / Legacy Evolution Alarm
    let waitCdMove: string | null = null;
    let waitCdReason: string | undefined;
    if (m.evolve_to_sid && !isOutOfPlay(m)) {
      const targetSp = dex.byId.get(m.evolve_to_sid.replace(/_shadow$/, ''));
      const eliteIds = new Set(allEliteMoveIds(targetSp));
      if (targetSp && eliteIds.size > 0) {
        const mvParts = (m.moveset || '')
          .split(' / ')
          .map((p) => p.trim())
          .filter(Boolean);
        const cdHits = mvParts.filter(
          (mv) =>
            eliteIds.has(moveIdent(mv)) ||
            (fields.needs_elite_moves || []).some((em) => em.toLowerCase() === mv.toLowerCase()),
        );
        if (cdHits.length > 0) {
          waitCdMove = cdHits.join(' / ');
          waitCdReason = `DO NOT EVOLVE YET — evolving into ${cleanSpeciesName(targetSp.speciesName)} outside a Community Day / Legacy event misses ${waitCdMove} (saves an Elite TM).`;
        }
      }
    }

    let hold = 'transfer';
    if (m.verdict === 'TRADE') hold = 'trade';
    else if (m.verdict === 'REVIEW') hold = 'review';
    else if (m.verdict.startsWith('BUILD_')) hold = 'build';
    else if (getAux(auxMap, m).mega_home) hold = 'mega_reserve';
    else if (m.variant_keep) hold = 'variant';
    else if (m.verdict !== 'TRANSFER') hold = 'protect_other';

    return {
      id: m.uid,
      verdict: m.verdict,
      species: spLabel,
      sid: m.species?.speciesId || '',
      form: m.form_name,
      dex: m.dex,
      cp: m.cp,
      level: Math.round(m.level * 10) / 10,
      iv: ivStr(m),
      a: m.a,
      d: m.d,
      s: m.s,
      iv_pct: m.iv_pct,
      flags,
      role: m.role,
      evolve_to: m.evolve_to,
      evolve_to_sid: m.evolve_to_sid,
      power_up_to: m.power_up_to,
      build_cp: m.build_cp,
      moveset: m.moveset,
      moves,
      moves_need: movesNeeded(dex.pve, m),
      best_pvp: m.best_pvp ? `${m.best_pvp.league} #${m.best_pvp.species_rank} (IV #${m.best_pvp.iv_rank})` : '',
      why: m.why_keep,
      offline_transfer_blocked: m.offline_transfer_blocked || undefined,
      warnings: m.warnings,
      search: ingameSearch(m, spLabel),
      cost_dust: costs.dust,
      cost_candy: costs.candy,
      cost_estimated: costs.evolve_candy > 0 && costs.evolve_estimated,
      cost_xl: costs.xl,
      raid_type: m.raid_type || '',
      max_type: m.max_type || '',
      mega_type: m.mega_type || '',
      pvp: m.pvp.map((p) => ({
        league: p.league,
        cap: p.cap,
        species_rank: p.species_rank,
        iv_rank: p.iv_rank,
        combined: p.composite,
        eligible: p.eligible,
      })),
      shadow: m.is_shadow,
      lucky: m.is_lucky,
      purified: m.is_purified,
      year: m.year,
      hold,
      origin_label: m.origin_label,
      is_traded: m.is_traded,
      mon_tags: m.mon_tags,
      tag_conflicts: m.tag_conflicts,
      mega_level: m.mega_level,
      mega_forms: m.mega_forms,
      in_contest: m.in_contest,
      legacy_size_unknown: m.legacy_size_unknown,
      purify_preview: m.purify_preview,
      pvp_battle: m.pvp_battle || null,
      battles_attacked: m.battles_attacked,
      battles_defended: m.battles_defended,
      pvp_battles: m.pvp_battles,
      pvp_wins: m.pvp_wins,
      npc_battles: m.npc_battles,
      catch_floor: m.catch_floor,
      from_fort: m.from_fort,
      hatched_from_egg: m.hatched_from_egg,
      weather_boosted: m.weather_boosted,
      caught_in_party: m.caught_in_party,
      untradable_traded: m.untradable_traded,
      is_fusion: m.is_fusion,
      origin_move: m.origin_move,
      origin_events: m.origin_events,
      location_card: m.location_card,
      types: (m.species?.types || []).map((t) => String(t).toLowerCase()),
      is_legendary: Boolean(m.species?.tags?.includes('legendary')),
      is_mythical: Boolean(m.species?.tags?.includes('mythical')),
      is_ultra_beast: Boolean(m.species?.tags?.includes('ultrabeast')),
      is_favorite: Boolean(m.is_favorite),
      size_code: Number((m.raw as any)?.size || 0),
      manual_override: manualKeepSet.has(m.uid)
        ? 'keep'
        : manualTransferSet.has(m.uid)
        ? 'transfer'
        : null,
      wait_cd_move: waitCdMove,
      wait_cd_reason: waitCdReason,
      ...fields,
      ...(m.is_dynamax || m.is_gigantamax
        ? {
            max_move: {
              attack: m.max_attack_level,
              guard: m.max_guard_level,
              spirit: m.max_spirit_level,
              gain_pct: maxMoveGainPct(m),
              gmax: m.is_gigantamax,
            },
          }
        : {}),
    };
  });

  reportMons.sort(
    (a, b) =>
      (VERDICT_ORDER.indexOf(a.verdict) >= 0 ? VERDICT_ORDER.indexOf(a.verdict) : 9) -
        (VERDICT_ORDER.indexOf(b.verdict) >= 0 ? VERDICT_ORDER.indexOf(b.verdict) : 9) ||
      b.iv_pct - a.iv_pct ||
      b.cp - a.cp,
  );

  const verdicts: Record<string, number> = {};
  const gates: Record<string, number> = { raid: 0, max: 0, mega: 0, gym: 0 };
  const special: Record<string, number> = {
    hundos: 0,
    nundos: 0,
    shiny: 0,
    shadow: 0,
    lucky: 0,
    purified: 0,
    dynamax: 0,
    gigantamax: 0,
    mega_unlocked: 0,
    costume: 0,
  };
  const roleCounts = new Map<string, number>();

  for (const m of mons) {
    verdicts[m.verdict] = (verdicts[m.verdict] || 0) + 1;
    if (m.raid_reject) gates.raid++;
    if (m.max_reject) gates.max++;
    if (getAux(auxMap, m).gate_review_kinds.has('mega')) gates.mega++;
    if (m.gym_reject) gates.gym++;
    if (m.iv_pct >= 100) special.hundos++;
    if (m.a === 0 && m.d === 0 && m.s === 0) special.nundos++;
    if (m.is_shiny) special.shiny++;
    if (m.is_shadow) special.shadow++;
    if (m.is_lucky) special.lucky++;
    if (m.is_purified) special.purified++;
    if (m.is_dynamax) special.dynamax++;
    if (m.is_gigantamax) special.gigantamax++;
    if (m.has_mega_unlocked) special.mega_unlocked++;
    if (m.is_costume) special.costume++;
    if (m.role && m.verdict !== 'TRANSFER') {
      roleCounts.set(m.role, (roleCounts.get(m.role) || 0) + 1);
    }
  }

  const coverage: ReportJson['coverage'] = RAID_USEFUL_TYPES.map((t) => {
    const ref = refDps(dex, dex.raidRankings, t, true);
    const usableMons = mons.filter((m) => {
      if (isOutOfPlay(m) || m.raid_type !== t || m.level < covState.floorLevel) return false;
      const pct = ref > 0 ? (100 * m.raid_dps) / ref : 0;
      return pct >= covState.minDpsPct;
    });
    const ranked = dex.raidRankings.get(t) || [];
    const fix = ranked.slice(0, 3).map(([sid]) => spName(dex, sid));
    return {
      type: t,
      status: usableMons.length >= covState.minPerType ? 'OK' : 'GAP',
      usable: usableMons.length,
      below: covState.below[t] || 0,
      names: usableMons.slice(0, 6).map((m) => displaySpecies(m)),
      fix,
    };
  });

  const teams = buildPvpTeams(mons, dex, cfg, caps, resourceLedger);
  const cupTeams = buildCupTeams(mons, dex, cfg, cups, resourceLedger);
  const maxTeams = buildMaxTeams(mons, dex, cfg);
  // Pokémon already on a PvP league/cup team or a Max Battle team are not also used as a raid Mega.
  const onOtherTeam = new Set<string>();
  for (const block of [...teams, ...Object.values(cupTeams)]) {
    for (const t of block.teams) for (const mem of t.members) onOtherTeam.add(String(mem.id));
  }
  for (const t of maxTeams) for (const e of t.entries) onOtherTeam.add(e.id);
  for (const m of mons) if (m.max_type && !m.max_reject) onOtherTeam.add(m.uid); // includes Max spares
  const raidTeams = buildRaidTeams(mons, dex, cfg, bagResources, onOtherTeam, resourceLedger);
  const megaSection = buildMegaSection(mons, dex, auxMap);
  const maxBattleSupport = maxSupportPicks(mons, dex);
  const showcase = buildShowcase(mons, sizeCtx);
  const transfer = buildTransferBlock(mons, cfg);
  const grade = computeGradeAndDetails(
    mons,
    reportMons,
    dex,
    caps,
    cups,
    teams,
    cupTeams,
    raidTeams,
    maxTeams,
    megaSection,
    coverage,
    bagResources,
    curatedMegas,
    cfg,
    resourceLedger,
  );
  const holding = buildHoldSummary(mons, auxMap);
  const cupReport = buildCupReport(mons, dex, cfg);
  const briefing = buildBriefing(
    rawData,
    mons,
    dex,
    remote,
    raidTeams,
    megaSection.priority,
    transfer.total,
    grade.level_these,
    bagResources,
    buddyTracker,
    exportRefMs,
  );
  const { priority, evolve } = buildPriorityLists(
    reportMons,
    byUid,
    briefing.account.stardust || null,
  );
  const waitCdMons = reportMons
    .filter((r) => Boolean(r.wait_cd_move))
    .map((r) => byUid.get(r.id))
    .filter((m): m is MonModel => Boolean(m));
  const evolve_wait_cd_chunks = buildSafeSearchChunks(waitCdMons, mons, '', 1950);

  const report: ReportJson = {
    meta: {
      generated: new Date().toISOString(),
      export_time: briefing.account.export_time,
      gm_date: remote.gm?.timestamp || 'Offline Snapshot',
      gm_age_days: remote.gmAgeDays,
      mons: mons.length,
      eggs,
      pve_model: dex.pve.ok ? 'PokeMiners PvE GameMaster' : 'PvPoke Fallback Model',
      source: remote.sourceLabel,
      sorter: 'pogo-sorter-js 2.0',
      offline_fallback: isOfflineFallbackSource(remote.sourceLabel),
      transfer_blocked: mons.filter((m) => m.offline_transfer_blocked).length,
    },
    counts: {
      verdicts,
      gates,
      special,
      roles: Array.from(roleCounts.entries()).sort((a, b) => b[1] - a[1]).slice(0, 20),
    },
    readiness: readinessSummary(reportMons, byUid, dex, cfg),
    mons: reportMons,
    teams,
    raid_teams: raidTeams,
    max_teams: maxTeams,
    mega: megaSection,
    coverage,
    coverage_min: covState.minPerType,
    evolve,
    evolve_wait_cd_chunks,
    transfer,
    priority,
    budget: {
      stardust: briefing.account.stardust,
      totals: {
        dust_needed: reportMons.reduce((s, r) => s + r.cost_dust, 0),
        candy_needed: reportMons.reduce((s, r) => s + r.cost_candy, 0),
        xl_needed: reportMons.reduce((s, r) => s + r.cost_xl, 0),
      },
    },
    bag_resources: bagResources,
    saved_parties: savedParties,
    trade_matcher: tradeMatcher,
    buddy_tracker: buddyTracker,
    eggs_summary: eggsSummary,
    bottle_caps: bottleCaps,
    tag_summary: tagSummary,
    gbl_summary: gblSummary,
    battle_mvps: battleMvps,
    origin_protection: originProtection,
    eevee_tracker: eeveeTracker,
    tag_audit: tagAudit,
    mega_optimizer: megaOptimizer,
    curated_megas: curatedMegas,
    resource_ledger: summarizeLedger(resourceLedger, {
      species_candy: (grade.level_these || []).reduce((s, it) => s + Number(it.cost_bundle?.species_candy || it.cost?.candy || 0), 0),
      species_xl_candy: (grade.level_these || []).reduce((s, it) => s + Number(it.cost_bundle?.species_xl_candy || it.cost?.xl || 0), 0),
    }),
    resource_ledger_data: resourceLedger,
    buddy_planner: buddyPlanner,
    items_audit: itemsAudit,
    live_gyms: liveGyms,
    medals_hub: medalsHub,
    xp_planner: xpPlanner,
    notes: [
      dex.pve.ok
        ? 'PvE moves & PvP combat buffs evaluated with PokeMiners GameMaster data.'
        : 'Using built-in PvE move estimates (remote PokeMiners GameMaster unavailable).',
      `${mons.length} Pokémon evaluated globally across Raids, Max Battles, Megas, and ${caps.length} PvP Leagues with Battle Matrix simulation.`,
    ],
    grade,
    holding,
    briefing,
    max_battle: maxBattleSupport,
    showcase,
    placement: {
      raid: placementRaid,
      max: placementMax,
    },
    cups: cupReport,
    settings: {
      leagues: caps.map(String),
      cups: Object.keys(cups),
      available_leagues: Object.entries(LEAGUE_NAMES)
        .filter(([capStr]) => caps.includes(Number(capStr)))
        .map(([capStr, name]) => ({
          id: capStr,
          name: `${name} League`,
          cap: Number(capStr),
        })),
      available_cups: Object.entries(BASE_CUPS).map(([key, def]) => {
        const rankingLoaded =
          key === 'open_gl'
            ? (remote.ranks[1500]?.length ?? 0) > 0
            : (remote.cupRanks[key]?.length ?? 0) > 0;
        const configured = (cfg.pvp?.cups || []).map(String).includes(key);
        const rankingRequested =
          key === 'open_gl' || configured || rankingLoaded || Boolean(remote.cupRankingMissing?.[key]);
        return {
          key,
          name: def.title,
          active_this_season: Boolean(def.active_this_season),
          mega_allowed: Boolean(def.mega_allowed),
          theme_rule: def.theme_rule,
          ranking_loaded: rankingLoaded,
          ranking_requested: rankingRequested,
        };
      }),
      user_cfg: cfg as unknown as Record<string, unknown>,
    },
    audit: [],
  };

  report.audit = auditReport(report);
  report.search_strings = buildSearchStringExport(report);
  return report;
}

export function serializeReportCsv(rows: ReportMon[]): string {
  const headers = [
    'Verdict',
    'Species',
    'Form',
    'Dex',
    'CP',
    'Level',
    'IV',
    'IV%',
    'Role',
    'Moves',
    'Needs Moves',
    'Status',
    'Build Dust',
    'Search String',
  ];
  const esc = (v: unknown) => {
    const s = String(v ?? '');
    if (s.includes(',') || s.includes('"') || s.includes('\n')) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.verdict,
        r.species,
        r.form,
        r.dex,
        r.cp,
        r.level,
        r.iv,
        r.iv_pct,
        r.role,
        r.moves.map((m) => m.name).join(' / '),
        (r.needs_moves || []).concat(r.needs_elite_moves || []).join(' / '),
        r.build_status || '',
        r.cost_dust,
        r.search,
      ]
        .map(esc)
        .join(','),
    );
  }
  return lines.join('\n');
}

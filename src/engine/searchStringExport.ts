import type {
  ReportJson,
  ReportMon,
  SearchStringChunk,
  SearchStringExport,
  SearchStringGroup,
  VerdictType,
} from './types';

/**
 * Builds ready-to-paste Pokémon GO in-game search strings from the current report.
 *
 * This module is export-only. It never changes verdicts, roles, keep/trade rules,
 * Max/raid logic, or cup eligibility.
 *
 * Pokémon GO search notes used here:
 *  - "," (or ":" or ";") is OR, "&" is AND, "!" is NOT.
 *  - Commas bind before "&", so an arbitrary OR of "species&cp" pairs is not
 *    possible in one string. Species and CP lists are therefore combined as
 *    "guard&dex,dex&cpX,cpY" (AND of two OR lists).
 *  - A species+CP pair can match more than one Pokémon if the box has duplicates.
 *    Such collision-prone targets cannot be isolated with the game's search bar.
 *    They are skipped by the collision guard and reported as an under-match.
 *  - The in-game search bar has a practical length limit. Every emitted chunk is
 *    kept at or below SEARCH_CHUNK_LIMIT characters (~200).
 */

export const SEARCH_CHUNK_LIMIT = 200;

const SECTION_LABELS: Record<SearchStringGroup['section'], string> = {
  core_verdicts: 'Core verdicts',
  raid_by_type: 'Raid roles by type',
  max_battle: 'Max Battle',
  pvp: 'PvP and active cups',
  trade_stock: 'Trade stock',
  cleanup: 'Cleanup',
};

const CORE_TAGS: Record<string, string> = {
  TRANSFER: 'VTRANSFER',
  TRADE: 'VTRADE',
  KEEP: 'VKEEP',
  BUILD_RAID: 'VRAID',
  BUILD_MAX: 'VMAX',
  BUILD_MEGA: 'VMEGA',
  BUILD_PVP: 'VPVP',
  BUILD_GYM: 'VGYM',
};

const CORE_LABELS: Record<string, string> = {
  TRANSFER: 'TRANSFER',
  TRADE: 'TRADE',
  KEEP: 'KEEP',
  BUILD_RAID: 'RAID (BUILD_RAID)',
  BUILD_MAX: 'MAX (BUILD_MAX)',
  BUILD_MEGA: 'MEGA (BUILD_MEGA)',
  BUILD_PVP: 'PVP (BUILD_PVP)',
  BUILD_GYM: 'GYM (BUILD_GYM)',
};

const CORE_VERDICT_ORDER: VerdictType[] = [
  'TRANSFER',
  'TRADE',
  'KEEP',
  'BUILD_RAID',
  'BUILD_MAX',
  'BUILD_MEGA',
  'BUILD_PVP',
  'BUILD_GYM',
];

/** Guard terms safe to use when removing non-targets. A term is included only when no target matches it. */
const GUARD_CANDIDATES = [
  '!shiny',
  '!4*',
  '!lucky',
  '!legendary',
  '!mythical',
  '!purified',
  '!gigantamax',
  '!costume',
  '!background',
  '!dynamax',
  '!shadow',
  '!traded',
  '!xxl',
  '!xxs',
  '!favorite',
  '!#trade',
];

function hasFlag(m: ReportMon, flag: string): boolean {
  return (m.flags || []).includes(flag);
}

function hasTag(m: ReportMon, tag: string): boolean {
  const want = tag.toLowerCase();
  return (m.mon_tags || []).some((t) => String(t).toLowerCase() === want);
}

function isHundo(m: ReportMon): boolean {
  return m.a === 15 && m.d === 15 && m.s === 15;
}

function isType(m: ReportMon, type: string): boolean {
  const want = type.toLowerCase();
  return (m.types || []).some((t) => String(t).toLowerCase() === want);
}

function termMatches(rawTerm: string, m: ReportMon): boolean {
  let term = rawTerm.trim();
  let negated = false;
  if (term.startsWith('!')) {
    negated = true;
    term = term.slice(1);
  }
  let hit = false;

  if (term.startsWith('#')) {
    hit = hasTag(m, term.slice(1));
  } else if (/^cp\d*-\d*$/.test(term)) {
    const [loRaw, hiRaw] = term.slice(2).split('-');
    const lo = loRaw === '' ? null : Number(loRaw);
    const hi = hiRaw === '' ? null : Number(hiRaw);
    hit = (lo === null || m.cp >= lo) && (hi === null || m.cp <= hi);
  } else if (/^cp\d+$/.test(term)) {
    hit = m.cp === Number(term.slice(2));
  } else if (/^\d+$/.test(term)) {
    hit = m.dex === Number(term);
  } else {
    switch (term.toLowerCase()) {
      case 'shiny':
        hit = hasFlag(m, 'Shiny');
        break;
      case 'lucky':
        hit = Boolean(m.lucky);
        break;
      case 'legendary':
        hit = Boolean(m.is_legendary);
        break;
      case 'mythical':
        hit = Boolean(m.is_mythical);
        break;
      case 'ultrabeast':
        hit = Boolean(m.is_ultra_beast);
        break;
      case 'costume':
        hit = hasFlag(m, 'Costume');
        break;
      case 'background':
        hit = hasFlag(m, 'BG');
        break;
      case 'shadow':
        hit = Boolean(m.shadow);
        break;
      case 'purified':
        hit = Boolean(m.purified);
        break;
      case 'dynamax':
        hit = hasFlag(m, 'Dynamax');
        break;
      case 'gigantamax':
        hit = hasFlag(m, 'Gigantamax');
        break;
      case 'traded':
        hit = Boolean(m.is_traded);
        break;
      case '4*':
        hit = isHundo(m);
        break;
      case 'favorite':
        hit = Boolean(m.is_favorite);
        break;
      case 'xxl':
        hit = m.size_code === 5;
        break;
      case 'xxs':
        hit = m.size_code === 1;
        break;
      default:
        // A bare type name (dragon, steel, fairy, ...) matches Pokémon types.
        hit = isType(m, term);
    }
  }

  return negated ? !hit : hit;
}

/**
 * Minimal evaluator for the search syntax this module emits.
 * It supports "&" AND, "," OR, "!" NOT, cp ranges, dex numbers, tags and the
 * status/type keywords used by the export. It does not parse Pokémon names.
 */
export function evaluateSearchQuery(query: string, mons: ReportMon[]): number {
  if (!query.trim()) return 0;
  return mons.filter((m) => queryMatches(query, m)).length;
}

export function queryMatches(query: string, m: ReportMon): boolean {
  return query
    .split('&')
    .filter((part) => part.trim().length > 0)
    .every((part) => part.split(',').some((term) => termMatches(term, m)));
}

function parseChunkQuery(query: string): { guardTokens: string[]; dexes: number[]; cps: number[] } {
  const parts = query.split('&').map((p) => p.trim()).filter(Boolean);
  const guardTokens: string[] = [];
  const dexes: number[] = [];
  const cps: number[] = [];
  for (const part of parts) {
    if (part.startsWith('!')) {
      guardTokens.push(part);
      continue;
    }
    if (/^\d+(,\d+)*$/.test(part)) {
      for (const n of part.split(',')) dexes.push(Number(n));
      continue;
    }
    if (/^cp\d+(,cp\d+)*$/.test(part)) {
      for (const c of part.split(',')) cps.push(Number(c.slice(2)));
    }
  }
  return { guardTokens, dexes, cps };
}

function passesTokens(m: ReportMon, tokens: string[]): boolean {
  return tokens.every((t) => termMatches(t, m));
}

function chooseSafeGuard(targets: ReportMon[], maxGuardLength = 80): string {
  const chosen: string[] = [];
  for (const token of GUARD_CANDIDATES) {
    const positive = token.slice(1);
    // Safe only when no target has the guarded property.
    if (targets.some((m) => termMatches(positive, m))) continue;
    const next = [...chosen, token].join('&');
    if (next.length > maxGuardLength) continue;
    chosen.push(token);
  }
  return chosen.join('&');
}

/**
 * Collision-proof chunk builder (max 200 chars per chunk).
 *
 * Like the sorter's transfer chunker, this uses "guard&dex,dex&cpX,cpY".
 * A target is skipped when its (dex, cp) pair would also match a non-target
 * that survives the guard. That is the only safe way to avoid tagging/transferring
 * the wrong Pokémon with the limited search grammar.
 */
function buildCollisionProofChunks(
  allMons: ReportMon[],
  targetMons: ReportMon[],
  guard: string,
  maxLen = SEARCH_CHUNK_LIMIT,
): { chunks: SearchStringChunk[]; excludedCollisions: number } {
  const uniqueTargets = Array.from(new Map(targetMons.map((m) => [m.id, m])).values());
  if (uniqueTargets.length === 0) return { chunks: [], excludedCollisions: 0 };

  const guardTokens = guard ? guard.split('&').filter(Boolean) : [];
  // Only Pokémon that pass the guard can ever match a generated query.
  const guardPassing = allMons.filter(
    (m) => guardTokens.length === 0 || passesTokens(m, guardTokens),
  );
  // Index guard-passing Pokémon by (dex, cp) and by dex/cp for fast checks.
  const targetIdsAll = new Set(uniqueTargets.map((m) => m.id));
  const riskySameDexCpCount = new Map<string, number>();
  for (const m of guardPassing) {
    if (targetIdsAll.has(m.id)) continue;
    const pair = `${m.dex}:${m.cp}`;
    riskySameDexCpCount.set(pair, (riskySameDexCpCount.get(pair) || 0) + 1);
  }

  // A target is unsearchable if it fails the guard, or shares exact (dex, cp)
  // with a guard-passing non-target. Duplicate targets with the same pair are
  // fine: one search string returns both of them.
  const safeTargets = uniqueTargets.filter(
    (m) =>
      guardPassing.some((x) => x.id === m.id) &&
      (riskySameDexCpCount.get(`${m.dex}:${m.cp}`) || 0) === 0,
  );
  const excludedCollisions = uniqueTargets.length - safeTargets.length;
  if (safeTargets.length === 0) return { chunks: [], excludedCollisions };

  const ordered = [...safeTargets].sort((a, b) => a.dex - b.dex || b.cp - a.cp);
  const formatQuery = (dexes: Set<number>, cps: Set<number>): string => {
    const dexPart = Array.from(dexes).join(',');
    const cpPart = Array.from(cps)
      .map((c) => `cp${c}`)
      .join(',');
    return guard ? `${guard}&${dexPart}&${cpPart}` : `${dexPart}&${cpPart}`;
  };

  const chunks: SearchStringChunk[] = [];
  let curTargets: ReportMon[] = [];
  let curIds = new Set<string>();
  let curDexes = new Set<number>();
  let curCps = new Set<number>();
  let curPairs = new Set<string>();

  const commit = () => {
    if (curTargets.length === 0) return;
    const query = formatQuery(curDexes, curCps);
    chunks.push({ index: chunks.length + 1, count: curTargets.length, query, length: query.length });
  };

  /** Returns true when the candidate chunk query would match any Pokémon outside the candidate targets. */
  const hasUnexpectedMatch = (
    ids: Set<string>,
    dexes: Set<number>,
    cps: Set<number>,
    pairs: Set<string>,
  ): boolean => {
    for (const x of guardPassing) {
      if (ids.has(x.id)) continue;
      if (!dexes.has(x.dex)) continue;
      if (!cps.has(x.cp)) continue;
      // Indistinguishable duplicate targets with the same (dex, cp) pair are
      // all returned by the same query; they are added together in this chunk.
      if (targetIdsAll.has(x.id) && pairs.has(`${x.dex}:${x.cp}`)) continue;
      return true;
    }
    return false;
  };

  for (const m of ordered) {
    if (curTargets.length === 0) {
      curTargets = [m];
      curIds = new Set([m.id]);
      curDexes = new Set([m.dex]);
      curCps = new Set([m.cp]);
      curPairs = new Set([`${m.dex}:${m.cp}`]);
      continue;
    }

    const nextIds = new Set(curIds);
    nextIds.add(m.id);
    const nextDexes = new Set(curDexes);
    nextDexes.add(m.dex);
    const nextCps = new Set(curCps);
    nextCps.add(m.cp);
    const nextPairs = new Set(curPairs);
    nextPairs.add(`${m.dex}:${m.cp}`);
    const nextQuery = formatQuery(nextDexes, nextCps);
    // Ensure the query matches only the candidate targets (no cross-product
    // hits against other targets, other chunks, or non-targets).
    const unexpectedMatch = hasUnexpectedMatch(nextIds, nextDexes, nextCps, nextPairs);

    if (nextQuery.length > maxLen || unexpectedMatch) {
      commit();
      curTargets = [m];
      curIds = new Set([m.id]);
      curDexes = new Set([m.dex]);
      curCps = new Set([m.cp]);
      curPairs = new Set([`${m.dex}:${m.cp}`]);
    } else {
      curTargets.push(m);
      curIds = nextIds;
      curDexes = nextDexes;
      curCps = nextCps;
      curPairs = nextPairs;
    }
  }
  commit();

  return { chunks, excludedCollisions };
}

function singleChunk(query: string, count: number): SearchStringChunk[] {
  return [{ index: 1, count, query, length: query.length }];
}

function makeGroup(params: {
  key: string;
  section: SearchStringGroup['section'];
  tag: string;
  label: string;
  description: string;
  targetCount: number;
  chunks: SearchStringChunk[];
  limitations?: string;
  mismatchNote?: string;
}): SearchStringGroup {
  const matchedCount = params.chunks.reduce((s, c) => s + c.count, 0);
  const mismatch = matchedCount - params.targetCount;
  const autoNote =
    mismatch !== 0
      ? `${matchedCount} matched vs ${params.targetCount} target (${mismatch > 0 ? '+' : ''}${mismatch}).`
      : '';
  const mismatchNote = params.mismatchNote || autoNote || undefined;
  return {
    key: params.key,
    section: params.section,
    section_label: SECTION_LABELS[params.section],
    tag: params.tag,
    label: params.label,
    description: params.description,
    target_count: params.targetCount,
    matched_count: matchedCount,
    mismatch,
    mismatch_note: mismatchNote,
    limitations: params.limitations,
    chunks: params.chunks,
  };
}

function collisionLimitation(excluded: number, reason = 'another group'): string | undefined {
  if (excluded <= 0) return undefined;
  return `${excluded} target Pokémon share species+CP with ${reason} and cannot be isolated by the in-game search bar; skipped by the collision guard.`;
}

function safeTagSuffix(input: string): string {
  return input.replace(/[^a-z0-9]/gi, '').toUpperCase();
}

export function buildSearchStringExport(report: ReportJson): SearchStringExport {
  const mons = report.mons || [];
  const groups: SearchStringGroup[] = [];

  // -------------------------------------------------------------------------
  // 1. Core verdicts
  // -------------------------------------------------------------------------
  for (const verdict of CORE_VERDICT_ORDER) {
    const tag = CORE_TAGS[verdict];
    const label = CORE_LABELS[verdict];
    const targetMons = mons.filter((m) => m.verdict === verdict);
    const targetCount = targetMons.length;

    if (verdict === 'KEEP') {
      // KEEP is best expressed as the complement of the other 7 verdict tags.
      // It is exact only after those tags exist in the game.
      const otherTags = CORE_VERDICT_ORDER.filter((v) => v !== 'KEEP').map((v) => CORE_TAGS[v]);
      const query = otherTags.map((t) => `!#${t}`).join('&');
      const excludedVerdicts = new Set<VerdictType>(CORE_VERDICT_ORDER.filter((v) => v !== 'KEEP'));
      const returnedMons = mons.filter((m) => !excludedVerdicts.has(m.verdict));
      groups.push(
        makeGroup({
          key: 'verdict_keep',
          section: 'core_verdicts',
          tag,
          label,
          description:
            'KEEP verdict. Tag-complement string: all Pokémon not in the other 7 verdict tags. Apply those 7 tags first.',
          targetCount,
          chunks: singleChunk(query, returnedMons.length),
          limitations:
            'Requires the other verdict tags to exist and be applied. REVIEW Pokémon are not excluded by this string, so a non-zero REVIEW count appears as a mismatch.',
          mismatchNote:
            returnedMons.length !== targetCount
              ? `Tag complement returns ${returnedMons.length} (includes ${returnedMons.length - targetCount} non-KEEP, e.g. REVIEW).`
              : undefined,
        }),
      );
      continue;
    }

    const guard = chooseSafeGuard(targetMons);
    const built = buildCollisionProofChunks(mons, targetMons, guard, SEARCH_CHUNK_LIMIT);
    groups.push(
      makeGroup({
        key: `verdict_${verdict.toLowerCase()}`,
        section: 'core_verdicts',
        tag,
        label,
        description: `Core verdict ${verdict}. Generated from current report species+CP pairs${guard ? ` with guard ${guard}` : ''}.`,
        targetCount,
        chunks: built.chunks,
        limitations: collisionLimitation(built.excludedCollisions),
      }),
    );
  }

  // -------------------------------------------------------------------------
  // 2. Raid roles by type (View A current team)
  // -------------------------------------------------------------------------
  for (const block of report.raid_teams || []) {
    const entries = block.view_a?.entries?.length ? block.view_a.entries : block.entries.filter((e) => e.slot === 'team');
    const ids = new Set(entries.map((e) => e.id));
    const targets = mons.filter((m) => ids.has(m.id));
    const guard = chooseSafeGuard(targets);
    const built = buildCollisionProofChunks(mons, targets, guard, SEARCH_CHUNK_LIMIT);
    const tag = `VR${safeTagSuffix(block.type)}`;
    groups.push(
      makeGroup({
        key: `raid_${block.type}`,
        section: 'raid_by_type',
        tag,
        label: `Raid ${block.type}`,
        description: `View A current raid team members for ${block.type} (${targets.length} Pokémon).`,
        targetCount: targets.length,
        chunks: built.chunks,
        limitations: collisionLimitation(built.excludedCollisions, 'another role/verdict'),
      }),
    );
  }

  // -------------------------------------------------------------------------
  // 3. Max Battle
  // -------------------------------------------------------------------------
  const dynamaxMons = mons.filter((m) => hasFlag(m, 'Dynamax'));
  const gmaxMons = mons.filter((m) => hasFlag(m, 'Gigantamax'));
  const dynamaxOnly = dynamaxMons.filter((m) => !hasFlag(m, 'Gigantamax'));
  const simpleMaxGroup = (
    key: string,
    tag: string,
    label: string,
    query: string,
    targetCount: number,
    description: string,
  ) => {
    const count = evaluateSearchQuery(query, mons);
    groups.push(
      makeGroup({
        key,
        section: 'max_battle',
        tag,
        label,
        description,
        targetCount,
        chunks: singleChunk(query, count),
      }),
    );
  };

  simpleMaxGroup('max_dynamax', 'VDYNAMAX', 'Dynamax', 'dynamax', dynamaxMons.length, 'All Dynamax-capable Pokémon. Includes Gigantamax.');
  simpleMaxGroup('max_gigantamax', 'VGIGANTAMAX', 'Gigantamax', 'gigantamax', gmaxMons.length, 'All Gigantamax Pokémon.');
  simpleMaxGroup(
    'max_dynamax_only',
    'VDYNAMAXONLY',
    'Dynamax only',
    'dynamax&!gigantamax',
    dynamaxOnly.length,
    'Dynamax without Gigantamax.',
  );

  const addMaxTeamGroup = (
    key: string,
    tag: string,
    label: string,
    targetMons: ReportMon[],
    description: string,
  ) => {
    const guard = chooseSafeGuard(targetMons);
    const built = buildCollisionProofChunks(mons, targetMons, guard, SEARCH_CHUNK_LIMIT);
    groups.push(
      makeGroup({
        key,
        section: 'max_battle',
        tag,
        label,
        description,
        targetCount: targetMons.length,
        chunks: built.chunks,
        limitations: collisionLimitation(built.excludedCollisions, 'another role/verdict'),
      }),
    );
  };

  const maxTeamIds = new Set((report.max_teams || []).flatMap((t) => t.entries.map((e) => e.id)));
  addMaxTeamGroup(
    'max_team_members',
    'VMAXTEAM',
    'Max team members',
    mons.filter((m) => maxTeamIds.has(m.id)),
    'Max Battle team members from all Max type teams (unique IDs).',
  );
  const tankIds = new Set((report.max_battle?.tanks || []).map((x) => x.id));
  addMaxTeamGroup(
    'max_tanks',
    'VMAXTANK',
    'Max Battle tanks',
    mons.filter((m) => tankIds.has(m.id)),
    'Max Battle slot distinction: tanks from report.max_battle.tanks.',
  );
  const healerIds = new Set((report.max_battle?.healers || []).map((x) => x.id));
  addMaxTeamGroup(
    'max_healers',
    'VMAXHEALER',
    'Max Battle healers',
    mons.filter((m) => healerIds.has(m.id)),
    'Max Battle slot distinction: healers from report.max_battle.healers.',
  );

  // -------------------------------------------------------------------------
  // 4. Great League + active cups
  // -------------------------------------------------------------------------
  const cups = report.cups || [];
  const openGl =
    cups.find((c) => c.key === 'open_gl') ||
    cups.find((c) => /open great league/i.test(c.name)) ||
    cups.find((c) => c.cp_cap === 1500 && c.allowed_types.length === 0 && c.banned_types.length === 0);
  if (openGl) {
    const query = `cp-${openGl.cp_cap}`;
    const count = evaluateSearchQuery(query, mons);
    const mismatch = count - openGl.candidate_count;
    groups.push(
      makeGroup({
        key: 'pvp_open_gl',
        section: 'pvp',
        tag: 'VGL',
        label: 'Open Great League',
        description: `Open Great League CP cap (${openGl.cp_cap}). Closest single string.`,
        targetCount: openGl.candidate_count,
        chunks: singleChunk(query, count),
        limitations:
          'A CP-cap-only string cannot exclude currently Mega-evolved Pokémon or other cup base-form rules. It can over-match.',
        mismatchNote:
          mismatch !== 0
            ? `${count} matched vs ${openGl.candidate_count} cup candidates (${mismatch > 0 ? '+' : ''}${mismatch}). The CP cap alone includes currently Mega-evolved or otherwise restricted forms.`
            : undefined,
      }),
    );
  }

  const activeCupKeys = report.settings?.cups || [];
  for (const key of activeCupKeys) {
    if (key === 'open_gl') continue;
    const cup = cups.find((c) => c.key === key);
    if (!cup) continue;
    const allowed = (cup.allowed_types || []).map((t) => String(t).toLowerCase()).filter(Boolean);
    const bannedTypes = (cup.banned_types || []).map((t) => String(t).toLowerCase()).filter(Boolean);
    const bannedSpecies = (cup.resolved_banned_species?.length ? cup.resolved_banned_species : cup.banned_species) || [];
    const query = allowed.length ? `cp-${cup.cp_cap}&${allowed.join(',')}` : `cp-${cup.cp_cap}`;
    const count = evaluateSearchQuery(query, mons);
    const mismatch = count - cup.candidate_count;
    const ruleParts: string[] = [];
    if (allowed.length) ruleParts.push(`allowed types (${allowed.join('/')})`);
    else ruleParts.push('no type restriction');
    if (bannedTypes.length) ruleParts.push(`banned types (${bannedTypes.join('/')}) cannot be excluded by this search`);
    if (bannedSpecies.length) ruleParts.push(`banned species (${bannedSpecies.slice(0, 8).join(', ')}${bannedSpecies.length > 8 ? ', ...' : ''}) cannot be excluded by this search`);
    ruleParts.push('currently Mega-evolved forms and non-type theme rules cannot be expressed');
    groups.push(
      makeGroup({
        key: `pvp_cup_${key}`,
        section: 'pvp',
        tag: `V${safeTagSuffix(key)}`,
        label: cup.name,
        description: `Active cup ${cup.name}: CP ${cup.cp_cap}${allowed.length ? ` and ${allowed.join('/')} types` : ''}. Closest generated string.`,
        targetCount: cup.candidate_count,
        chunks: singleChunk(query, count),
        limitations: `Closest string uses CP cap and allowed types. Limitation: ${ruleParts.join('; ')}.${bannedSpecies.length ? ' It over-matches the cup ban list.' : ''}${mismatch < 0 ? ' It may under-match if the cup has extra requirements.' : ''}`,
        mismatchNote:
          mismatch !== 0
            ? `${count} matched vs ${cup.candidate_count} cup candidates (${mismatch > 0 ? '+' : ''}${mismatch}). Cup ban list/extra rules cannot be fully expressed in the search bar.`
            : undefined,
      }),
    );
  }

  // -------------------------------------------------------------------------
  // 5. Trade stock
  // -------------------------------------------------------------------------
  const addSimpleTradeGroup = (
    key: string,
    tag: string,
    label: string,
    query: string,
    targetCount: number,
    description: string,
    limitations?: string,
  ) => {
    const count = evaluateSearchQuery(query, mons);
    groups.push(
      makeGroup({
        key,
        section: 'trade_stock',
        tag,
        label,
        description,
        targetCount,
        chunks: singleChunk(query, count),
        limitations,
      }),
    );
  };

  const shinyMons = mons.filter((m) => hasFlag(m, 'Shiny'));
  addSimpleTradeGroup(
    'trade_shiny',
    'VSHINY',
    'Shiny',
    'shiny',
    shinyMons.length,
    'All shiny Pokémon in the box. This is an attribute tag, not only TRADE verdict Pokémon.',
  );
  const legendaryMons = mons.filter((m) => Boolean(m.is_legendary));
  addSimpleTradeGroup(
    'trade_legendary',
    'VLEGENDARY',
    'Legendary',
    'legendary',
    legendaryMons.length,
    'All Legendary Pokémon (live PvPoke species tags). Excludes Mythical.',
  );
  const costumeMons = mons.filter((m) => hasFlag(m, 'Costume'));
  addSimpleTradeGroup(
    'trade_costume',
    'VCOSTUME',
    'Costume',
    'costume',
    costumeMons.length,
    'Pokémon with the report Costume flag.',
    'Report Costume flag includes event/form costumes. The in-game costume filter may return fewer than this report count.',
  );
  const bgMons = mons.filter((m) => hasFlag(m, 'BG'));
  addSimpleTradeGroup(
    'trade_background',
    'VBACKGROUND',
    'Background',
    'background',
    bgMons.length,
    'All Pokémon with a background.',
  );

  const stock2019 = mons.filter((m) => m.role === '2019 Trade Stock');
  const guard2019 = chooseSafeGuard(stock2019);
  const built2019 = buildCollisionProofChunks(mons, stock2019, guard2019, SEARCH_CHUNK_LIMIT);
  const all2019Count = evaluateSearchQuery('year2019', mons);
  groups.push(
    makeGroup({
      key: 'trade_2019_stock',
      section: 'trade_stock',
      tag: 'V2019STOCK',
      label: '2019 trade stock',
      description: '2019 Trade Stock role, generated from the current role field.',
      targetCount: stock2019.length,
      chunks: built2019.chunks,
      limitations: `${collisionLimitation(built2019.excludedCollisions) || ''} year2019 alone matches ${all2019Count} Pokémon (all 2019 catches); the generated species+CP list is the closest exact role string.`.trim(),
    }),
  );

  // -------------------------------------------------------------------------
  // 6. Cleanup (re-chunk the report's existing safe batches to <= 200 chars)
  // -------------------------------------------------------------------------
  const safeBatches = report.transfer?.safe_batches || [];
  for (const batch of safeBatches) {
    const allChunkParts = (batch.chunks || []).map((c) => parseChunkQuery(c.query));
    const guardTokens = allChunkParts[0]?.guardTokens || [];
    const guard = guardTokens.join('&');
    const targetMap = new Map<string, ReportMon>();
    for (const part of allChunkParts) {
      const dexSet = new Set(part.dexes);
      const cpSet = new Set(part.cps);
      for (const m of mons) {
        if (!dexSet.has(m.dex) || !cpSet.has(m.cp)) continue;
        if (guardTokens.length && !passesTokens(m, guardTokens)) continue;
        targetMap.set(m.id, m);
      }
    }
    const targets = Array.from(targetMap.values());
    const rebuilt = buildCollisionProofChunks(mons, targets, guard, SEARCH_CHUNK_LIMIT);
    const originalTargetSum = (batch.chunks || []).reduce((s, c) => s + c.count, 0);
    const searchable = targets.length;
    const reportExcluded = Math.max(0, batch.total - originalTargetSum);
    const guardExcluded = Math.max(0, originalTargetSum - searchable);
    const rechunkLost = Math.max(0, searchable - rebuilt.chunks.reduce((s, c) => s + c.count, 0));
    const tag =
      batch.key === 'common_junk' ? 'VJUNK' : batch.key === 'wait_double_candy' ? 'V2XCANDY' : batch.key === 'redundant_dupes' ? 'VDUPES' : `V${safeTagSuffix(String(batch.key))}`;
    const label =
      batch.key === 'common_junk'
        ? 'Common junk / low-IV non-protected'
        : batch.key === 'wait_double_candy'
        ? '2x Transfer Candy hold'
        : batch.key === 'redundant_dupes'
        ? 'Redundant dupes'
        : String(batch.key);
    const covered = rebuilt.chunks.reduce((s, c) => s + c.count, 0);
    const lostReasons: string[] = [];
    if (reportExcluded > 0) lostReasons.push(`${reportExcluded} excluded by the report's collision check`);
    if (guardExcluded > 0) lostReasons.push(`${guardExcluded} excluded by the batch's own safety guard (for example Background/Lucky/4*/Favorite/Dynamax)`);
    if (rechunkLost > 0) lostReasons.push(`${rechunkLost} share species+CP after re-chunking and are skipped`);
    const cleanupNote = `${batch.safety_note} Cleanup strings are re-chunked from the report's existing safe_batches and cannot remove the batch guard or recover targets the existing guard/batch excludes.`;
    groups.push(
      makeGroup({
        key: `cleanup_${batch.key}`,
        section: 'cleanup',
        tag,
        label,
        description: `${batch.title}: ${batch.subtitle}`,
        targetCount: batch.total,
        chunks: rebuilt.chunks,
        limitations: cleanupNote,
        mismatchNote:
          covered !== batch.total
            ? `${covered} of ${batch.total} batch targets covered; ${batch.total - covered} not matched (${lostReasons.join('; ')}).`
            : undefined,
      }),
    );
  }

  // -------------------------------------------------------------------------
  // 7. No-role cross-check
  // -------------------------------------------------------------------------
  const literalQuery = '!transfer&!keep&!raid&!pvp&!max&!mega&!gym&!trade';
  const crossCheckOrder = ['TRANSFER', 'KEEP', 'BUILD_RAID', 'BUILD_PVP', 'BUILD_MAX', 'BUILD_MEGA', 'BUILD_GYM', 'TRADE'];
  const crossCheckTags = crossCheckOrder.map((v) => CORE_TAGS[v]);
  const tagQuery = crossCheckTags.map((t) => `!#${t}`).join('&');
  const coveredVerdicts = new Set<VerdictType>(CORE_VERDICT_ORDER);
  const uncovered = mons.filter((m) => !coveredVerdicts.has(m.verdict));
  const existingTags = (report.tag_summary || []).map((t) => ({ name: t.name, count: t.count }));
  const notes: string[] = [
    'Generated tag names use a V prefix so they do not collide with existing in-game tags (tag search is case-insensitive).',
    `Every search string is split into chunks of at most ${SEARCH_CHUNK_LIMIT} characters.`,
    'Comma is OR and & is AND; comma binds before &, so species+CP groups use collision-guarded AND-of-OR-lists chunks.',
    'Collision-guarded chunks may under-match Pokémon whose species+CP pair is shared with another group. The mismatch columns show this.',
    'The literal no-role string uses words without #. In Pokémon GO these are name/nickname terms, not verdict/tag terms, and "mega" is a real game keyword. Use the generated !#tag form after applying the tags.',
  ];
  if (existingTags.length > 0) {
    notes.push(
      `Existing in-game tags in this export: ${existingTags.map((t) => `${t.name} (${t.count})`).join(', ')}. Use the generated V-prefixed names.`,
    );
  }

  const cross_check = {
    query: literalQuery,
    tag_query: tagQuery,
    returns_count: uncovered.length,
    returns: uncovered.map((m) => ({
      id: m.id,
      species: m.species,
      cp: m.cp,
      verdict: m.verdict,
      search: m.search,
    })),
    note:
      `Verdict coverage cross-check: ${uncovered.length} Pokémon are outside the 8 core verdict groups (REVIEW or any future verdict). ` +
      `Literal words without # are not tag filters in the game; the reliable check is the !#tag query after applying the 8 generated tags.`,
  };

  return {
    chunk_limit: SEARCH_CHUNK_LIMIT,
    groups,
    cross_check,
    existing_tags: existingTags,
    notes,
  };
}

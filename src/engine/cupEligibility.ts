import { BASE_CUPS } from './defaultConfig';
import {
  CUP_DEFINITIONS,
  CUP_SEASON_WINDOW,
  isSpeciesBanned,
  resolveCupBannedSpecies,
  type CupRuleDef,
} from './cupDefinitions';
import { currentMoves, moveLabel, type Dex } from './pveModel';
import type {
  CupCandidateRow,
  CupDef,
  CupReportEntry,
  MonModel,
  PogoConfig,
} from './types';

export interface CupDataStatus {
  evaluable: boolean;
  missing_fields: string[];
  notes: string[];
}

/** Check which rules can really be evaluated with the current data. */
export function getCupDataStatus(def: CupRuleDef): CupDataStatus {
  const missing: string[] = [];
  const notes: string[] = [];

  if (def.placeholder) {
    missing.push('event_rules');
    notes.push('Championship Series is a placeholder. Fill the event rules in cupDefinitions.ts.');
  }
  if (def.theme_rule === 'catch_season') {
    if (!CUP_SEASON_WINDOW.start_ms || !CUP_SEASON_WINDOW.end_ms) {
      missing.push('gbl_season_window');
      notes.push(
        'Catch timestamp is in the export (creationTimeMs), but the current GBL season start/end is not. Fill CUP_SEASON_WINDOW in cupDefinitions.ts.',
      );
    }
  }
  if (def.theme_rule === 'color_red_pink') {
    missing.push('color');
    notes.push('Pokemon color is not in PGSStats.json or the game master. Eligibility is not guessed.');
  }
  if (def.theme_rule === 'dex_range' && def.dex_region === 'hisui') {
    missing.push('hisui_dex_number');
    notes.push('The export has national dex numbers, not Hisui dex numbers. Eligibility is not guessed.');
  }
  return {
    evaluable: missing.length === 0,
    missing_fields: missing,
    notes,
  };
}

interface CandidateContext {
  banned: Set<string>;
  def: CupRuleDef;
  dex: Dex;
}

interface CandidateResult {
  ok: boolean;
  reason: string;
}

/**
 * Evaluate one specimen against one cup's eligibility rules (CP <= cap, types, bans, theme, Mega).
 * Pass opts.species to check the fielded evolution form instead of the current species.
 */
export function evaluateCupCandidate(
  m: MonModel,
  ctx: CandidateContext,
  opts: { species?: NonNullable<MonModel['species']> } = {},
): CandidateResult {
  const { def, dex, banned } = ctx;
  const sp = opts.species || m.species;
  if (!sp) return { ok: false, reason: 'species data not found' };
  const evolvedFrom =
    opts.species && m.species && opts.species.speciesId !== m.species.speciesId
      ? m.species.speciesName
      : null;
  const fail = (reason: string): CandidateResult => ({
    ok: false,
    reason: evolvedFrom ? `evolved form ${sp.speciesName} (from ${evolvedFrom}): ${reason}` : reason,
  });
  const ok = (reason: string): CandidateResult => ({
    ok: true,
    reason: evolvedFrom ? `evolved form ${sp.speciesName} (from ${evolvedFrom}): ${reason}` : reason,
  });

  const cap = Number(def.cp_cap ?? 1500);
  if (m.cp > cap) return fail(`CP ${m.cp} > ${cap}`);

  // PvPoke pads single types with "none" (e.g. ['normal', 'none']); drop it and dedupe.
  const types = Array.from(
    new Set(
      (sp.types || [])
        .map((t) => String(t).toLowerCase())
        .filter((t) => t && t !== 'none'),
    ),
  );
  const allowed = (def.allowed_types || []).map((t) => String(t).toLowerCase());
  const bannedTypes = (def.banned_types || []).map((t) => String(t).toLowerCase());

  if (isSpeciesBanned(sp.speciesId, banned)) {
    return fail('banned species');
  }
  if (allowed.length > 0 && !types.some((t) => allowed.includes(t))) {
    return fail(`type ${types.join('/')} not in allowed (${allowed.join('/')})`);
  }
  if (bannedTypes.length > 0 && types.some((t) => bannedTypes.includes(t))) {
    return fail(`type ${types.filter((t) => bannedTypes.includes(t)).join('/')} is banned`);
  }

  if (!def.mega_allowed && (m.is_currently_mega || sp.speciesId.includes('_mega') || sp.speciesId.endsWith('_primal'))) {
    return fail('Mega Evolution is not allowed in this cup');
  }

  const reasons: string[] = [`CP ${m.cp} <= ${cap}`];
  if (allowed.length > 0) {
    const hit = types.find((t) => allowed.includes(t));
    reasons.push(`type ${hit} is allowed (${allowed.join('/')})`);
  } else if (bannedTypes.length > 0) {
    reasons.push(`no banned type (${bannedTypes.join('/')})`);
  }
  if (def.ban_top_open_gl && def.ban_top_open_gl > 0) {
    reasons.push(`not in top ${def.ban_top_open_gl} Open Great League ban list`);
  }
  if ((def.banned_species || []).length > 0) {
    reasons.push('not on the banned species list');
  }

  switch (def.theme_rule) {
    case 'middle_evolution': {
      const fam = sp.family;
      const hasParent = Boolean(fam?.parent);
      const hasEvo = (fam?.evolutions?.length ?? 0) > 0;
      if (!hasParent || !hasEvo) {
        return fail(`not a middle evolution (${sp.speciesId})`);
      }
      reasons.push(`middle evolution (${fam?.parent} -> ${sp.speciesId} -> ${(fam?.evolutions || []).join('/')})`);
      break;
    }
    case 'dex_range': {
      if (def.dex_region === 'hisui') {
        return fail('Hisui dex number is missing');
      }
      const [min, max] = def.dex_range || [0, 9999];
      const dexNum = Number(sp.dex ?? m.dex);
      if (!(dexNum >= min && dexNum <= max)) {
        return fail(`dex #${dexNum} outside ${min}-${max}`);
      }
      reasons.push(`dex #${dexNum} in ${min}-${max}`);
      break;
    }
    case 'single_type_only': {
      if (types.length !== 1) {
        return fail(`dual-type ${types.join('/')} is not allowed`);
      }
      reasons.push(`single type ${types[0]}`);
      break;
    }
    case 'catch_season': {
      if (!CUP_SEASON_WINDOW.start_ms || !CUP_SEASON_WINDOW.end_ms) {
        return fail('GBL season window is missing');
      }
      const caught = Number((m.raw as Record<string, unknown>)?.creationTimeMs || 0);
      if (
        !(caught >= CUP_SEASON_WINDOW.start_ms && caught <= CUP_SEASON_WINDOW.end_ms)
      ) {
        return fail('caught outside the current GBL season');
      }
      reasons.push('caught in the current GBL season');
      break;
    }
    case 'color_red_pink':
      return fail('Pokemon color data is missing');
    case 'none':
    default:
      break;
  }

  reasons.push(def.mega_allowed ? 'Mega Evolution allowed' : 'Mega Evolution not allowed (base form only)');
  return ok(reasons.join('; '));
}

function movesetFor(m: MonModel, dex: Dex): string {
  const sid = m.species?.speciesId;
  const meta = sid
    ? dex.pvpMeta.get(1500)?.get(sid) || dex.pvpMeta.get(1500)?.get(`${sid}_shadow`)
    : undefined;
  const suggested = (meta?.moveset || []).slice(0, 3).map((id) => moveLabel(id)).join(' / ');
  try {
    const cur = currentMoves(dex.pve, m).map((mv) => mv.name).join(' / ');
    if (cur && !cur.includes('#')) return cur;
    if (suggested) return suggested;
    if (cur) return cur;
  } catch {
    // ignore unreadable move data
  }
  if (m.moveset) return m.moveset;
  return suggested;
}

/**
 * Build the additive cup layer for ALL defined cups. It does not touch Open Great League
 * verdicts or keep/trade rules; it only lists eligible specimens per cup.
 */
export function buildCupReport(mons: MonModel[], dex: Dex, cfg: PogoConfig): CupReportEntry[] {
  const activeCupKeys = new Set(
    Object.entries(BASE_CUPS)
      .filter(([k]) => (cfg.pvp?.cups ?? []).map(String).includes(k))
      .map(([k]) => k),
  );
  const openGlTopSids = (dex.pvpRows.get(1500) || []).map(([sid]) => sid);

  const out: CupReportEntry[] = [];
  for (const [key, def] of Object.entries(CUP_DEFINITIONS)) {
    const cupDef = BASE_CUPS[key] as CupDef | undefined;
    const status = getCupDataStatus(def);
    const requestedActive =
      activeCupKeys.has(key) || (key === 'open_gl' && Boolean(def.core_league_only));
    // Ranking data is loaded only for cups that went through the Dex cup tables.
    // Open Great League uses the Great League (1500) rankings.
    const rankingLoaded =
      key === 'open_gl'
        ? (dex.pvpRows.get(1500)?.length ?? 0) > 0
        : (dex.cupPos.get(key)?.size ?? 0) > 0;
    // A cup is requested only when it is active/selected (or Open Great League).
    // Inactive cups are not downloaded, so they must not be labeled as no data yet.
    const rankingRequested = key === 'open_gl' || requestedActive || rankingLoaded;
    const missingFields = status.missing_fields.slice();
    const notes = status.notes.slice();
    if (!rankingLoaded) {
      if (rankingRequested) {
        missingFields.push('ranking_file');
        notes.push(
          requestedActive
            ? 'No PvPoke ranking file loaded for this cup (404 or empty). It was enabled, but it is not active and has no candidate list.'
            : 'No PvPoke ranking file loaded for this cup. Eligibility is not listed without ranking data.',
        );
      } else {
        missingFields.push('ranking_not_requested');
        notes.push(
          'Ranking file not requested yet. Turn on this cup to load its PvPoke ranking file.',
        );
      }
    }
    const banned = resolveCupBannedSpecies(
      { banned_species: def.banned_species || [], ban_top_open_gl: def.ban_top_open_gl },
      openGlTopSids,
    );
    const baseEntry: CupReportEntry = {
      key,
      name: def.name,
      cp_cap: Number(def.cp_cap ?? 1500),
      active_this_season: Boolean(def.active_this_season),
      active: requestedActive && rankingLoaded,
      mega_allowed: Boolean(def.mega_allowed),
      theme_rule: def.theme_rule,
      allowed_types: (def.allowed_types || []).slice(),
      banned_types: (def.banned_types || []).slice(),
      banned_species: (def.banned_species || []).slice(),
      resolved_banned_species: Array.from(banned).sort(),
      evaluable: status.evaluable && rankingLoaded,
      missing_fields: missingFields,
      notes,
      ranking_loaded: rankingLoaded,
      ranking_requested: rankingRequested,
      ranking_status: rankingLoaded
        ? 'loaded'
        : rankingRequested
        ? 'no_ranking_data'
        : 'not_requested',
      evaluated_count: 0,
      candidate_count: 0,
      candidates: [],
    };

    if (!baseEntry.evaluable || !cupDef) {
      out.push(baseEntry);
      continue;
    }

    const candidates: CupCandidateRow[] = [];
    for (const m of mons) {
      if (!m.species) continue;
      const res = evaluateCupCandidate(m, { banned, def, dex });
      if (!res.ok) continue;
      candidates.push({
        id: m.uid,
        species: m.species.speciesName,
        sid: m.species.speciesId,
        dex: m.dex,
        form: m.form_name || '',
        iv: `${m.a}/${m.d}/${m.s}`,
        cp: m.cp,
        level: Math.round(m.level * 10) / 10,
        moveset: movesetFor(m, dex),
        reason: res.reason,
      });
    }
    candidates.sort(
      (a, b) =>
        a.species.localeCompare(b.species) ||
        b.cp - a.cp ||
        a.iv.localeCompare(b.iv) ||
        a.id.localeCompare(b.id),
    );
    baseEntry.evaluated_count = mons.length;
    baseEntry.candidate_count = candidates.length;
    baseEntry.candidates = candidates;
    out.push(baseEntry);
  }
  return out;
}

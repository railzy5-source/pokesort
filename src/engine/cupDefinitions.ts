import type { CupThemeRule } from './types';

/**
 * Great League cup definitions.
 *
 * Edit this table per season. No code change is needed to change a cup rule or to
 * make a cup active this season:
 *   - active_this_season: true  -> cup is in the default active set (still controllable in Settings / pvp.cups)
 *   - allowed_types: a Pokemon must have at least one of these types (empty / omitted = any type)
 *   - banned_types: a Pokemon with any of these types is not eligible
 *   - banned_species: species ids (lower case, e.g. "swampert"). Forms below a base id are also banned.
 *   - mega_allowed: true -> Mega Evolution is allowed in this cup
 *   - theme_rule: extra rule, one of:
 *       catch_season | middle_evolution | dex_range | color_red_pink | single_type_only | none
 *
 * Solved from current PGSStats.json + game master data:
 *   cp_cap, allowed_types, banned_types, banned_species, mega_allowed,
 *   middle_evolution (species family), dex_range (national dex number = pokemonId),
 *   single_type_only (species types), Remix ban list (Open Great League top N).
 *
 * Needs extra data (reported as not evaluable, never faked):
 *   catch_season  -> catch timestamp is in the export (creationTimeMs), but the current
 *                    GBL season start/end window is not. Fill CUP_SEASON_WINDOW below.
 *   color_red_pink -> Pokemon color is not in PGSStats.json or the game master.
 *   dex_range with dex_region "hisui" -> the export has national dex, not Hisui dex numbers.
 *   placeholder entries -> rules are filled by the event organizer.
 */
export interface CupRuleDef {
  key: string;
  name: string;
  cp_cap: number;
  allowed_types?: string[];
  banned_types?: string[];
  banned_species: string[];
  mega_allowed: boolean;
  theme_rule: CupThemeRule;
  /** true = in the default active set for this season. */
  active_this_season: boolean;
  /** Core Great League entry: it is always active through the Great League (1500) league, not pvp.cups. */
  core_league_only?: boolean;
  /** Optional dex range [min, max] for theme_rule "dex_range". */
  dex_range?: [number, number];
  /** For Hisui dex: national dex cannot be used. Needs a Hisui dex number map. */
  dex_region?: 'hisui';
  /** Remix only: automatically ban the top N species of Open Great League. Set 0 to use banned_species only. */
  ban_top_open_gl?: number;
  /** Placeholder event cup: not evaluated until rules are filled in. */
  placeholder?: boolean;
  /** PvPoke ranking file slug. */
  file: string;
  notes?: string;
}

/**
 * Current GBL season catch window (UTC milliseconds). The export does not contain the
 * season start/end dates, so Catch Cup cannot be evaluated until both are filled in.
 * Example: season 32, start 2026-12-02T20:00:00Z, end 2027-03-03T20:00:00Z.
 */
export const CUP_SEASON_WINDOW: {
  season: number | null;
  start_ms: number | null;
  end_ms: number | null;
} = {
  season: null,
  start_ms: null,
  end_ms: null,
};

const typeCup = (
  key: string,
  name: string,
  allowed_types: string[],
  extra: Partial<CupRuleDef> = {},
): CupRuleDef => ({
  key,
  name,
  cp_cap: 1500,
  allowed_types,
  banned_species: [],
  mega_allowed: false,
  theme_rule: 'none',
  active_this_season: false,
  file: key,
  ...extra,
});

export const CUP_DEFINITIONS: Record<string, CupRuleDef> = {
  // ---------------- Core ----------------
  open_gl: {
    key: 'open_gl',
    name: 'Open Great League',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'none',
    active_this_season: true,
    core_league_only: true,
    file: 'great',
    notes: 'Core format. Active through the Great League (1500) league.',
  },
  great_league_mega: {
    key: 'great_league_mega',
    name: 'Great League Mega Edition',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: true,
    theme_rule: 'none',
    active_this_season: false,
    file: 'greatmegas',
  },
  great_league_remix: {
    key: 'great_league_remix',
    name: 'Great League Remix',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    // Manual ban list. To use an exact list instead of the automatic top N, set ban_top_open_gl: 0.
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'none',
    active_this_season: false,
    ban_top_open_gl: 10,
    file: 'remix',
    notes: 'Bans the top 10 Open Great League species (ban_top_open_gl, editable) plus banned_species.',
  },

  // ---------------- Type-restricted (19 + mega variants) ----------------
  color: typeCup('color', 'Color Cup', ['fire', 'water', 'grass', 'electric']),
  color_mega: typeCup('color_mega', 'Color Cup (Mega Edition)', ['fire', 'water', 'grass', 'electric'], {
    mega_allowed: true,
    file: 'color',
  }),
  devon: typeCup('devon', 'Devon Cup', ['bug', 'steel', 'rock', 'ground', 'electric']),
  electric: typeCup('electric', 'Electric Cup', ['electric'], {
    banned_species: ['stunfisk', 'stunfisk_galarian', 'heliolisk', 'charjabug', 'vikavolt'],
  }),
  fantasy: typeCup('fantasy', 'Fantasy Cup', ['dragon', 'steel', 'fairy'], {
    active_this_season: true,
  }),
  fighting: typeCup('fighting', 'Fighting Cup', ['fighting'], {
    banned_types: ['flying', 'psychic', 'ghost'],
  }),
  flying: typeCup('flying', 'Flying Cup', ['flying']),
  fossil: typeCup('fossil', 'Fossil Cup', ['water', 'rock', 'steel']),
  halloween: typeCup('halloween', 'Halloween Cup', ['poison', 'bug', 'ghost', 'dark', 'fairy']),
  halloween_mega: typeCup('halloween_mega', 'Halloween Cup (Mega Edition)', ['poison', 'bug', 'ghost', 'dark', 'fairy'], {
    mega_allowed: true,
    file: 'halloween',
  }),
  holiday: typeCup('holiday', 'Holiday Cup', ['normal', 'grass', 'electric', 'ice', 'flying', 'ghost']),
  jungle: typeCup('jungle', 'Jungle Cup', ['normal', 'grass', 'electric', 'bug', 'flying', 'poison', 'ground', 'dark']),
  kingdom: typeCup('kingdom', 'Kingdom Cup', ['fairy', 'dragon', 'steel']),
  mountain: typeCup('mountain', 'Mountain Cup', ['ice', 'ground', 'rock', 'steel'], {
    banned_species: ['swampert'],
  }),
  psychic: typeCup('psychic', 'Psychic Cup', ['psychic'], {
    banned_species: ['mew'],
  }),
  scroll: typeCup('scroll', 'Scroll Cup', ['water', 'fighting', 'dark'], {
    banned_species: ['primarina'],
  }),
  spring: typeCup('spring', 'Spring Cup', ['water', 'grass', 'fairy']),
  summer: typeCup('summer', 'Summer Cup', ['normal', 'fire', 'water', 'grass', 'electric', 'bug']),
  sunshine: typeCup('sunshine', 'Sunshine Cup', ['normal', 'fire', 'grass', 'ground']),
  weather: typeCup('weather', 'Weather Cup', ['fire', 'water', 'ice', 'rock']),
  willpower: typeCup('willpower', 'Willpower Cup', ['fighting', 'psychic', 'dark'], {
    banned_species: ['gardevoir'],
  }),

  // ---------------- Theme (12, including Catch Mega) ----------------
  catch: {
    key: 'catch',
    name: 'Catch Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'catch_season',
    active_this_season: false,
    file: 'catch',
    notes: 'Caught in the current GBL season. Needs CUP_SEASON_WINDOW dates.',
  },
  catch_mega: {
    key: 'catch_mega',
    name: 'Catch Cup (Mega Edition)',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: true,
    theme_rule: 'catch_season',
    active_this_season: false,
    file: 'catch',
    notes: 'Caught in the current GBL season, Mega allowed. Needs CUP_SEASON_WINDOW dates.',
  },
  evolution: {
    key: 'evolution',
    name: 'Evolution Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'middle_evolution',
    active_this_season: false,
    file: 'evolution',
    notes: 'Middle-stage evolution only.',
  },
  kanto: {
    key: 'kanto',
    name: 'Kanto Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'dex_range',
    dex_range: [1, 151],
    active_this_season: false,
    file: 'kanto',
  },
  johto: {
    key: 'johto',
    name: 'Johto Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'dex_range',
    dex_range: [152, 251],
    active_this_season: false,
    file: 'johto',
  },
  hoenn: {
    key: 'hoenn',
    name: 'Hoenn Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'dex_range',
    dex_range: [252, 386],
    active_this_season: false,
    file: 'hoenn',
  },
  sinnoh: {
    key: 'sinnoh',
    name: 'Sinnoh Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'dex_range',
    dex_range: [387, 493],
    active_this_season: false,
    file: 'sinnoh',
  },
  hisui: {
    key: 'hisui',
    name: 'Hisui Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'dex_range',
    dex_region: 'hisui',
    active_this_season: false,
    file: 'hisui',
    notes: 'Needs Hisui dex numbers; national dex is not a substitute.',
  },
  love: {
    key: 'love',
    name: 'Love Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'color_red_pink',
    active_this_season: false,
    file: 'love',
    notes: 'Red / pink Pokemon. Needs Pokemon color data.',
  },
  retro: {
    key: 'retro',
    name: 'Retro Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: ['dark', 'steel', 'fairy'],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'none',
    active_this_season: false,
    file: 'retro',
  },
  single_type: {
    key: 'single_type',
    name: 'Single-Type Cup',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'single_type_only',
    active_this_season: false,
    file: 'singletype',
  },
  championship_series: {
    key: 'championship_series',
    name: 'Championship Series',
    cp_cap: 1500,
    allowed_types: [],
    banned_types: [],
    banned_species: [],
    mega_allowed: false,
    theme_rule: 'none',
    active_this_season: false,
    placeholder: true,
    file: 'championship',
    notes: 'Custom per event. Fill allowed_types / banned_types / banned_species / theme_rule, then set placeholder: false.',
  },
};

/** Keys in the default active set (core Great League is active through the league, not pvp.cups). */
export function getActiveSeasonCupKeys(): string[] {
  return Object.values(CUP_DEFINITIONS)
    .filter((d) => d.active_this_season && !d.core_league_only)
    .map((d) => d.key);
}

/** Normalize a species id for ban-list checks. */
export function normSid(sid: string): string {
  return String(sid || '').toLowerCase().trim();
}

/** Base species id without Shadow suffix. */
export function baseSid(sid: string): string {
  return normSid(sid).replace(/_shadow$/, '');
}

/** True when sid is in the ban set, or is a form below a banned base id (e.g. stunfisk_galarian). */
export function isSpeciesBanned(sid: string, banned: Set<string>): boolean {
  const base = baseSid(sid);
  if (banned.has(base)) return true;
  for (const b of banned) {
    if (b && base.startsWith(`${b}_`)) return true;
  }
  return false;
}

/** Resolve a cup's banned species list, including the automatic Remix Open GL top N ban. */
export function resolveCupBannedSpecies(
  def: Pick<CupDefLike, 'banned_species' | 'ban_top_open_gl'>,
  openGlTopSids: string[],
): Set<string> {
  const out = new Set((def.banned_species || []).map(normSid).filter(Boolean));
  const topN = Math.max(0, Number(def.ban_top_open_gl || 0));
  if (topN > 0) {
    // Ban N distinct species (Shadow / multiple rows of the same species count once).
    const seen = new Set<string>();
    for (const rawSid of openGlTopSids) {
      const b = baseSid(rawSid);
      if (!b || seen.has(b)) continue;
      seen.add(b);
      out.add(b);
      if (seen.size >= topN) break;
    }
  }
  return out;
}

interface CupDefLike {
  banned_species: string[];
  ban_top_open_gl?: number;
}

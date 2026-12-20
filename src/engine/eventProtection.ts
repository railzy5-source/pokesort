/**
 * Data-driven event protection tables.
 *
 * Add new event backgrounds / rare costumes here instead of editing placement logic.
 * A background card ID or costume form that is not listed is treated as UNRECOGNISED:
 * the sorter keeps it with a REVIEW note ("verify before transfer") instead of
 * defaulting it to TRANSFER.
 */
import type { MonModel } from './types';

export interface BackgroundAllowRule {
  /** Location card id from pokemonDisplay.locationCard. */
  card_id: string;
  /** Plain-language label shown to the player / maintainer. */
  label: string;
  /** Species ids that give this card value (lower case). Omitted = any species. */
  species?: string[];
  require_shiny?: boolean;
  require_costume?: boolean;
  require_gigantamax?: boolean;
  require_hundo?: boolean;
  require_legendary?: boolean;
  require_mega?: boolean;
}

/** Background cards that have real collection or trade value. */
export const BACKGROUND_ALLOWLIST: BackgroundAllowRule[] = [
  { card_id: '336', label: 'Pikachu costume background', species: ['pikachu'], require_costume: true },
  { card_id: '418', label: 'Shiny Lapras background', species: ['lapras'], require_shiny: true },
  { card_id: '241', label: 'Shiny Articuno background', species: ['articuno'], require_shiny: true },
  { card_id: '8', label: 'Shiny Duskull background', species: ['duskull'], require_shiny: true },
  { card_id: '8', label: 'Costume Duskull background', species: ['duskull'], require_costume: true },
  { card_id: '340', label: 'Costume Cubone background', species: ['cubone'], require_costume: true },
  { card_id: '419', label: 'Hawlucha background', species: ['hawlucha'] },
  { card_id: '407', label: 'Hundo Mewtwo background', species: ['mewtwo'], require_hundo: true },
  { card_id: '224', label: 'Mega-capable Delphox background', species: ['delphox'], require_mega: true },
  { card_id: '420', label: 'Legendary background', require_legendary: true },
  { card_id: '420', label: 'G-Max Duraludon background', species: ['duraludon'], require_gigantamax: true },
  { card_id: '426', label: 'Legendary background', require_legendary: true },
  { card_id: '213', label: 'Shiny Nickit / Pawniard background', species: ['nickit', 'pawniard'], require_shiny: true },
];

const KNOWN_BACKGROUND_CARD_IDS: ReadonlySet<string> = new Set(
  BACKGROUND_ALLOWLIST.map((rule) => rule.card_id),
);

/** True when the card id appears in the allowlist (even if this specimen does not match the value rule). */
export function isKnownBackgroundCard(cardId: string): boolean {
  return KNOWN_BACKGROUND_CARD_IDS.has(String(cardId || '').trim());
}

export function matchBackgroundAllowlist(m: MonModel): boolean {
  const card = String(m.location_card || '').trim();
  const sid = String(m.species?.speciesId || '').toLowerCase();
  const legendary = Boolean(m.species?.tags?.some((t) => t === 'legendary'));
  for (const rule of BACKGROUND_ALLOWLIST) {
    if (rule.card_id !== card) continue;
    if (rule.species && !rule.species.includes(sid)) continue;
    if (rule.require_shiny && !m.is_shiny) continue;
    if (rule.require_costume && !m.is_costume) continue;
    if (rule.require_gigantamax && !m.is_gigantamax) continue;
    if (rule.require_hundo && !(m.a === 15 && m.d === 15 && m.s === 15)) continue;
    if (rule.require_legendary && !legendary) continue;
    if (rule.require_mega && !m.mega_sid) continue;
    return true;
  }
  return false;
}

export interface RareCostumeRule {
  /** Stable identifier for the form family. */
  id: string;
  /** Plain-language label. */
  label: string;
  /** Pattern matched against lower-case alphanumeric-only form_name. */
  pattern: RegExp;
}

/** Costume / event forms that keep above-normal value. */
export const RARE_COSTUME_RULES: RareCostumeRule[] = [
  { id: 'espeon_gofest2024_sscarf', label: 'Espeon GO Fest 2024 scarf', pattern: /^espeongofest2024sscarf$/ },
  { id: 'umbreon_gofest2024_mscarf', label: 'Umbreon GO Fest 2024 scarf', pattern: /^umbreongofest2024mscarf$/ },
  { id: 'pikachu_gofest2024_tiara', label: 'Pikachu GO Fest 2024 tiara', pattern: /^pikachugofest2024[sm]tiara$/ },
  { id: 'pikachu_tshirt03', label: 'Pikachu T-shirt 03', pattern: /^pikachutshirt03$/ },
  { id: 'pikachu_halloween2026', label: 'Pikachu Halloween 2026', pattern: /^pikachuhalloween2026$/ },
  { id: 'zubat_halloween202601', label: 'Zubat Halloween 2026', pattern: /^zubathalloween202601$/ },
  { id: 'charmander_goggles2026', label: 'Charmander Goggles 2026', pattern: /^charmandergoggles2026$/ },
  { id: 'pikachu_anniversary2026_singapore01', label: 'Pikachu Anniversary 2026 Singapore', pattern: /^pikachuanniversary2026singapore01$/ },
  { id: 'pikachu_glasshelmet2026', label: 'Pikachu Glass Helmet 2026', pattern: /^pikachuglasshelmet2026$/ },
  { id: 'pikachu_visor2026', label: 'Pikachu Visor 2026', pattern: /^pikachuvisor2026$/ },
  { id: 'spinda_03_05', label: 'Spinda pattern 03/05', pattern: /^spinda0[35]$/ },
  { id: 'unown_letter', label: 'Unown letter form', pattern: /^unown[a-z]+$/ },
  { id: 'flabebe_color', label: 'Flabébé flower color', pattern: /^flabebe[a-z]+$/ },
  { id: 'minior_color', label: 'Minior core color', pattern: /^minior[a-z]+$/ },
  { id: 'sinistea_form', label: 'Sinistea form', pattern: /^sinistea.*$/ },
  { id: 'furfrou_trim', label: 'Furfrou trim', pattern: /^furfrou(?!natural)[a-z]+$/ },
];

function normFormName(formName: string): string {
  return String(formName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

/** True when the form matches one of the rare costume rules. */
export function isRareCostumeForm(formName: string): boolean {
  const form = normFormName(formName);
  return RARE_COSTUME_RULES.some((rule) => rule.pattern.test(form));
}

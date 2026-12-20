/**
 * Tests: generated in-game search strings (chunking, counts, mismatch flags,
 * no-role cross-check, dynamic regeneration).
 * Run: npx tsx scripts/test-search-string-export.mts
 */
import fs from 'node:fs';
import { generateSamplePgsStatsJson } from '../src/engine/sampleGenerator';
import { runFullAnalysis } from '../src/engine/sorterEngine';
import { buildSearchStringExport } from '../src/engine/searchStringExport';
import type { ReportJson, ReportMon, SearchStringGroup, VerdictType } from '../src/engine/types';

let checks = 0;
let fails = 0;
const check = (ok: boolean, msg: string) => {
  checks++;
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

const CORE: VerdictType[] = [
  'TRANSFER',
  'TRADE',
  'KEEP',
  'BUILD_RAID',
  'BUILD_MAX',
  'BUILD_MEGA',
  'BUILD_PVP',
  'BUILD_GYM',
];
const TAG_TO_VERDICT: Record<string, VerdictType> = {
  VTRANSFER: 'TRANSFER',
  VTRADE: 'TRADE',
  VKEEP: 'KEEP',
  VRAID: 'BUILD_RAID',
  VMAX: 'BUILD_MAX',
  VMEGA: 'BUILD_MEGA',
  VPVP: 'BUILD_PVP',
  VGYM: 'BUILD_GYM',
};

function hasFlag(m: ReportMon, flag: string): boolean {
  return (m.flags || []).includes(flag);
}
function isType(m: ReportMon, type: string): boolean {
  return (m.types || []).some((t) => String(t).toLowerCase() === type.toLowerCase());
}
function termMatches(rawTerm: string, m: ReportMon): boolean {
  let term = rawTerm.trim();
  let neg = false;
  if (term.startsWith('!')) {
    neg = true;
    term = term.slice(1);
  }
  let hit = false;
  if (term.startsWith('#')) {
    hit = (m.mon_tags || []).some((t) => String(t).toLowerCase() === term.slice(1).toLowerCase());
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
      case 'shiny': hit = hasFlag(m, 'Shiny'); break;
      case 'lucky': hit = Boolean(m.lucky); break;
      case 'legendary': hit = Boolean(m.is_legendary); break;
      case 'mythical': hit = Boolean(m.is_mythical); break;
      case 'ultrabeast': hit = Boolean(m.is_ultra_beast); break;
      case 'costume': hit = hasFlag(m, 'Costume'); break;
      case 'background': hit = hasFlag(m, 'BG'); break;
      case 'shadow': hit = Boolean(m.shadow); break;
      case 'purified': hit = Boolean(m.purified); break;
      case 'dynamax': hit = hasFlag(m, 'Dynamax'); break;
      case 'gigantamax': hit = hasFlag(m, 'Gigantamax'); break;
      case 'traded': hit = Boolean(m.is_traded); break;
      case '4*': hit = m.a === 15 && m.d === 15 && m.s === 15; break;
      case 'favorite': hit = Boolean(m.is_favorite); break;
      case 'xxl': hit = m.size_code === 5; break;
      case 'xxs': hit = m.size_code === 1; break;
      default: hit = isType(m, term);
    }
  }
  return neg ? !hit : hit;
}
function evalQuery(query: string, mons: ReportMon[]): number {
  if (!query.trim()) return 0;
  return mons.filter((m) =>
    query
      .split('&')
      .filter((p) => p.trim())
      .every((part) => part.split(',').some((term) => termMatches(term, m))),
  ).length;
}
function evalTagComplement(query: string, mons: ReportMon[]): number {
  const excluded = new Set<VerdictType>();
  for (const part of query.split('&')) {
    const mm = part.trim().match(/^!#(V[A-Z0-9]+)$/);
    if (mm && TAG_TO_VERDICT[mm[1]]) excluded.add(TAG_TO_VERDICT[mm[1]]);
  }
  return mons.filter((m) => !excluded.has(m.verdict)).length;
}

function expectedTarget(report: ReportJson, g: SearchStringGroup): number {
  const mons = report.mons;
  if (g.section === 'core_verdicts') {
    const verdict = Object.entries(TAG_TO_VERDICT).find(([, v]) => `verdict_${v.toLowerCase()}` === g.key)?.[1];
    return verdict ? mons.filter((m) => m.verdict === verdict).length : -1;
  }
  if (g.section === 'raid_by_type') {
    const type = g.key.replace(/^raid_/, '');
    const block = (report.raid_teams || []).find((b) => b.type === type);
    if (!block) return -1;
    const entries = block.view_a?.entries?.length ? block.view_a.entries : block.entries.filter((e) => e.slot === 'team');
    return new Set(entries.map((e) => e.id)).size;
  }
  if (g.section === 'max_battle') {
    if (g.key === 'max_dynamax') return mons.filter((m) => hasFlag(m, 'Dynamax')).length;
    if (g.key === 'max_gigantamax') return mons.filter((m) => hasFlag(m, 'Gigantamax')).length;
    if (g.key === 'max_dynamax_only') return mons.filter((m) => hasFlag(m, 'Dynamax') && !hasFlag(m, 'Gigantamax')).length;
    if (g.key === 'max_team_members') return new Set((report.max_teams || []).flatMap((t) => t.entries.map((e) => e.id))).size;
    if (g.key === 'max_tanks') return new Set((report.max_battle?.tanks || []).map((x) => x.id)).size;
    if (g.key === 'max_healers') return new Set((report.max_battle?.healers || []).map((x) => x.id)).size;
    return -1;
  }
  if (g.section === 'pvp') {
    const key = g.key === 'pvp_open_gl' ? 'open_gl' : g.key.replace(/^pvp_cup_/, '');
    const cup = (report.cups || []).find((c) => c.key === key);
    return cup ? cup.candidate_count : -1;
  }
  if (g.section === 'trade_stock') {
    if (g.key === 'trade_shiny') return mons.filter((m) => hasFlag(m, 'Shiny')).length;
    if (g.key === 'trade_legendary') return mons.filter((m) => Boolean(m.is_legendary)).length;
    if (g.key === 'trade_costume') return mons.filter((m) => hasFlag(m, 'Costume')).length;
    if (g.key === 'trade_background') return mons.filter((m) => hasFlag(m, 'BG')).length;
    if (g.key === 'trade_2019_stock') return mons.filter((m) => m.role === '2019 Trade Stock').length;
    return -1;
  }
  if (g.section === 'cleanup') {
    const batchKey = g.key.replace(/^cleanup_/, '');
    const batch = (report.transfer?.safe_batches || []).find((b) => b.key === batchKey);
    return batch ? batch.total : -1;
  }
  return -1;
}

async function main() {
  const live = process.env.POKESORT_LIVE === '1';
  console.log(`1. Report contains generated search-string export (${live ? 'live PGSStats.json' : 'sample generator, offline'})`);
  const raw = live ? JSON.parse(fs.readFileSync('PGSStats.json', 'utf8')) : generateSamplePgsStatsJson();
  const { report } = live
    ? await runFullAnalysis(raw as any, {}, {})
    : await runFullAnalysis(raw as any, {}, { useOfflineFallbackOnly: true });
  const exp = report.search_strings;
  check(Boolean(exp), 'report.search_strings is generated');
  if (!exp) {
    console.log(`\n${fails} FAILED / ${checks} checks`);
    process.exit(1);
  }
  check(exp.chunk_limit === 200, `chunk limit is 200 (${exp.chunk_limit})`);
  check(exp.groups.length > 0, `groups exist (${exp.groups.length})`);

  console.log('\n2. Required tag groups exist');
  const tags = new Set(exp.groups.map((g) => g.tag));
  for (const t of ['VTRANSFER', 'VTRADE', 'VKEEP', 'VRAID', 'VMAX', 'VMEGA', 'VPVP', 'VGYM']) {
    check(tags.has(t), `core verdict tag ${t}`);
  }
  for (const block of report.raid_teams || []) {
    check(tags.has(`VR${block.type.toUpperCase()}`), `raid type tag VR${block.type.toUpperCase()}`);
  }
  for (const t of ['VDYNAMAX', 'VGIGANTAMAX', 'VMAXTEAM', 'VMAXTANK', 'VMAXHEALER']) {
    check(tags.has(t), `Max Battle tag ${t}`);
  }
  check(tags.has('VGL'), 'Great League tag VGL');
  for (const key of report.settings?.cups || []) {
    const suffix = key.replace(/[^a-z0-9]/gi, '').toUpperCase();
    check(tags.has(`V${suffix}`), `active cup tag V${suffix}`);
  }
  for (const t of ['VSHINY', 'VLEGENDARY', 'VCOSTUME', 'VBACKGROUND', 'V2019STOCK']) {
    check(tags.has(t), `trade stock tag ${t}`);
  }
  for (const t of ['VJUNK', 'V2XCANDY', 'VDUPES']) {
    check(tags.has(t), `cleanup tag ${t}`);
  }

  console.log('\n3. Every chunk is <= 200 chars and counts match report targets');
  let matchedGroups = 0;
  let flaggedMismatchGroups = 0;
  for (const g of exp.groups) {
    const target = expectedTarget(report, g);
    check(g.target_count === target, `${g.tag}: target_count ${g.target_count} equals report count ${target}`);
    check(
      g.chunks.length > 0 || g.target_count === 0 || g.mismatch !== 0,
      `${g.tag}: has search chunks when target > 0 (or flagged collision-only mismatch)`,
    );
    let actual = 0;
    let chunksOk = true;
    let indexesOk = true;
    for (let i = 0; i < g.chunks.length; i++) {
      const ch = g.chunks[i];
      if (ch.index !== i + 1) indexesOk = false;
      if (ch.query.length !== ch.length || ch.length > exp.chunk_limit || ch.length <= 0) chunksOk = false;
      const c = g.key === 'verdict_keep' ? evalTagComplement(ch.query, report.mons) : evalQuery(ch.query, report.mons);
      if (c !== ch.count) {
        check(false, `${g.tag} chunk ${ch.index}: evaluator matched ${c}, stored ${ch.count}`);
      }
      actual += c;
    }
    check(chunksOk, `${g.tag}: all chunks <= ${exp.chunk_limit} chars and lengths recorded`);
    check(indexesOk, `${g.tag}: chunk indexes are sequential`);
    check(actual === g.matched_count, `${g.tag}: actual matched count ${actual} equals stored ${g.matched_count}`);
    check(g.mismatch === actual - target, `${g.tag}: mismatch ${g.mismatch} equals actual-target (${actual - target})`);
    if (g.mismatch === 0) {
      matchedGroups++;
    } else {
      flaggedMismatchGroups++;
      check(Boolean(g.mismatch_note && g.mismatch_note.trim()), `${g.tag}: mismatch is flagged with a note`);
      check(Boolean(g.limitations && g.limitations.trim()), `${g.tag}: mismatch has a limitation note`);
    }
  }
  console.log(`     exact groups: ${matchedGroups}; flagged mismatch groups: ${flaggedMismatchGroups}`);

  console.log('\n4. No-role cross-check');
  check(
    exp.cross_check.query === '!transfer&!keep&!raid&!pvp&!max&!mega&!gym&!trade',
    'literal cross-check string is present exactly',
  );
  const uncovered = report.mons.filter((m) => !CORE.includes(m.verdict));
  check(
    exp.cross_check.returns_count === uncovered.length,
    `cross-check returns count ${exp.cross_check.returns_count} equals Pokémon outside the 8 verdict groups (${uncovered.length})`,
  );
  check(
    exp.cross_check.returns.length === uncovered.length &&
      exp.cross_check.returns.every((r, i) => r.id === uncovered[i].id),
    'cross-check list matches the uncovered Pokémon',
  );
  const expectedTagQuery = ['VTRANSFER', 'VKEEP', 'VRAID', 'VPVP', 'VMAX', 'VMEGA', 'VGYM', 'VTRADE']
    .map((t) => `!#${t}`)
    .join('&');
  check(exp.cross_check.tag_query === expectedTagQuery, `tag-form cross-check is ${expectedTagQuery}`);

  console.log('\n4b. Quick-tagging searches are one tag per group (never a multi-tag batch)');
  const untaggedSearches = report.tag_audit?.untagged_build_searches || [];
  check(
    Array.isArray(untaggedSearches),
    `tag_audit exposes untagged_build_searches (${untaggedSearches.length} tag groups)`,
  );
  const untaggedTotal = untaggedSearches.reduce((s, g) => s + g.count, 0);
  check(
    untaggedTotal === (report.tag_audit?.untagged_build_count ?? 0),
    `per-tag untagged searches cover all untagged builds (${untaggedTotal}/${report.tag_audit?.untagged_build_count ?? 0})`,
  );
  for (const g of untaggedSearches) {
    check(
      !/[&,]/.test(g.tag) && Boolean(g.tag),
      `search group tag "${g.tag}" is a single tag`,
    );
    check(
      g.chunks.every((c) => c.query.length <= 1950 && c.query.length === c.length),
      `#${g.tag}: every chunk is within 1950 chars (${g.chunks.length} chunk${g.chunks.length === 1 ? '' : 's'})`,
    );
  }
  const multiTagCombined = report.tag_audit?.untagged_build_search || '';
  if (untaggedSearches.length > 1) {
    check(
      Boolean(multiTagCombined),
      'legacy combined field is kept only for backward compatibility; UI uses per-tag groups',
    );
  }

  console.log('\n5. Export regenerates from changed report data (not hardcoded)');
  const modified: ReportJson = JSON.parse(JSON.stringify(report));
  const movable = modified.mons.find((m) => m.verdict === 'KEEP');
  check(Boolean(movable), 'sample has a KEEP Pokémon to move');
  if (movable) {
    movable.verdict = 'TRANSFER';
    const exp2 = buildSearchStringExport(modified);
    const gTransfer = exp2.groups.find((g) => g.tag === 'VTRANSFER');
    const gKeep = exp2.groups.find((g) => g.tag === 'VKEEP');
    const origTransfer = exp.groups.find((g) => g.tag === 'VTRANSFER');
    const origKeep = exp.groups.find((g) => g.tag === 'VKEEP');
    check(
      Boolean(gTransfer && origTransfer && gTransfer.target_count === origTransfer!.target_count + 1),
      'moving one KEEP to TRANSFER increases VTRANSFER target_count by 1',
    );
    check(
      Boolean(gKeep && origKeep && gKeep.target_count === origKeep!.target_count - 1),
      'moving one KEEP to TRANSFER decreases VKEEP target_count by 1',
    );
  }

  console.log(`\n${fails ? `${fails} FAILED` : 'All checks passed'} (${checks} checks)`);
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

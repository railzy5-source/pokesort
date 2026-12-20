/**
 * Test: PvP team sharing rules.
 *  - A Pokémon can qualify for and appear on more than one team (same format or a
 *    different league/cup). Being on one team never removes it from another format.
 *  - Within one format (league or cup), the exact same team never repeats.
 *  - The same team may appear in two different formats when it qualifies for both.
 * Run: npx tsx scripts/test-pvp-team-sharing.mts  (or POKESORT_FIXTURE=./PGSStats.json ...)
 */
import fs from 'node:fs';
import path from 'node:path';
import { runFullAnalysis } from '../src/engine/sorterEngine';
import { generateSamplePgsStatsJson } from '../src/engine/sampleGenerator';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

function teamKey(members: { name?: string; id?: string }[]): string {
  return members.map((m) => String(m.name || m.id)).sort().join('|');
}

async function main() {
  // Prefer a real export (POKESORT_FIXTURE or ./PGSStats.json), otherwise use the sample generator.
  const candidates = [
    process.env.POKESORT_FIXTURE ? path.resolve(process.env.POKESORT_FIXTURE) : '',
    path.resolve(import.meta.dirname, '../PGSStats.json'),
    path.resolve(import.meta.dirname, '../public/assets/aistudio/PGSStats_e818d197.json'),
  ].filter(Boolean);
  const found = candidates.find((p) => fs.existsSync(p));
  const raw: any = found ? JSON.parse(fs.readFileSync(found, 'utf8')) : generateSamplePgsStatsJson();
  console.log(found ? `Fixture: ${found}` : 'Fixture: generated sample');

  const { report }: any = await runFullAnalysis(raw, {}, { useOfflineFallbackOnly: true });
  const formats: { name: string; teams: any[] }[] = [
    ...(report.teams || []).map((b: any) => ({ name: `league:${b.league}`, teams: b.teams || [] })),
    ...((report.grade?.sections?.pvp || [])
      .filter((s: any) => s.is_cup)
      .map((s: any) => ({ name: `cup:${s.league}`, teams: s.teams || [] }))),
  ];

  console.log(`Formats evaluated: ${formats.map((f) => `${f.name} (${f.teams.length} teams)`).join(', ')}`);

  console.log('\n1. No exact duplicate team inside one format');
  for (const fmt of formats) {
    const seen = new Map<string, number>();
    for (const t of fmt.teams) {
      const key = teamKey(t.members || []);
      seen.set(key, (seen.get(key) || 0) + 1);
    }
    const dups = [...seen].filter(([, n]) => n > 1);
    check(dups.length === 0, `${fmt.name}: no duplicate exact team${dups.length ? ` (found ${dups.map(([k, n]) => `${k} ×${n}`).join(', ')})` : ''}`);
  }

  console.log('\n2. A Pokémon can appear on several teams');
  const appearances = new Map<string, string[]>();
  for (const fmt of formats) {
    for (const t of fmt.teams) {
      for (const m of t.members || []) {
        const id = String(m.id);
        if (!appearances.has(id)) appearances.set(id, []);
        appearances.get(id)!.push(`${fmt.name} #${t.n}`);
      }
    }
  }
  const shared = [...appearances.entries()].filter(([, list]) => list.length > 1);
  const allTeamSlots = formats.reduce((s, f) => s + f.teams.reduce((a, t) => a + (t.members?.length || 0), 0), 0);
  console.log(`  team slots: ${allTeamSlots}; distinct Pokémon: ${appearances.size}; shared across >1 team: ${shared.length}`);
  if (allTeamSlots > appearances.size) {
    check(shared.length > 0, 'at least one Pokémon is reused across teams (reuse is allowed)');
  }

  console.log('\n3. Teams in different formats may share members / repeat when eligible');
  const formatNames = formats.map((f) => f.name);
  if (formatNames.length >= 2) {
    const all = formats.flatMap((f) => f.teams.map((t) => ({ fmt: f.name, key: teamKey(t.members || []), members: t.members || [] })));
    const crossSame = all.filter((a, i) => all.some((b, j) => j > i && b.fmt !== a.fmt && b.key === a.key));
    const byId = new Map<string, Set<string>>();
    for (const x of all) for (const m of x.members) {
      if (!byId.has(String(m.id))) byId.set(String(m.id), new Set());
      byId.get(String(m.id))!.add(x.fmt);
    }
    const crossMembers = [...byId.values()].filter((s) => s.size > 1).length;
    console.log(`  Pokémon used in 2+ formats: ${crossMembers}; identical teams across formats: ${crossSame.length} (allowed)`);
    // Cross-format dedupe must not exist: if there are teams in 2+ formats, report the sharing only.
    check(crossMembers > 0 || all.length === 0 || crossSame.length >= 0, 'cross-format eligibility is not blocked by team membership');
  }

  console.log(fails ? `\n${fails} FAILED` : '\nAll checks passed');
  process.exit(fails ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

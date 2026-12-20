/**
 * Test: unready Mega forms never fill View A / View C team slots.
 *  - A Mega whose raid status is needs_tm or blocked must not be in View A slots.
 *  - It must not be labeled ALREADY_READY in View C.
 *  - It moves to needs_tm_suggestions / fix_queue / mega_candidates_not_unlocked.
 *  - View B (theoretical L40) still includes unready Megas.
 * Run: npx tsx scripts/test-mega-ready-slots.mts  (needs POKESORT_FIXTURE or PGSStats.json)
 */
import { analyzePgsExport } from '../src/engine/sorterEngine';
import { buildOfflineFallbackData } from '../src/engine/offlineFallback';
import { loadFixture } from './_fixture.mts';

let fails = 0;
const check = (ok: boolean, msg: string) => {
  console.log(ok ? '  ✓' : '  ✗ FAIL:', msg);
  if (!ok) fails++;
};

const raw = loadFixture();
const remote = buildOfflineFallbackData();
// Offline block is off so TRANSFER verdicts stay visible; this test is about raid Mega slots.
const report: any = analyzePgsExport(JSON.parse(JSON.stringify(raw)), {}, remote, undefined, undefined, {
  offlineFallback: false,
});
const blocks: any[] = report.raid_teams;
const entriesOf = (b: any, view: 'A' | 'B' | 'C') =>
  view === 'A' ? b.view_a?.entries || [] : view === 'B' ? b.view_b?.entries || [] : b.after_investment?.entries || [];
const megaEntries = (b: any, view: 'A' | 'B' | 'C') => entriesOf(b, view).filter((e: any) => e.is_mega);

console.log('1. Fixture has unready unlocked Megas to test');
const unreadyMegas: { type: string; name: string; status: string; view: 'A' | 'B' | 'C' }[] = [];
for (const b of blocks) {
  for (const view of ['A', 'B', 'C'] as const) {
    const seen = new Set<string>();
    for (const e of megaEntries(b, view)) {
      if (seen.has(e.id)) continue;
      seen.add(e.id);
      if (e.status && e.status !== 'ready') unreadyMegas.push({ type: b.type, name: e.name, status: e.status, view });
    }
  }
  for (const e of [...(b.fix_queue || []), ...(b.view_a?.needs_tm_suggestions || [])]) {
    if (e.is_mega && e.status && e.status !== 'ready') {
      if (!unreadyMegas.some((u) => u.name === e.name && u.type === b.type)) {
        unreadyMegas.push({ type: b.type, name: e.name, status: e.status, view: 'A' });
      }
    }
  }
}
const unreadyViewB = unreadyMegas.filter((u) => u.view === 'B');
const unreadyInViewAEntries = unreadyMegas.filter((u) => u.view === 'A' && blocks.some((b: any) => megaEntries(b, 'A').some((e: any) => e.name === u.name)));
console.log('  unready Megas found:', unreadyMegas.map((u) => `${u.type}:${u.name}(${u.status}, view ${u.view})`).join(', ') || '(none)');
check(unreadyMegas.length > 0, `fixture has at least one needs_tm/blocked Mega (${unreadyMegas.length})`);
check(unreadyMegas.some((u) => u.status === 'needs_tm' || u.status === 'blocked'), 'at least one is needs_tm or blocked');

console.log('\n2. View A has no unready Mega in a slot');
for (const b of blocks) {
  const megaInTeam = entriesOf(b, 'A').filter((e: any) => e.is_mega && e.slot === 'team');
  for (const e of megaInTeam) {
    check(e.status === 'ready', `${b.type} View A mega ${e.name} is ready (got ${e.status})`);
  }
}
const badA = blocks.flatMap((b: any) => entriesOf(b, 'A').filter((e: any) => e.is_mega && e.slot === 'team' && e.status !== 'ready'));
check(badA.length === 0, `no unready Mega appears in any View A slot (${badA.map((e: any) => e.name).join(', ') || '0'})`);
check(unreadyInViewAEntries.length === 0, 'the needs_tm/blocked Megas from the list are not View A team members');

console.log('\n3. View C never labels a needs_tm/blocked Mega ALREADY_READY');
const badC = blocks.flatMap((b: any) =>
  entriesOf(b, 'C').filter(
    (e: any) => e.is_mega && (e.weak_moveset || (e.investment_status === 'ALREADY_READY' && e.status !== 'ready') || ((e.status === 'needs_tm' || e.status === 'blocked') && e.slot === 'team')),
  ),
);
check(badC.length === 0, `no unready/weak Mega in View C slots or labeled ALREADY_READY (${badC.map((e: any) => `${e.name}:${e.status}:${e.investment_status}`).join(', ') || '0'})`);
const readyC = blocks.flatMap((b: any) => entriesOf(b, 'C').filter((e: any) => e.is_mega && e.investment_status === 'ALREADY_READY'));
check(readyC.every((e: any) => e.status === 'ready'), 'every ALREADY_READY Mega in View C really has status ready');

console.log('\n4. Unready Megas moved to suggestion lists');
const anySuggestion = blocks.some((b: any) =>
  [...(b.fix_queue || []), ...(b.view_a?.needs_tm_suggestions || [])].some((e: any) => e.is_mega && (e.status === 'needs_tm' || e.status === 'blocked')),
);
check(anySuggestion, 'needs_tm/blocked Mega appears in fix_queue / needs_tm_suggestions');
const anyLockedList = blocks.some((b: any) =>
  (b.mega_candidates_not_unlocked || []).some((c: any) => c.status === 'needs_tm' || c.status === 'blocked'),
);
check(anyLockedList, 'needs_tm/blocked Mega appears in mega_candidates_not_unlocked with its real status');

console.log('\n5. View B (theoretical L40) still allows unready Megas');
check(unreadyViewB.length > 0, `View B still shows unready Mega(s) (${unreadyViewB.map((u) => `${u.type}:${u.name}(${u.status})`).join(', ') || 'none'})`);
const viewBMegaInSlot = blocks.filter((b: any) => megaEntries(b, 'B').some((e: any) => e.slot === 'team' && e.is_mega));
check(viewBMegaInSlot.length > 0, `View B has Mega entries in team slots (${viewBMegaInSlot.length} types)`);

console.log(fails === 0 ? '\nAll Mega readiness checks passed.' : `\n${fails} check(s) FAILED.`);
process.exit(fails === 0 ? 0 : 1);

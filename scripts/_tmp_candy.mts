import fs from 'node:fs';
import { runFullAnalysis } from '../src/engine/sorterEngine';

const raw = JSON.parse(fs.readFileSync('./PGSStats.json', 'utf8'));
const { report } = await runFullAnalysis(raw, {}, {});
const r: any = report;
const items: any[] = r.grade.level_these || [];
const ready = items.filter((i) => i.affordability?.status === 'READY');
const check = items.filter((i) => i.affordability?.status === 'CHECK');
console.log(`Build queue: ${items.length} items | READY=${ready.length} CHECK=${check.length}`);
const zeroCandy = items.filter((i) => i.cost_bundle && (i.cost_bundle.species_candy === 0) && (i.cost.candy > 0 || i.cost.xl > 0));
console.log(`Build queue cost bundles with species_candy: 0 but real candy cost > 0: ${zeroCandy.length}`);
for (const i of zeroCandy.slice(0, 200)) {
  console.log(
    `  ${i.id || '-'} | ${i.species || i.name} | verdict=${i.verdict} | real candy=${i.cost.candy} xl=${i.cost.xl} | bundle species_candy=${i.cost_bundle.species_candy} species_xl=${i.cost_bundle.species_xl_candy} | status=${i.affordability?.status} | dust=${i.cost.dust} | tm=${i.cost_bundle.fast_tm}/${i.cost_bundle.charged_tm}/${i.cost_bundle.elite_fast_tm}/${i.cost_bundle.elite_charged_tm}`,
  );
}
console.log('\nReady items that need candy:');
for (const i of ready.filter((i) => i.cost.candy > 0 || i.cost.xl > 0)) {
  console.log(`  ${i.species || i.name} candy=${i.cost.candy} xl=${i.cost.xl} bundle=${i.cost_bundle?.species_candy}/${i.cost_bundle?.species_xl_candy} dust=${i.cost.dust}`);
}
console.log('\nresource_ledger keys:', (r.resource_ledger || []).map((x: any) => `${x.key}:${x.state}`).join(', '));
console.log('verdicts:', JSON.stringify(r.counts.verdicts));
console.log('max teams:', r.max_teams.map((m: any) => `${m.type}:${m.entries.length}`).join(', '));
console.log('mega priority rows:', r.mega?.priority?.length, 'boost rows:', r.mega?.boost?.length);
console.log('cups keys:', Object.keys(r.cup_teams || {}).join(',') || '(none)');
const sc = (r.resource_ledger || []).find((x: any) => x.key === 'species_candy');
console.log('ledger species_candy row:', JSON.stringify(sc));

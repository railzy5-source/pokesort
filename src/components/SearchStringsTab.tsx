import React, { useMemo } from 'react';
import { AlertTriangle, Check, Copy, Search } from 'lucide-react';
import type { ReportJson, SearchStringGroup } from '../engine/types';
import { copyToClipboard } from './uiTokens';

interface SearchStringsTabProps {
  report: ReportJson;
  onNotify: (msg: string) => void;
}

export const SearchStringsTab: React.FC<SearchStringsTabProps> = ({ report, onNotify }) => {
  const exp = report.search_strings;
  const sections = useMemo(() => {
    if (!exp) return [];
    const order: SearchStringGroup['section'][] = [
      'core_verdicts',
      'raid_by_type',
      'max_battle',
      'pvp',
      'trade_stock',
      'cleanup',
    ];
    const map = new Map<SearchStringGroup['section'], { label: string; groups: SearchStringGroup[] }>();
    for (const g of exp.groups) {
      if (!map.has(g.section)) map.set(g.section, { label: g.section_label, groups: [] });
      map.get(g.section)!.groups.push(g);
    }
    return order.filter((s) => map.has(s)).map((s) => ({ key: s, ...map.get(s)! }));
  }, [exp]);

  const copy = async (s: string, label: string) => {
    const ok = await copyToClipboard(s);
    onNotify(ok ? `Copied ${label}` : 'Copy failed');
  };

  if (!exp) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-5 text-sm text-slate-600 dark:border-slate-800 dark:bg-[#0F1B28] dark:text-slate-400">
        This report has no search-string export. Re-run the sorter on PGSStats.json to generate it.
      </div>
    );
  }

  const mismatchGroups = exp.groups.filter((g) => g.mismatch !== 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-2 font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            <Search className="h-5 w-5 text-teal-600 dark:text-teal-400" />
            Tag Search Strings
          </h1>
          <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
            {exp.groups.length} generated groups · {mismatchGroups.length} flagged mismatch{mismatchGroups.length === 1 ? '' : 'es'} · every chunk is at most {exp.chunk_limit} characters.
          </p>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-600 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400">
          Tag names use a <span className="font-mono font-semibold">V</span> prefix so they do not collide with existing tags (tag search ignores case).
        </div>
      </div>

      {exp.notes.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-4 text-xs text-slate-600 dark:border-slate-800 dark:bg-[#0F1B28] dark:text-slate-400">
          <ul className="list-disc space-y-1 pl-4">
            {exp.notes.map((n, i) => (
              <li key={i}>{n}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="rounded-xl border border-amber-500/40 bg-amber-500/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-bold text-amber-800 dark:text-amber-300">
            <AlertTriangle className="h-4 w-4" />
            No-role cross-check
          </div>
          <span className="rounded-full border border-amber-500/40 bg-white px-2.5 py-0.5 font-mono text-xs font-bold text-amber-700 dark:bg-slate-900 dark:text-amber-300">
            returns {exp.cross_check.returns_count}
          </span>
        </div>
        <div className="mt-3 grid gap-2 lg:grid-cols-2">
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Literal string</div>
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                {exp.cross_check.query}
              </code>
              <button
                type="button"
                onClick={() => copy(exp.cross_check.query, 'no-role literal search')}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-200"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
            </div>
          </div>
          <div>
            <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">Tag form (apply all 8 verdict tags first)</div>
            <div className="flex items-start gap-2">
              <code className="min-w-0 flex-1 break-all rounded-lg border border-slate-200 bg-white px-2.5 py-2 font-mono text-[11px] text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                {exp.cross_check.tag_query}
              </code>
              <button
                type="button"
                onClick={() => copy(exp.cross_check.tag_query, 'no-role tag search')}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-300 px-2 py-1.5 text-[11px] font-semibold text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-200"
              >
                <Copy className="h-3 w-3" /> Copy
              </button>
            </div>
          </div>
        </div>
        <p className="mt-2 text-[11px] text-slate-600 dark:text-slate-400">{exp.cross_check.note}</p>
        {exp.cross_check.returns.length > 0 && (
          <div className="mt-2 max-h-36 overflow-auto rounded-lg border border-amber-500/30 bg-white p-2 font-mono text-[11px] dark:bg-slate-900">
            {exp.cross_check.returns.slice(0, 40).map((r) => (
              <div key={r.id}>
                {r.verdict} · {r.species} · {r.search}
              </div>
            ))}
            {exp.cross_check.returns.length > 40 && <div>…and {exp.cross_check.returns.length - 40} more</div>}
          </div>
        )}
      </div>

      {sections.map((section) => (
        <section key={section.key} className="space-y-3">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wide text-slate-700 dark:text-slate-200">{section.label}</h2>
            <span className="font-mono text-[11px] text-slate-400">{section.groups.length} groups</span>
          </div>
          <div className="grid gap-3 xl:grid-cols-2">
            {section.groups.map((g) => (
              <div
                key={g.key}
                className="flex flex-col rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800/90 dark:bg-[#0F1B28]"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-teal-700 dark:text-teal-300">#{g.tag}</span>
                      <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{g.label}</span>
                    </div>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{g.description}</p>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="font-mono text-xs font-bold text-slate-800 dark:text-slate-100">
                      {g.matched_count} / {g.target_count}
                    </div>
                    <div className="text-[10px] text-slate-400">
                      {g.chunks.length} chunk{g.chunks.length === 1 ? '' : 's'}
                    </div>
                    {g.mismatch === 0 ? (
                      <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                        <Check className="h-3 w-3" /> exact
                      </span>
                    ) : (
                      <span className="mt-1 inline-flex items-center gap-1 rounded-full border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] font-semibold text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="h-3 w-3" /> {g.mismatch > 0 ? '+' : ''}{g.mismatch} mismatch
                      </span>
                    )}
                  </div>
                </div>

                {g.mismatch_note && (
                  <p className="mt-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-2.5 py-1.5 text-[11px] text-amber-800 dark:text-amber-300">
                    {g.mismatch_note}
                  </p>
                )}
                {g.limitations && (
                  <p className="mt-2 text-[11px] leading-relaxed text-slate-500 dark:text-slate-400">{g.limitations}</p>
                )}

                <div className="mt-3 space-y-1.5">
                  {g.chunks.map((ch) => (
                    <div key={ch.index} className="flex items-start gap-2">
                      <code className="min-w-0 flex-1 break-all rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5 font-mono text-[10px] leading-relaxed text-slate-700 dark:border-slate-700 dark:bg-slate-900/60 dark:text-slate-200">
                        {ch.query}
                      </code>
                      <button
                        type="button"
                        onClick={() => copy(ch.query, `#${g.tag} chunk ${ch.index} (${ch.count} mons, ${ch.length} chars)`)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-teal-500/40 bg-white px-2 py-1.5 font-mono text-[10px] font-semibold text-teal-700 hover:bg-teal-500/10 dark:bg-slate-900 dark:text-teal-300"
                        title={`Copy chunk ${ch.index}: ${ch.count} matched, ${ch.length}/${exp.chunk_limit} chars`}
                      >
                        <Copy className="h-3 w-3" /> {ch.count} · {ch.length}/{exp.chunk_limit}
                      </button>
                    </div>
                  ))}
                  {g.chunks.length === 0 && (
                    <div className="text-[11px] text-slate-400">No searchable Pokémon in this group.</div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
};

import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownUp,
  ArrowRight,
  Check,
  Copy,
  RefreshCw,
  ShieldAlert,
  Trash2,
} from 'lucide-react';
import type { ReportJson, RoleAdvisorRecommendation, RoleInvestmentAdvice } from '../engine/types';
import { solveDustBudgetPlan } from '../engine/bossAndCompare';
import { allocateQueue } from '../engine/resourceLedger';
import { copyToClipboard, formatNum, type TabKey } from './uiTokens';

type SortDir = 'asc' | 'desc';

function toggleSort<K extends string>(
  currentKey: K,
  nextKey: K,
  currentDir: SortDir,
  setKey: (k: K) => void,
  setDir: (d: SortDir) => void,
  defaultDir: SortDir = 'desc',
) {
  if (currentKey === nextKey) {
    setDir(currentDir === 'asc' ? 'desc' : 'asc');
  } else {
    setKey(nextKey);
    setDir(defaultDir);
  }
}

interface TransferTabProps {
  report: ReportJson;
  confirmedIds: Set<string>;
  onToggleConfirmId: (id: string) => void;
  onBulkConfirmIds: (ids: string[], add: boolean) => void;
  onApplyConfirmedTransfers: () => void;
  onNotify: (msg: string) => void;
  onInspectId: (id: string) => void;
}

export const TransferTab: React.FC<TransferTabProps> = ({
  report,
  confirmedIds,
  onToggleConfirmId,
  onBulkConfirmIds,
  onApplyConfirmedTransfers,
  onNotify,
  onInspectId,
}) => {
  const T = report.transfer;
  const rt = T.review_triage;
  const tagAudit = report.tag_audit;
  const originProt = report.origin_protection;
  const collisionEntries = Object.entries(T.collisions || {});
  const chunks = T.mass_search_chunks || [];
  const [auditFilter, setAuditFilter] = useState<'all' | 'wrong_cap' | 'duplicate_league' | 'transfer_tagged' | 'untagged_build'>('all');
  const [auditTagFilter, setAuditTagFilter] = useState<string>('all');
  const [showAllAudit, setShowAllAudit] = useState(false);

  // Sort states
  const [auditSort, setAuditSort] = useState<'tag' | 'category' | 'species' | 'cp' | 'verdict'>('tag');
  const [auditDir, setAuditDir] = useState<SortDir>('asc');

  const [lastLookSort, setLastLookSort] = useState<'triggers' | 'iv' | 'cp' | 'level' | 'species'>('triggers');
  const [lastLookDir, setLastLookDir] = useState<SortDir>('desc');
  const [showAllLastLook, setShowAllLastLook] = useState(false);

  const [reviewSort, setReviewSort] = useState<'bucket' | 'iv' | 'cp' | 'level' | 'species'>('bucket');
  const [reviewDir, setReviewDir] = useState<SortDir>('asc');

  const [transferView, setTransferView] = useState<'table' | 'groups'>('table');
  const [transferSort, setTransferSort] = useState<'cp' | 'iv' | 'level' | 'species' | 'role'>('cp');
  const [transferDir, setTransferDir] = useState<SortDir>('desc');
  const [groupSort, setGroupSort] = useState<'count' | 'species' | 'cp' | 'iv'>('count');
  const [groupDir, setGroupDir] = useState<SortDir>('desc');

  const copySearch = async (s: string, label: string) => {
    const ok = await copyToClipboard(s);
    onNotify(ok ? `Copied ${label}` : 'Copy failed');
  };

  const primaryTransferQuery = chunks[0]?.query || T.groups[0]?.search || '';

  const reviewList = useMemo(() => {
    const raw = [
      ...rt.probably_transfer,
      ...rt.uncertain,
      ...rt.probably_keep,
    ];
    const bucketRank: Record<string, number> = { probably_transfer: 0, uncertain: 1, probably_keep: 2 };
    const mul = reviewDir === 'asc' ? 1 : -1;
    return [...raw].sort((a, b) => {
      if (reviewSort === 'bucket') return (bucketRank[a.bucket] - bucketRank[b.bucket]) * mul || b.iv_pct - a.iv_pct;
      if (reviewSort === 'iv') return (a.iv_pct - b.iv_pct) * mul || b.cp - a.cp;
      if (reviewSort === 'cp') return (a.cp - b.cp) * mul || b.iv_pct - a.iv_pct;
      if (reviewSort === 'level') return (a.level - b.level) * mul || b.iv_pct - a.iv_pct;
      return a.species.localeCompare(b.species) * mul || b.cp - a.cp;
    });
  }, [rt, reviewSort, reviewDir]);

  const sortedLastLook = useMemo(() => {
    const mul = lastLookDir === 'asc' ? 1 : -1;
    return [...T.last_look].sort((a, b) => {
      if (lastLookSort === 'triggers') return (a.triggers.length - b.triggers.length) * mul || b.iv_pct - a.iv_pct;
      if (lastLookSort === 'iv') return (a.iv_pct - b.iv_pct) * mul || b.cp - a.cp;
      if (lastLookSort === 'cp') return (a.cp - b.cp) * mul || b.iv_pct - a.iv_pct;
      if (lastLookSort === 'level') return (a.level - b.level) * mul || b.iv_pct - a.iv_pct;
      return a.species.localeCompare(b.species) * mul || b.cp - a.cp;
    });
  }, [T.last_look, lastLookSort, lastLookDir]);

  const auditAvailableTags = useMemo(() => {
    const s = new Set<string>();
    for (const m of tagAudit?.mismatches || []) {
      for (const t of m.tags || []) s.add(t);
    }
    return Array.from(s).sort((a, b) => a.localeCompare(b));
  }, [tagAudit]);

  const auditTagLabel = (m: NonNullable<typeof tagAudit>['mismatches'][number]) => {
    if (m.tags && m.tags.length > 0) return m.tags.join(', ');
    if (m.recommended_tag) return `Untagged -> ${m.recommended_tag}`;
    return 'Untagged';
  };

  const sortedAudit = useMemo(() => {
    const filtered = (tagAudit?.mismatches || []).filter((m) => {
      if (auditFilter !== 'all' && m.category !== auditFilter) return false;
      if (auditTagFilter === '__untagged__') return !m.tags || m.tags.length === 0;
      if (auditTagFilter !== 'all') return (m.tags || []).includes(auditTagFilter);
      return true;
    });
    const mul = auditDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (auditSort === 'tag') {
        const aTagged = (a.tags?.length || 0) > 0 ? 0 : 1;
        const bTagged = (b.tags?.length || 0) > 0 ? 0 : 1;
        if (aTagged !== bTagged) return (aTagged - bTagged) * mul;
        const aLbl = (a.tags?.[0] || a.recommended_tag || 'zzz').toLowerCase();
        const bLbl = (b.tags?.[0] || b.recommended_tag || 'zzz').toLowerCase();
        return aLbl.localeCompare(bLbl) * mul || b.cp - a.cp;
      }
      if (auditSort === 'category') return a.category.localeCompare(b.category) * mul || b.cp - a.cp;
      if (auditSort === 'cp') return (a.cp - b.cp) * mul;
      if (auditSort === 'verdict') return a.verdict.localeCompare(b.verdict) * mul || b.cp - a.cp;
      return a.species.localeCompare(b.species) * mul || b.cp - a.cp;
    });
  }, [tagAudit, auditFilter, auditTagFilter, auditSort, auditDir]);

  const transferMons = useMemo(() => {
    const list = report.mons.filter((m) => m.verdict === 'TRANSFER');
    const mul = transferDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (transferSort === 'cp') return (a.cp - b.cp) * mul || b.iv_pct - a.iv_pct;
      if (transferSort === 'iv') return (a.iv_pct - b.iv_pct) * mul || b.cp - a.cp;
      if (transferSort === 'level') return (a.level - b.level) * mul || b.cp - a.cp;
      if (transferSort === 'role') return a.role.localeCompare(b.role) * mul || b.cp - a.cp;
      return a.species.localeCompare(b.species) * mul || b.cp - a.cp;
    });
  }, [report.mons, transferSort, transferDir]);

  const sortedGroups = useMemo(() => {
    const mul = groupDir === 'asc' ? 1 : -1;
    return [...T.groups].sort((a, b) => {
      if (groupSort === 'count') return (a.count - b.count) * mul || a.species.localeCompare(b.species);
      if (groupSort === 'cp') {
        const aMax = Math.max(...a.rows.map((r) => r.cp), 0);
        const bMax = Math.max(...b.rows.map((r) => r.cp), 0);
        return (aMax - bMax) * mul;
      }
      if (groupSort === 'iv') {
        const aMax = Math.max(...a.rows.map((r) => r.iv_pct), 0);
        const bMax = Math.max(...b.rows.map((r) => r.iv_pct), 0);
        return (aMax - bMax) * mul;
      }
      return a.species.localeCompare(b.species) * mul || b.count - a.count;
    });
  }, [T.groups, groupSort, groupDir]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            {reviewList.length > 0 ? 'Transfer & Review Triage' : 'Transfer Triage'}
          </h1>
          <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
            {formatNum(T.total)} safe to transfer · {formatNum(T.protected)} protected. Verify shiny, background, and Last Look triggers before mass transferring.
          </p>
        </div>

        <button
          type="button"
          disabled={!primaryTransferQuery}
          onClick={() =>
            copySearch(
              primaryTransferQuery,
              chunks[0]
                ? `Transfer search (${chunks[0].count} mons)`
                : `Transfer search`,
            )
          }
          className="inline-flex shrink-0 whitespace-nowrap items-center gap-2 rounded-lg bg-teal-600 px-4 py-2 text-xs font-semibold text-white transition hover:bg-teal-500 disabled:opacity-40 dark:bg-teal-500 dark:text-slate-950"
        >
          <Copy className="h-3.5 w-3.5" />
          {chunks.length > 1
            ? `Copy Transfer Chunk 1 (${chunks[0].count} mons)`
            : `Copy Transfer Search (${chunks[0]?.count ?? T.total})`}
        </button>
      </div>

      {/* Collision-Proof Mass-Transfer Chunks */}
      {chunks.length > 0 && (
        <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/5 p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-bold text-emerald-800 dark:text-emerald-300">
                Collision-Proof Mass-Transfer Chunks ({chunks.length} {chunks.length === 1 ? 'chunk' : 'chunks'}, &le; 1,950 chars each)
              </div>
              <div className="mt-0.5 text-[11px] text-slate-600 dark:text-slate-400">
                Uses valid Pokémon GO <code className="font-mono">guard&amp;dex,dex&amp;cp,cp</code> syntax with zero cross-collisions against Keep/Trade/Build mons.
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              {chunks.map((ch) => (
                <button
                  key={ch.index}
                  type="button"
                  onClick={() => copySearch(ch.query, `Chunk ${ch.index} (${ch.count} mons, ${ch.length} chars)`)}
                  className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-white px-3 py-1.5 font-mono text-xs font-semibold text-emerald-700 hover:bg-emerald-500/10 dark:bg-[#0F1B28] dark:text-emerald-300"
                >
                  <Copy className="h-3 w-3" />
                  Chunk {ch.index} · {ch.count} mons ({ch.length}/1950)
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Feature 2 & 10: Stress-Free Safe Mass-Nuke Batches & 2x Transfer Candy Bin */}
      {T.safe_batches && T.safe_batches.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="mb-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Stress-Free Safe Mass-Nuke Batches ({T.safe_batches.reduce((s, b) => s + b.total, 0)} mons)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Partitioned into 3 mutually exclusive, collision-proof batches (including 2× Transfer Candy Spotlight targets) with zero cross-collisions.
            </p>
          </div>
          <div className="grid gap-4 md:grid-cols-3">
            {T.safe_batches.map((batch) => (
              <div
                key={batch.key}
                className="flex flex-col justify-between rounded-lg border border-slate-200 bg-slate-50/50 p-4 dark:border-slate-800 dark:bg-slate-900/30"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-slate-900 dark:text-slate-100">{batch.title}</span>
                    <span className="font-mono text-xs font-bold text-teal-700 dark:text-teal-300">
                      {batch.total} mons
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-slate-600 dark:text-slate-400">
                    {batch.subtitle}
                  </p>
                  {batch.sample_species.length > 0 && (
                    <div className="mt-2 text-[10px] text-slate-500">
                      Sample: {batch.sample_species.join(' · ')}
                    </div>
                  )}
                </div>
                <div className="mt-4 space-y-2">
                  <div className="flex flex-wrap gap-1.5">
                    {batch.chunks.map((ch) => (
                      <button
                        key={ch.index}
                        type="button"
                        onClick={() => copySearch(ch.query, `${batch.title} Chunk ${ch.index}`)}
                        className="inline-flex items-center gap-1 rounded border border-teal-500/40 bg-white px-2 py-1 font-mono text-[11px] font-semibold text-teal-700 hover:bg-teal-500/10 dark:bg-slate-800 dark:text-teal-300"
                      >
                        <Copy className="h-3 w-3" /> Copy Chunk {ch.index} ({ch.count} mons)
                      </button>
                    ))}
                    {batch.chunks.length === 0 && (
                      <span className="text-[11px] text-slate-400">No mons in this batch.</span>
                    )}
                  </div>
                  <div className="text-[10px] text-slate-400">{batch.safety_note}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Safeguard Collisions */}
      {collisionEntries.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-4 text-xs text-amber-800 dark:text-amber-300">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            Search String Collision Guard ({collisionEntries.length})
          </div>
          <p className="mt-1">
            These species+CP search queries match both a TRANSFER and a protected/kept Pokémon in your bag — excluded from chunks above:
          </p>
          <div className="mt-2 space-y-1 font-mono text-[11px]">
            {collisionEntries.slice(0, 6).map(([searchStr, list]) => (
              <div key={searchStr}>
                {searchStr} <span className="opacity-80">(protects {list.map((x) => x.iv).join(', ')})</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* #7 In-Game Tag Cleanup & Sync Audit */}
      {tagAudit && tagAudit.total_mismatches > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                In-Game Tag Sync Audit ({tagAudit.total_mismatches} mismatches)
              </h2>
              <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                Flags wrong CP caps, inferior duplicate league tags, TRANSFER Pokémon holding keeper tags, and untagged BUILD Pokémon.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {(tagAudit.untagged_build_searches || []).map((group) =>
                group.chunks.map((ch, idx) => (
                  <button
                    key={`${group.tag}-${ch.index}`}
                    type="button"
                    onClick={() =>
                      copySearch(
                        ch.query,
                        `${group.tag} untagged search${group.chunks.length > 1 ? ` ${idx + 1}/${group.chunks.length}` : ''}`,
                      )
                    }
                    className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-200"
                    title={`Search all untagged ${group.tag} builds (${ch.count} of ${group.count})`}
                  >
                    <Copy className="h-3 w-3" /> Tag {group.tag} ({ch.count}
                    {group.chunks.length > 1 ? ` · ${idx + 1}/${group.chunks.length}` : ''})
                  </button>
                )),
              )}
              {tagAudit.transfer_tagged_search && (
                <button
                  type="button"
                  onClick={() => copySearch(tagAudit.transfer_tagged_search, 'tagged TRANSFER search')}
                  className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-lg border border-rose-500/40 px-2.5 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
                >
                  <Copy className="h-3 w-3" /> Copy Tagged Transfers ({tagAudit.transfer_tagged_count})
                </button>
              )}
            </div>
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ['all', `All (${tagAudit.total_mismatches})`],
                  ['wrong_cap', `Wrong Cap (${tagAudit.wrong_cap_count})`],
                  ['duplicate_league', 'Duplicate League'],
                  ['transfer_tagged', `Transfer w/ Tag (${tagAudit.transfer_tagged_count})`],
                  ['untagged_build', `Untagged Build (${tagAudit.untagged_build_count})`],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setAuditFilter(k)}
                  className={`shrink-0 whitespace-nowrap rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                    auditFilter === k
                      ? 'border-teal-500 bg-teal-500/12 text-teal-800 dark:text-teal-300'
                      : 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-400'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <select
                value={auditTagFilter}
                onChange={(e) => setAuditTagFilter(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="all">Tag: All</option>
                <option value="__untagged__">Tag: Untagged</option>
                {auditAvailableTags.map((t) => (
                  <option key={t} value={t}>
                    Tag: #{t}
                  </option>
                ))}
              </select>
              <select
                value={auditSort}
                onChange={(e) => setAuditSort(e.target.value as typeof auditSort)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="tag">Sort: Tag</option>
                <option value="category">Sort: Category</option>
                <option value="species">Sort: Species</option>
                <option value="cp">Sort: CP</option>
                <option value="verdict">Sort: Verdict</option>
              </select>
              <button
                type="button"
                onClick={() => setAuditDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
              >
                <ArrowDownUp className="h-3 w-3" />
                {auditDir.toUpperCase()}
              </button>
            </div>
          </div>

          <div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-slate-800">
            {(showAllAudit ? sortedAudit : sortedAudit.slice(0, 30)).map((m, idx) => (
                <div
                  key={`${m.id}-${m.category}-${idx}`}
                  className="flex flex-col gap-1.5 py-2 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => onInspectId(m.id)}
                        className="font-semibold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                      >
                        {m.species}
                      </button>
                      <span className="font-mono text-slate-500">
                        CP {formatNum(m.cp)} · {m.iv}
                      </span>
                      {m.tags && m.tags.length > 0 ? (
                        m.tags.map((t) => (
                          <span
                            key={t}
                            className="rounded border border-teal-500/30 bg-teal-500/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-teal-700 dark:text-teal-300"
                          >
                            #{t}
                          </span>
                        ))
                      ) : (
                        <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300">
                          {auditTagLabel(m)}
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400">
                      {m.issue}
                    </div>
                    <div className="text-[11px] text-slate-500">{m.suggestion}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copySearch(m.search, m.species)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                  >
                    <Copy className="h-3 w-3" /> Search
                  </button>
                </div>
              ))}
            {sortedAudit.length === 0 && (
              <div className="py-4 text-center text-slate-500">
                No tag mismatches match the current filters.
              </div>
            )}
          </div>
          {sortedAudit.length > 30 && (
            <button
              type="button"
              onClick={() => setShowAllAudit((v) => !v)}
              className="mt-2 text-xs font-semibold text-teal-600 hover:underline dark:text-teal-400"
            >
              {showAllAudit ? 'Show fewer' : `Show all ${sortedAudit.length} mismatches`}
            </button>
          )}
        </div>
      )}

      {/* #5 Origin Moves, Fusions & Event Backgrounds Protection */}
      {originProt && (originProt.protected_count > 0 || originProt.active_tickets.length > 0) && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Origin Moves, Fusions &amp; Event Background Guard ({originProt.protected_count} protected)
            </h2>
            <span className="font-mono text-xs text-slate-500 tabular-nums">
              {originProt.origin_moves_count} Origin Moves · {originProt.event_background_count} Backgrounds · {originProt.fusion_count} Fusions
            </span>
          </div>
          {originProt.active_tickets.length > 0 && (
            <div className="mt-2 text-xs text-teal-700 dark:text-teal-300">
              Active Event Tickets:{' '}
              {originProt.active_tickets.map((tk) => `${tk.id} (${tk.start}–${tk.end})`).join(' · ')}
            </div>
          )}
          {originProt.items.length > 0 && (
            <div className="mt-3 divide-y divide-slate-100 text-xs dark:divide-slate-800">
              {originProt.items.slice(0, 12).map((item) => (
                <div key={item.id} className="flex items-center justify-between gap-2 py-1.5">
                  <div>
                    <button
                      type="button"
                      onClick={() => onInspectId(item.id)}
                      className="font-semibold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                    >
                      {item.species}
                    </button>{' '}
                    <span className="font-mono text-slate-500">
                      CP {formatNum(item.cp)} · {item.iv}
                    </span>
                    <div className="text-[11px] text-purple-700 dark:text-purple-300">
                      {item.reasons.join(' · ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => copySearch(item.search, item.species)}
                    className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] text-slate-600 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                  >
                    <Copy className="h-3 w-3" /> Search
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Last Look Section */}
      {sortedLastLook.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldAlert className="h-4 w-4 text-orange-500" />
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Last Look ({sortedLastLook.length}) — Double-check before transferring
              </h2>
            </div>
            <div className="flex items-center gap-1.5 text-xs">
              <select
                value={lastLookSort}
                onChange={(e) => setLastLookSort(e.target.value as typeof lastLookSort)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="triggers">Sort: Triggers</option>
                <option value="iv">Sort: IV%</option>
                <option value="cp">Sort: CP</option>
                <option value="level">Sort: Level</option>
                <option value="species">Sort: Species</option>
              </select>
              <button
                type="button"
                onClick={() => setLastLookDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
              >
                <ArrowDownUp className="h-3 w-3" />
                {lastLookDir.toUpperCase()}
              </button>
              {sortedLastLook.length > 15 && (
                <button
                  type="button"
                  onClick={() => setShowAllLastLook((v) => !v)}
                  className="ml-1 text-[11px] font-semibold text-teal-600 hover:underline dark:text-teal-400"
                >
                  {showAllLastLook ? 'Show 15' : `All (${sortedLastLook.length})`}
                </button>
              )}
            </div>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {(showAllLastLook ? sortedLastLook : sortedLastLook.slice(0, 15)).map((item) => (
              <div key={item.id} className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <button
                    type="button"
                    onClick={() => onInspectId(item.id)}
                    className="text-sm font-semibold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                  >
                    {item.species}
                  </button>{' '}
                  <span className="font-mono text-xs text-slate-500">
                    CP {item.cp} · {item.iv} ({item.iv_pct}%) · L{item.level}
                  </span>
                  <div className="mt-1 text-[11px] font-medium text-orange-700 dark:text-orange-300">
                    {item.triggers.join(' · ')}
                  </div>
                  {item.kept_comparators.length > 0 && (
                    <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                      Kept comparators:{' '}
                      {item.kept_comparators.map((c) => `${c.iv} (${c.iv_pct}% ${c.verdict})`).join(', ')}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => copySearch(item.search, item.species)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                >
                  <Copy className="h-3 w-3" /> Search
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Interactive Review Triage */}
      {reviewList.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Interactive Review Triage ({reviewList.length} pending decision)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Tick Pokémon to move into TRANSFER, then click Apply &amp; Re-run.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={reviewSort}
                onChange={(e) => setReviewSort(e.target.value as typeof reviewSort)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
              >
                <option value="bucket">Sort: Priority Bucket</option>
                <option value="iv">Sort: IV%</option>
                <option value="cp">Sort: CP</option>
                <option value="level">Sort: Level</option>
                <option value="species">Sort: Species</option>
              </select>
              <button
                type="button"
                onClick={() => setReviewDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
              >
                <ArrowDownUp className="h-3 w-3" />
                {reviewDir.toUpperCase()}
              </button>
              {rt.probably_transfer.length > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    onBulkConfirmIds(
                      rt.probably_transfer.map((x) => x.id),
                      true,
                    )
                  }
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                >
                  Select All “Probably Transfer” ({rt.probably_transfer.length})
                </button>
              )}
              <button
                type="button"
                onClick={onApplyConfirmedTransfers}
                className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 dark:bg-teal-500 dark:text-slate-950 dark:hover:bg-teal-400"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                Apply ({confirmedIds.size}) &amp; Re-run
              </button>
            </div>
          </div>

          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {reviewList.map((item) => {
              const checked = confirmedIds.has(item.id);
              const badgeCls =
                item.bucket === 'probably_transfer'
                  ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  : item.bucket === 'probably_keep'
                  ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300';
              return (
                <div
                  key={item.id}
                  className="flex flex-col gap-2 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                >
                  <label className="flex cursor-pointer items-start gap-3">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => onToggleConfirmId(item.id)}
                      className="mt-1 h-4 w-4 rounded border-slate-300 accent-rose-600"
                    />
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                          {item.species}
                        </span>
                        <span className="font-mono text-xs text-slate-500">
                          CP {item.cp} · {item.iv} ({item.iv_pct}%) · L{item.level}
                        </span>
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase ${badgeCls}`}>
                          {item.bucket.replace('_', ' ')}
                        </span>
                      </div>
                      <div className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                        {item.reasons.join(' · ')}
                      </div>
                    </div>
                  </label>

                  <div className="flex items-center gap-2 pl-7 sm:pl-0">
                    <button
                      type="button"
                      onClick={() => onInspectId(item.id)}
                      className="rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-600 hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-300"
                    >
                      Inspect
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Sortable Transfer List (Table or Species Groups) */}
      <div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h2 className="flex items-center gap-2 text-sm font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            <Trash2 className="h-4 w-4 text-rose-500" />
            Transfer List ({transferMons.length} Pokémon · {T.groups.length} species)
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs dark:border-slate-700 dark:bg-[#0F1B28]">
              <button
                type="button"
                onClick={() => setTransferView('table')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  transferView === 'table'
                    ? 'bg-teal-500/15 text-teal-800 dark:text-teal-300'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                Sortable Table
              </button>
              <button
                type="button"
                onClick={() => setTransferView('groups')}
                className={`rounded-md px-2.5 py-1 font-semibold transition ${
                  transferView === 'groups'
                    ? 'bg-teal-500/15 text-teal-800 dark:text-teal-300'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
              >
                By Species
              </button>
            </div>

            {transferView === 'groups' && (
              <>
                <select
                  value={groupSort}
                  onChange={(e) => setGroupSort(e.target.value as typeof groupSort)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                >
                  <option value="count">Sort: Count</option>
                  <option value="species">Sort: Species A–Z</option>
                  <option value="cp">Sort: Highest CP</option>
                  <option value="iv">Sort: Highest IV%</option>
                </select>
                <button
                  type="button"
                  onClick={() => setGroupDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-300"
                >
                  <ArrowDownUp className="h-3 w-3" />
                  {groupDir.toUpperCase()}
                </button>
              </>
            )}
          </div>
        </div>

        {transferMons.length === 0 ? (
          <div className="rounded-xl border border-slate-200/80 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800/90 dark:bg-[#0F1B28]">
            No Pokémon marked safe for transfer right now.
          </div>
        ) : transferView === 'table' ? (
          <div className="overflow-x-auto rounded-xl border border-slate-200/80 bg-white dark:border-slate-800/90 dark:bg-[#0F1B28]">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200/80 bg-slate-50/70 text-slate-500 dark:border-slate-800 dark:bg-slate-900/50">
                <tr>
                  {(
                    [
                      ['species', 'Pokémon', 'text-left', 'asc'],
                      ['cp', 'CP', 'text-right', 'desc'],
                      ['iv', 'IV%', 'text-right', 'desc'],
                      ['level', 'Level', 'text-right', 'desc'],
                      ['role', 'Reason', 'text-left', 'asc'],
                    ] as const
                  ).map(([k, lbl, align, defDir]) => (
                    <th key={k} className={`px-4 py-2.5 font-semibold ${align}`}>
                      <button
                        type="button"
                        onClick={() => toggleSort(transferSort, k, transferDir, setTransferSort, setTransferDir, defDir)}
                        className="inline-flex items-center gap-1 hover:text-teal-600 dark:hover:text-teal-400"
                      >
                        {lbl}
                        {transferSort === k && (
                          <span className="font-mono text-[10px] text-teal-600 dark:text-teal-400">
                            {transferDir === 'asc' ? '▲' : '▼'}
                          </span>
                        )}
                      </button>
                    </th>
                  ))}
                  <th className="px-4 py-2.5 text-right font-semibold">Search</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {transferMons.map((m) => (
                  <tr key={m.id} className="hover:bg-slate-50/80 dark:hover:bg-slate-800/35">
                    <td className="px-4 py-2">
                      <button
                        type="button"
                        onClick={() => onInspectId(m.id)}
                        className="font-semibold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                      >
                        {m.species}
                      </button>
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {formatNum(m.cp)}
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-600 dark:text-slate-300">
                      {m.iv} ({m.iv_pct}%)
                    </td>
                    <td className="px-4 py-2 text-right font-mono text-slate-500">
                      L{m.level}
                    </td>
                    <td className="px-4 py-2 text-slate-500 dark:text-slate-400">
                      {m.role}
                    </td>
                    <td className="px-4 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => copySearch(m.search, m.species)}
                        className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                      >
                        <Copy className="h-3 w-3" /> Copy
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
            {sortedGroups.map((g) => (
              <div
                key={g.species}
                className="flex flex-col justify-between rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800/90 dark:bg-[#0F1B28]"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-bold text-slate-900 dark:text-slate-100">
                      {g.species}
                    </span>
                    <span className="font-mono text-xs font-bold text-rose-600 dark:text-rose-400">
                      {g.count}
                    </span>
                  </div>
                  <div className="mt-2 divide-y divide-slate-100 text-xs dark:divide-slate-800">
                    {g.rows.slice(0, 6).map((r) => (
                      <div key={r.id} className="flex items-center justify-between py-1">
                        <button
                          type="button"
                          onClick={() => onInspectId(r.id)}
                          className="font-mono text-slate-700 hover:text-teal-600 dark:text-slate-300 dark:hover:text-teal-400"
                        >
                          CP {r.cp} · {r.iv}
                        </button>
                        <span className="text-slate-500">
                          {r.iv_pct}% · L{r.level}
                        </span>
                      </div>
                    ))}
                    {g.rows.length > 6 && (
                      <div className="pt-1 text-[11px] text-slate-400">
                        +{g.rows.length - 6} more in search string
                      </div>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => copySearch(g.search, `${g.species} search`)}
                  className="mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-slate-200 py-1.5 text-xs font-medium text-slate-700 transition hover:border-teal-500 hover:text-teal-700 dark:border-slate-700 dark:text-slate-200 dark:hover:text-teal-300"
                >
                  <Copy className="h-3.5 w-3.5" />
                  Copy Search ({g.count})
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

interface BuildPlanTabProps {
  report: ReportJson;
  onJumpTab: (tab: TabKey) => void;
  onNotify: (msg: string) => void;
  onInspectId: (id: string) => void;
}

export const BuildPlanTab: React.FC<BuildPlanTabProps> = ({
  report,
  onJumpTab,
  onNotify,
  onInspectId,
}) => {
  const [showAllReady, setShowAllReady] = useState(false);
  const [showAllBlocked, setShowAllBlocked] = useState(false);
  const [planSort, setPlanSort] = useState<'impact' | 'dust' | 'cp' | 'level' | 'species'>('impact');
  const [planDir, setPlanDir] = useState<SortDir>('desc');
  // Your own build order (null = the app's priority order) and whether Rare Candy may cover Candy shortages
  const [queueOrder, setQueueOrder] = useState<string[] | null>(null);
  const [allowRare, setAllowRare] = useState(false);
  const [budgetVal, setBudgetVal] = useState<number>(report.bag_resources?.stardust || 250000);
  const [advisorCategory, setAdvisorCategory] = useState<'all' | 'raid' | 'mega' | 'max' | 'pvp'>('all');
  const [advisorRecFilter, setAdvisorRecFilter] = useState<'all' | 'actionable' | 'warnings'>('all');
  const [showAllAdvisor, setShowAllAdvisor] = useState(false);
  const [expandedAdvisorKeys, setExpandedAdvisorKeys] = useState<Record<string, boolean>>({});
  const g = report.grade;
  const lvAll = g?.level_these || [];
  const lv = lvAll.filter(
    (r) =>
      r.cost.dust > 0 ||
      r.cost.candy > 0 ||
      r.cost.xl > 0 ||
      Boolean(r.needs_second_move) ||
      r.tm_needed.length > 0 ||
      r.evolve_to,
  );
  const budgetPlan = useMemo(() => solveDustBudgetPlan(lv, budgetVal, report.mons), [lv, budgetVal, report.mons]);
  if (!g) return null;

  const tm = g.tm_here || { regular: [], elite_worth: [], elite_skip: { count: 0, summary: '' } };
  const bag = report.bag_resources;
  const dustBudget = bag?.stardust ?? report.budget?.stardust ?? null;

  // ---- The build queue. Resources are handed out in this order; change the order and everything is recalculated. ----
  const byImpact = [...lv].sort((a, b) => b.impact - a.impact || a.cost.dust - b.cost.dust);
  const defaultIds = byImpact.map((r) => r.id);
  const queueIds = queueOrder
    ? [...queueOrder.filter((id) => defaultIds.includes(id)), ...defaultIds.filter((id) => !queueOrder.includes(id))]
    : defaultIds;
  const posOf = new Map(queueIds.map((id, i) => [id, i]));
  const ledgerData = report.resource_ledger_data;
  const canRecalc = Boolean(ledgerData) && lv.every((r) => r.cost_bundle);
  const liveResults = canRecalc
    ? allocateQueue(
        queueIds.map((id) => {
          const r = lv.find((x) => x.id === id)!;
          return { id, cost: r.cost_bundle!, familyKeys: r.family_keys || [] };
        }),
        ledgerData!,
        { allowRareCandy: allowRare },
      )
    : null;
  const liveById = new Map((liveResults || []).map((x) => [x.id, x]));
  const lvLive = lv.map((r) => {
    const res = liveById.get(r.id);
    return res
      ? { ...r, affordability: res, can_build_now: res.status === 'READY' ? true : res.status === 'CHECK' ? undefined : false }
      : r;
  });
  const canReorder = canRecalc && planSort === 'impact' && planDir === 'desc';
  const groupOf = (r: (typeof lv)[0]) => {
    const st = lvLive.find((x) => x.id === r.id)?.affordability?.status;
    return st === 'READY' ? 'ready' : st === 'CHECK' ? 'check' : 'blocked';
  };
  const moveInQueue = (id: string, dir: -1 | 1) => {
    const me = lvLive.find((x) => x.id === id);
    if (!me) return;
    const mine = groupOf(me);
    const idx = queueIds.indexOf(id);
    let j = idx + dir;
    while (j >= 0 && j < queueIds.length && groupOf(lvLive.find((x) => x.id === queueIds[j])!) !== mine) j += dir;
    if (j < 0 || j >= queueIds.length) return;
    const next = [...queueIds];
    next.splice(idx, 1);
    next.splice(j, 0, id);
    setQueueOrder(next);
  };
  const moveFirst = (id: string) => setQueueOrder([id, ...queueIds.filter((x) => x !== id)]);

  const sortPlanRows = (rows: typeof lv) => {
    const mul = planDir === 'asc' ? 1 : -1;
    return [...rows].sort((a, b) => {
      if (planSort === 'impact') return ((posOf.get(a.id) ?? 0) - (posOf.get(b.id) ?? 0)) * (planDir === 'desc' ? 1 : -1);
      if (planSort === 'dust') return (a.cost.dust - b.cost.dust) * mul || b.impact - a.impact;
      if (planSort === 'cp') return (a.cp - b.cp) * mul;
      if (planSort === 'level') return (a.level - b.level) * mul;
      return a.species.localeCompare(b.species) * mul;
    });
  };

  // READY = proven affordable in queue order. CHECK = nothing known is short, but a balance or price is unknown.
  // BLOCKED / NOT AFFORDABLE = a known resource is short (after earlier builds in the queue took theirs, or even without that).
  const hasAllocation = lvLive.some((r) => r.affordability !== undefined);
  const statusOf = (r: (typeof lv)[0]) => r.affordability?.status;
  const canBuildNow = sortPlanRows(
    hasAllocation
      ? lvLive.filter((r) => statusOf(r) === 'READY')
      : dustBudget
      ? lvLive.filter((r) => r.cost.dust <= dustBudget)
      : lvLive,
  );
  const checkQueue = sortPlanRows(hasAllocation ? lvLive.filter((r) => statusOf(r) === 'CHECK') : []);
  const blockedQueue = sortPlanRows(
    hasAllocation
      ? lvLive.filter((r) => statusOf(r) === 'BLOCKED' || statusOf(r) === 'NOT_AFFORDABLE')
      : dustBudget
      ? lvLive.filter((r) => r.cost.dust > dustBudget)
      : [],
  );
  const nameOf = (id: string) => {
    const hit = lvLive.find((x) => x.id === id);
    return hit ? `${hit.species} (${hit.iv})` : id;
  };

  const copySearch = async (s: string, label: string) => {
    const ok = await copyToClipboard(s);
    onNotify(ok ? `Copied ${label}` : 'Copy failed');
  };

  const priorityTone = (score: number) => {
    if (score >= 80) return 'text-teal-700 dark:text-teal-300';
    if (score >= 68) return 'text-amber-600 dark:text-amber-400';
    return 'text-slate-500 dark:text-slate-400';
  };

  const renderBuildRow = (r: (typeof lv)[0], idx: number) => (
    <div
      key={r.id}
      className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between"
    >
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onInspectId(r.id)}
            className="text-sm font-bold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
          >
            {idx + 1}. {r.species} ({r.iv})
          </button>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            CP {formatNum(r.cp)} · L{r.level}
            {r.evolve_to ? ` → ${r.evolve_to}` : ''}
            {r.power_up_to ? ` → L${r.power_up_to}` : ''}
          </span>
          {r.gap_fix && (
            <span className="text-xs font-semibold capitalize text-rose-600 dark:text-rose-400">
              Fixes {r.gap_fix} gap
            </span>
          )}
        </div>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
          <span>{r.role}</span>
          {r.weakest_in_role && (
            <>
              <span aria-hidden="true">·</span>
              <span>vs {r.weakest_in_role}</span>
            </>
          )}
          {typeof r.gain_pct === 'number' && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono tabular-nums font-semibold text-teal-700 dark:text-teal-300">
                {r.gain_pct >= 0 ? '+' : ''}{r.gain_pct}% role gain
              </span>
            </>
          )}
          {r.shared_roles && r.shared_roles.length > 0 && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-medium text-sky-700 dark:text-sky-300">
                Shared: {r.shared_roles.join(' + ')}
              </span>
            </>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          {r.cost.dust > 0 && (
            <span className="font-mono tabular-nums text-amber-600 dark:text-amber-400">
              {formatNum(r.cost.dust)} dust
            </span>
          )}
          {r.needs_second_move && (
            <span className="font-semibold text-sky-600 dark:text-sky-400">
              Needs 2nd Charged Move
            </span>
          )}
          {(r.tm_typed && r.tm_typed.length > 0 ? r.tm_typed : null) ? (
            <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-medium">
              {r.tm_typed!.map((t, i) => {
                const kind = `${t.elite ? 'Elite ' : ''}${t.slot === 'fast' ? 'Fast' : 'Charged'} TM`;
                const cls = t.elite
                  ? 'text-rose-600 dark:text-rose-400'
                  : t.slot === 'fast'
                  ? 'text-sky-600 dark:text-sky-400'
                  : 'text-amber-600 dark:text-amber-400';
                return (
                  <span key={`${t.name}-${i}`} className={cls}>
                    {kind}: <span className="font-semibold">{t.name}</span>
                  </span>
                );
              })}
            </span>
          ) : (
            r.tm_needed.length > 0 && (
              <span className="font-medium text-rose-600 dark:text-rose-400">
                {r.tm_needed.join(' · ')}
              </span>
            )
          )}
        </div>
        {r.advisor_messages && r.advisor_messages.length > 0 && (
          <div className="mt-1 space-y-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
            {r.advisor_messages.map((msg) => (
              <div key={msg}>{msg}</div>
            ))}
          </div>
        )}
        {r.affordability && r.affordability.status !== 'READY' && (
          <div className="mt-1 space-y-0.5 text-[11px] leading-snug">
            {r.affordability.lines
              .filter((l) => l.status !== 'ok')
              .map((l) => (
                <div
                  key={l.key}
                  className={l.status === 'short' ? 'text-rose-600 dark:text-rose-400' : 'text-amber-600 dark:text-amber-400'}
                >
                  {l.status === 'short' ? '✗ ' : '? '}
                  {l.status === 'short'
                    ? `Short on ${l.label}: need ${formatNum(l.need)}, have ${formatNum(l.have ?? 0)}${l.note ? ` (${l.note})` : ''}`
                    : `Unknown: ${l.label}${l.need > 0 ? ` (needs ${formatNum(l.need)})` : ''}. ${l.note || 'Check in-game'}`}
                </div>
              ))}
            {r.affordability.status === 'BLOCKED' && r.affordability.blocked_by.length > 0 && (
              <div className="text-orange-600 dark:text-orange-400">
                Waiting on higher-priority builds that use the same resources: {r.affordability.blocked_by.map(nameOf).join(', ')}
              </div>
            )}
            {r.affordability.notes.map((n) => (
              <div key={n} className="text-slate-500">{n}</div>
            ))}
          </div>
        )}
        {!r.affordability && r.blockers && r.blockers.length > 0 && (
          <div className="mt-1 text-[11px] font-medium text-rose-600 dark:text-rose-400">Blocked: {r.blockers.join(' · ')}</div>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-3">
        {canReorder && (
          <span className="inline-flex items-center gap-1">
            <button type="button" onClick={() => moveInQueue(r.id, -1)} title="Build earlier" className="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] hover:border-teal-500 dark:border-slate-700">▲</button>
            <button type="button" onClick={() => moveInQueue(r.id, 1)} title="Build later" className="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] hover:border-teal-500 dark:border-slate-700">▼</button>
            <button type="button" onClick={() => moveFirst(r.id)} title="Spend resources on this one first" className="rounded border border-slate-200 px-1.5 py-0.5 text-[11px] hover:border-teal-500 dark:border-slate-700">Build first</button>
          </span>
        )}
        {r.affordability && (
          <span
            className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${
              r.affordability.status === 'READY'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : r.affordability.status === 'CHECK'
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : r.affordability.status === 'BLOCKED'
                ? 'border-orange-500/30 bg-orange-500/10 text-orange-700 dark:text-orange-300'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300'
            }`}
          >
            {r.affordability.status === 'CHECK' ? 'Check in-game' : r.affordability.status === 'NOT_AFFORDABLE' ? 'Not affordable' : r.affordability.status}
          </span>
        )}
        <span className={`font-mono text-xs font-semibold tabular-nums ${priorityTone(r.impact)}`}>
          Priority {r.impact}/100
        </span>
        <button
          type="button"
          onClick={() => copySearch(r.search, r.species)}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
        >
          <Copy className="h-3 w-3" /> Search
        </button>
      </div>
    </div>
  );

  const visibleReady = showAllReady ? canBuildNow : canBuildNow.slice(0, 15);
  const visibleBlocked = showAllBlocked ? blockedQueue : blockedQueue.slice(0, 15);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
            Bag-Aware Build Plan &amp; Resource Queue
          </h1>
          <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
            Ranked by priority. Resources are handed out in this order, so a TM or Stardust used by a build higher up is no longer available to the ones below it.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={planSort}
            onChange={(e) => setPlanSort(e.target.value as typeof planSort)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-200"
          >
            <option value="impact">Sort: Priority</option>
            <option value="dust">Sort: Dust Cost</option>
            <option value="cp">Sort: CP</option>
            <option value="level">Sort: Level</option>
            <option value="species">Sort: Species A–Z</option>
          </select>
          <button
            type="button"
            onClick={() => setPlanDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-300"
          >
            <ArrowDownUp className="h-3.5 w-3.5" />
            {planDir.toUpperCase()}
          </button>
          <button
            type="button"
            onClick={() => onJumpTab('bottle')}
            className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-200"
          >
            Bottle Caps <ArrowRight className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => onJumpTab('power')}
            className="inline-flex shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-200"
          >
            PvP Power-Up Priority <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {canRecalc && (
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-slate-200/80 bg-white px-4 py-3 text-xs dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <label className="flex items-center gap-2 text-slate-700 dark:text-slate-300">
            <input type="checkbox" checked={allowRare} onChange={(e) => setAllowRare(e.target.checked)} className="h-3.5 w-3.5" />
            Let my Rare Candy
            {ledgerData && ledgerData.rare_candy.state === 'known' ? ` (${formatNum(ledgerData.rare_candy.value)})` : ''} and Rare Candy XL
            {ledgerData && ledgerData.rare_candy_xl.state === 'known' ? ` (${formatNum(ledgerData.rare_candy_xl.value)})` : ''} cover Candy shortages
          </label>
          <span className="text-slate-500">
            {canReorder
              ? 'Use ▲ ▼ or "Build first" on a build to change the order. Everything recalculates.'
              : 'Sort by Priority (high to low) to change the build order.'}
          </span>
          {queueOrder && (
            <button type="button" onClick={() => setQueueOrder(null)} className="font-semibold text-teal-600 hover:underline dark:text-teal-400">
              Reset to priority order
            </button>
          )}
        </div>
      )}

      {/* What the export says you hold: every balance is KNOWN or UNKNOWN, never silently 0 */}
      {report.resource_ledger && (
        <div className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-slate-200/80 bg-slate-200/60 sm:grid-cols-3 lg:grid-cols-6 dark:border-slate-800/90 dark:bg-slate-800/60">
          {report.resource_ledger.map((row) => (
            <div key={row.key} className="bg-white p-3 dark:bg-[#0F1B28]">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">{row.label}</div>
              {row.state === 'known' ? (
                <>
                  <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
                    {row.value !== undefined ? formatNum(row.value) : 'Per species'}
                  </div>
                  {row.basis === 'not_listed' && <div className="text-[10px] text-slate-500">none held (not listed)</div>}
                </>
              ) : (
                <>
                  <div className="mt-0.5 font-mono text-base font-bold text-amber-600 dark:text-amber-400">Unknown</div>
                  <div className="text-[10px] text-slate-500">{row.reason}</div>
                </>
              )}
              {row.required !== undefined && row.required > 0 && (
                <div className="text-[10px] text-slate-500">Needed: {formatNum(row.required)}</div>
              )}
            </div>
          ))}
        </div>
      )}

      {bag && (
        <div className="grid grid-cols-2 divide-y divide-slate-200/80 rounded-xl border border-slate-200/80 bg-white sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:grid-cols-6 dark:divide-slate-800/90 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Evo Stones (Sin/Uno)</div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {bag.sinnoh_stones} / {bag.unova_stones}
            </div>
          </div>
          <div className="p-3.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">Fusion &amp; Cells</div>
            <div className="mt-0.5 font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100">
              Z {formatNum(bag.crowned_zacian_energy)} · Zm {formatNum(bag.crowned_zamazenta_energy)}
            </div>
            {(bag.zygarde_cells > 0 ||
              bag.solar_fusion_energy > 0 ||
              bag.lunar_fusion_energy > 0 ||
              bag.blaze_fusion_energy > 0 ||
              bag.volt_fusion_energy > 0) && (
              <div className="mt-0.5 font-mono text-[10px] text-slate-500 tabular-nums">
                Sol {bag.solar_fusion_energy} · Lun {bag.lunar_fusion_energy} · Blz {bag.blaze_fusion_energy} · Vlt {bag.volt_fusion_energy} · Zyg {bag.zygarde_cells}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Feature 6: Stardust & Candy "Shopping Cart" / Budget Planner */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Stardust &amp; Candy "Shopping Cart" Budget Planner
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Greedily selects highest-impact builds fitting within your Stardust limit.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {[
              ['Bag Dust', bag?.stardust || 100000],
              ['100k', 100000],
              ['250k', 250000],
              ['500k', 500000],
              ['1M', 1000000],
            ].map(([lbl, val]) => (
              <button
                key={lbl}
                type="button"
                onClick={() => setBudgetVal(Number(val))}
                className={`rounded-lg border px-2.5 py-1 text-xs font-semibold transition ${
                  budgetVal === Number(val)
                    ? 'border-amber-500 bg-amber-500/15 text-amber-800 dark:text-amber-300'
                    : 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300'
                }`}
              >
                {lbl}
              </button>
            ))}
            <input
              type="number"
              min={0}
              step={10000}
              value={budgetVal}
              onChange={(e) => setBudgetVal(Math.max(0, Number(e.target.value)))}
              className="w-28 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-xs tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              placeholder="Custom dust"
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3.5 sm:grid-cols-4 dark:border-slate-800 dark:bg-slate-900/40">
          <div>
            <div className="text-[11px] font-semibold text-slate-500">Selected Builds</div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {budgetPlan.selectedItems.length} builds
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-slate-500">Total Dust Required</div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-amber-600 dark:text-amber-400">
              {formatNum(budgetPlan.totalDust)}
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-slate-500">Candy / XL Used</div>
            <div className="mt-0.5 font-mono text-xs font-bold tabular-nums text-slate-900 dark:text-slate-100">
              {formatNum(budgetPlan.totalCandy)} / {formatNum(budgetPlan.totalXl)} XL
            </div>
          </div>
          <div>
            <div className="text-[11px] font-semibold text-slate-500">Leftover Dust</div>
            <div className="mt-0.5 font-mono text-base font-bold tabular-nums text-emerald-600 dark:text-emerald-400">
              {formatNum(budgetPlan.leftoverDust)}
            </div>
          </div>
        </div>

        {budgetPlan.combinedSearch && (
          <div className="mt-3 flex items-center justify-between rounded-lg border border-teal-500/30 bg-teal-500/5 px-3 py-2 text-xs">
            <span className="font-medium text-slate-700 dark:text-slate-300">
              Copy Search String for All {budgetPlan.selectedItems.length} Budget Builds: <code className="font-mono text-teal-700 dark:text-teal-300">{budgetPlan.combinedSearch}</code>
            </span>
            <button
              type="button"
              onClick={() => copySearch(budgetPlan.combinedSearch, 'Budget Builds Search')}
              className="inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded border border-teal-500/40 bg-white px-2.5 py-1 font-semibold text-teal-700 hover:bg-teal-500/10 dark:bg-[#0F1B28] dark:text-teal-300"
            >
              <Copy className="h-3 w-3" /> Copy
            </button>
          </div>
        )}
      </div>

      {/* Stage 3b: Per-Role Investment Advisor */}
      {g.investment_advisor && g.investment_advisor.length > 0 && (() => {
        const recText = (rec: RoleAdvisorRecommendation): { label: string; cls: string } => {
          if (rec === 'INVEST') return { label: 'Worth investing', cls: 'text-teal-700 dark:text-teal-300' };
          if (rec === 'ALREADY_READY') return { label: 'Already ready', cls: 'text-emerald-700 dark:text-emerald-300' };
          if (rec === 'CHECK_UNKNOWN') return { label: 'Check bag first', cls: 'text-amber-700 dark:text-amber-300' };
          if (rec === 'SAVE_ELITE_TM') return { label: 'Save Elite TM', cls: 'text-amber-700 dark:text-amber-300' };
          if (rec === 'TINY_UPGRADE') return { label: 'Tiny upgrade', cls: 'text-orange-700 dark:text-orange-300' };
          if (rec === 'BETTER_OWNED') return { label: 'Better specimen owned', cls: 'text-sky-700 dark:text-sky-300' };
          if (rec === 'DO_NOT_INVEST') return { label: 'Do not invest', cls: 'text-rose-700 dark:text-rose-300' };
          return { label: 'None owned', cls: 'text-slate-500 dark:text-slate-400' };
        };
        const filteredAdvisor: RoleInvestmentAdvice[] = g.investment_advisor.filter((row) => {
          if (advisorCategory !== 'all' && row.category !== advisorCategory) return false;
          if (advisorRecFilter === 'actionable') {
            return row.recommendation === 'INVEST' || row.recommendation === 'CHECK_UNKNOWN';
          }
          if (advisorRecFilter === 'warnings') {
            return (
              row.messages.length > 0 ||
              row.recommendation === 'TINY_UPGRADE' ||
              row.recommendation === 'SAVE_ELITE_TM' ||
              row.recommendation === 'DO_NOT_INVEST' ||
              row.recommendation === 'BETTER_OWNED'
            );
          }
          return true;
        });
        const shownAdvisor = showAllAdvisor ? filteredAdvisor : filteredAdvisor.slice(0, 12);
        return (
          <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                  Role-by-Role Investment Advisor ({filteredAdvisor.length})
                </h2>
                <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                  Best specimen per Raid type, Mega, Max Battle, and PvP League — compares achievable performance against your weakest current slot and flags tiny upgrades or unknown costs.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-1 dark:bg-slate-900">
                  {(['all', 'raid', 'mega', 'max', 'pvp'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setAdvisorCategory(cat)}
                      className={`whitespace-nowrap shrink-0 rounded-md px-2.5 py-1 text-xs font-medium transition ${
                        advisorCategory === cat
                          ? 'bg-white text-slate-900 shadow-sm dark:bg-[#0F1B28] dark:text-slate-100'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                      }`}
                    >
                      {cat === 'all' ? 'All Roles' : cat === 'max' ? 'Max Battles' : cat === 'pvp' ? 'PvP' : cat[0].toUpperCase() + cat.slice(1)}
                    </button>
                  ))}
                </div>
                <select
                  value={advisorRecFilter}
                  onChange={(e) => setAdvisorRecFilter(e.target.value as typeof advisorRecFilter)}
                  className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-200"
                >
                  <option value="all">All Recommendations</option>
                  <option value="actionable">Actionable Upgrades</option>
                  <option value="warnings">Warnings / Hold Back</option>
                </select>
              </div>
            </div>

            <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {shownAdvisor.map((row) => {
                const rec = recText(row.recommendation);
                const isExp = Boolean(expandedAdvisorKeys[row.roleKey]);
                const costParts: string[] = [];
                if (row.cost.dust > 0) costParts.push(`${formatNum(row.cost.dust)} dust`);
                if (row.cost.fast_tm > 0) costParts.push(`${row.cost.fast_tm} Fast TM`);
                if (row.cost.charged_tm > 0) costParts.push(`${row.cost.charged_tm} Charged TM`);
                if (row.cost.elite_fast_tm > 0) costParts.push(`${row.cost.elite_fast_tm} Elite Fast TM`);
                if (row.cost.elite_charged_tm > 0) costParts.push(`${row.cost.elite_charged_tm} Elite Charged TM`);
                if (row.cost.mega_energy && row.cost.mega_energy > 0) costParts.push(`${formatNum(row.cost.mega_energy)} Mega Energy`);
                for (const it of row.cost.items) costParts.push(it);
                const affordLabel =
                  row.affordNow === 'NO_ACTION'
                    ? 'Ready'
                    : row.affordNow === 'CHECK'
                    ? 'Check in-game'
                    : row.affordNow === 'NOT_AFFORDABLE'
                    ? 'Not affordable'
                    : row.affordNow;
                return (
                  <div key={row.roleKey} className="py-3.5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5">
                          <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {row.roleLabel}
                          </span>
                          <span aria-hidden="true" className="text-slate-400">·</span>
                          <span className={`text-xs font-semibold ${rec.cls}`}>{rec.label}</span>
                          {row.affordNow !== 'NO_ACTION' && (
                            <>
                              <span aria-hidden="true" className="text-slate-400">·</span>
                              <span className="text-xs text-slate-600 dark:text-slate-400">
                                {affordLabel}
                              </span>
                            </>
                          )}
                        </div>

                        {row.bestSpecimen ? (
                          <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-700 dark:text-slate-300">
                            <span>Best:</span>
                            <button
                              type="button"
                              onClick={() => onInspectId(row.bestSpecimen!.id)}
                              className="font-semibold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                            >
                              {row.bestSpecimen.name}
                            </button>
                            <span className="font-mono tabular-nums text-slate-500">
                              CP {formatNum(row.bestSpecimen.cp)} · L{row.bestSpecimen.level} · {row.bestSpecimen.iv}
                            </span>
                            {row.bestSpecimen.from && (
                              <span className="text-slate-500">(from {row.bestSpecimen.from})</span>
                            )}
                          </div>
                        ) : (
                          <div className="mt-1 text-xs text-slate-500">No owned candidate in bag.</div>
                        )}

                        {row.currentPerformance && row.bestAchievablePerformance && (
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-xs tabular-nums text-slate-600 dark:text-slate-400">
                            <span>Now: {row.currentPerformance.label}</span>
                            <span aria-hidden="true">→</span>
                            <span className="font-semibold text-slate-900 dark:text-slate-200">
                              Potential: {row.bestAchievablePerformance.label}
                            </span>
                            {row.weakestInRole && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span>Role floor: {row.weakestInRole.name}</span>
                              </>
                            )}
                            <span aria-hidden="true">·</span>
                            <span className="font-semibold text-teal-700 dark:text-teal-300">
                              {row.improvement.summary}
                            </span>
                          </div>
                        )}

                        <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-slate-600 dark:text-slate-400">
                          <span>Changes: {row.whatChanges.join(' · ')}</span>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono tabular-nums">
                            Cost: {costParts.length > 0 ? costParts.join(', ') : 'Free'}
                            {row.cost.unknown_costs.length > 0 ? ` (+ unknown ${row.cost.unknown_costs.join(', ')})` : ''}
                          </span>
                        </div>

                        {row.sharedActions.length > 0 && (
                          <div className="mt-0.5 text-xs font-medium text-sky-700 dark:text-sky-300">
                            Shared value: {row.sharedActions.join(' · ')}
                          </div>
                        )}

                        {row.affordNow !== 'NO_ACTION' && (
                          <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                            {row.affordabilityDetail}
                          </div>
                        )}

                        {row.messages.length > 0 && (
                          <div className="mt-1 space-y-0.5 text-xs font-medium text-amber-700 dark:text-amber-300">
                            {row.messages.map((msg) => (
                              <div key={msg}>{msg}</div>
                            ))}
                          </div>
                        )}

                        {isExp && row.alternativesConsidered.length > 0 && (
                          <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-400">
                            {row.alternativesConsidered.map((alt) => (
                              <div key={alt.id} className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                                <button
                                  type="button"
                                  onClick={() => onInspectId(alt.id)}
                                  className="font-medium text-slate-800 hover:text-teal-600 dark:text-slate-200 dark:hover:text-teal-400"
                                >
                                  {alt.name}
                                </button>
                                <span className="font-mono tabular-nums text-slate-500">
                                  CP {formatNum(alt.cp)} · L{alt.level} · {alt.iv}
                                </span>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">{alt.perfLabel}</span>
                                <span aria-hidden="true">·</span>
                                <span>{alt.reason}</span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      <div className="flex shrink-0 items-center gap-2">
                        {row.alternativesConsidered.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedAdvisorKeys((prev) => ({ ...prev, [row.roleKey]: !prev[row.roleKey] }))
                            }
                            className="whitespace-nowrap shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                          >
                            {isExp ? 'Hide alternatives' : `Alternatives (${row.alternativesConsidered.length})`}
                          </button>
                        )}
                        {row.bestSpecimen && (
                          <button
                            type="button"
                            onClick={() => copySearch(row.bestSpecimen!.search, row.bestSpecimen!.name)}
                            className="inline-flex whitespace-nowrap shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                          >
                            <Copy className="h-3 w-3" /> Search
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
              {filteredAdvisor.length === 0 && (
                <div className="py-4 text-xs text-slate-500">
                  No role advisor entries match this filter.
                </div>
              )}
            </div>

            {filteredAdvisor.length > 12 && (
              <div className="mt-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setShowAllAdvisor((v) => !v)}
                  className="text-xs font-semibold text-teal-600 hover:underline dark:text-teal-400"
                >
                  {showAllAdvisor ? 'Show top 12 roles' : `Show all ${filteredAdvisor.length} roles`}
                </button>
              </div>
            )}
          </div>
        );
      })()}

      {/* Can Build Right Now */}
      <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-emerald-700 dark:text-emerald-300">
            Can Build Right Now ({canBuildNow.length})
          </h2>
          {canBuildNow.length > 15 && (
            <button
              type="button"
              onClick={() => setShowAllReady((v) => !v)}
              className="text-xs font-semibold text-teal-600 hover:underline dark:text-teal-400"
            >
              {showAllReady ? 'Show top 15' : `Show all (${canBuildNow.length})`}
            </button>
          )}
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {visibleReady.map((r, i) => renderBuildRow(r, i))}
          {canBuildNow.length === 0 && (
            <div className="py-4 text-xs text-slate-500">
              No queued builds currently have all required Stardust, Candy/XL, TMs, and Evolution items.
            </div>
          )}
        </div>
      </div>

      {checkQueue.length > 0 && (
        <div className="rounded-xl border border-amber-500/30 bg-white p-5 dark:bg-[#0F1B28]">
          <h2 className="text-sm font-bold text-amber-700 dark:text-amber-300">Check in-game before building ({checkQueue.length})</h2>
          <p className="mt-0.5 text-xs text-slate-500">
            Everything your export lets us check is enough, but a balance or price it does not contain is needed (for example species
            Candy). We never call these ready without proof.
          </p>
          <div className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
            {checkQueue.slice(0, 15).map((r, i) => renderBuildRow(r, i))}
          </div>
        </div>
      )}

      {blockedQueue.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Blocked by Resources ({blockedQueue.length})
            </h2>
            {blockedQueue.length > 15 && (
              <button
                type="button"
                onClick={() => setShowAllBlocked((v) => !v)}
                className="text-xs font-semibold text-teal-600 hover:underline dark:text-teal-400"
              >
                {showAllBlocked ? 'Show top 15' : `Show all (${blockedQueue.length})`}
              </button>
            )}
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {visibleBlocked.map((r, i) => renderBuildRow(r, i))}
          </div>
        </div>
      )}

      {/* TMs & Evolutions */}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            TMs Worth Using ({tm.elite_worth.length + tm.regular.length})
          </h2>
          <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
            {tm.elite_skip?.summary}
          </p>
          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {[...tm.elite_worth.slice(0, 4), ...tm.regular.slice(0, 8)].map((r) => (
              <div key={r.id} className="flex items-center justify-between py-2 text-xs">
                <div>
                  <button
                    type="button"
                    onClick={() => onInspectId(r.id)}
                    className="font-semibold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                  >
                    {r.species}
                  </button>{' '}
                  <span className="font-mono tabular-nums text-slate-500">CP {formatNum(r.cp)}</span>
                  <div className="mt-0.5 flex flex-wrap gap-x-2 gap-y-0.5 font-medium">
                    {r.needs_second_move && (
                      <span className="font-semibold text-sky-600 dark:text-sky-400">
                        Needs 2nd Charged Move
                      </span>
                    )}
                    {r.needs_typed && r.needs_typed.length > 0 ? (
                      r.needs_typed.map((t, idx) => {
                        const kind = `${t.elite ? 'Elite ' : ''}${t.slot === 'fast' ? 'Fast' : 'Charged'} TM`;
                        const cls = t.elite
                          ? 'text-rose-600 dark:text-rose-400'
                          : t.slot === 'fast'
                          ? 'text-sky-600 dark:text-sky-400'
                          : 'text-amber-600 dark:text-amber-400';
                        return (
                          <span key={`${t.name}-${idx}`} className={cls}>
                            {kind}: <span className="font-semibold">{t.name}</span>
                          </span>
                        );
                      })
                    ) : (
                      <span className="text-amber-600 dark:text-amber-400">Needs: {r.needs}</span>
                    )}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => copySearch(r.search, r.species)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] hover:border-teal-500 dark:border-slate-700"
                >
                  Copy
                </button>
              </div>
            ))}
            {tm.elite_worth.length + tm.regular.length === 0 && (
              <div className="py-3 text-xs text-slate-500">
                <Check className="mr-1 inline h-3.5 w-3.5 text-emerald-500" />
                No urgent TM fixes queued.
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Ready to Evolve ({report.evolve.length})
          </h2>
          <div className="mt-3 divide-y divide-slate-100 dark:divide-slate-800">
            {report.evolve.slice(0, 12).map((ev, i) => (
              <div key={i} className="flex items-center justify-between py-2 text-xs">
                <div>
                  <span className="font-semibold text-slate-900 dark:text-slate-100">
                    {ev.species} → {ev.target}
                  </span>
                  <div className="text-slate-500">
                    {ev.role}
                    {ev.item && (
                      <span className="ml-1.5 font-semibold text-purple-700 dark:text-purple-300">
                        · Needs {ev.item}
                      </span>
                    )}
                  </div>
                </div>
                <div className="text-right font-mono tabular-nums text-slate-600 dark:text-slate-300">
                  <div>CP {formatNum(ev.cp)} · {ev.iv}</div>
                  {ev.candy > 0 && <div className="text-amber-600 dark:text-amber-400">{ev.candy} candy</div>}
                </div>
              </div>
            ))}
            {report.evolve.length === 0 && (
              <div className="py-3 text-xs text-slate-500">No evolutions queued.</div>
            )}
          </div>
        </div>
      </div>

      {/* Feature 3: Community Day / Legacy Move Evolution Alarms */}
      {report.evolve_wait_cd_chunks && report.evolve_wait_cd_chunks.length > 0 && (
        <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-5 text-xs text-amber-900 dark:text-amber-200">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <div className="font-bold text-sm">
                DO NOT EVOLVE YET! Community Day / Legacy Move Alarms ({report.evolve.filter((e) => e.wait_cd_move).length})
              </div>
              <p className="mt-0.5 text-xs opacity-90">
                These pre-evolutions need an event-exclusive CD/Legacy move to reach their full potential. Evolving now wastes an Elite TM.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {report.evolve_wait_cd_chunks.map((ch) => (
                <button
                  key={ch.index}
                  type="button"
                  onClick={() => copySearch(ch.query, `Wait-CD Search Chunk ${ch.index}`)}
                  className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-amber-800 hover:bg-amber-500/10 dark:bg-slate-900 dark:text-amber-300"
                >
                  <Copy className="h-3 w-3" /> Copy #WaitCD Search ({ch.count} mons)
                </button>
              ))}
            </div>
          </div>
          <div className="mt-3 divide-y divide-amber-500/20">
            {report.evolve
              .filter((e) => e.wait_cd_move)
              .map((ev, idx) => (
                <div key={idx} className="flex items-center justify-between py-2">
                  <div>
                    <span className="font-bold">
                      {ev.species} → {ev.target}
                    </span>
                    <div className="mt-0.5 font-mono text-[11px] text-amber-800 dark:text-amber-300">
                      {ev.wait_cd_reason}
                    </div>
                  </div>
                  <div className="font-mono text-right tabular-nums">
                    <div>CP {formatNum(ev.cp)} · {ev.iv}</div>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* Feature 4: Elite TM ROI Ranker ("Who Deserves My Elite TM?") */}
      {tm.elite_roi && tm.elite_roi.length > 0 && (
        <div className="rounded-xl border border-slate-200/80 bg-white p-5 dark:border-slate-800/90 dark:bg-[#0F1B28]">
          <div className="mb-3">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Elite TM ROI Ranker ("Who Deserves My Elite TM?") ({tm.elite_roi.length})
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Scored by actual Raid DPS gain % and PvP composite impact so you spend rare Elite TMs only on high-yield investments.
            </p>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 text-xs">
            {tm.elite_roi.map((roi) => (
              <div key={roi.id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => onInspectId(roi.id)}
                      className="font-bold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                    >
                      {roi.species}
                    </button>
                    <span className="font-mono text-slate-500 tabular-nums">
                      CP {formatNum(roi.cp)} · {roi.iv} · L{roi.level}
                    </span>
                    <span
                      className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold uppercase ${
                        roi.recommendation === 'WORTH ELITE TM'
                          ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                          : roi.recommendation === 'OPTIONAL'
                          ? 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                          : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                      }`}
                    >
                      {roi.recommendation}
                    </span>
                  </div>
                  <div className="mt-1 text-[11px] text-slate-600 dark:text-slate-400">
                    {roi.reason}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-3">
                  <span className="font-mono text-xs font-semibold tabular-nums text-purple-700 dark:text-purple-300">
                    ROI Score {roi.roi_score}/100
                  </span>
                  <button
                    type="button"
                    onClick={() => copySearch(roi.search, roi.species)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:text-slate-300"
                  >
                    <Copy className="h-3 w-3" /> Search
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};

interface PowerTabProps {
  report: ReportJson;
  onInspectId: (id: string) => void;
}

export const PowerTab: React.FC<PowerTabProps> = ({ report, onInspectId }) => {
  const [sub, setSub] = useState<'gl' | 'dn'>('gl');
  const [powerSort, setPowerSort] = useState<'default' | 'iv_rank' | 'dust' | 'cp' | 'species'>('default');
  const [powerDir, setPowerDir] = useState<SortDir>('asc');
  const p = report.priority;
  const monMap = useMemo(() => new Map(report.mons.map((m) => [m.id, m])), [report.mons]);
  const glList = useMemo(
    () => p.gl ?? p.glul.filter((r) => !/ultra/i.test(r.league || r.tag || '')),
    [p],
  );
  const rows = useMemo(() => {
    const source = sub === 'gl' ? glList : p.dn || [];
    const raw = source.slice(0, 60);
    if (powerSort === 'default') return powerDir === 'asc' ? raw : [...raw].reverse();
    const mul = powerDir === 'asc' ? 1 : -1;
    return [...raw].sort((a, b) => {
      if (powerSort === 'iv_rank') return (a.iv_rank - b.iv_rank) * mul;
      if (powerSort === 'dust') return ((a.dust || 0) - (b.dust || 0)) * mul;
      if (powerSort === 'cp') return (a.cp - b.cp) * mul;
      return a.species.localeCompare(b.species) * mul;
    });
  }, [p, glList, sub, powerSort, powerDir]);
  const tabs: { k: 'gl' | 'dn'; label: string }[] = [
    { k: 'gl', label: `Great League (${glList.length})` },
    { k: 'dn', label: `Do Not Invest (${p.dn.length})` },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900 dark:text-slate-100">
          PvP Power-Up Priority
        </h1>
        <p className="mt-0.5 text-sm text-slate-600 dark:text-slate-400">
          Ordered by combined Species Meta Rank, PvP IV Rank, Moveset Readiness &amp; Dust/XL cost for Great League and active cups.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-2">
          {tabs.map((t) => (
            <button
              key={t.k}
              type="button"
              onClick={() => setSub(t.k)}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap ${
                sub === t.k
                  ? 'border-teal-500 bg-teal-500/12 text-teal-800 dark:text-teal-300'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 dark:border-slate-800 dark:bg-[#0F1B28] dark:text-slate-300'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5 text-xs">
          <select
            value={powerSort}
            onChange={(e) => setPowerSort(e.target.value as typeof powerSort)}
            className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 focus:border-teal-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <option value="default">Sort: Meta Priority</option>
            <option value="iv_rank">Sort: IV Rank</option>
            <option value="dust">Sort: Dust Cost</option>
            <option value="cp">Sort: CP</option>
            <option value="species">Sort: Species A–Z</option>
          </select>
          <button
            type="button"
            onClick={() => setPowerDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:border-teal-500 dark:border-slate-700 dark:bg-[#0F1B28] dark:text-slate-300"
          >
            <ArrowDownUp className="h-3.5 w-3.5" />
            {powerDir.toUpperCase()}
          </button>
        </div>
      </div>

      <div className="grid gap-3 md:grid-cols-2 lg:grid-cols-3">
        {rows.map((r, i) => {
          const mon = monMap.get(r.id);
          return (
            <div
              key={`${r.id}-${r.league}`}
              className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-slate-800/90 dark:bg-[#0F1B28]"
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onInspectId(r.id)}
                  className="text-left text-sm font-bold text-slate-900 hover:text-teal-600 dark:text-slate-100 dark:hover:text-teal-400"
                >
                  {i + 1}. {r.species}
                </button>
                <span className="shrink-0 font-mono text-[11px] font-semibold tabular-nums text-teal-700 dark:text-teal-300">
                  {r.tag}
                </span>
              </div>
              <div className="mt-1 font-mono text-xs tabular-nums text-slate-500">
                CP {formatNum(r.cp)} · {r.iv} · IV rank #{r.iv_rank}
              </div>
              {mon?.build_status && !r.hint && (
                <div className="mt-1 text-[11px] font-medium text-slate-600 dark:text-slate-300">
                  {mon.build_status}
                </div>
              )}
              {r.hint ? (
                <div className="mt-2 text-xs text-rose-600 dark:text-rose-400">{r.hint}</div>
              ) : (
                <div className="mt-2 space-y-1 border-t border-slate-100 pt-2 text-xs tabular-nums dark:border-slate-800">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-600 dark:text-slate-300">
                      L{r.from} → L{r.to} (CP {formatNum(r.target_cp)})
                    </span>
                    <span className="font-mono text-amber-600 dark:text-amber-400">
                      {formatNum(r.dust)} dust{r.xl > 0 ? ` · ${r.xl} XL` : ''}
                    </span>
                  </div>
                  {r.needs_second_move && (
                    <div className="font-semibold text-sky-600 dark:text-sky-400">
                      Needs 2nd Charged Move
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {rows.length === 0 && (
          <div className="col-span-full rounded-xl border border-slate-200/80 bg-white p-8 text-center text-sm text-slate-500 dark:border-slate-800/90 dark:bg-[#0F1B28]">
            No entries in this category.
          </div>
        )}
      </div>
    </div>
  );
};

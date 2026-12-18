import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowRight,
  ExternalLink,
  History,
  PenLine,
  RefreshCw,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { ApiError, pricingApi } from '../api/client';
import type { PriceAuditLogItem, PriceRecord } from '../types/pricing';
import {
  compareDecimals,
  computePercentDelta,
  formatCurrency,
  formatEffectiveDate,
  formatInteger,
  formatUtcTimestamp,
  subtractDecimals,
} from '../utils/formatters';
import { ActionBadge, SourceBadge } from './StatusBadge';

interface AuditHistoryDrawerProps {
  record: PriceRecord;
  onClose: () => void;
  onEditRecord: (record: PriceRecord) => void;
  onOpenFeedJob: (jobId: string) => void;
}

function PriceDiffBlock({ item }: { item: PriceAuditLogItem }) {
  if (item.previous_price === null) {
    return (
      <div className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 text-xs">
        <span className="text-[11px] font-medium text-emerald-700">Initial Price</span>
        <span className="font-mono font-bold text-emerald-900 tabular-nums">
          {formatCurrency(item.new_price, item.currency_code)}
        </span>
      </div>
    );
  }

  const priceChanged = compareDecimals(item.previous_price, item.new_price) !== 0;
  if (!priceChanged) {
    return (
      <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600">
        Price unchanged:{' '}
        <span className="font-mono font-semibold text-slate-800 tabular-nums">
          {formatCurrency(item.new_price, item.currency_code)}
        </span>
      </div>
    );
  }

  const diff = subtractDecimals(item.new_price, item.previous_price);
  const cmp = diff ? compareDecimals(diff, '0') : null;
  const pct = computePercentDelta(item.previous_price, item.new_price);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-2 font-mono tabular-nums">
        <span className="text-slate-500 line-through">
          {formatCurrency(item.previous_price, item.currency_code)}
        </span>
        <ArrowRight className="h-3.5 w-3.5 text-slate-400" />
        <span className="font-bold text-slate-900">
          {formatCurrency(item.new_price, item.currency_code)}
        </span>
      </div>
      {diff && cmp !== null && cmp !== 0 && (
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold tabular-nums ${
            cmp > 0
              ? 'bg-amber-100 text-amber-800'
              : 'bg-emerald-100 text-emerald-800'
          }`}
        >
          {cmp > 0 ? (
            <TrendingUp className="h-3 w-3" />
          ) : (
            <TrendingDown className="h-3 w-3" />
          )}
          {cmp > 0 ? '+' : ''}
          {diff}
          {pct ? ` (${pct})` : ''}
        </span>
      )}
    </div>
  );
}

export function AuditHistoryDrawer({
  record,
  onClose,
  onEditRecord,
  onOpenFeedJob,
}: AuditHistoryDrawerProps) {
  const auditQuery = useQuery({
    queryKey: ['priceAudit', record.id],
    queryFn: ({ signal }) => pricingApi.getPriceAuditHistory(record.id, 100, signal),
  });

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const items = auditQuery.data?.items ?? [];

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[1px]"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-labelledby="audit-drawer-title"
        className="animate-slide-in-right flex h-full w-full max-w-xl flex-col border-l border-slate-200 bg-white shadow-2xl"
      >
        {/* Drawer Header */}
        <div className="border-b border-slate-200 px-6 py-4">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2.5">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
                <History className="h-4.5 w-4.5" />
              </div>
              <div>
                <h2 id="audit-drawer-title" className="text-base font-semibold text-slate-900">
                  Audit History
                </h2>
                <p className="text-xs text-slate-500">
                  Immutable append-only change log
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => void auditQuery.refetch()}
                disabled={auditQuery.isFetching}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 disabled:opacity-50"
                aria-label="Refresh audit history"
              >
                <RefreshCw
                  className={`h-4 w-4 ${auditQuery.isFetching ? 'animate-spin' : ''}`}
                />
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close audit history drawer"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Record Summary Strip */}
          <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold text-slate-900">
                  {record.store_id}
                </span>
                <span className="text-slate-300">·</span>
                <span className="font-mono text-slate-700">{record.sku}</span>
                <span className="text-slate-300">·</span>
                <span className="text-slate-600">
                  {formatEffectiveDate(record.effective_date)}
                </span>
              </div>
              <span className="font-mono font-bold text-slate-900 tabular-nums">
                {formatCurrency(record.price, record.currency_code)} (v{record.version})
              </span>
            </div>
            <p className="mt-1 truncate font-medium text-slate-600">{record.product_name}</p>
          </div>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-6 py-5">
          {auditQuery.isLoading ? (
            <div className="space-y-4">
              {Array.from({ length: 4 }).map((_, idx) => (
                <div
                  key={idx}
                  className="h-28 animate-pulse rounded-xl border border-slate-100 bg-slate-50"
                />
              ))}
            </div>
          ) : auditQuery.isError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <div>
                  <p className="font-semibold">Unable to load audit trail</p>
                  <p className="mt-0.5">
                    {auditQuery.error instanceof ApiError
                      ? auditQuery.error.message
                      : 'Unexpected network error.'}
                  </p>
                  <button
                    type="button"
                    onClick={() => void auditQuery.refetch()}
                    className="mt-2 rounded-md border border-rose-300 bg-white px-2.5 py-1 font-semibold text-rose-700 hover:bg-rose-50"
                  >
                    Retry
                  </button>
                </div>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-16 text-center">
              <History className="mb-3 h-8 w-8 text-slate-300" />
              <p className="text-sm font-semibold text-slate-700">No audit entries found</p>
              <p className="mt-1 text-xs text-slate-500">
                Changes made via CSV feeds or manual overrides will appear here chronologically.
              </p>
            </div>
          ) : (
            <div>
              <div className="mb-4 flex items-center justify-between text-xs text-slate-500">
                <span>
                  Showing <strong className="text-slate-800">{formatInteger(items.length)}</strong>{' '}
                  of <strong className="text-slate-800">{formatInteger(auditQuery.data?.total ?? items.length)}</strong>{' '}
                  audit events (newest first)
                </span>
              </div>

              <ol className="relative space-y-4 border-l-2 border-slate-200 pl-5">
                {items.map((item) => {
                  const nameChanged =
                    item.previous_product_name !== null &&
                    item.previous_product_name !== item.new_product_name;

                  return (
                    <li key={item.id} className="relative">
                      {/* Timeline Node */}
                      <span
                        aria-hidden="true"
                        className={`absolute top-3 -left-[27px] h-3 w-3 rounded-full border-2 border-white shadow-xs ${
                          item.source === 'CSV_FEED'
                            ? 'bg-sky-500'
                            : item.source === 'MANUAL_UI'
                              ? 'bg-indigo-600'
                              : 'bg-violet-500'
                        }`}
                      />

                      <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-2xs">
                        {/* Event Header */}
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <ActionBadge action={item.action} />
                            <SourceBadge source={item.source} />
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-700">
                              {item.previous_version !== null
                                ? `v${item.previous_version} → v${item.new_version}`
                                : `v${item.new_version}`}
                            </span>
                          </div>
                          <span className="text-[11px] font-medium text-slate-500 tabular-nums">
                            {formatUtcTimestamp(item.changed_at)}
                          </span>
                        </div>

                        {/* Price Diff */}
                        <div className="mt-3">
                          <PriceDiffBlock item={item} />
                        </div>

                        {/* Product Name Diff */}
                        {nameChanged && (
                          <div className="mt-2.5 rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2 text-xs">
                            <p className="mb-1 text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                              Product Name Changed
                            </p>
                            <p className="text-slate-500 line-through">
                              {item.previous_product_name}
                            </p>
                            <p className="font-medium text-slate-900">
                              {item.new_product_name}
                            </p>
                          </div>
                        )}

                        {/* Change Reason */}
                        {item.change_reason && (
                          <blockquote className="mt-2.5 border-l-2 border-indigo-200 pl-3 text-xs italic text-slate-600">
                            &ldquo;{item.change_reason}&rdquo;
                          </blockquote>
                        )}

                        {/* Footer Metadata */}
                        <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-2.5 text-[11px] text-slate-500">
                          <span>
                            Actor:{' '}
                            <strong className="font-medium text-slate-800">
                              {item.changed_by}
                            </strong>
                          </span>

                          {item.job_id && (
                            <button
                              type="button"
                              onClick={() => onOpenFeedJob(item.job_id as string)}
                              className="inline-flex items-center gap-1 rounded font-mono text-[11px] font-medium text-indigo-600 hover:text-indigo-800 hover:underline"
                            >
                              Job {item.job_id.slice(0, 8)}
                              <ExternalLink className="h-3 w-3" />
                            </button>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          )}
        </div>

        {/* Drawer Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <button
            type="button"
            onClick={() => onEditRecord(record)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3.5 py-2 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100"
          >
            <PenLine className="h-3.5 w-3.5" />
            Edit Record
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
          >
            Close
          </button>
        </div>
      </aside>
    </div>
  );
}

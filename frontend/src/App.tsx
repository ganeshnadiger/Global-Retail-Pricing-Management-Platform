import { useCallback, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Building2,
  Check,
  Database,
  Layers,
  Loader2,
  Search,
  Upload,
  UserCheck,
} from 'lucide-react';
import {
  DEFAULT_ACTOR_ID,
  pricingApi,
  registerActorIdProvider,
} from './api/client';
import { AuditHistoryDrawer } from './components/AuditHistoryDrawer';
import { EditPriceModal } from './components/EditPriceModal';
import { PriceSearch } from './components/PriceSearch';
import { ToastContainer } from './components/ToastContainer';
import { UploadFeed } from './components/UploadFeed';
import {
  TERMINAL_JOB_STATUSES,
  type PriceRecord,
  type ToastMessage,
  type ToastVariant,
} from './types/pricing';
import { createClientUuid } from './utils/formatters';

type ActiveTab = 'search' | 'upload';

const ACTOR_STORAGE_KEY = 'globalretail.actor_id';

const ACTOR_PRESETS = [
  'regional-analyst@globalretail.com',
  'store-ops-ny@globalretail.com',
  'pricing-lead-eu@globalretail.com',
  'nightly-erp@globalretail.com',
] as const;

function readInitialActorId(): string {
  try {
    const stored = window.localStorage.getItem(ACTOR_STORAGE_KEY);
    if (stored && stored.trim().length > 0) {
      return stored.trim();
    }
  } catch {
    // Ignore storage access errors in private browsing contexts
  }
  return DEFAULT_ACTOR_ID;
}

export function App() {
  const queryClient = useQueryClient();

  const [activeTab, setActiveTab] = useState<ActiveTab>('search');
  const [actorId, setActorId] = useState<string>(readInitialActorId);
  const [actorInput, setActorInput] = useState<string>(actorId);
  const [actorMenuOpen, setActorMenuOpen] = useState<boolean>(false);

  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [editingRecord, setEditingRecord] = useState<PriceRecord | null>(null);
  const [auditRecord, setAuditRecord] = useState<PriceRecord | null>(null);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);

  const actorRef = useRef<string>(actorId);
  const notifiedJobsRef = useRef<Set<string>>(new Set());
  const actorPopoverRef = useRef<HTMLDivElement | null>(null);
  const toastTimersRef = useRef<Map<string, number>>(new Map());

  // Keep synchronous actor provider registered for every API request
  useEffect(() => {
    actorRef.current = actorId;
    registerActorIdProvider(() => actorRef.current);
    try {
      window.localStorage.setItem(ACTOR_STORAGE_KEY, actorId);
    } catch {
      // Ignore storage access errors
    }
  }, [actorId]);

  // Close actor popover on outside click
  useEffect(() => {
    if (!actorMenuOpen) return;
    const handleOutsideClick = (event: MouseEvent) => {
      if (
        actorPopoverRef.current &&
        !actorPopoverRef.current.contains(event.target as Node)
      ) {
        setActorMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', handleOutsideClick);
    return () => window.removeEventListener('mousedown', handleOutsideClick);
  }, [actorMenuOpen]);

  // Clean up toast timers on unmount
  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const timerId of timers.values()) {
        window.clearTimeout(timerId);
      }
      timers.clear();
    };
  }, []);

  const dismissToast = useCallback((id: string) => {
    const existingTimer = toastTimersRef.current.get(id);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const addToast = useCallback(
    (payload: { variant: ToastVariant; title: string; description?: string }) => {
      const id = createClientUuid();
      setToasts((prev) => [...prev.slice(-4), { id, ...payload }]);
      const timerId = window.setTimeout(() => {
        dismissToast(id);
      }, 5500);
      toastTimersRef.current.set(id, timerId);
    },
    [dismissToast]
  );

  // API Health Probe
  const healthQuery = useQuery({
    queryKey: ['health'],
    queryFn: ({ signal }) => pricingApi.getHealth(signal),
    refetchInterval: 30_000,
    retry: 1,
  });

  // Multi-country Store Reference Data
  const storesQuery = useQuery({
    queryKey: ['stores'],
    queryFn: ({ signal }) => pricingApi.listStores(signal),
    staleTime: 5 * 60 * 1000,
  });

  // Deduplicated watcher for active ingestion job so terminal toasts fire across tabs
  const activeJobWatcher = useQuery({
    queryKey: ['feedJob', activeJobId, 500],
    queryFn: ({ signal }) => pricingApi.getFeedJobDetail(activeJobId as string, 500, signal),
    enabled: Boolean(activeJobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (!status || !TERMINAL_JOB_STATUSES.has(status)) {
        return 1500;
      }
      return false;
    },
  });

  useEffect(() => {
    const job = activeJobWatcher.data;
    if (!job || !TERMINAL_JOB_STATUSES.has(job.status)) return;
    if (notifiedJobsRef.current.has(job.id)) return;

    notifiedJobsRef.current.add(job.id);
    void queryClient.invalidateQueries({ queryKey: ['feedJobs'] });

    if (job.status === 'COMPLETED' || job.status === 'PARTIAL_SUCCESS') {
      void queryClient.invalidateQueries({ queryKey: ['prices'] });
      void queryClient.invalidateQueries({ queryKey: ['stores'] });
    }

    if (job.status === 'COMPLETED') {
      addToast({
        variant: 'success',
        title: 'Ingestion completed',
        description: `${job.filename}: ${job.inserted_rows} inserted, ${job.updated_rows} updated.`,
      });
    } else if (job.status === 'PARTIAL_SUCCESS') {
      addToast({
        variant: 'warning',
        title: 'Ingestion completed with errors',
        description: `${job.inserted_rows + job.updated_rows} succeeded, ${job.failed_rows} failed. Review the error report.`,
      });
    } else {
      addToast({
        variant: 'error',
        title: 'Ingestion failed',
        description: job.error_summary ?? `${job.filename} could not be ingested.`,
      });
    }
  }, [activeJobWatcher.data, addToast, queryClient]);

  const isJobRunning = Boolean(
    activeJobId &&
      (!activeJobWatcher.data ||
        !TERMINAL_JOB_STATUSES.has(activeJobWatcher.data.status))
  );

  const handleApplyActor = (nextActor: string) => {
    const cleaned = nextActor.trim() || DEFAULT_ACTOR_ID;
    setActorId(cleaned);
    setActorInput(cleaned);
    setActorMenuOpen(false);
    addToast({
      variant: 'info',
      title: 'Operator identity switched',
      description: `All requests now send X-Actor-Id: ${cleaned}`,
    });
  };

  const handleOpenFeedJobFromAudit = (jobId: string) => {
    notifiedJobsRef.current.add(jobId); // Historical job; don't pop a completion toast
    setAuditRecord(null);
    setActiveJobId(jobId);
    setActiveTab('upload');
  };

  const handleSelectJobId = (jobId: string | null) => {
    if (jobId) {
      // Allow notification only if newly uploaded / currently non-terminal
      setActiveJobId(jobId);
    } else {
      setActiveJobId(null);
    }
  };

  const stores = storesQuery.data ?? [];
  const editingStoreMeta = editingRecord
    ? stores.find((st) => st.store_id === editingRecord.store_id)
    : undefined;

  const healthConnected =
    healthQuery.isSuccess && healthQuery.data.status.toLowerCase() === 'ok';

  return (
    <div className="flex min-h-screen flex-col bg-slate-50 text-slate-900">
      {/* Enterprise Top Navigation Shell */}
      <header className="sticky top-0 z-30 border-b border-slate-200 bg-white/95 backdrop-blur-sm">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex min-h-16 flex-wrap items-center justify-between gap-4 py-2.5">
            {/* Brand */}
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-indigo-600 text-white shadow-xs">
                <Layers className="h-5 w-5" />
              </div>
              <div className="leading-tight">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-bold tracking-tight text-slate-900">
                    GlobalRetail
                  </span>
                  <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-semibold tracking-wider text-indigo-700 uppercase">
                    Pricing Ops
                  </span>
                </div>
              </div>
            </div>

            {/* Right Controls: Health + Operator Switcher */}
            <div className="flex items-center gap-3">
              {/* Store count badge */}
              {stores.length > 0 && (
                <div className="hidden items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-600 md:inline-flex">
                  <Building2 className="h-3.5 w-3.5 text-slate-400" />
                  <span>{stores.length} stores active</span>
                </div>
              )}

              {/* API Health Indicator */}
              <div
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
                  healthQuery.isLoading
                    ? 'border-slate-200 bg-slate-50 text-slate-500'
                    : healthConnected
                      ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      : 'border-rose-200 bg-rose-50 text-rose-700'
                }`}
                title={
                  healthConnected
                    ? `API v${healthQuery.data.version} · Database: ${healthQuery.data.database}`
                    : 'Backend health probe unreachable'
                }
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    healthQuery.isLoading
                      ? 'animate-pulse bg-slate-400'
                      : healthConnected
                        ? 'bg-emerald-500'
                        : 'bg-rose-500'
                  }`}
                />
                <span>
                  {healthQuery.isLoading
                    ? 'Checking API'
                    : healthConnected
                      ? `API OK · v${healthQuery.data.version}`
                      : 'API Offline'}
                </span>
              </div>

              {/* Operator X-Actor-Id Switcher */}
              <div ref={actorPopoverRef} className="relative">
                <button
                  type="button"
                  onClick={() => {
                    setActorInput(actorId);
                    setActorMenuOpen((open) => !open);
                  }}
                  className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50"
                  aria-expanded={actorMenuOpen}
                  aria-haspopup="true"
                >
                  <UserCheck className="h-3.5 w-3.5 text-indigo-600" />
                  <span className="max-w-44 truncate">{actorId}</span>
                </button>

                {actorMenuOpen && (
                  <div className="animate-fade-in-scale absolute right-0 mt-2 w-80 rounded-xl border border-slate-200 bg-white p-4 shadow-xl">
                    <p className="text-xs font-semibold text-slate-900">
                      Operator Identity (X-Actor-Id)
                    </p>
                    <p className="mt-0.5 text-[11px] leading-relaxed text-slate-500">
                      Recorded on uploads, manual overrides, and audit logs. Switch identities to
                      simulate concurrent edits.
                    </p>

                    <div className="mt-3 flex gap-1.5">
                      <input
                        type="text"
                        value={actorInput}
                        onChange={(e) => setActorInput(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleApplyActor(actorInput);
                          }
                        }}
                        placeholder="operator@globalretail.com"
                        className="min-w-0 flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => handleApplyActor(actorInput)}
                        className="shrink-0 rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                      >
                        Set
                      </button>
                    </div>

                    <div className="mt-3 space-y-1 border-t border-slate-100 pt-2.5">
                      <p className="text-[10px] font-semibold tracking-wider text-slate-400 uppercase">
                        Quick Presets
                      </p>
                      {ACTOR_PRESETS.map((preset) => (
                        <button
                          key={preset}
                          type="button"
                          onClick={() => handleApplyActor(preset)}
                          className={`flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs transition-colors ${
                            actorId === preset
                              ? 'bg-indigo-50 font-semibold text-indigo-700'
                              : 'text-slate-600 hover:bg-slate-50'
                          }`}
                        >
                          <span className="truncate">{preset}</span>
                          {actorId === preset && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Primary Workflow Tabs */}
          <nav
            aria-label="Primary workflows"
            className="-mb-px flex items-center gap-6 overflow-x-auto"
          >
            <button
              type="button"
              onClick={() => setActiveTab('search')}
              aria-current={activeTab === 'search' ? 'page' : undefined}
              className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-1 py-3 text-sm font-semibold transition-colors ${
                activeTab === 'search'
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
              }`}
            >
              <Search className="h-4 w-4" />
              Search &amp; Manage Prices
            </button>

            <button
              type="button"
              onClick={() => setActiveTab('upload')}
              aria-current={activeTab === 'upload' ? 'page' : undefined}
              className={`inline-flex shrink-0 items-center gap-2 border-b-2 px-1 py-3 text-sm font-semibold transition-colors ${
                activeTab === 'upload'
                  ? 'border-indigo-600 text-indigo-600'
                  : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800'
              }`}
            >
              {isJobRunning ? (
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
              ) : (
                <Upload className="h-4 w-4" />
              )}
              Upload Pricing Feed
              {isJobRunning && (
                <span className="rounded-full bg-blue-100 px-2 py-0.5 text-[10px] font-semibold text-blue-700">
                  Running
                </span>
              )}
            </button>
          </nav>
        </div>
      </header>

      {/* Main Content */}
      <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 lg:px-8">
        {activeTab === 'search' ? (
          <PriceSearch
            stores={stores}
            onEditRecord={(rec) => setEditingRecord(rec)}
            onViewAudit={(rec) => setAuditRecord(rec)}
            onNavigateToUpload={() => setActiveTab('upload')}
          />
        ) : (
          <UploadFeed
            activeJobId={activeJobId}
            onSelectJobId={handleSelectJobId}
            onNavigateToPrices={() => setActiveTab('search')}
            onNotify={addToast}
          />
        )}
      </main>

      {/* Minimal Enterprise Footer */}
      <footer className="border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-2 px-4 py-3 text-[11px] text-slate-400 sm:px-6 lg:px-8">
          <div className="flex items-center gap-1.5">
            <Database className="h-3.5 w-3.5" />
            <span>PostgreSQL 17 · NUMERIC(12,2) Exact Precision · Optimistic Locking</span>
          </div>
          <span>All timestamps displayed in UTC · Effective dates in store-local calendar</span>
        </div>
      </footer>

      {/* Edit Modal */}
      {editingRecord && (
        <EditPriceModal
          record={editingRecord}
          storeMeta={editingStoreMeta}
          onClose={() => setEditingRecord(null)}
          onSaved={(updated) => {
            setEditingRecord(null);
            if (auditRecord && auditRecord.id === updated.id) {
              setAuditRecord(updated);
            }
          }}
          onNotify={addToast}
        />
      )}

      {/* Audit History Slide-Over Drawer */}
      {auditRecord && (
        <AuditHistoryDrawer
          record={auditRecord}
          onClose={() => setAuditRecord(null)}
          onEditRecord={(rec) => {
            setAuditRecord(null);
            setEditingRecord(rec);
          }}
          onOpenFeedJob={handleOpenFeedJobFromAudit}
        />
      )}

      {/* Global Toast Notifications */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}

export default App;

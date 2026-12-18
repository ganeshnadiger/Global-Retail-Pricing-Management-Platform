import React, { useCallback, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Download,
  FileSpreadsheet,
  KeyRound,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  UploadCloud,
  X,
} from 'lucide-react';
import { ApiError, pricingApi, resolveUploadedJobId } from '../api/client';
import {
  TERMINAL_JOB_STATUSES,
  type IngestionJobDetail,
  type IngestionJobError,
  type ToastVariant,
} from '../types/pricing';
import {
  createClientUuid,
  downloadJobErrorsCsv,
  formatDuration,
  formatFileSize,
  formatInteger,
  formatUtcTimestamp,
  shortChecksum,
} from '../utils/formatters';
import { JobStatusBadge } from './StatusBadge';

const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB matching MAX_UPLOAD_SIZE_MB
const JOBS_PAGE_SIZE = 10;

const ALLOWED_MIME_TYPES: ReadonlySet<string> = new Set<string>([
  'text/csv',
  'application/vnd.ms-excel',
  'text/plain',
  'application/csv',
  'text/x-csv',
]);

interface UploadFeedProps {
  activeJobId: string | null;
  onSelectJobId: (jobId: string | null) => void;
  onNavigateToPrices: () => void;
  onNotify: (toast: { variant: ToastVariant; title: string; description?: string }) => void;
}

function validateCsvFile(file: File): string | null {
  const lowerName = file.name.toLowerCase();
  if (!lowerName.endsWith('.csv')) {
    return 'Only .csv files are accepted. Please select a comma-separated pricing feed.';
  }
  if (file.size === 0) {
    return 'The selected file is empty (0 bytes). Please provide a CSV with headers and pricing rows.';
  }
  if (file.size > MAX_FILE_SIZE_BYTES) {
    return `File size (${formatFileSize(file.size)}) exceeds the 50 MB upload limit.`;
  }
  if (file.type && !ALLOWED_MIME_TYPES.has(file.type.toLowerCase())) {
    return `Unsupported file MIME type "${file.type}". Expected text/csv.`;
  }
  return null;
}

function buildErrorRowKey(err: IngestionJobError): string {
  return `${err.id}-${err.row_number}`;
}

export function UploadFeed({
  activeJobId,
  onSelectJobId,
  onNavigateToPrices,
  onNotify,
}: UploadFeedProps) {
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [isDragging, setIsDragging] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>('');
  const [jobsPage, setJobsPage] = useState<number>(1);
  const [errorSearch, setErrorSearch] = useState<string>('');
  const [expandedErrorKeys, setExpandedErrorKeys] = useState<Set<string>>(() => new Set());

  // Fetch recent jobs list
  const jobsListQuery = useQuery({
    queryKey: ['feedJobs', jobsPage, JOBS_PAGE_SIZE],
    queryFn: ({ signal }) =>
      pricingApi.listFeedJobs({ page: jobsPage, page_size: JOBS_PAGE_SIZE }, signal),
    refetchInterval: (query) => {
      const items = query.state.data?.items ?? [];
      const hasRunning = items.some((job) => !TERMINAL_JOB_STATUSES.has(job.status));
      return hasRunning ? 3000 : false;
    },
  });

  // Poll active/selected job detail until terminal status
  const jobDetailQuery = useQuery<IngestionJobDetail, ApiError>({
    queryKey: ['feedJob', activeJobId, 500],
    queryFn: ({ signal }) => {
      if (!activeJobId) {
        throw new ApiError({ status: 400, code: 'NO_JOB', message: 'No job selected' });
      }
      return pricingApi.getFeedJobDetail(activeJobId, 500, signal);
    },
    enabled: Boolean(activeJobId),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      if (!status || !TERMINAL_JOB_STATUSES.has(status)) {
        return 1500;
      }
      return false;
    },
  });

  const uploadMutation = useMutation({
    mutationFn: async (payload: { file: File; key: string }) => {
      return pricingApi.uploadFeed(payload.file, {
        idempotencyKey: payload.key.trim() || undefined,
      });
    },
    onSuccess: (response) => {
      const jobId = resolveUploadedJobId(response);
      setExpandedErrorKeys(new Set());
      setErrorSearch('');
      setSelectedFile(null);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
      onSelectJobId(jobId);
      setJobsPage(1);
      void queryClient.invalidateQueries({ queryKey: ['feedJobs'] });

      if (response.replayed) {
        onNotify({
          variant: 'info',
          title: 'Idempotent replay detected',
          description: `Returned existing ingestion job ${jobId.slice(0, 8)} (${response.status}).`,
        });
      } else {
        onNotify({
          variant: 'success',
          title: 'Pricing feed accepted',
          description: `Job ${jobId.slice(0, 8)} queued for streaming ingestion.`,
        });
      }
    },
    onError: (err) => {
      const message =
        err instanceof ApiError
          ? err.message
          : 'Failed to upload pricing feed. Please try again.';
      const correlationNote =
        err instanceof ApiError && err.correlationId
          ? ` (Ref: ${err.correlationId.slice(0, 8)})`
          : '';
      onNotify({
        variant: 'error',
        title: 'Feed upload rejected',
        description: `${message}${correlationNote}`,
      });
    },
  });

  const handleCandidateFile = useCallback((file: File | undefined) => {
    if (!file) return;
    const validationError = validateCsvFile(file);
    if (validationError) {
      setSelectedFile(null);
      setFileError(validationError);
      return;
    }
    setFileError(null);
    setSelectedFile(file);
  }, []);

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragging(false);
      const droppedFile = event.dataTransfer.files[0];
      handleCandidateFile(droppedFile);
    },
    [handleCandidateFile]
  );

  const handleDragOver = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(true);
  }, []);

  const handleDragLeave = useCallback((event: React.DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
  }, []);

  const handleFileInputChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const picked = event.target.files?.[0];
    handleCandidateFile(picked);
  };

  const handleUploadSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!selectedFile) {
      setFileError('Please select a CSV file before uploading.');
      return;
    }
    uploadMutation.mutate({ file: selectedFile, key: idempotencyKey });
  };

  const clearSelectedFile = () => {
    setSelectedFile(null);
    setFileError(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const activeJob = jobDetailQuery.data ?? null;
  const isPolling = Boolean(
    activeJobId && (!activeJob || !TERMINAL_JOB_STATUSES.has(activeJob.status))
  );

  const filteredErrors = useMemo(() => {
    if (!activeJob) return [];
    const term = errorSearch.trim().toLowerCase();
    if (!term) return activeJob.errors;
    return activeJob.errors.filter((err) => {
      const rowMatch = String(err.row_number).includes(term);
      const colMatch = (err.column_name ?? '').toLowerCase().includes(term);
      const valMatch = (err.raw_value ?? '').toLowerCase().includes(term);
      const msgMatch = err.error_message.toLowerCase().includes(term);
      return rowMatch || colMatch || valMatch || msgMatch;
    });
  }, [activeJob, errorSearch]);

  const toggleErrorRow = (rowKey: string) => {
    setExpandedErrorKeys((prev) => {
      const next = new Set(prev);
      if (next.has(rowKey)) {
        next.delete(rowKey);
      } else {
        next.add(rowKey);
      }
      return next;
    });
  };

  const expandAllVisibleErrors = () => {
    setExpandedErrorKeys(new Set(filteredErrors.map(buildErrorRowKey)));
  };

  const collapseAllErrors = () => {
    setExpandedErrorKeys(new Set());
  };

  const handleDownloadErrors = () => {
    if (!activeJob || activeJob.errors.length === 0) return;
    downloadJobErrorsCsv(activeJob.filename, activeJob.id, activeJob.errors);
    onNotify({
      variant: 'success',
      title: 'Error report exported',
      description: `Downloaded ${activeJob.errors.length} neutralized error rows as CSV.`,
    });
  };

  const progressPct = useMemo(() => {
    if (!activeJob) return 0;
    if (TERMINAL_JOB_STATUSES.has(activeJob.status)) return 100;
    if (activeJob.total_rows > 0) {
      return Math.min(99, Math.round((activeJob.processed_rows / activeJob.total_rows) * 100));
    }
    return 0;
  }, [activeJob]);

  const succeededCount = activeJob ? activeJob.inserted_rows + activeJob.updated_rows : 0;

  return (
    <div className="space-y-6">
      {/* Top Grid: Upload Dropzone & Expected Format Guide */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <form
          onSubmit={handleUploadSubmit}
          className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs lg:col-span-2"
        >
          <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                Upload Pricing Feed (CSV)
              </h2>
              <p className="mt-0.5 text-sm text-slate-500">
                Streamed in 1,000-row chunks with idempotent upserts, formula-injection guards,
                and row-level partial-success tracking.
              </p>
            </div>
            <span className="rounded-full bg-slate-100 px-2.5 py-1 text-xs font-medium text-slate-600">
              Max 50 MB · UTF-8
            </span>
          </div>

          {/* Drag-and-Drop Zone */}
          <div
            onDrop={handleDrop}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onClick={() => fileInputRef.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                fileInputRef.current?.click();
              }
            }}
            aria-label="Upload CSV pricing feed dropzone"
            className={`group flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed px-6 py-8 text-center transition-all ${
              isDragging
                ? 'border-indigo-500 bg-indigo-50/70'
                : selectedFile
                  ? 'border-emerald-300 bg-emerald-50/40'
                  : fileError
                    ? 'border-rose-300 bg-rose-50/40'
                    : 'border-slate-300 bg-slate-50/60 hover:border-indigo-400 hover:bg-indigo-50/30'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              onChange={handleFileInputChange}
              className="hidden"
            />

            {selectedFile ? (
              <div className="flex w-full max-w-lg items-center justify-between gap-4 rounded-xl border border-emerald-200 bg-white px-4 py-3 text-left shadow-xs">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
                    <FileSpreadsheet className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-900">
                      {selectedFile.name}
                    </p>
                    <p className="text-xs text-slate-500 tabular-nums">
                      {formatFileSize(selectedFile.size)} · Ready to ingest
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    clearSelectedFile();
                  }}
                  className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                  aria-label="Remove selected file"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <>
                <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-white text-indigo-600 shadow-xs ring-1 ring-slate-200 transition-transform group-hover:scale-105">
                  <UploadCloud className="h-6 w-6" />
                </div>
                <p className="text-sm font-semibold text-slate-900">
                  Drag and drop your pricing CSV here, or{' '}
                  <span className="text-indigo-600 underline decoration-indigo-300 underline-offset-2">
                    browse files
                  </span>
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Required headers: <code className="font-mono text-slate-700">Store ID</code>,{' '}
                  <code className="font-mono text-slate-700">SKU</code>,{' '}
                  <code className="font-mono text-slate-700">Product Name</code>,{' '}
                  <code className="font-mono text-slate-700">Price</code>,{' '}
                  <code className="font-mono text-slate-700">Date</code>
                </p>
              </>
            )}
          </div>

          {fileError && (
            <div
              role="alert"
              className="mt-3 flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700"
            >
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{fileError}</span>
            </div>
          )}

          {/* Optional Idempotency Key + Submit */}
          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
            <div className="flex-1">
              <label
                htmlFor="idempotency-key"
                className="mb-1 flex items-center gap-1.5 text-xs font-medium text-slate-700"
              >
                <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                Idempotency Key
                <span className="font-normal text-slate-400">(optional)</span>
              </label>
              <div className="flex gap-2">
                <input
                  id="idempotency-key"
                  type="text"
                  value={idempotencyKey}
                  onChange={(e) => setIdempotencyKey(e.target.value)}
                  maxLength={128}
                  placeholder="e.g., erp-na-2026-12-17-batch-01"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setIdempotencyKey(createClientUuid())}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
                  title="Generate UUID idempotency key"
                >
                  <Sparkles className="h-3.5 w-3.5 text-indigo-500" />
                  Generate
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={!selectedFile || uploadMutation.isPending}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-lg bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-300"
            >
              {uploadMutation.isPending ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Uploading...
                </>
              ) : (
                <>
                  <UploadCloud className="h-4 w-4" />
                  Start Ingestion
                </>
              )}
            </button>
          </div>
        </form>

        {/* Format & Validation Contract Card */}
        <aside className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <h3 className="text-sm font-semibold text-slate-900">Feed Specification</h3>
          <p className="mt-1 text-xs leading-relaxed text-slate-500">
            Columns are matched case-insensitively with whitespace trimmed. Duplicate keys within
            the same file use last-row-wins semantics.
          </p>

          <dl className="mt-4 space-y-2.5 text-xs">
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2">
              <dt className="font-mono font-medium text-slate-800">Store ID</dt>
              <dd className="text-right text-slate-500">Alphanumeric, maps store currency</dd>
            </div>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2">
              <dt className="font-mono font-medium text-slate-800">SKU</dt>
              <dd className="text-right text-slate-500">Stock Keeping Unit identifier</dd>
            </div>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2">
              <dt className="font-mono font-medium text-slate-800">Product Name</dt>
              <dd className="text-right text-slate-500">UTF-8 string, max 255 chars</dd>
            </div>
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-2">
              <dt className="font-mono font-medium text-slate-800">Price</dt>
              <dd className="text-right text-slate-500">Decimal &ge; 0.00 (NUMERIC 12,2)</dd>
            </div>
            <div className="flex items-start justify-between gap-3">
              <dt className="font-mono font-medium text-slate-800">Date</dt>
              <dd className="text-right text-slate-500">Strict ISO 8601 (YYYY-MM-DD)</dd>
            </div>
          </dl>

          <div className="mt-4 rounded-xl bg-slate-50 p-3 font-mono text-[11px] leading-relaxed text-slate-700">
            <p className="font-semibold text-slate-500">Example</p>
            <p className="mt-1 overflow-x-auto whitespace-nowrap">
              Store ID,SKU,Product Name,Price,Date
            </p>
            <p className="overflow-x-auto whitespace-nowrap text-slate-600">
              STR-US-001,SKU-1001,Espresso 500g,14.99,2026-12-17
            </p>
          </div>
        </aside>
      </div>

      {/* Active Job Status & Row-Level Error Inspector */}
      {activeJobId && (
        <section className="rounded-2xl border border-slate-200 bg-white p-6 shadow-xs">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2.5">
                <h2 className="text-base font-semibold text-slate-900">
                  Ingestion Job Details
                </h2>
                {activeJob ? (
                  <JobStatusBadge status={activeJob.status} size="md" />
                ) : (
                  <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-medium text-slate-600">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Loading...
                  </span>
                )}
                {isPolling && (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-blue-600">
                    <span className="h-2 w-2 animate-pulse rounded-full bg-blue-500" />
                    Live polling (1.5s)
                  </span>
                )}
              </div>

              {activeJob && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500">
                  <span className="font-medium text-slate-700">{activeJob.filename}</span>
                  <span className="font-mono">Job: {activeJob.id}</span>
                  <span className="font-mono" title={activeJob.file_checksum}>
                    SHA-256: {shortChecksum(activeJob.file_checksum)}
                  </span>
                  <span>By: {activeJob.uploaded_by}</span>
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {activeJob &&
                (activeJob.status === 'COMPLETED' ||
                  activeJob.status === 'PARTIAL_SUCCESS') && (
                  <button
                    type="button"
                    onClick={onNavigateToPrices}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-indigo-700 transition-colors hover:bg-indigo-100"
                  >
                    View Updated Prices
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
              <button
                type="button"
                onClick={() => void jobDetailQuery.refetch()}
                disabled={jobDetailQuery.isFetching}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 disabled:opacity-60"
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${jobDetailQuery.isFetching ? 'animate-spin' : ''}`}
                />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => onSelectJobId(null)}
                className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
                aria-label="Close job inspector"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>

          {jobDetailQuery.isError && (
            <div className="mt-4 flex items-center justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">
              <div className="flex items-center gap-2">
                <AlertCircle className="h-4 w-4 shrink-0" />
                <span>{jobDetailQuery.error.message}</span>
              </div>
              <button
                type="button"
                onClick={() => void jobDetailQuery.refetch()}
                className="shrink-0 rounded-md border border-rose-300 bg-white px-2.5 py-1 text-xs font-semibold text-rose-700 hover:bg-rose-50"
              >
                Retry
              </button>
            </div>
          )}

          {activeJob && (
            <>
              {/* Progress Bar */}
              <div className="mt-5">
                <div className="mb-1.5 flex items-center justify-between text-xs">
                  <span className="font-medium text-slate-600">
                    {isPolling
                      ? `Processing chunked rows (${formatInteger(activeJob.processed_rows)} processed)...`
                      : `Finished at ${formatUtcTimestamp(activeJob.completed_at)} · Duration: ${formatDuration(activeJob.started_at ?? activeJob.created_at, activeJob.completed_at)}`}
                  </span>
                  <span className="font-semibold text-slate-800 tabular-nums">
                    {activeJob.total_rows > 0 ? `${progressPct}%` : isPolling ? 'Working...' : '—'}
                  </span>
                </div>
                <div className="relative h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  {isPolling && activeJob.total_rows === 0 ? (
                    <div className="animate-indeterminate absolute inset-y-0 left-0 w-1/3 rounded-full bg-blue-500" />
                  ) : (
                    <div
                      className={`h-full rounded-full transition-all duration-300 ${
                        activeJob.status === 'FAILED'
                          ? 'bg-rose-500'
                          : activeJob.status === 'PARTIAL_SUCCESS'
                            ? 'bg-amber-500'
                            : activeJob.status === 'COMPLETED'
                              ? 'bg-emerald-500'
                              : 'bg-blue-500'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  )}
                </div>
              </div>

              {/* Fatal / Summary Message */}
              {activeJob.error_summary && (
                <div
                  className={`mt-4 flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${
                    activeJob.status === 'FAILED'
                      ? 'border-rose-200 bg-rose-50 text-rose-800'
                      : 'border-amber-200 bg-amber-50 text-amber-900'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  <p>{activeJob.error_summary}</p>
                </div>
              )}

              {/* Summary KPI Cards */}
              <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <p className="text-xs font-medium tracking-wide text-slate-500 uppercase">
                    Total Rows
                  </p>
                  <p className="mt-1.5 text-2xl font-bold text-slate-900 tabular-nums">
                    {formatInteger(activeJob.total_rows)}
                  </p>
                  <p className="mt-1 text-xs text-slate-500 tabular-nums">
                    Processed: {formatInteger(activeJob.processed_rows)}
                  </p>
                </div>

                <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                  <p className="text-xs font-medium tracking-wide text-emerald-700 uppercase">
                    Succeeded
                  </p>
                  <p className="mt-1.5 text-2xl font-bold text-emerald-800 tabular-nums">
                    {formatInteger(succeededCount)}
                  </p>
                  <p className="mt-1 text-xs text-emerald-700/80 tabular-nums">
                    {formatInteger(activeJob.inserted_rows)} inserted ·{' '}
                    {formatInteger(activeJob.updated_rows)} updated
                  </p>
                </div>

                <div
                  className={`rounded-xl border p-4 ${
                    activeJob.failed_rows > 0
                      ? 'border-rose-200 bg-rose-50/60'
                      : 'border-slate-200 bg-slate-50/70'
                  }`}
                >
                  <p
                    className={`text-xs font-medium tracking-wide uppercase ${
                      activeJob.failed_rows > 0 ? 'text-rose-700' : 'text-slate-500'
                    }`}
                  >
                    Failed Rows
                  </p>
                  <p
                    className={`mt-1.5 text-2xl font-bold tabular-nums ${
                      activeJob.failed_rows > 0 ? 'text-rose-800' : 'text-slate-900'
                    }`}
                  >
                    {formatInteger(activeJob.failed_rows)}
                  </p>
                  <p
                    className={`mt-1 text-xs ${
                      activeJob.failed_rows > 0 ? 'text-rose-700/80' : 'text-slate-500'
                    }`}
                  >
                    {activeJob.failed_rows === 0
                      ? 'Zero validation errors'
                      : `${formatInteger(activeJob.errors_total)} error entries logged`}
                  </p>
                </div>
              </div>

              {/* Clean Success Banner */}
              {activeJob.status === 'COMPLETED' && activeJob.errors.length === 0 && (
                <div className="mt-5 flex items-center gap-2.5 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                  <CheckCircle2 className="h-5 w-5 shrink-0 text-emerald-600" />
                  <span>
                    All rows passed validation and committed cleanly. Audit entries were recorded
                    for newly inserted and modified prices.
                  </span>
                </div>
              )}

              {/* Expandable Row-Level Error Table */}
              {activeJob.errors.length > 0 && (
                <div className="mt-6 rounded-xl border border-slate-200">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-slate-50/80 px-4 py-3">
                    <div className="flex items-center gap-2">
                      <h3 className="text-sm font-semibold text-slate-900">
                        Row-Level Validation Errors
                      </h3>
                      <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-semibold text-rose-700 tabular-nums">
                        {formatInteger(filteredErrors.length)}
                        {activeJob.errors_truncated
                          ? ` of ${formatInteger(activeJob.errors_total)}`
                          : ''}
                      </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                        <input
                          type="text"
                          value={errorSearch}
                          onChange={(e) => setErrorSearch(e.target.value)}
                          placeholder="Filter row, column, error..."
                          className="w-52 rounded-lg border border-slate-300 bg-white py-1.5 pr-3 pl-8 text-xs text-slate-800 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
                        />
                      </div>

                      <button
                        type="button"
                        onClick={expandAllVisibleErrors}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Expand all
                      </button>
                      <button
                        type="button"
                        onClick={collapseAllErrors}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Collapse
                      </button>
                      <button
                        type="button"
                        onClick={handleDownloadErrors}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-slate-800"
                      >
                        <Download className="h-3.5 w-3.5" />
                        Download Errors (.csv)
                      </button>
                    </div>
                  </div>

                  {activeJob.errors_truncated && (
                    <div className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-800">
                      Showing the first {formatInteger(activeJob.errors.length)} of{' '}
                      {formatInteger(activeJob.errors_total)} logged errors. Export captures all
                      loaded error rows.
                    </div>
                  )}

                  <div className="max-h-96 overflow-auto">
                    <table className="w-full border-collapse text-left text-xs">
                      <thead className="sticky top-0 z-10 border-b border-slate-200 bg-white text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                        <tr>
                          <th className="w-10 px-3 py-2.5" aria-label="Expand" />
                          <th className="px-3 py-2.5">Row #</th>
                          <th className="px-3 py-2.5">Column</th>
                          <th className="px-3 py-2.5">Raw Value</th>
                          <th className="px-3 py-2.5">Error Message</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {filteredErrors.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-4 py-8 text-center text-slate-500">
                              No error rows match &ldquo;{errorSearch}&rdquo;.
                            </td>
                          </tr>
                        ) : (
                          filteredErrors.map((err) => {
                            const rowKey = buildErrorRowKey(err);
                            const isExpanded = expandedErrorKeys.has(rowKey);
                            return (
                              <React.Fragment key={rowKey}>
                                <tr
                                  onClick={() => toggleErrorRow(rowKey)}
                                  className="cursor-pointer transition-colors hover:bg-rose-50/40"
                                >
                                  <td className="px-3 py-2.5 text-slate-400">
                                    {isExpanded ? (
                                      <ChevronUp className="h-4 w-4" />
                                    ) : (
                                      <ChevronDown className="h-4 w-4" />
                                    )}
                                  </td>
                                  <td className="px-3 py-2.5 font-mono font-semibold text-slate-800 tabular-nums">
                                    {err.row_number}
                                  </td>
                                  <td className="px-3 py-2.5">
                                    {err.column_name ? (
                                      <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-700">
                                        {err.column_name}
                                      </span>
                                    ) : (
                                      <span className="text-slate-400">Row</span>
                                    )}
                                  </td>
                                  <td className="max-w-44 truncate px-3 py-2.5 font-mono text-rose-700">
                                    {err.raw_value ?? '—'}
                                  </td>
                                  <td className="px-3 py-2.5 text-slate-700">
                                    {err.error_message}
                                  </td>
                                </tr>
                                {isExpanded && (
                                  <tr className="bg-slate-50/90">
                                    <td colSpan={5} className="px-6 py-3">
                                      <div className="space-y-2">
                                        <p className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
                                          Raw CSV Row Snapshot
                                        </p>
                                        {err.raw_row &&
                                        Object.keys(err.raw_row).length > 0 ? (
                                          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                                            {Object.entries(err.raw_row).map(([col, val]) => (
                                              <div
                                                key={col}
                                                className="rounded-lg border border-slate-200 bg-white px-3 py-2"
                                              >
                                                <p className="text-[10px] font-semibold tracking-wide text-slate-400 uppercase">
                                                  {col}
                                                </p>
                                                <p className="mt-0.5 font-mono text-xs break-all text-slate-800">
                                                  {val === null || val === ''
                                                    ? '(empty)'
                                                    : String(val)}
                                                </p>
                                              </div>
                                            ))}
                                          </div>
                                        ) : (
                                          <p className="text-xs text-slate-500">
                                            No raw row snapshot was stored for this error.
                                          </p>
                                        )}
                                        <p className="text-[11px] text-slate-400">
                                          Logged at {formatUtcTimestamp(err.created_at)}
                                        </p>
                                      </div>
                                    </td>
                                  </tr>
                                )}
                              </React.Fragment>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      )}

      {/* Recent Ingestion Jobs Table */}
      <section className="rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Recent Ingestion Jobs</h2>
            <p className="text-xs text-slate-500">
              Select any job to inspect progress metrics or export row-level errors.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void jobsListQuery.refetch()}
            disabled={jobsListQuery.isFetching}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 ${jobsListQuery.isFetching ? 'animate-spin' : ''}`}
            />
            Refresh Jobs
          </button>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
              <tr>
                <th className="px-6 py-3">File</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Total</th>
                <th className="px-4 py-3 text-right">Inserted / Updated</th>
                <th className="px-4 py-3 text-right">Failed</th>
                <th className="px-4 py-3">Uploaded By</th>
                <th className="px-6 py-3">Created (UTC)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {jobsListQuery.isLoading ? (
                Array.from({ length: 4 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={7} className="px-6 py-3.5">
                      <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
                    </td>
                  </tr>
                ))
              ) : jobsListQuery.isError ? (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-rose-600">
                    Failed to load ingestion job history.{' '}
                    <button
                      type="button"
                      onClick={() => void jobsListQuery.refetch()}
                      className="font-semibold underline"
                    >
                      Retry
                    </button>
                  </td>
                </tr>
              ) : (jobsListQuery.data?.items.length ?? 0) === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-slate-500">
                    No pricing feeds uploaded yet. Drop a CSV above to run your first ingestion
                    job.
                  </td>
                </tr>
              ) : (
                jobsListQuery.data?.items.map((job) => {
                  const isSelected = job.id === activeJobId;
                  return (
                    <tr
                      key={job.id}
                      onClick={() => {
                        setExpandedErrorKeys(new Set());
                        setErrorSearch('');
                        onSelectJobId(job.id);
                      }}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-indigo-50/70' : 'hover:bg-slate-50'
                      }`}
                    >
                      <td className="px-6 py-3.5">
                        <p className="font-medium text-slate-900">{job.filename}</p>
                        <p className="font-mono text-[11px] text-slate-400">
                          {job.id.slice(0, 8)}…
                        </p>
                      </td>
                      <td className="px-4 py-3.5">
                        <JobStatusBadge status={job.status} />
                      </td>
                      <td className="px-4 py-3.5 text-right font-medium text-slate-800 tabular-nums">
                        {formatInteger(job.total_rows)}
                      </td>
                      <td className="px-4 py-3.5 text-right text-emerald-700 tabular-nums">
                        +{formatInteger(job.inserted_rows)} / ~{formatInteger(job.updated_rows)}
                      </td>
                      <td
                        className={`px-4 py-3.5 text-right font-medium tabular-nums ${
                          job.failed_rows > 0 ? 'text-rose-600' : 'text-slate-400'
                        }`}
                      >
                        {formatInteger(job.failed_rows)}
                      </td>
                      <td className="px-4 py-3.5 text-slate-600">{job.uploaded_by}</td>
                      <td className="px-6 py-3.5 whitespace-nowrap text-slate-500 tabular-nums">
                        {formatUtcTimestamp(job.created_at)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Jobs Pagination Footer */}
        {jobsListQuery.data && jobsListQuery.data.total_pages > 1 && (
          <div className="flex items-center justify-between border-t border-slate-200 px-6 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Page {jobsListQuery.data.page} of {jobsListQuery.data.total_pages} (
              {formatInteger(jobsListQuery.data.total)} jobs)
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={jobsPage <= 1}
                onClick={() => setJobsPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
                Prev
              </button>
              <button
                type="button"
                disabled={jobsPage >= jobsListQuery.data.total_pages}
                onClick={() => setJobsPage((p) => p + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}

import React, { useEffect, useMemo, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  AlertCircle,
  Loader2,
  RefreshCw,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react';
import { ApiError, PriceConflictError, pricingApi } from '../api/client';
import type { PriceRecord, StoreRecord, ToastVariant } from '../types/pricing';
import {
  compareDecimals,
  computePercentDelta,
  formatCurrency,
  formatEffectiveDate,
  formatUtcTimestamp,
  hasCsvFormulaPrefix,
  normalizePriceForApi,
  subtractDecimals,
} from '../utils/formatters';
import { SourceBadge } from './StatusBadge';

interface EditPriceModalProps {
  record: PriceRecord;
  storeMeta?: StoreRecord;
  onClose: () => void;
  onSaved: (updated: PriceRecord) => void;
  onNotify: (toast: { variant: ToastVariant; title: string; description?: string }) => void;
}

interface FieldErrors {
  productName?: string;
  price?: string;
  changeReason?: string;
}

export function EditPriceModal({
  record,
  storeMeta,
  onClose,
  onSaved,
  onNotify,
}: EditPriceModalProps) {
  const queryClient = useQueryClient();

  const [activeRecord, setActiveRecord] = useState<PriceRecord>(record);
  const [productName, setProductName] = useState<string>(record.product_name);
  const [priceInput, setPriceInput] = useState<string>(record.price);
  const [changeReason, setChangeReason] = useState<string>('');
  const [fieldErrors, setFieldErrors] = useState<FieldErrors>({});
  const [generalError, setGeneralError] = useState<{
    message: string;
    correlationId: string | null;
    details: readonly { field: string; message: string }[];
  } | null>(null);
  const [conflict, setConflict] = useState<PriceConflictError | null>(null);
  const [submittedDraft, setSubmittedDraft] = useState<{
    productName: string;
    price: string;
  } | null>(null);
  const [isReloading, setIsReloading] = useState<boolean>(false);

  // Sync if user switches to a different record id
  useEffect(() => {
    setActiveRecord(record);
    setProductName(record.product_name);
    setPriceInput(record.price);
    setChangeReason('');
    setFieldErrors({});
    setGeneralError(null);
    setConflict(null);
    setSubmittedDraft(null);
  }, [record.id]);

  // Close on Escape key
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const normalizedDraftPrice = useMemo(
    () => normalizePriceForApi(priceInput),
    [priceInput]
  );

  const deltaPreview = useMemo(() => {
    if (!normalizedDraftPrice) return null;
    const diff = subtractDecimals(normalizedDraftPrice, activeRecord.price);
    if (!diff) return null;
    const cmp = compareDecimals(diff, '0');
    if (cmp === 0 || cmp === null) return null;
    return {
      diff,
      direction: cmp > 0 ? ('up' as const) : ('down' as const),
      pct: computePercentDelta(activeRecord.price, normalizedDraftPrice),
    };
  }, [normalizedDraftPrice, activeRecord.price]);

  const validateForm = (): { ok: true; normalizedPrice: string; trimmedName: string } | { ok: false } => {
    const errors: FieldErrors = {};
    const trimmedName = productName.trim();

    if (!trimmedName) {
      errors.productName = 'Product Name is required.';
    } else if (trimmedName.length > 255) {
      errors.productName = 'Product Name cannot exceed 255 characters.';
    } else if (hasCsvFormulaPrefix(trimmedName)) {
      errors.productName =
        'Product Name cannot begin with a formula trigger character (=, +, -, @).';
    }

    const trimmedPrice = priceInput.trim();
    const normalizedPrice = normalizePriceForApi(trimmedPrice);
    if (!trimmedPrice) {
      errors.price = 'Price is required.';
    } else if (!normalizedPrice) {
      errors.price = 'Enter a valid decimal with up to 2 decimal places (max 9,999,999,999.99).';
    } else if (compareDecimals(normalizedPrice, '0') !== 1) {
      errors.price = 'Price must be greater than 0.00.';
    }

    if (changeReason.trim().length > 500) {
      errors.changeReason = 'Change reason cannot exceed 500 characters.';
    }

    setFieldErrors(errors);
    if (Object.keys(errors).length > 0 || !normalizedPrice) {
      return { ok: false };
    }
    return { ok: true, normalizedPrice, trimmedName };
  };

  const updateMutation = useMutation({
    mutationFn: async (payload: {
      recordId: string;
      productName: string;
      price: string;
      version: number;
      changeReason: string;
    }) => {
      return pricingApi.updatePrice(payload.recordId, {
        product_name: payload.productName,
        price: payload.price,
        version: payload.version,
        change_reason: payload.changeReason.trim() || null,
        source: 'MANUAL_UI',
      });
    },
    onSuccess: (updated) => {
      setConflict(null);
      setGeneralError(null);
      void queryClient.invalidateQueries({ queryKey: ['prices'] });
      void queryClient.invalidateQueries({ queryKey: ['priceAudit', updated.id] });
      onSaved(updated);
      onNotify({
        variant: 'success',
        title: 'Price record updated',
        description: `${updated.store_id} · ${updated.sku} saved as v${updated.version} (${formatCurrency(updated.price, updated.currency_code)}).`,
      });
    },
    onError: (err, variables) => {
      if (err instanceof PriceConflictError) {
        setConflict(err);
        setSubmittedDraft({
          productName: variables.productName,
          price: variables.price,
        });
        setGeneralError(null);
        void queryClient.invalidateQueries({ queryKey: ['prices'] });
        return;
      }
      if (err instanceof ApiError) {
        setGeneralError({
          message: err.message,
          correlationId: err.correlationId,
          details: err.validationErrors,
        });
        return;
      }
      setGeneralError({
        message: 'Unexpected error while saving changes. Please retry.',
        correlationId: null,
        details: [],
      });
    },
  });

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setGeneralError(null);
    const result = validateForm();
    if (!result.ok) {
      return;
    }
    updateMutation.mutate({
      recordId: activeRecord.id,
      productName: result.trimmedName,
      price: result.normalizedPrice,
      version: activeRecord.version,
      changeReason,
    });
  };

  const handleReloadLatest = async () => {
    setIsReloading(true);
    setGeneralError(null);
    try {
      const fresh = await pricingApi.getPriceById(activeRecord.id);
      setActiveRecord(fresh);
      setProductName(fresh.product_name);
      setPriceInput(fresh.price);
      setFieldErrors({});
      setConflict(null);
      setSubmittedDraft(null);
      void queryClient.invalidateQueries({ queryKey: ['prices'] });
      void queryClient.invalidateQueries({ queryKey: ['priceAudit', fresh.id] });
      onNotify({
        variant: 'info',
        title: 'Latest record loaded',
        description: `Synced version v${fresh.version} from ${fresh.last_modified_by}. Review and save your edit.`,
      });
    } catch (err) {
      if (conflict) {
        const snapshot = conflict.latestRecord;
        setActiveRecord(snapshot);
        setProductName(snapshot.product_name);
        setPriceInput(snapshot.price);
        setFieldErrors({});
        setConflict(null);
        setSubmittedDraft(null);
        onNotify({
          variant: 'warning',
          title: 'Loaded conflict snapshot',
          description: `Could not reach server for a fresh read; synced v${snapshot.version} from the 409 response.`,
        });
      } else {
        setGeneralError({
          message:
            err instanceof ApiError
              ? err.message
              : 'Failed to reload the latest server record.',
          correlationId: err instanceof ApiError ? err.correlationId : null,
          details: [],
        });
      }
    } finally {
      setIsReloading(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[2px]"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="edit-price-modal-title"
        className="animate-fade-in-scale flex max-h-[92vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-slate-200 px-6 py-4">
          <div>
            <h2
              id="edit-price-modal-title"
              className="text-base font-semibold text-slate-900"
            >
              Edit Pricing Record
            </h2>
            <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-slate-500">
              <span className="font-mono font-semibold text-slate-800">
                {activeRecord.store_id}
              </span>
              <span>·</span>
              <span className="font-mono font-medium text-slate-700">
                {activeRecord.sku}
              </span>
              <span>·</span>
              <span>{formatEffectiveDate(activeRecord.effective_date)}</span>
              {storeMeta && (
                <>
                  <span>·</span>
                  <span>{storeMeta.country_code}</span>
                </>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700"
            aria-label="Close edit modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <form id="edit-price-form" onSubmit={handleSubmit} className="overflow-y-auto px-6 py-5">
          {/* Optimistic Locking Metadata Bar */}
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-xs">
            <div className="flex items-center gap-2">
              <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] font-semibold text-white">
                v{activeRecord.version}
              </span>
              <SourceBadge source={activeRecord.last_source} />
            </div>
            <span className="text-slate-500">
              Updated {formatUtcTimestamp(activeRecord.updated_at)} by{' '}
              <strong className="font-medium text-slate-700">
                {activeRecord.last_modified_by}
              </strong>
            </span>
          </div>

          {/* HTTP 409 Conflict Banner */}
          {conflict && (
            <div
              role="alert"
              className="mb-5 rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950"
            >
              <div className="flex items-start gap-3">
                <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
                <div className="min-w-0 flex-1">
                  <h3 className="text-sm font-semibold text-amber-950">
                    Version Conflict Detected (HTTP 409)
                  </h3>
                  <p className="mt-1 text-xs leading-relaxed text-amber-900">
                    This record was modified by another user or CSV feed before your save could
                    complete. {conflict.message}
                  </p>

                  {/* Side-by-side comparison */}
                  <div className="mt-3 overflow-hidden rounded-lg border border-amber-200 bg-white">
                    <table className="w-full border-collapse text-left text-[11px]">
                      <thead className="border-b border-amber-200 bg-amber-100/60 font-semibold text-amber-900 uppercase">
                        <tr>
                          <th className="px-3 py-1.5">Field</th>
                          <th className="px-3 py-1.5">Your Draft (v{conflict.expectedVersion})</th>
                          <th className="px-3 py-1.5">Server Latest (v{conflict.currentVersion})</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-amber-100 text-slate-700">
                        <tr>
                          <td className="px-3 py-1.5 font-medium text-slate-500">Price</td>
                          <td className="px-3 py-1.5 font-mono">
                            {submittedDraft
                              ? formatCurrency(
                                  submittedDraft.price,
                                  conflict.latestRecord.currency_code
                                )
                              : '-'}
                          </td>
                          <td className="px-3 py-1.5 font-mono font-semibold text-emerald-700">
                            {formatCurrency(
                              conflict.latestRecord.price,
                              conflict.latestRecord.currency_code
                            )}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-3 py-1.5 font-medium text-slate-500">Product</td>
                          <td className="px-3 py-1.5 break-words">
                            {submittedDraft?.productName ?? '-'}
                          </td>
                          <td className="px-3 py-1.5 font-semibold break-words text-slate-900">
                            {conflict.latestRecord.product_name}
                          </td>
                        </tr>
                        <tr>
                          <td className="px-3 py-1.5 font-medium text-slate-500">Modified By</td>
                          <td className="px-3 py-1.5 text-slate-400">Your session</td>
                          <td className="px-3 py-1.5">
                            <span className="font-medium text-slate-900">
                              {conflict.latestRecord.last_modified_by}
                            </span>{' '}
                            <span className="text-slate-500">
                              ({conflict.latestRecord.last_source})
                            </span>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => void handleReloadLatest()}
                      disabled={isReloading}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-amber-700 px-3.5 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-amber-800 disabled:opacity-60"
                    >
                      <RefreshCw
                        className={`h-3.5 w-3.5 ${isReloading ? 'animate-spin' : ''}`}
                      />
                      {isReloading ? 'Reloading...' : 'Reload Latest Record'}
                    </button>
                    <span className="text-[11px] text-amber-800">
                      Your change reason note will be preserved.
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* General / 422 Validation Error Banner */}
          {generalError && (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-rose-200 bg-rose-50 p-3.5 text-xs text-rose-800"
            >
              <div className="flex items-start gap-2">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">Unable to save pricing record</p>
                  <p className="mt-0.5 break-words">{generalError.message}</p>
                  {generalError.details.length > 0 && (
                    <ul className="mt-2 list-disc space-y-0.5 pl-4">
                      {generalError.details.map((issue, i) => (
                        <li key={`${issue.field}-${i}`}>
                          <span className="font-mono font-semibold">{issue.field}</span>:{' '}
                          {issue.message}
                        </li>
                      ))}
                    </ul>
                  )}
                  {generalError.correlationId && (
                    <p className="mt-1.5 font-mono text-[10px] text-rose-600">
                      Correlation ID: {generalError.correlationId}
                    </p>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Editable Form Fields */}
          <div className="space-y-4">
            <div>
              <label
                htmlFor="edit-product-name"
                className="mb-1 block text-xs font-semibold text-slate-700"
              >
                Product Name <span className="text-rose-500">*</span>
              </label>
              <input
                id="edit-product-name"
                type="text"
                value={productName}
                onChange={(e) => {
                  setProductName(e.target.value);
                  if (fieldErrors.productName) {
                    setFieldErrors((prev) => ({ ...prev, productName: undefined }));
                  }
                }}
                maxLength={255}
                className={`w-full rounded-lg border bg-white px-3 py-2 text-sm text-slate-900 focus:ring-2 focus:outline-none ${
                  fieldErrors.productName
                    ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/20'
                    : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/20'
                }`}
              />
              {fieldErrors.productName && (
                <p className="mt-1 text-xs font-medium text-rose-600">
                  {fieldErrors.productName}
                </p>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="edit-price"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Unit Price ({activeRecord.currency_code}){' '}
                  <span className="text-rose-500">*</span>
                </label>
                <span className="text-[11px] text-slate-500 tabular-nums">
                  Current: {formatCurrency(activeRecord.price, activeRecord.currency_code)}
                </span>
              </div>

              <div className="relative">
                <span className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 font-mono text-xs font-semibold text-slate-400">
                  {activeRecord.currency_code}
                </span>
                <input
                  id="edit-price"
                  type="text"
                  inputMode="decimal"
                  value={priceInput}
                  onChange={(e) => {
                    setPriceInput(e.target.value);
                    if (fieldErrors.price) {
                      setFieldErrors((prev) => ({ ...prev, price: undefined }));
                    }
                  }}
                  placeholder="0.00"
                  className={`w-full rounded-lg border bg-white py-2 pr-3 pl-12 font-mono text-sm font-semibold text-slate-900 tabular-nums focus:ring-2 focus:outline-none ${
                    fieldErrors.price
                      ? 'border-rose-400 focus:border-rose-500 focus:ring-rose-500/20'
                      : 'border-slate-300 focus:border-indigo-500 focus:ring-indigo-500/20'
                  }`}
                />
              </div>

              {fieldErrors.price && (
                <p className="mt-1 text-xs font-medium text-rose-600">{fieldErrors.price}</p>
              )}

              {!fieldErrors.price && deltaPreview && (
                <div className="mt-2 inline-flex items-center gap-1.5 rounded-md bg-slate-100 px-2.5 py-1 text-[11px] font-medium text-slate-700 tabular-nums">
                  {deltaPreview.direction === 'up' ? (
                    <TrendingUp className="h-3.5 w-3.5 text-amber-600" />
                  ) : (
                    <TrendingDown className="h-3.5 w-3.5 text-emerald-600" />
                  )}
                  <span>
                    Change: {deltaPreview.direction === 'up' ? '+' : ''}
                    {deltaPreview.diff} {activeRecord.currency_code}
                    {deltaPreview.pct ? ` (${deltaPreview.pct})` : ''}
                  </span>
                </div>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="edit-change-reason"
                  className="block text-xs font-semibold text-slate-700"
                >
                  Change Reason <span className="font-normal text-slate-400">(optional)</span>
                </label>
                <span className="text-[11px] text-slate-400 tabular-nums">
                  {changeReason.length}/500
                </span>
              </div>
              <textarea
                id="edit-change-reason"
                rows={3}
                value={changeReason}
                onChange={(e) => {
                  setChangeReason(e.target.value);
                  if (fieldErrors.changeReason) {
                    setFieldErrors((prev) => ({ ...prev, changeReason: undefined }));
                  }
                }}
                maxLength={500}
                placeholder="e.g., Weekend regional promotion override or competitor price match"
                className="w-full resize-none rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
              />
              {fieldErrors.changeReason && (
                <p className="mt-1 text-xs font-medium text-rose-600">
                  {fieldErrors.changeReason}
                </p>
              )}
            </div>
          </div>
        </form>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-3.5">
          <span className="font-mono text-[11px] text-slate-400">
            Submits version={activeRecord.version}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              form="edit-price-form"
              disabled={updateMutation.isPending || isReloading}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-indigo-400"
            >
              {updateMutation.isPending ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  Saving...
                </>
              ) : (
                'Save Changes'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

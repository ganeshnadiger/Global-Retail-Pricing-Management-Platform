import React, { useMemo, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  ChevronLeft,
  ChevronRight,
  Database,
  Filter,
  History,
  Info,
  PenLine,
  RefreshCw,
  RotateCcw,
  Search,
  X,
} from 'lucide-react';
import { ApiError, pricingApi } from '../api/client';
import type {
  PriceRecord,
  PriceSearchParams,
  PriceSortBy,
  SortOrder,
  StoreRecord,
} from '../types/pricing';
import {
  compareDecimals,
  formatCurrency,
  formatEffectiveDate,
  formatInteger,
  formatUtcTimestamp,
  normalizePriceForApi,
} from '../utils/formatters';
import { SourceBadge } from './StatusBadge';

interface FilterDraft {
  store_id: string;
  sku: string;
  product_name: string;
  currency_code: string;
  date_from: string;
  date_to: string;
  min_price: string;
  max_price: string;
}

const EMPTY_FILTERS: FilterDraft = {
  store_id: '',
  sku: '',
  product_name: '',
  currency_code: '',
  date_from: '',
  date_to: '',
  min_price: '',
  max_price: '',
};

const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

const COMMON_CURRENCIES = ['USD', 'EUR', 'GBP', 'INR', 'JPY', 'CAD', 'AUD'] as const;

interface PriceSearchProps {
  stores: readonly StoreRecord[];
  onEditRecord: (record: PriceRecord) => void;
  onViewAudit: (record: PriceRecord) => void;
  onNavigateToUpload: () => void;
}

interface SortableHeaderProps {
  label: string;
  column: PriceSortBy;
  activeSortBy: PriceSortBy;
  activeSortOrder: SortOrder;
  onSort: (column: PriceSortBy) => void;
  align?: 'left' | 'right';
}

function SortableHeader({
  label,
  column,
  activeSortBy,
  activeSortOrder,
  onSort,
  align = 'left',
}: SortableHeaderProps) {
  const isActive = activeSortBy === column;
  const ariaSort = isActive
    ? activeSortOrder === 'asc'
      ? 'ascending'
      : 'descending'
    : 'none';

  return (
    <th
      scope="col"
      aria-sort={ariaSort}
      className={`px-4 py-3 ${align === 'right' ? 'text-right' : 'text-left'}`}
    >
      <button
        type="button"
        onClick={() => onSort(column)}
        className={`group inline-flex items-center gap-1 text-[11px] font-semibold tracking-wider uppercase transition-colors ${
          isActive ? 'text-indigo-700' : 'text-slate-500 hover:text-slate-800'
        } ${align === 'right' ? 'flex-row-reverse' : ''}`}
      >
        <span>{label}</span>
        {isActive ? (
          activeSortOrder === 'asc' ? (
            <ArrowUp className="h-3.5 w-3.5 shrink-0" />
          ) : (
            <ArrowDown className="h-3.5 w-3.5 shrink-0" />
          )
        ) : (
          <ArrowUpDown className="h-3.5 w-3.5 shrink-0 opacity-40 group-hover:opacity-80" />
        )}
      </button>
    </th>
  );
}

const FILTER_LABELS: Record<keyof FilterDraft, string> = {
  store_id: 'Store ID',
  sku: 'SKU',
  product_name: 'Product',
  currency_code: 'Currency',
  date_from: 'Date From',
  date_to: 'Date To',
  min_price: 'Min Price',
  max_price: 'Max Price',
};

export function PriceSearch({
  stores,
  onEditRecord,
  onViewAudit,
  onNavigateToUpload,
}: PriceSearchProps) {
  const [draft, setDraft] = useState<FilterDraft>(EMPTY_FILTERS);
  const [applied, setApplied] = useState<FilterDraft>(EMPTY_FILTERS);
  const [filterError, setFilterError] = useState<string | null>(null);
  const [sortBy, setSortBy] = useState<PriceSortBy>('effective_date');
  const [sortOrder, setSortOrder] = useState<SortOrder>('desc');
  const [page, setPage] = useState<number>(1);
  const [pageSize, setPageSize] = useState<number>(20);

  const storesById = useMemo(() => {
    const map = new Map<string, StoreRecord>();
    for (const st of stores) {
      map.set(st.store_id, st);
    }
    return map;
  }, [stores]);

  const currencyOptions = useMemo(() => {
    const set = new Set<string>(COMMON_CURRENCIES);
    for (const st of stores) {
      if (st.currency_code) set.add(st.currency_code.toUpperCase());
    }
    return Array.from(set).sort();
  }, [stores]);

  const queryParams: PriceSearchParams = useMemo(
    () => ({
      ...(applied.store_id ? { store_id: applied.store_id } : {}),
      ...(applied.sku ? { sku: applied.sku } : {}),
      ...(applied.product_name ? { product_name: applied.product_name } : {}),
      ...(applied.currency_code ? { currency_code: applied.currency_code } : {}),
      ...(applied.date_from ? { date_from: applied.date_from } : {}),
      ...(applied.date_to ? { date_to: applied.date_to } : {}),
      ...(applied.min_price ? { min_price: applied.min_price } : {}),
      ...(applied.max_price ? { max_price: applied.max_price } : {}),
      sort_by: sortBy,
      sort_order: sortOrder,
      page,
      page_size: pageSize,
    }),
    [applied, sortBy, sortOrder, page, pageSize]
  );

  const pricesQuery = useQuery({
    queryKey: ['prices', queryParams],
    queryFn: ({ signal }) => pricingApi.searchPrices(queryParams, signal),
    placeholderData: keepPreviousData,
  });

  const validateAndNormalizeDraft = (input: FilterDraft): { ok: true; value: FilterDraft } | { ok: false; error: string } => {
    const cleaned: FilterDraft = {
      store_id: input.store_id.trim(),
      sku: input.sku.trim(),
      product_name: input.product_name.trim(),
      currency_code: input.currency_code.trim().toUpperCase(),
      date_from: input.date_from.trim(),
      date_to: input.date_to.trim(),
      min_price: input.min_price.trim(),
      max_price: input.max_price.trim(),
    };

    if (cleaned.date_from && cleaned.date_to && cleaned.date_from > cleaned.date_to) {
      return { ok: false, error: 'Date From cannot be later than Date To.' };
    }

    if (cleaned.min_price) {
      const normalizedMin = normalizePriceForApi(cleaned.min_price);
      if (!normalizedMin || compareDecimals(normalizedMin, '0') === -1) {
        return { ok: false, error: 'Min Price must be a valid non-negative decimal (max 2 decimals).' };
      }
      cleaned.min_price = normalizedMin;
    }

    if (cleaned.max_price) {
      const normalizedMax = normalizePriceForApi(cleaned.max_price);
      if (!normalizedMax || compareDecimals(normalizedMax, '0') === -1) {
        return { ok: false, error: 'Max Price must be a valid non-negative decimal (max 2 decimals).' };
      }
      cleaned.max_price = normalizedMax;
    }

    if (cleaned.min_price && cleaned.max_price) {
      if (compareDecimals(cleaned.min_price, cleaned.max_price) === 1) {
        return { ok: false, error: 'Min Price cannot be greater than Max Price.' };
      }
    }

    return { ok: true, value: cleaned };
  };

  const handleApply = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const result = validateAndNormalizeDraft(draft);
    if (!result.ok) {
      setFilterError(result.error);
      return;
    }
    setFilterError(null);
    setDraft(result.value);
    setApplied(result.value);
    setPage(1);
  };

  const handleReset = () => {
    setDraft(EMPTY_FILTERS);
    setApplied(EMPTY_FILTERS);
    setFilterError(null);
    setSortBy('effective_date');
    setSortOrder('desc');
    setPage(1);
  };

  const removeAppliedFilter = (key: keyof FilterDraft) => {
    setDraft((prev) => ({ ...prev, [key]: '' }));
    setApplied((prev) => ({ ...prev, [key]: '' }));
    setPage(1);
  };

  const handleSort = (column: PriceSortBy) => {
    if (sortBy === column) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortOrder(
        column === 'effective_date' || column === 'updated_at' ? 'desc' : 'asc'
      );
    }
    setPage(1);
  };

  const activeFilterEntries = useMemo(() => {
    return (Object.entries(applied) as Array<[keyof FilterDraft, string]>).filter(
      ([, val]) => val.length > 0
    );
  }, [applied]);

  const hasNominalCrossCurrencyRange = Boolean(
    (applied.min_price || applied.max_price) && !applied.store_id && !applied.currency_code
  );

  const data = pricesQuery.data;
  const total = data?.total ?? 0;
  const totalPages = data?.total_pages ?? 0;
  const items = data?.items ?? [];
  const startRow = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endRow = Math.min(total, page * pageSize);

  const pageWindow = useMemo(() => {
    if (totalPages <= 1) return [];
    const maxVisible = 5;
    let start = Math.max(1, page - 2);
    const end = Math.min(totalPages, start + maxVisible - 1);
    start = Math.max(1, end - maxVisible + 1);
    const pages: number[] = [];
    for (let i = start; i <= end; i += 1) {
      pages.push(i);
    }
    return pages;
  }, [page, totalPages]);

  return (
    <div className="space-y-5">
      {/* Multi-Criteria Filter Bar */}
      <form
        onSubmit={handleApply}
        className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs"
      >
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Filter className="h-4 w-4 text-indigo-600" />
            <h2 className="text-sm font-semibold text-slate-900">Filter Pricing Records</h2>
            {activeFilterEntries.length > 0 && (
              <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                {activeFilterEntries.length} active
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleReset}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              Reset
            </button>
            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-indigo-700"
            >
              <Search className="h-3.5 w-3.5" />
              Apply Filters
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {/* Store ID */}
          <div>
            <label
              htmlFor="filter-store-id"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Store ID
            </label>
            <input
              id="filter-store-id"
              list="store-id-options"
              type="text"
              value={draft.store_id}
              onChange={(e) => setDraft((prev) => ({ ...prev, store_id: e.target.value }))}
              placeholder="e.g., STR-US-001"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
            <datalist id="store-id-options">
              {stores.map((st) => (
                <option key={st.store_id} value={st.store_id}>
                  {st.store_name} ({st.country_code} · {st.currency_code})
                </option>
              ))}
            </datalist>
          </div>

          {/* SKU */}
          <div>
            <label
              htmlFor="filter-sku"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              SKU
            </label>
            <input
              id="filter-sku"
              type="text"
              value={draft.sku}
              onChange={(e) => setDraft((prev) => ({ ...prev, sku: e.target.value }))}
              placeholder="e.g., SKU-1001"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          {/* Product Name */}
          <div>
            <label
              htmlFor="filter-product-name"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Product Name
            </label>
            <input
              id="filter-product-name"
              type="text"
              value={draft.product_name}
              onChange={(e) => setDraft((prev) => ({ ...prev, product_name: e.target.value }))}
              placeholder="Partial match (e.g., Espresso)"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          {/* Currency Code */}
          <div>
            <label
              htmlFor="filter-currency"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Currency
            </label>
            <select
              id="filter-currency"
              value={draft.currency_code}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, currency_code: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            >
              <option value="">All currencies</option>
              {currencyOptions.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>

          {/* Date From */}
          <div>
            <label
              htmlFor="filter-date-from"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Date From
            </label>
            <input
              id="filter-date-from"
              type="date"
              value={draft.date_from}
              onChange={(e) => setDraft((prev) => ({ ...prev, date_from: e.target.value }))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          {/* Date To */}
          <div>
            <label
              htmlFor="filter-date-to"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Date To
            </label>
            <input
              id="filter-date-to"
              type="date"
              value={draft.date_to}
              onChange={(e) => setDraft((prev) => ({ ...prev, date_to: e.target.value }))}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          {/* Min Price */}
          <div>
            <label
              htmlFor="filter-min-price"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Min Price
            </label>
            <input
              id="filter-min-price"
              type="text"
              inputMode="decimal"
              value={draft.min_price}
              onChange={(e) => setDraft((prev) => ({ ...prev, min_price: e.target.value }))}
              placeholder="0.00"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 tabular-nums placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>

          {/* Max Price */}
          <div>
            <label
              htmlFor="filter-max-price"
              className="mb-1 block text-xs font-medium text-slate-700"
            >
              Max Price
            </label>
            <input
              id="filter-max-price"
              type="text"
              inputMode="decimal"
              value={draft.max_price}
              onChange={(e) => setDraft((prev) => ({ ...prev, max_price: e.target.value }))}
              placeholder="9999.99"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs text-slate-900 tabular-nums placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none"
            />
          </div>
        </div>

        {filterError && (
          <div
            role="alert"
            className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700"
          >
            <AlertCircle className="h-4 w-4 shrink-0" />
            <span>{filterError}</span>
          </div>
        )}

        {/* Active Filter Chips */}
        {activeFilterEntries.length > 0 && (
          <div className="mt-3.5 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
            <span className="text-[11px] font-medium text-slate-400">Active:</span>
            {activeFilterEntries.map(([key, value]) => (
              <span
                key={key}
                className="inline-flex items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 py-0.5 pr-1.5 pl-2.5 text-xs font-medium text-indigo-800"
              >
                <span className="text-indigo-500">{FILTER_LABELS[key]}:</span>
                <span>{value}</span>
                <button
                  type="button"
                  onClick={() => removeAppliedFilter(key)}
                  className="ml-0.5 rounded-full p-0.5 text-indigo-500 hover:bg-indigo-200/70 hover:text-indigo-900"
                  aria-label={`Remove ${FILTER_LABELS[key]} filter`}
                >
                  <X className="h-3 w-3" />
                </button>
              </span>
            ))}
          </div>
        )}

        {hasNominalCrossCurrencyRange && (
          <div className="mt-3 flex items-center gap-2 rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-[11px] text-sky-800">
            <Info className="h-3.5 w-3.5 shrink-0 text-sky-600" />
            <span>
              Cross-country price range filters compare nominal local currency values. Select a
              Store ID or Currency for exact single-currency comparisons.
            </span>
          </div>
        )}
      </form>

      {/* Server-Side Paginated & Sortable Grid */}
      <section className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <h2 className="text-sm font-semibold text-slate-900">Pricing Catalog</h2>
            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-xs font-semibold text-slate-700 tabular-nums">
              {formatInteger(total)} {total === 1 ? 'record' : 'records'}
            </span>
            {pricesQuery.isFetching && !pricesQuery.isLoading && (
              <span className="inline-flex items-center gap-1 text-xs text-indigo-600">
                <RefreshCw className="h-3 w-3 animate-spin" />
                Syncing...
              </span>
            )}
          </div>

          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-xs text-slate-500">
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-700 focus:border-indigo-500 focus:outline-none"
              >
                {PAGE_SIZE_OPTIONS.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt}
                  </option>
                ))}
              </select>
            </label>

            <button
              type="button"
              onClick={() => void pricesQuery.refetch()}
              disabled={pricesQuery.isFetching}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60"
            >
              <RefreshCw
                className={`h-3.5 w-3.5 ${pricesQuery.isFetching ? 'animate-spin' : ''}`}
              />
              Refresh
            </button>
          </div>
        </div>

        {/* Error State */}
        {pricesQuery.isError && (
          <div className="flex flex-col items-center justify-center gap-3 px-6 py-12 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-rose-100 text-rose-600">
              <AlertCircle className="h-6 w-6" />
            </div>
            <div>
              <p className="text-sm font-semibold text-slate-900">
                Unable to load pricing records
              </p>
              <p className="mt-1 max-w-md text-xs text-slate-500">
                {pricesQuery.error instanceof ApiError
                  ? pricesQuery.error.message
                  : 'An unexpected error occurred while contacting the pricing API.'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => void pricesQuery.refetch()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Retry Query
            </button>
          </div>
        )}

        {/* Table */}
        {!pricesQuery.isError && (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50">
                <tr>
                  <SortableHeader
                    label="Store ID"
                    column="store_id"
                    activeSortBy={sortBy}
                    activeSortOrder={sortOrder}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="SKU"
                    column="sku"
                    activeSortBy={sortBy}
                    activeSortOrder={sortOrder}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="Product Name"
                    column="product_name"
                    activeSortBy={sortBy}
                    activeSortOrder={sortOrder}
                    onSort={handleSort}
                  />
                  <SortableHeader
                    label="Price"
                    column="price"
                    activeSortBy={sortBy}
                    activeSortOrder={sortOrder}
                    onSort={handleSort}
                    align="right"
                  />
                  <SortableHeader
                    label="Effective Date"
                    column="effective_date"
                    activeSortBy={sortBy}
                    activeSortOrder={sortOrder}
                    onSort={handleSort}
                  />
                  <th
                    scope="col"
                    className="px-4 py-3 text-[11px] font-semibold tracking-wider text-slate-500 uppercase"
                  >
                    Source / Ver
                  </th>
                  <SortableHeader
                    label="Last Updated"
                    column="updated_at"
                    activeSortBy={sortBy}
                    activeSortOrder={sortOrder}
                    onSort={handleSort}
                  />
                  <th
                    scope="col"
                    className="px-4 py-3 text-right text-[11px] font-semibold tracking-wider text-slate-500 uppercase"
                  >
                    Actions
                  </th>
                </tr>
              </thead>

              <tbody
                className={`divide-y divide-slate-100 transition-opacity ${
                  pricesQuery.isPlaceholderData ? 'opacity-60' : 'opacity-100'
                }`}
              >
                {pricesQuery.isLoading ? (
                  Array.from({ length: 8 }).map((_, idx) => (
                    <tr key={idx}>
                      <td colSpan={8} className="px-4 py-3.5">
                        <div className="h-4 w-full animate-pulse rounded bg-slate-100" />
                      </td>
                    </tr>
                  ))
                ) : items.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-6 py-14 text-center">
                      <div className="mx-auto flex max-w-sm flex-col items-center">
                        <div className="mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-400">
                          <Database className="h-6 w-6" />
                        </div>
                        <p className="text-sm font-semibold text-slate-900">
                          {activeFilterEntries.length > 0
                            ? 'No pricing records match these filters'
                            : 'No pricing records in catalog yet'}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          {activeFilterEntries.length > 0
                            ? 'Try broadening your date range, price bounds, or partial product search.'
                            : 'Upload a store pricing CSV feed to populate the global catalog.'}
                        </p>
                        <div className="mt-4 flex items-center gap-2">
                          {activeFilterEntries.length > 0 ? (
                            <button
                              type="button"
                              onClick={handleReset}
                              className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                            >
                              Clear All Filters
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={onNavigateToUpload}
                              className="rounded-lg bg-indigo-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
                            >
                              Upload Pricing Feed
                            </button>
                          )}
                        </div>
                      </div>
                    </td>
                  </tr>
                ) : (
                  items.map((record) => {
                    const storeMeta = storesById.get(record.store_id);
                    return (
                      <tr
                        key={record.id}
                        className="transition-colors hover:bg-slate-50/90"
                      >
                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <p className="font-mono font-semibold text-slate-900">
                            {record.store_id}
                          </p>
                          {storeMeta && (
                            <p className="max-w-40 truncate text-[11px] text-slate-400">
                              {storeMeta.country_code} · {storeMeta.store_name}
                            </p>
                          )}
                        </td>

                        <td className="px-4 py-3.5 whitespace-nowrap font-mono font-medium text-slate-700">
                          {record.sku}
                        </td>

                        <td className="max-w-64 px-4 py-3.5">
                          <p
                            className="line-clamp-2 font-medium text-slate-900"
                            title={record.product_name}
                          >
                            {record.product_name}
                          </p>
                        </td>

                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <p className="text-sm font-bold text-slate-900 tabular-nums">
                            {formatCurrency(record.price, record.currency_code)}
                          </p>
                          <p className="font-mono text-[10px] text-slate-400 tabular-nums">
                            {record.currency_code} · {record.price}
                          </p>
                        </td>

                        <td className="px-4 py-3.5 whitespace-nowrap text-slate-700 tabular-nums">
                          {formatEffectiveDate(record.effective_date)}
                        </td>

                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <div className="flex flex-col items-start gap-1">
                            <SourceBadge source={record.last_source} />
                            <span className="font-mono text-[10px] font-semibold text-slate-400">
                              v{record.version}
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3.5 whitespace-nowrap">
                          <p className="text-slate-700 tabular-nums">
                            {formatUtcTimestamp(record.updated_at)}
                          </p>
                          <p className="max-w-44 truncate text-[11px] text-slate-400">
                            {record.last_modified_by}
                          </p>
                        </td>

                        <td className="px-4 py-3.5 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onEditRecord(record)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                              title={`Edit ${record.sku} at ${record.store_id}`}
                            >
                              <PenLine className="h-3.5 w-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => onViewAudit(record)}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 transition-colors hover:border-slate-400 hover:bg-slate-100"
                              title={`View audit trail for ${record.sku}`}
                            >
                              <History className="h-3.5 w-3.5" />
                              History
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        {!pricesQuery.isError && total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50/50 px-5 py-3 text-xs text-slate-600">
            <span className="tabular-nums">
              Showing <strong className="font-semibold text-slate-900">{formatInteger(startRow)}</strong>
              –<strong className="font-semibold text-slate-900">{formatInteger(endRow)}</strong> of{' '}
              <strong className="font-semibold text-slate-900">{formatInteger(total)}</strong> records
            </span>

            {totalPages > 1 && (
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  Prev
                </button>

                {pageWindow[0] !== undefined && pageWindow[0] > 1 && (
                  <>
                    <button
                      type="button"
                      onClick={() => setPage(1)}
                      className="h-8 min-w-8 rounded-lg border border-transparent px-2 font-medium text-slate-700 hover:bg-slate-100"
                    >
                      1
                    </button>
                    {pageWindow[0] > 2 && <span className="px-1 text-slate-400">…</span>}
                  </>
                )}

                {pageWindow.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPage(p)}
                    aria-current={p === page ? 'page' : undefined}
                    className={`h-8 min-w-8 rounded-lg px-2 font-semibold tabular-nums transition-colors ${
                      p === page
                        ? 'bg-indigo-600 text-white shadow-xs'
                        : 'border border-transparent text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    {p}
                  </button>
                ))}

                {pageWindow[pageWindow.length - 1] !== undefined &&
                  (pageWindow[pageWindow.length - 1] ?? 0) < totalPages && (
                    <>
                      {(pageWindow[pageWindow.length - 1] ?? 0) < totalPages - 1 && (
                        <span className="px-1 text-slate-400">…</span>
                      )}
                      <button
                        type="button"
                        onClick={() => setPage(totalPages)}
                        className="h-8 min-w-8 rounded-lg border border-transparent px-2 font-medium text-slate-700 hover:bg-slate-100"
                      >
                        {totalPages}
                      </button>
                    </>
                  )}

                <button
                  type="button"
                  disabled={page >= totalPages}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  Next
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </div>
        )}
      </section>
    </div>
  );
}

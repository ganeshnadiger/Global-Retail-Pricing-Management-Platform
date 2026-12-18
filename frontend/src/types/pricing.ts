
export type JobStatus =
  | 'PENDING'
  | 'PROCESSING'
  | 'COMPLETED'
  | 'PARTIAL_SUCCESS'
  | 'FAILED';

export const TERMINAL_JOB_STATUSES: ReadonlySet<JobStatus> = new Set<JobStatus>([
  'COMPLETED',
  'PARTIAL_SUCCESS',
  'FAILED',
]);

export type ChangeSource = 'CSV_FEED' | 'MANUAL_UI' | 'API';

export type AuditAction = 'CREATE' | 'UPDATE' | 'CSV_INSERT' | 'CSV_UPDATE';

export type PriceSortBy =
  | 'effective_date'
  | 'price'
  | 'store_id'
  | 'sku'
  | 'product_name'
  | 'updated_at'
  | 'created_at';

export type SortOrder = 'asc' | 'desc';

/** GET /health */
export interface HealthResponse {
  status: string;
  database: string;
  version: string;
  timestamp: string;
}

/** Multi-country store reference (init.sql `stores` table / GET /api/v1/stores) */
export interface StoreRecord {
  store_id: string;
  store_name: string;
  country_code: string;
  region_code: string;
  currency_code: string;
  timezone: string;
  is_active: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface StoreListResponse {
  items: StoreRecord[];
  total?: number;
}

/** Core ingestion job summary aligned with `ingestion_jobs` DDL */
export interface IngestionJobSummary {
  id: string;
  filename: string;
  file_checksum: string;
  idempotency_key: string | null;
  status: JobStatus;
  total_rows: number;
  processed_rows: number;
  inserted_rows: number;
  updated_rows: number;
  failed_rows: number;
  uploaded_by: string;
  error_summary: string | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
}

/** Row-level error returned by GET /api/v1/feeds/jobs/{job_id} */
export type RawCsvCellValue = string | number | boolean | null;

export interface IngestionJobError {
  id: number;
  row_number: number;
  column_name: string | null;
  raw_value: string | null;
  error_message: string;
  raw_row: Record<string, RawCsvCellValue> | null;
  created_at: string;
}

/** GET /api/v1/feeds/jobs/{job_id} */
export interface IngestionJobDetail extends IngestionJobSummary {
  errors: IngestionJobError[];
  errors_total: number;
  errors_truncated: boolean;
}

/** GET /api/v1/feeds/jobs paginated wrapper */
export interface PaginatedJobsResponse {
  items: IngestionJobSummary[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

/**
 * POST /api/v1/feeds/upload response (HTTP 202 Accepted or idempotent replay).
 * Supports both `job_id` (ADR-002) and `id` (ingestion_jobs PK).
 */
export interface UploadFeedResponse {
  job_id?: string;
  id?: string;
  filename: string;
  file_checksum?: string;
  idempotency_key?: string | null;
  status: JobStatus;
  total_rows?: number;
  processed_rows?: number;
  inserted_rows?: number;
  updated_rows?: number;
  failed_rows?: number;
  uploaded_by?: string;
  created_at?: string;
  replayed?: boolean;
  message?: string;
}

/** GET /api/v1/prices item & GET /api/v1/prices/{record_id} */
export interface PriceRecord {
  id: string;
  store_id: string;
  sku: string;
  product_name: string;
  /** Exact fixed-precision decimal string serialized by backend (e.g., "14.99") */
  price: string;
  currency_code: string;
  /** ISO calendar date YYYY-MM-DD in the store's local calendar */
  effective_date: string;
  version: number;
  last_modified_by: string;
  last_source: ChangeSource;
  created_at: string;
  updated_at: string;
}

/** Query parameters for GET /api/v1/prices */
export interface PriceSearchParams {
  store_id?: string;
  sku?: string;
  product_name?: string;
  currency_code?: string;
  date_from?: string;
  date_to?: string;
  min_price?: string;
  max_price?: string;
  sort_by: PriceSortBy;
  sort_order: SortOrder;
  page: number;
  page_size: number;
}

/** GET /api/v1/prices response */
export interface PaginatedPricesResponse {
  items: PriceRecord[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

/** PUT /api/v1/prices/{record_id} request payload */
export interface UpdatePriceRequest {
  product_name: string;
  /** Exact decimal string (e.g., "13.49") */
  price: string;
  version: number;
  change_reason?: string | null;
  source?: ChangeSource;
}

/** HTTP 409 Conflict body for optimistic locking failures */
export interface PriceConflictErrorResponse {
  code: 'VERSION_CONFLICT';
  message: string;
  expected_version: number;
  current_version: number;
  latest_record: PriceRecord;
}

/** GET /api/v1/prices/{record_id}/audit item */
export interface PriceAuditLogItem {
  id: number;
  price_record_id: string;
  store_id: string;
  sku: string;
  effective_date: string;
  action: AuditAction;
  source: ChangeSource;
  changed_by: string;
  job_id: string | null;
  previous_product_name: string | null;
  new_product_name: string;
  previous_price: string | null;
  new_price: string;
  currency_code: string;
  previous_version: number | null;
  new_version: number;
  change_reason: string | null;
  changed_at: string;
}

/** GET /api/v1/prices/{record_id}/audit response */
export interface PriceAuditHistoryResponse {
  price_record_id: string;
  items: PriceAuditLogItem[];
  total: number;
}

/** Parsed FastAPI / Pydantic v2 validation issue */
export interface ValidationIssue {
  field: string;
  message: string;
  type?: string;
}

/** Standard backend error envelope */
export interface ErrorResponsePayload {
  code?: string;
  message?: string;
  detail?: unknown;
  correlation_id?: string;
}

/** UI Toast Notification */
export type ToastVariant = 'success' | 'error' | 'warning' | 'info';

export interface ToastMessage {
  id: string;
  variant: ToastVariant;
  title: string;
  description?: string;
}

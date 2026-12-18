import type {
  HealthResponse,
  IngestionJobDetail,
  IngestionJobSummary,
  PaginatedJobsResponse,
  PaginatedPricesResponse,
  PriceAuditHistoryResponse,
  PriceConflictErrorResponse,
  PriceRecord,
  PriceSearchParams,
  StoreListResponse,
  StoreRecord,
  UpdatePriceRequest,
  UploadFeedResponse,
  ValidationIssue,
} from '../types/pricing';
import { createClientUuid } from '../utils/formatters';

export const DEFAULT_ACTOR_ID = 'regional-analyst@globalretail.com';

const RAW_API_BASE = import.meta.env.VITE_API_BASE_URL?.trim() || '/api/v1';
export const API_BASE_URL = RAW_API_BASE.replace(/\/+$/, '');

function resolveHealthUrl(): string {
  if (API_BASE_URL.endsWith('/api/v1')) {
    const root = API_BASE_URL.slice(0, -'/api/v1'.length);
    return `${root}/health`;
  }
  return '/health';
}

export const HEALTH_URL = resolveHealthUrl();

let actorIdProvider: () => string = () => DEFAULT_ACTOR_ID;

/**
 * Registers the current operator identity resolver used to populate X-Actor-Id
 * on every API request (supports multi-user audit trails & 409 testing).
 */
export function registerActorIdProvider(provider: () => string): void {
  actorIdProvider = provider;
}

export class ApiError extends Error {
  public readonly status: number;
  public readonly code: string;
  public readonly correlationId: string | null;
  public readonly validationErrors: readonly ValidationIssue[];
  public readonly rawBody: unknown;

  constructor(options: {
    status: number;
    code: string;
    message: string;
    correlationId?: string | null;
    validationErrors?: ValidationIssue[];
    rawBody?: unknown;
  }) {
    super(options.message);
    this.name = 'ApiError';
    this.status = options.status;
    this.code = options.code;
    this.correlationId = options.correlationId ?? null;
    this.validationErrors = options.validationErrors ?? [];
    this.rawBody = options.rawBody;
  }
}

export class PriceConflictError extends ApiError {
  public readonly expectedVersion: number;
  public readonly currentVersion: number;
  public readonly latestRecord: PriceRecord;

  constructor(
    payload: PriceConflictErrorResponse,
    correlationId: string | null,
    rawBody: unknown
  ) {
    super({
      status: 409,
      code: 'VERSION_CONFLICT',
      message: payload.message,
      correlationId,
      rawBody,
    });
    this.name = 'PriceConflictError';
    this.expectedVersion = payload.expected_version;
    this.currentVersion = payload.current_version;
    this.latestRecord = payload.latest_record;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPriceRecord(value: unknown): value is PriceRecord {
  if (!isRecord(value)) return false;
  return (
    typeof value.id === 'string' &&
    typeof value.store_id === 'string' &&
    typeof value.sku === 'string' &&
    typeof value.product_name === 'string' &&
    typeof value.price === 'string' &&
    typeof value.currency_code === 'string' &&
    typeof value.effective_date === 'string' &&
    typeof value.version === 'number'
  );
}

function extractConflictPayload(body: unknown): PriceConflictErrorResponse | null {
  if (!isRecord(body)) return null;

  const candidate = isRecord(body.detail) ? body.detail : body;
  if (
    candidate.code === 'VERSION_CONFLICT' &&
    typeof candidate.message === 'string' &&
    typeof candidate.expected_version === 'number' &&
    typeof candidate.current_version === 'number' &&
    isPriceRecord(candidate.latest_record)
  ) {
    return {
      code: 'VERSION_CONFLICT',
      message: candidate.message,
      expected_version: candidate.expected_version,
      current_version: candidate.current_version,
      latest_record: candidate.latest_record,
    };
  }
  return null;
}

function extractValidationIssues(detail: unknown): ValidationIssue[] {
  if (!Array.isArray(detail)) {
    return [];
  }
  const issues: ValidationIssue[] = [];
  for (const item of detail) {
    if (!isRecord(item)) continue;
    const msg = typeof item.msg === 'string' ? item.msg : 'Invalid value';
    const rawLoc = Array.isArray(item.loc) ? item.loc : [];
    const fieldParts = rawLoc
      .filter((seg) => seg !== 'body' && seg !== 'query' && seg !== 'path')
      .map((seg) => String(seg));
    issues.push({
      field: fieldParts.length > 0 ? fieldParts.join('.') : 'request',
      message: msg,
      type: typeof item.type === 'string' ? item.type : undefined,
    });
  }
  return issues;
}

async function parseApiError(response: Response): Promise<ApiError> {
  const correlationId = response.headers.get('X-Correlation-Id');
  const rawText = await response.text();
  let parsed: unknown = null;
  if (rawText.trim().length > 0) {
    try {
      parsed = JSON.parse(rawText) as unknown;
    } catch {
      parsed = rawText;
    }
  }

  // Handle structured HTTP 409 Conflict from PUT /api/v1/prices/{id}
  if (response.status === 409) {
    const conflict = extractConflictPayload(parsed);
    if (conflict) {
      return new PriceConflictError(conflict, correlationId, parsed);
    }
  }

  if (isRecord(parsed)) {
    // Handle FastAPI / Pydantic 422 structured validation array
    const validationIssues = extractValidationIssues(parsed.detail);
    if (validationIssues.length > 0) {
      const summary = validationIssues
        .map((issue) => `${issue.field}: ${issue.message}`)
        .join(' | ');
      return new ApiError({
        status: response.status,
        code: 'VALIDATION_ERROR',
        message: summary,
        correlationId,
        validationErrors: validationIssues,
        rawBody: parsed,
      });
    }

    // Handle standard backend ErrorResponse ({ code, message })
    const nested = isRecord(parsed.detail) ? parsed.detail : null;
    const code =
      (typeof parsed.code === 'string' ? parsed.code : null) ??
      (nested && typeof nested.code === 'string' ? nested.code : null) ??
      `HTTP_${response.status}`;

    const message =
      (typeof parsed.message === 'string' ? parsed.message : null) ??
      (nested && typeof nested.message === 'string' ? nested.message : null) ??
      (typeof parsed.detail === 'string' ? parsed.detail : null) ??
      `Request failed with status ${response.status} ${response.statusText}`;

    return new ApiError({
      status: response.status,
      code,
      message,
      correlationId,
      rawBody: parsed,
    });
  }

  const fallbackMsg =
    typeof parsed === 'string' && parsed.trim().length > 0
      ? parsed.trim().slice(0, 300)
      : `Request failed with status ${response.status} ${response.statusText}`;

  return new ApiError({
    status: response.status,
    code: `HTTP_${response.status}`,
    message: fallbackMsg,
    correlationId,
    rawBody: parsed,
  });
}

function buildBaseHeaders(extra?: Record<string, string>): Headers {
  const headers = new Headers(extra);
  const actor = actorIdProvider().trim() || DEFAULT_ACTOR_ID;
  headers.set('X-Actor-Id', actor);
  if (!headers.has('X-Correlation-Id')) {
    headers.set('X-Correlation-Id', createClientUuid());
  }
  return headers;
}

async function requestJson<T>(
  url: string,
  init?: RequestInit & { extraHeaders?: Record<string, string> }
): Promise<T> {
  const headers = buildBaseHeaders(init?.extraHeaders);
  if (init?.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      headers,
    });
  } catch (err) {
    const message =
      err instanceof Error
        ? `Network error: ${err.message}. Verify the API service is running.`
        : 'Network error communicating with the pricing API.';
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message,
    });
  }

  if (!response.ok) {
    throw await parseApiError(response);
  }

  return (await response.json()) as T;
}

function isPaginatedJobsResponse(value: unknown): value is PaginatedJobsResponse {
  return (
    isRecord(value) &&
    Array.isArray(value.items) &&
    typeof value.total === 'number' &&
    typeof value.page === 'number'
  );
}

function isStoreListResponse(value: unknown): value is StoreListResponse {
  return isRecord(value) && Array.isArray(value.items);
}

/** Resolves the canonical job identifier from an upload ACK payload. */
export function resolveUploadedJobId(payload: UploadFeedResponse): string {
  const candidate = payload.job_id ?? payload.id;
  if (!candidate || candidate.trim().length === 0) {
    throw new ApiError({
      status: 500,
      code: 'INVALID_UPLOAD_RESPONSE',
      message: 'Upload succeeded, but the server response did not include a job ID.',
      rawBody: payload,
    });
  }
  return candidate;
}

export const pricingApi = {
  /** GET /health */
  async getHealth(signal?: AbortSignal): Promise<HealthResponse> {
    return requestJson<HealthResponse>(HEALTH_URL, { method: 'GET', signal });
  },

  /** POST /api/v1/feeds/upload */
  async uploadFeed(
    file: File,
    options?: { idempotencyKey?: string; signal?: AbortSignal }
  ): Promise<UploadFeedResponse> {
    const formData = new FormData();
    formData.append('file', file, file.name);

    const extraHeaders: Record<string, string> = {};
    const key = options?.idempotencyKey?.trim();
    if (key) {
      extraHeaders['Idempotency-Key'] = key;
    }

    return requestJson<UploadFeedResponse>(`${API_BASE_URL}/feeds/upload`, {
      method: 'POST',
      body: formData,
      extraHeaders,
      signal: options?.signal,
    });
  },

  /** GET /api/v1/feeds/jobs */
  async listFeedJobs(
    params?: { page?: number; page_size?: number },
    signal?: AbortSignal
  ): Promise<PaginatedJobsResponse> {
    const search = new URLSearchParams();
    const page = params?.page ?? 1;
    const pageSize = params?.page_size ?? 15;
    search.set('page', String(page));
    search.set('page_size', String(pageSize));

    const payload = await requestJson<PaginatedJobsResponse | IngestionJobSummary[]>(
      `${API_BASE_URL}/feeds/jobs?${search.toString()}`,
      { method: 'GET', signal }
    );

    if (isPaginatedJobsResponse(payload)) {
      return payload;
    }

    if (Array.isArray(payload)) {
      return {
        items: payload,
        total: payload.length,
        page,
        page_size: pageSize,
        total_pages: payload.length > 0 ? 1 : 0,
      };
    }

    return {
      items: [],
      total: 0,
      page,
      page_size: pageSize,
      total_pages: 0,
    };
  },

  /** GET /api/v1/feeds/jobs/{job_id}?error_limit=500 */
  async getFeedJobDetail(
    jobId: string,
    errorLimit = 500,
    signal?: AbortSignal
  ): Promise<IngestionJobDetail> {
    const clamped = Math.min(2000, Math.max(1, Math.floor(errorLimit)));
    return requestJson<IngestionJobDetail>(
      `${API_BASE_URL}/feeds/jobs/${encodeURIComponent(jobId)}?error_limit=${clamped}`,
      { method: 'GET', signal }
    );
  },

  /** GET /api/v1/prices */
  async searchPrices(
    params: PriceSearchParams,
    signal?: AbortSignal
  ): Promise<PaginatedPricesResponse> {
    const search = new URLSearchParams();

    if (params.store_id?.trim()) search.set('store_id', params.store_id.trim());
    if (params.sku?.trim()) search.set('sku', params.sku.trim());
    if (params.product_name?.trim()) search.set('product_name', params.product_name.trim());
    if (params.currency_code?.trim()) {
      search.set('currency_code', params.currency_code.trim().toUpperCase());
    }
    if (params.date_from?.trim()) search.set('date_from', params.date_from.trim());
    if (params.date_to?.trim()) search.set('date_to', params.date_to.trim());
    if (params.min_price?.trim()) search.set('min_price', params.min_price.trim());
    if (params.max_price?.trim()) search.set('max_price', params.max_price.trim());

    search.set('sort_by', params.sort_by);
    search.set('sort_order', params.sort_order);
    search.set('page', String(params.page));
    search.set('page_size', String(params.page_size));

    return requestJson<PaginatedPricesResponse>(
      `${API_BASE_URL}/prices?${search.toString()}`,
      { method: 'GET', signal }
    );
  },

  /** GET /api/v1/prices/{record_id} */
  async getPriceById(recordId: string, signal?: AbortSignal): Promise<PriceRecord> {
    return requestJson<PriceRecord>(
      `${API_BASE_URL}/prices/${encodeURIComponent(recordId)}`,
      { method: 'GET', signal }
    );
  },

  /** PUT /api/v1/prices/{record_id} (throws PriceConflictError on HTTP 409) */
  async updatePrice(
    recordId: string,
    payload: UpdatePriceRequest,
    signal?: AbortSignal
  ): Promise<PriceRecord> {
    const body: UpdatePriceRequest = {
      product_name: payload.product_name.trim(),
      price: payload.price.trim(),
      version: payload.version,
      source: payload.source ?? 'MANUAL_UI',
      ...(payload.change_reason?.trim()
        ? { change_reason: payload.change_reason.trim() }
        : { change_reason: null }),
    };

    return requestJson<PriceRecord>(
      `${API_BASE_URL}/prices/${encodeURIComponent(recordId)}`,
      {
        method: 'PUT',
        body: JSON.stringify(body),
        signal,
      }
    );
  },

  /** GET /api/v1/prices/{record_id}/audit?limit=100 */
  async getPriceAuditHistory(
    recordId: string,
    limit = 100,
    signal?: AbortSignal
  ): Promise<PriceAuditHistoryResponse> {
    const clamped = Math.min(500, Math.max(1, Math.floor(limit)));
    return requestJson<PriceAuditHistoryResponse>(
      `${API_BASE_URL}/prices/${encodeURIComponent(recordId)}/audit?limit=${clamped}`,
      { method: 'GET', signal }
    );
  },

  /** GET /api/v1/stores */
  async listStores(signal?: AbortSignal): Promise<StoreRecord[]> {
    const payload = await requestJson<StoreListResponse | StoreRecord[]>(
      `${API_BASE_URL}/stores`,
      { method: 'GET', signal }
    );
    if (Array.isArray(payload)) {
      return payload;
    }
    if (isStoreListResponse(payload)) {
      return payload.items;
    }
    return [];
  },
};

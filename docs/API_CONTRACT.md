# Compact JSON API Contract Summary

**Base URL:** `http://localhost:8000` (or `/api/v1` via Nginx reverse proxy)

**Global Optional Request Headers:**

* `X-Actor-Id`: operator email/ID recorded in `last_modified_by`, `uploaded_by`, and `price_audit_logs.changed_by` (defaults to `regional-analyst@globalretail.com`).

* `X-Correlation-Id`: optional trace ID echoed back in response header `X-Correlation-Id`.

### 1. `GET /health`

* **200 OK** (or **503 Service Unavailable** if DB unreachable):

```
{
  "status": "ok",
  "database": "connected",
  "version": "1.0.0",
  "timestamp": "2026-12-17T11:15:00.000000Z"
}

```

### 2. `POST /api/v1/feeds/upload`

* **Content-Type:** `multipart/form-data`

* **Form field:** `file` (`.csv`, UTF-8/UTF-8-BOM, max 50 MB, headers: `Store ID`, `SKU`, `Product Name`, `Price`, `Date`)

* **Optional Header:** `Idempotency-Key` (max 128 chars)

* **202 Accepted:**

```
{
  "job_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "PENDING",
  "filename": "sample_pricing_feed.csv",
  "file_checksum": "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
  "idempotency_key": null,
  "replayed": false,
  "message": "Pricing feed accepted for asynchronous chunked ingestion."
}

```

* **Errors:** `400` (invalid extension/empty/missing headers), `413` (>50 MB), `415` (unsupported MIME).

### 3. `GET /api/v1/feeds/jobs`

* **Query Params:** `page` (default `1`, `>=1`), `page_size` (default `20`, `1..100`)

* **200 OK:**

```
{
  "items": [
    {
      "id": "550e8400-e29b-41d4-a716-446655440000",
      "filename": "sample_pricing_feed.csv",
      "file_checksum": "a1b2c3...",
      "idempotency_key": null,
      "status": "PARTIAL_SUCCESS",
      "total_rows": 100,
      "processed_rows": 100,
      "inserted_rows": 92,
      "updated_rows": 5,
      "failed_rows": 3,
      "uploaded_by": "regional-analyst@globalretail.com",
      "error_summary": "Completed with partial success: 97 valid row(s) processed and 3 row(s) failed validation.",
      "created_at": "2026-12-17T11:15:00Z",
      "started_at": "2026-12-17T11:15:00Z",
      "completed_at": "2026-12-17T11:15:01Z"
    }
  ],
  "total": 1,
  "page": 1,
  "page_size": 20,
  "total_pages": 1
}

```

* **`status` enum:** `"PENDING" | "PROCESSING" | "COMPLETED" | "PARTIAL_SUCCESS" | "FAILED"`

### 4. `GET /api/v1/feeds/jobs/{job_id}`

* **Query Params:** `error_limit` (default `500`, `1..2000`)

* **200 OK:** Same fields as job summary plus:

```
{
  "errors": [
    {
      "id": 1,
      "row_number": 4,
      "column_name": "Price",
      "raw_value": "-5.00",
      "error_message": "Price must be greater than or equal to 0.00.",
      "raw_row": {
        "Store ID": "STR-US-001",
        "SKU": "SKU-2002",
        "Product Name": "Espresso Beans",
        "Price": "-5.00",
        "Date": "2026-12-05"
      },
      "created_at": "2026-12-17T11:15:01Z"
    }
  ],
  "errors_total": 1,
  "errors_truncated": false
}

```

* **Errors:** `404` (`ErrorResponse`).

### 5. `GET /api/v1/prices`

* **Query Params:**

  * `store_id` (exact), `sku` (exact), `product_name` (case-insensitive substring), `currency_code` (3-char ISO)

  * `date_from` (`YYYY-MM-DD`), `date_to` (`YYYY-MM-DD`)

  * `min_price` (decimal `>= 0`), `max_price` (decimal `>= 0`)

  * `sort_by`: `"effective_date" | "price" | "store_id" | "sku" | "product_name" | "updated_at" | "created_at"` (default `"effective_date"`)

  * `sort_order`: `"asc" | "desc"` (default `"desc"`)

  * `page` (default `1`, `>=1`), `page_size` (default `20`, `1..100`)

* **200 OK:**

```
{
  "items": [
    {
      "id": "8f14e45f-ea9a-4c30-a91e-111111111111",
      "store_id": "STR-US-001",
      "sku": "SKU-A1",
      "product_name": "Alpine Espresso Roast 500g",
      "price": "14.99",
      "currency_code": "USD",
      "effective_date": "2026-12-01",
      "version": 1,
      "last_modified_by": "nightly-erp@globalretail.com",
      "last_source": "CSV_FEED",
      "created_at": "2026-12-17T11:15:01Z",
      "updated_at": "2026-12-17T11:15:01Z"
    }
  ],
  "total": 1,
  "page": 1,
  "page_size": 20,
  "total_pages": 1
}

```

> **Note:** Monetary `price` fields are serialized as exact fixed-precision decimal strings (`"14.99"`) to avoid IEEE-754 floating-point drift in JS/TS.

### 6. `GET /api/v1/prices/{record_id}`

* **200 OK:** Single `PriceRecordResponse` object (same shape as an item in `GET /api/v1/prices`).

* **404 Not Found:** `ErrorResponse`.

### 7. `PUT /api/v1/prices/{record_id}`

* **Request Body:**

```
{
  "product_name": "Alpine Espresso Roast 500g (Holiday Edition)",
  "price": "13.49",
  "version": 1,
  "change_reason": "Weekend regional promotion override",
  "source": "MANUAL_UI"
}

```

* `source` optional, defaults to `"MANUAL_UI"` (`"CSV_FEED" | "MANUAL_UI" | "API"`).

* **200 OK:** Updated `PriceRecordResponse` (with `version` incremented by 1).

* **409 Conflict** (`PriceConflictErrorResponse`):

```
{
  "code": "VERSION_CONFLICT",
  "message": "Record has been modified by 'analyst-alice@globalretail.com' (expected version 1, current server version is 2). Refresh the record before saving again.",
  "expected_version": 1,
  "current_version": 2,
  "latest_record": {
    "id": "8f14e45f-ea9a-4c30-a91e-111111111111",
    "store_id": "STR-US-001",
    "sku": "SKU-A1",
    "product_name": "Alpine Espresso Roast 500g (Holiday Edition)",
    "price": "13.49",
    "currency_code": "USD",
    "effective_date": "2026-12-01",
    "version": 2,
    "last_modified_by": "analyst-alice@globalretail.com",
    "last_source": "MANUAL_UI",
    "created_at": "2026-12-17T11:15:01Z",
    "updated_at": "2026-12-17T11:18:22Z"
  }
}

```

* **404 / 422:** Standard `ErrorResponse`.

### 8. `GET /api/v1/prices/{record_id}/audit`

* **Query Params:** `limit` (default `100`, `1..500`)

* **200 OK:**

```
{
  "price_record_id": "8f14e45f-ea9a-4c30-a91e-111111111111",
  "items": [
    {
      "id": 2,
      "price_record_id": "8f14e45f-ea9a-4c30-a91e-111111111111",
      "store_id": "STR-US-001",
      "sku": "SKU-A1",
      "effective_date": "2026-12-01",
      "action": "UPDATE",
      "source": "MANUAL_UI",
      "changed_by": "analyst-alice@globalretail.com",
      "job_id": null,
      "previous_product_name": "Alpine Espresso Roast 500g",
      "new_product_name": "Alpine Espresso Roast 500g (Holiday Edition)",
      "previous_price": "14.99",
      "new_price": "13.49",
      "currency_code": "USD",
      "previous_version": 1,
      "new_version": 2,
      "change_reason": "Weekend regional promotion override",
      "changed_at": "2026-12-17T11:18:22Z"
    }
  ],
  "total": 1
}

```

* **`action` enum:** `"CREATE" | "UPDATE" | "CSV_INSERT" | "CSV_UPDATE"`

### 9. `GET /api/v1/stores`

* **Query Params:** `active_only` (default `true`)

* **200 OK:**

```
{
  "items": [
    {
      "store_id": "STR-US-001",
      "store_name": "New York Fifth Avenue Flagship",
      "country_code": "US",
      "region_code": "NA",
      "currency_code": "USD",
      "timezone": "America/New_York",
      "is_active": true,
      "created_at": "2026-12-17T11:10:00Z",
      "updated_at": "2026-12-17T11:10:00Z"
    }
  ],
  "total": 1
}

```

### Standard Error Shape (`400`, `404`, `413`, `415`, `422`, `500`)

```
{
  "code": "INVALID_QUERY_PARAMETER",
  "message": "date_from must be less than or equal to date_to.",
  "detail": null
}

```
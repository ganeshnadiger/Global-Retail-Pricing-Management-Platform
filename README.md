# Global Retail Pricing Management Platform

An enterprise-grade, full-stack pricing ingestion, search, governance, and audit platform designed for a global retail chain operating **Multiple stores across multiple countries**.

---

## Executive Summary

Global retail chains ingest thousands of daily store-level price feeds while regional analysts simultaneously execute targeted price overrides and promotional adjustments. Silent overwrites, floating-point rounding drift, out-of-memory file uploads, and missing audit trails directly cause margin erosion and regulatory non-compliance.

This repository delivers both:
1. **Enterprise System Architecture (Deliverables 1–5):** Documented in full inside [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (C4 Level 1 & Level 2 diagrams, six formal Architectural Decision Records, capacity estimation, NFR control matrix, assumptions, and PostgreSQL 17 DDL/partitioning blueprint), with endpoint schemas in [`docs/API_CONTRACT.md`](docs/API_CONTRACT.md).
2. **Production-Style Local Reference Stack (Deliverable 6):** A zero-placeholder, containerized application powered by **React 19 + TypeScript + Tailwind CSS**, **Python 3.12 + FastAPI + SQLAlchemy 2.0 (async)**, and **PostgreSQL 17**, orchestrated via **Docker Compose** with automated `pytest` integration tests and multi-country sample CSV feeds.

### Core Capabilities
- **Streaming Asynchronous CSV Ingestion (`POST /api/v1/feeds/upload`):** 64 KB disk-spooled streaming, SHA-256 checksum & `Idempotency-Key` replay protection, chunked bulk PostgreSQL upserts (`INSERT ... ON CONFLICT DO UPDATE`), intra-chunk last-row-wins deduplication, CSV formula-injection neutralization, and **partial-success** row-level error tracking with formula-safe `.csv` error report export.
- **Multi-Criteria Search & Governance (`GET /api/v1/prices`):** Exact `NUMERIC(12, 2)` monetary precision, composite B-tree and `pg_trgm` GIN trigram indexes for sub-50ms substring product searches, server-side sorting, and bounded pagination.
- **Optimistic Concurrency Control (`PUT /api/v1/prices/{id}`):** Integer `version` enforcement returning structured `HTTP 409 Conflict` payloads (with the latest server state) on stale edits, paired with a one-click **"Reload Latest Record"** recovery flow in the UI.
- **Transactional Immutable Audit Trail (`GET /api/v1/prices/{id}/audit`):** Every CSV insertion, CSV price update, and manual UI override is atomically recorded in `price_audit_logs` within the same database transaction.

---

## Quick Start

### Prerequisites
- Docker Engine 24+ and Docker Compose v2 (`docker compose version`)
- *(Optional for local non-Docker dev)* Python 3.12+ and Node.js 22+

### 1. Configure & Launch the Stack

```bash
# 1. Copy environment defaults (works out of the box)
cp .env.example .env

# 2. Build and start PostgreSQL 17, FastAPI Backend, and Nginx + React 19 Frontend
docker compose up --build
```

Wait until all three containers report `healthy` (`docker compose ps`).

| Service | Local URL | Notes |
| --- | --- | --- |
| **Web Console (SPA)** | `http://localhost:3000` | Nginx reverse-proxies `/api/*` and `/health` to Backend (zero CORS issues) |
| **FastAPI OpenAPI Docs** | `http://localhost:8000/docs` | Interactive Swagger UI for all v1 endpoints |
| **API Healthcheck** | `http://localhost:8000/health` | Verifies live PostgreSQL 17 connectivity |
| **PostgreSQL 17** | `localhost:5432` | DB: `retail_pricing`, User: `pricing_user`, Pass: `pricing_password` |

### 2. Run the Automated Test Suite (`pytest`)

Execute the async integration test suite directly inside the running backend container against PostgreSQL 17:

```bash
docker compose exec backend pytest -v
```

*(Alternatively, run locally against the exposed Docker PostgreSQL port:)*

```bash
cd backend
python -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
DATABASE_URL=postgresql+asyncpg://pricing_user:pricing_password@localhost:5432/retail_pricing pytest -v
```

The test suite verifies:
- Valid multi-country CSV ingestion & idempotent re-uploads
- Malformed/partial-error CSV ingestion (negative price, non-numeric price, bad date, missing fields, formula injection, duplicate keys within a file)
- Multi-criteria search, partial `product_name` filtering, sorting, and pagination
- Optimistic locking edit success + immutable `price_audit_logs` verification
- Stale-version `HTTP 409 Conflict` rejection with `latest_record` payload

### 3. Test with Both Sample CSV Feeds

Two realistic datasets are provided in `sample_data/`:
- `sample_data/sample_pricing_feed.csv` - **25 valid multi-country rows** (`US-0001`, `UK-0142`, `IN-0890`, `DE-0305`, `JP-0512`, `CA-0210`, `AU-0404`, including UTF-8 umlauts).
- `sample_data/sample_with_errors.csv` - **10 mixed rows** combining valid records, an intra-file duplicate key (last-row-wins upsert verification), a negative price (`-4.50`), a non-numeric price (`FREE_PROMO`), an ambiguous US/EU date (`12/15/2026`), an impossible calendar date (`2026-02-30`), a missing SKU, and a CSV formula-injection string (`=SUM(A1)`).

You can upload them via the **Upload Pricing Feed** tab in the Web UI (`http://localhost:3000`) or via `curl`:

```bash
# Upload the 25-row valid feed
curl -X POST "http://localhost:8000/api/v1/feeds/upload" \
  -H "X-Actor-Id: nightly-erp@globalretail.com" \
  -F "file=@sample_data/sample_pricing_feed.csv"

# Upload the 10-row mixed error feed (partial success demo)
curl -X POST "http://localhost:8000/api/v1/feeds/upload" \
  -H "X-Actor-Id: store-ops-eu@globalretail.com" \
  -F "file=@sample_data/sample_with_errors.csv"

# Poll a job by ID (replace <JOB_ID> from the 202 response)
curl "http://localhost:8000/api/v1/feeds/jobs/<JOB_ID>"

# Search multi-criteria pricing records
curl "http://localhost:8000/api/v1/prices?store_id=US-0001&product_name=Espresso&page=1&page_size=20"
```

---

## Context Diagram

The Global Retail Pricing Management Platform acts as the system of record for store-level pricing across Multiple retail locations, bridging automated ERP/POS feeds, regional pricing teams, and downstream point-of-sale synchronization.

![Context Diagram](<docs/Context Diagram.png>)

| Boundary Interaction | Protocol / Interface | Security Control | Purpose |
| --- | --- | --- | --- |
| **Users -> Platform SPA** | HTTPS (TLS 1.3) | OIDC PKCE + WAF + CSP | Interactive CSV upload, multi-criteria price search, versioned edits, audit review |
| **ERP / POS -> Platform** | HTTPS REST / Presigned PUT | mTLS / OAuth2 Client Credentials + `Idempotency-Key` | Scheduled regional & store-level price feed delivery |
| **Platform -> Enterprise IdP** | OIDC / JWKS | Signed JWTs with `country_scope` & `role` claims | Centralized authentication and regional RBAC enforcement |
| **Platform -> Object Storage** | S3 / Azure Blob API | KMS SSE encryption + short-lived presigned URLs | Durable landing zone for large CSV feeds and cold audit archival |
| **Platform -> Downstream POS** | Event Stream (Kafka / Service Bus) | Schema Registry + Outbox pattern | Reliable fan-out of price deltas to Multiple store registers and Electronic Shelf Labels (ESLs) |
| **Platform -> Observability** | OTLP / gRPC | Private VPC link + PII scrubbing | Distributed tracing, RED metrics, and compliance alerting |

---

## Solution Architecture

### Target Production Cloud Architecture (Multiple Global Stores)

![Solution Architecture](<docs/Solution Architecture.png>)

### Local Reference Implementation (Docker Compose)

![Local Reference Implementation](<docs/Local Implementation.png>)


### Local Implementation vs. Multiple Store Production Target

| Architectural Concern | Local Reference Implementation (Docker Compose) | Multiple Store Production Target | Abstraction Boundary |
| --- | --- | --- | --- |
| **SPA Delivery & Edge** | Non-root Nginx container serving Vite production bundle + `/api/` reverse proxy | Global CDN (CloudFront / Azure Front Door) + WAF + API Gateway | `VITE_API_BASE_URL` + reverse proxy config |
| **CSV Ingestion Queue** | FastAPI `BackgroundTasks` dispatching to `CSVIngestionService` with persistent `ingestion_jobs` state | Presigned S3/Blob upload -> Event Notification -> Kafka / Azure Service Bus -> Autoscaled Worker Pods + DLQ | Service-layer job dispatcher interface |
| **File Storage** | Spooled temporary volume (`/tmp/pricing_uploads`) streamed in 64 KB chunks | Object Storage (S3 / ADLS Gen2) with KMS SSE encryption & lifecycle rules | Stream reader file abstraction |
| **Database Layer** | Single PostgreSQL 17 container with `NUMERIC(12,2)`, `pg_trgm`, composite indexes, and partitioning-ready natural key | Multi-AZ PostgreSQL 17 Primary + Regional Read Replicas + PgBouncer + Monthly `RANGE` partitioning (`pg_partman`) | SQLAlchemy 2.0 async session dependency (`write` vs `read`) |
| **Caching & Polling** | Direct indexed PostgreSQL reads + TanStack Query smart polling (stops on terminal job state) | Redis Cluster caching hot job status (TTL 5s), store master (TTL 10m), and distributed rate limits | Service-layer cache adapter |
| **Identity & RBAC** | Configurable `X-Actor-Id` header defaulting to authenticated operator context | OIDC/JWT validation at API Gateway enforcing `role` and `allowed_countries` claims | FastAPI `get_current_actor` dependency |
| **Audit & Downstream Sync** | Transactional writes to `price_audit_logs` within the same DB transaction | `price_audit_logs` + Debezium WAL CDC streaming verified deltas to Kafka for POS/ESL fan-out | Single-transaction write eliminates dual-write drift |

---

## Assumptions & Data Model

### Key Functional & Operational Assumptions
1. **Canonical CSV Schema:** Uploads contain five headers (matched case-insensitively with whitespace trimming): `Store ID`, `SKU`, `Product Name`, `Price`, `Date`.
2. **ISO 8601 Dates Only:** `Date` must follow `YYYY-MM-DD`. Ambiguous regional formats (e.g., `12/15/2026` or `03/04/2026`) are rejected with row-level errors to eliminate US (`MM/DD`) vs. EU (`DD/MM`) ambiguity.
3. **UTF-8 Encoding:** CSV files support UTF-8 (with or without BOM) for multi-country product descriptions (`Café`, `Münchener`, `東京`).
4. **Upsert & Deduplication Semantics:** Natural key is `(store_id, sku, effective_date)`. Duplicate keys within the same CSV resolve via **last-row-wins**. Re-uploading unchanged records is a safe no-op that preserves `version` and avoids audit-log noise.
5. **Store Master Auto-Provisioning (Local Demo vs. Production):** PostgreSQL seeds multi-country reference stores on startup. Locally (`STRICT_STORE_VALIDATION=false`), unrecognized `Store ID` values are automatically registered with default metadata so evaluators can test arbitrary store codes immediately; production sets `STRICT_STORE_VALIDATION=true` to enforce strict ERP Store Master validation.
6. **Authentication Boundary:** Production enforces OIDC/JWT claims at the API Gateway. Locally, actor identity is passed cleanly via the `X-Actor-Id` header (switchable in the SPA header bar) to demonstrate multi-user audit trails and `409 Conflict` handling without external IdP setup.

### Core PostgreSQL 17 Tables (`backend/app/db/init.sql`)
- `stores` - Multi-country store master (`store_id`, `country_code`, `region_code`, `currency_code`, `timezone`).
- `ingestion_jobs` - Async CSV job tracker (`PENDING`, `PROCESSING`, `COMPLETED`, `PARTIAL_SUCCESS`, `FAILED`, row counters, `file_checksum`, `idempotency_key`).
- `ingestion_job_errors` - Granular row-level validation failures (`row_number`, `column_name`, `raw_value`, `error_message`, `raw_row` JSONB).
- `price_records` - Core pricing catalog with `NUMERIC(12, 2)` price, `UNIQUE (store_id, sku, effective_date)`, integer `version` optimistic lock, composite B-tree indexes, and `pg_trgm` GIN index on `LOWER(product_name)`.
- `price_audit_logs` - Append-only audit trail linked to `price_records` and `ingestion_jobs` capturing before/after prices, names, versions, source, actor, reason, and UTC timestamp.

### Production Partitioning Blueprint (1B+ Historical Rows)
Because `effective_date` is already part of the natural unique key `(store_id, sku, effective_date)`, `price_records` transitions cleanly to declarative monthly `RANGE (effective_date)` partitioning (automated via `pg_partman`) without changing application queries or upsert conflict targets:

```sql
CREATE TABLE price_records_partitioned (
    id                UUID           NOT NULL DEFAULT gen_random_uuid(),
    store_id          VARCHAR(32)    NOT NULL REFERENCES stores(store_id),
    sku               VARCHAR(64)    NOT NULL,
    product_name      VARCHAR(255)   NOT NULL,
    price             NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    currency_code     CHAR(3)        NOT NULL,
    effective_date    DATE           NOT NULL,
    version           INTEGER        NOT NULL DEFAULT 1,
    last_modified_by  VARCHAR(128)   NOT NULL,
    last_source       VARCHAR(32)    NOT NULL,
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    PRIMARY KEY (id, effective_date),
    CONSTRAINT uq_price_records_part_natural_key UNIQUE (store_id, sku, effective_date)
) PARTITION BY RANGE (effective_date);
```

---

## API Reference Summary

| Method | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/health` | Service & PostgreSQL 17 connectivity check (`200` / `503`) |
| `POST` | `/api/v1/feeds/upload` | Streaming multipart CSV upload -> `202 Accepted` with `job_id` |
| `GET` | `/api/v1/feeds/jobs` | Paginated list of recent CSV ingestion jobs |
| `GET` | `/api/v1/feeds/jobs/{job_id}` | Job status, counters, and row-level validation errors (`?error_limit=500`) |
| `GET` | `/api/v1/prices` | Multi-criteria filtered, sorted, paginated price search |
| `GET` | `/api/v1/prices/{record_id}` | Fetch a single pricing record by UUID |
| `PUT` | `/api/v1/prices/{record_id}` | Optimistically locked price/name update (`version` required; `409 Conflict` on mismatch) |
| `GET` | `/api/v1/prices/{record_id}/audit` | Chronological immutable audit trail for a pricing record |
| `GET` | `/api/v1/stores` | Reference list of active stores and currencies |

---

## Repository Structure

```text
retail-pricing-platform/
├── .env.example
├── .gitignore
├── docker-compose.yml
├── README.md
├── docs/
│   ├── app_screenshots/
│   ├── ARCHITECTURE.md                  # Deliverables 1–5, ADRs, NFRs, DDL & partitioning
│   ├── API_CONTRACT.md                  # Complete REST API schemas & error contracts
│   ├── Context Diagram.png              # C4 Level 1 rendered diagram
│   ├── Solution Architecture.png        # C4 Level 2 production architecture diagram
│   └── Local Implementation.png         # Local Docker Compose topology diagram
├── sample_data/
│   ├── sample_pricing_feed.csv          # 25 valid multi-country rows
│   └── sample_with_errors.csv           # 10 mixed valid + edge-case rows
├── backend/
│   ├── Dockerfile                       # Multi-stage Python 3.12 non-root image
│   ├── requirements.txt
│   ├── pytest.ini
│   ├── app/
│   │   ├── main.py                      # FastAPI factory, CORS, logging, lifespan
│   │   ├── core/                        # Config, async DB engine, security/sanitizers
│   │   ├── db/                          # init.sql DDL + idempotent multi-country seeder
│   │   ├── models/                      # SQLAlchemy 2.0 ORM models
│   │   ├── schemas/                     # Pydantic v2 contracts & 409 Conflict schema
│   │   ├── repositories/                # Async search, batch upsert, job persistence
│   │   ├── services/                    # Streaming CSV ingestion & pricing services
│   │   └── api/                         # /health and /api/v1 routers
│   └── tests/                           # Async pytest integration suite
└── frontend/
    ├── Dockerfile                       # Multi-stage Node 22 -> non-root Nginx image
    ├── nginx.conf                       # SPA fallback + streaming /api & /health proxy
    ├── package.json
    ├── vite.config.ts
    └── src/                             # React 19 + TypeScript + Tailwind CSS v4 SPA
```

---

## Application Screenshots

### 1. CSV Feed Upload & Partial-Success Validation
Drag-and-drop upload with live background job polling, inserted/updated/failed counters, row-level validation errors, and downloadable error CSV reports.
![CSV Upload and Job Success](<docs/app_screenshots/J.png>)
![CSV Upload and Job Error and Success](<docs/app_screenshots/C.png>)

### 2. Multi-Criteria Price Search & Multi-Currency Grid
Server-side filtering across Store ID, SKU, Product Name, Date Range, and Price Range with localized currency formatting (`USD`, `GBP`, `EUR`, `INR`, `JPY`).
![Price Search Dashboard](<docs/app_screenshots/M.png>)
![Price Search Dashboard](docs/app_screenshots/N.png)

### 3. Versioned Edit Modal & Optimistic Locking (`409 Conflict`)
Prevents silent overwrites between concurrent operators or ERP feeds by displaying the latest server record with a one-click reload action.
![Edit Price](<docs/app_screenshots/H.png>)
![Edit Price and Conflict Handling](<docs/app_screenshots/I.png>)

### 4. Immutable Audit History Drawer
Chronological timeline showing old-to-new price diffs, operator identity (`X-Actor-Id`), change reason, and source (`CSV_FEED` vs. `MANUAL_UI`).
![Audit History Drawer](docs/app_screenshots/L.png)

---
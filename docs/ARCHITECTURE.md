# Phase 1: Enterprise Architecture, Design Decisions, NFR (Non-Functional Requirement) Analysis & Data Model

> **Reading Guide:** To keep architecture diagrams crisp and readable, Mermaid nodes use standard industry acronyms (`SPA`, `OIDC`, `WAF`, `CDC`, `DLQ`, etc.). Every acronym is expanded in full in the accompanying tables and prose.

---

## 1. Context Diagram — C4 (Context, Containers, Components, and Code) Level 1

The Global Retail Pricing Management Platform serves as the system of record for store-level pricing across Multiple retail locations, bridging automated ERP (Enterprise Resource Planning) and POS (Point of Sale) feeds, regional pricing operations, and downstream POS (Point of Sale) synchronization.

```mermaid
flowchart TB
    %% Actors
    StoreOps["<b>Store Ops</b><br/>(Person)<br/>Uploads store CSV feeds &<br/>verifies local prices"]
    PricingAnalyst["<b>Regional Pricing Analyst</b><br/>(Person)<br/>Searches multi-store prices,<br/>overrides & reviews audits"]
    ERP["<b>Automated ERP / POS Feeds</b><br/>(External System)<br/>Scheduled nightly & promo<br/>CSV price drops"]

    %% Core System
    Platform["<b>Retail Pricing Management Platform</b><br/>(Software System)<br/>Ingests, validates, stores, searches,<br/>edits & audits global retail prices"]

    %% External Systems
    IdP["<b>Enterprise SSO / IdP</b><br/>(External System)<br/>OIDC / SAML 2.0 AuthN &<br/>Country/Store RBAC Claims"]
    ObjStore["<b>Cloud Object Storage</b><br/>(External System)<br/>Raw CSV Landing Zone &<br/>Error/Audit Archives"]
    DownstreamPOS["<b>Downstream POS & E-Commerce</b><br/>(External System)<br/>Multiple Store Registers, ESLs<br/>& Online Catalogs"]
    Obs["<b>Observability & SIEM</b><br/>(External System)<br/>OpenTelemetry, Metrics,<br/>Traces & Security Logs"]

    %% Relationships
    StoreOps -->|"CSV uploads, search & edits<br/>(HTTPS / SPA)"| Platform
    PricingAnalyst -->|"Multi-criteria search & audit<br/>(HTTPS / SPA)"| Platform
    ERP -->|"Batch CSV feeds<br/>(HTTPS API / SFTP)"| Platform

    Platform -->|"AuthN & JWT validation<br/>(OIDC)"| IdP
    Platform -->|"Raw CSVs & error reports<br/>(S3 / Blob API)"| ObjStore
    Platform -->|"Verified price delta events<br/>(Kafka / Event Bus)"| DownstreamPOS
    Platform -->|"Logs, traces & metrics<br/>(OTLP)"| Obs

    classDef person fill:#08427B,stroke:#052E56,color:#FFFFFF
    classDef system fill:#1168BD,stroke:#0B4884,color:#FFFFFF
    classDef external fill:#6B7280,stroke:#374151,color:#FFFFFF

    class StoreOps,PricingAnalyst person
    class Platform system
    class ERP,IdP,ObjStore,DownstreamPOS,Obs external
```

| Boundary Interaction | Protocol / Interface | Security Control | Purpose |
| :--- | :--- | :--- | :--- |
| **Users -> Platform SPA (Single Page Application)** | HTTPS (Hypertext Transfer Protocol Secure) with TLS (Transport Layer Security) 1.3 | OIDC (OpenID Connect) PKCE (Proof Key for Code Exchange) + WAF (Web Application Firewall) + CSP (Content Security Policy) | Interactive CSV (Comma-Separated Values) upload, multi-criteria price search, versioned edits, and audit review |
| **ERP (Enterprise Resource Planning) / POS (Point of Sale) -> Platform** | HTTPS (Hypertext Transfer Protocol Secure) REST (Representational State Transfer) / Presigned HTTP (Hypertext Transfer Protocol) PUT (upload method) | mTLS (Mutual Transport Layer Security) / OAuth2 (Open Authorization 2.0) Client Credentials + `Idempotency-Key` | Scheduled regional and store-level price feed delivery |
| **Platform -> Enterprise IdP (Identity Provider)** | OIDC (OpenID Connect) / JWKS (JSON [JavaScript Object Notation] Web Key Set) | Signed JWTs (JSON [JavaScript Object Notation] Web Tokens) with `country_scope` & `role` claims | Centralized AuthN (Authentication) and regional RBAC (Role-Based Access Control) enforcement |
| **Platform -> Object Storage** | S3 (Simple Storage Service) / Azure Blob API (Application Programming Interface) | KMS (Key Management Service) SSE (Server-Side Encryption) + short-lived presigned URLs (Uniform Resource Locators) | Durable landing zone for large CSV (Comma-Separated Values) feeds and cold audit archival |
| **Platform -> Downstream POS (Point of Sale)** | Event Stream (Apache Kafka / Azure Service Bus) | Schema Registry + Outbox pattern | Reliable fan-out of price deltas to Multiple store registers and ESLs (Electronic Shelf Labels) |
| **Platform -> Observability & SIEM (Security Information and Event Management)** | OTLP (OpenTelemetry Protocol) / gRPC (Google Remote Procedure Call) | Private VPC (Virtual Private Cloud) link + PII (Personally Identifiable Information) scrubbing | Distributed tracing, RED (Rate, Errors, and Duration) metrics, and compliance alerting |

---

## 2. Solution Architecture — C4 (Context, Containers, Components, and Code) Level 2

To make the boundary unmistakable between the **enterprise production blueprint** (designed to satisfy Multiple store global NFRs [Non-Functional Requirements]) and the **locally runnable reference stack** (built and executed via Docker Compose in Phase 2), both views are shown below alongside their exact 1-to-1 mapping.

### 2.1 Target Production Cloud Architecture (Multiple Global Stores)

```mermaid
flowchart TB
    subgraph Edge["Edge & Security Layer"]
        CDN["<b>Global CDN + WAF</b><br/>Static SPA, DDoS,<br/>Geo-Routing, TLS"]
        APIGW["<b>API Gateway</b><br/>JWT Auth, Rate Limits,<br/>Size Guards, Routing"]
    end

    subgraph Frontend["Presentation Layer"]
        SPA["<b>React 19 + TS SPA</b><br/>Upload Dashboard, Search Grid,<br/>Optimistic Edit & Audit Drawer"]
    end

    subgraph Compute["Kubernetes Compute Plane (Multi-AZ)"]
        API["<b>Pricing API Service</b><br/>FastAPI (Python 3.12 Async)<br/>HPA Stateless Pods"]
        Workers["<b>Ingestion Worker Pool</b><br/>Celery / Kafka Consumers<br/>Chunked Streaming Upsert"]
        OutboxRelay["<b>CDC / Outbox Relay</b><br/>Debezium / Event Publisher"]
    end

    subgraph Async["Messaging & Storage Plane"]
        Bucket["<b>Object Storage</b><br/>S3 / ADLS Gen2<br/>Raw Feeds & Error Exports"]
        Broker["<b>Message Broker</b><br/>Kafka / Service Bus<br/>Ingestion Queue + DLQ"]
        Redis["<b>Redis Cluster</b><br/>Query Cache, Job Status,<br/>Idempotency & Rate Limits"]
    end

    subgraph Data["Database Plane (PostgreSQL 17)"]
        PGPrimary[("<b>PostgreSQL 17 Primary</b><br/>Partitioned price_records,<br/>stores, jobs, audit logs")]
        PGReplica[("<b>Read Replicas (Multi-Region)</b><br/>Search Offload, Pagination,<br/>Audit History Reads")]
    end

    subgraph Downstream["External Consumers"]
        POSBus["<b>Downstream POS Sync</b><br/>Store Registers & ESLs"]
        ColdArchive[("<b>WORM Compliance Archive</b><br/>7-Year Audit Retention")]
    end

    CDN --> SPA
    SPA --> APIGW
    CDN --> APIGW
    APIGW --> API

    API -->|"1. Store CSV / Presigned URL"| Bucket
    API -->|"2. Enqueue job"| Broker
    API -->|"3. Edits & job writes"| PGPrimary
    API -->|"4. Search & audit reads"| PGReplica
    API <-->|"Hot cache & polling"| Redis

    Broker -->|"Consume job chunks"| Workers
    Workers -->|"Stream CSV lines"| Bucket
    Workers -->|"Batch UPSERT + Audit<br/>(1k row chunks)"| PGPrimary
    Workers -->|"Update job progress"| Redis

    PGPrimary -->|"Async replication"| PGReplica
    PGPrimary -->|"WAL / Outbox events"| OutboxRelay
    OutboxRelay --> POSBus
    OutboxRelay --> ColdArchive
```

### 2.2 Local Reference Implementation (Docker Compose — Built in Phase 2)

```mermaid
flowchart LR
    Browser["<b>Browser</b><br/>Store Ops & Pricing Analysts<br/>(Upload, Search, Edit, Audit)"]
    Frontend["<b>Frontend Container</b><br/>Nginx + React 19 SPA<br/>(Port 3000 -> /api Proxy)"]
    Backend["<b>Backend Container</b><br/>FastAPI (Python 3.12 Async)<br/>REST API + BackgroundTasks<br/>(Port 8000)"]
    DB[("<b>Database Container</b><br/>PostgreSQL 17<br/>NUMERIC(12,2), pg_trgm,<br/>Jobs & Audit Tables")]

    Browser -->|"HTTP / SPA"| Frontend
    Frontend -->|"/api/v1/* Proxy"| Backend
    Backend -->|"Async SQLAlchemy<br/>(asyncpg)"| DB

    classDef client fill:#08427B,stroke:#052E56,color:#FFFFFF
    classDef app fill:#1168BD,stroke:#0B4884,color:#FFFFFF
    classDef db fill:#1E3A8A,stroke:#172554,color:#FFFFFF

    class Browser client
    class Frontend,Backend app
    class DB db
```

### 2.3 Local Reference Implementation -> Production Cloud Mapping

The locally runnable Docker Compose architecture preserves clean port-and-adapter boundaries so every infrastructure concern upgrades cleanly to cloud-native services without rewriting core domain logic:

| Architectural Concern | Local Reference Implementation (Phase 2) | Production Cloud Target (Multiple Stores) | Abstraction Boundary |
| :--- | :--- | :--- | :--- |
| **SPA (Single Page Application) Delivery & Edge** | Nginx container serving Vite production build + reverse proxy to `/api` | AWS (Amazon Web Services) CloudFront / Azure Front Door CDN (Content Delivery Network) + WAF (Web Application Firewall) + API (Application Programming Interface) Gateway | `VITE_API_BASE_URL` (Uniform Resource Locator) + reverse proxy config (configuration) |
| **CSV (Comma-Separated Values) Ingestion Queue** | FastAPI `BackgroundTasks` dispatching to `IngestionService` with persistent `ingestion_jobs` tracking | Presigned S3 (Simple Storage Service) / ADLS Gen2 (Azure Data Lake Storage Generation 2) upload -> Event Notification -> Kafka / Azure Service Bus -> Autoscales Celery/Worker pods + DLQ (Dead-Letter Queue) | `JobDispatcher` interface (`BackgroundTaskDispatcher` locally -> `BrokerJobDispatcher` in prod [production]) |
| **File Storage** | Spooled temporary local file volume streamed line-by-line | Object Storage (S3 [Simple Storage Service] / Azure Blob) with KMS (Key Management Service) encryption & lifecycle policies | `FeedStorage` abstraction (stream reader interface) |
| **DB (Database) Layer** | Single PostgreSQL 17 container with `NUMERIC(12,2)`, `pg_trgm` (PostgreSQL Trigram Extension), composite indexes, and partitioning-ready natural key | Multi-AZ (Multiple Availability Zones) PostgreSQL 17 Primary + Regional Read Replicas + PgBouncer connection pooling + Monthly `RANGE` partitioning | SQLAlchemy 2.0 async (asynchronous) engine (`write_session` vs `read_session` dependency injection) |
| **Caching & Polling** | Direct PostgreSQL indexed reads + TanStack Query smart polling (`refetchInterval` stops on terminal job state) | Redis Cluster caching hot job status (TTL [Time-To-Live] 5s [seconds]), store metadata (TTL [Time-To-Live] 10m [minutes]), and distributed rate limits | Service-layer cache adapter |
| **Identity & RBAC (Role-Based Access Control)** | Configurable `X-Actor-Id` header defaulting to authenticated operator context | OIDC (OpenID Connect) / JWT (JSON [JavaScript Object Notation] Web Token) validation at API (Application Programming Interface) Gateway with `role` and `allowed_countries` claims enforced in service layer | FastAPI `get_current_actor` dependency |
| **Audit & Downstream Sync (Synchronization)** | Transactional writes to `price_audit_logs` within the same DB (Database) transaction | `price_audit_logs` + Debezium WAL (Write-Ahead Log) CDC (Change Data Capture) streaming price deltas to Kafka for POS (Point of Sale) / ESL (Electronic Shelf Label) sync (synchronization) + WORM (Write-Once-Read-Many) 7-year archive | Transactional write guarantees zero dual-write drift |

---

## 3. Architectural Design Decisions — ADRs (Architectural Decision Records)

### ADR-001 (Architectural Decision Record 001): Relational Schema, Monetary Precision, Natural Upsert (Update or Insert) Key & Partitioning
* **Context:** Retail pricing requires exact financial arithmetic, high-volume idempotent upserts (update-or-insert operations) across Multiple stores, fast multi-criteria filtering (including partial product name search), and scalable multi-year retention.
* **Decision:**
  1. Use PostgreSQL 17 with `NUMERIC(12, 2)` for `price` (supports up to `9,999,999,999.99` across high-denomination currencies like JPY [Japanese Yen], IDR [Indonesian Rupiah], and VND [Vietnamese Dong] with zero floating-point rounding drift) and `CHECK (price >= 0)`.
  2. Enforce a natural business uniqueness constraint on `(store_id, sku, effective_date)`—where SKU stands for Stock Keeping Unit—while retaining a surrogate UUID (Universally Unique Identifier) (`id`) for stable REST (Representational State Transfer) identifiers (`PUT /api/v1/prices/{id}`) and foreign-key audit links.
  3. Index using targeted composite B-tree (Balanced Tree) indexes (`(store_id, effective_date DESC, sku)`, `(sku, effective_date DESC)`, `(price)`) plus a `pg_trgm` (PostgreSQL Trigram Extension) GIN (Generalized Inverted Index) index on `LOWER(product_name)` for sub-50ms (milliseconds) substring (`ILIKE '%term%'`) searches.
  4. In production, declaratively partition `price_records` by `RANGE (effective_date)` (monthly partitions) so historical data can be detached/archived in milliseconds (`DETACH PARTITION`) without vacuum storms. Note that `effective_date` is already part of the natural key `(store_id, sku, effective_date)`, making it natively compatible with PostgreSQL's partition key uniqueness requirement.
* **Alternatives Considered:**
  * *NoSQL (Not Only Structured Query Language) (MongoDB / DynamoDB):* Weak ad-hoc multi-criteria filtering (date range + price range + partial text search + arbitrary sorting) and harder ACID (Atomicity, Consistency, Isolation, Durability) transactional audit guarantees.
  * *Integer minor units (`BIGINT` cents):* Complicates multi-currency handling where currencies have 0 (JPY [Japanese Yen]), 2 (USD [United States Dollar] / EUR [Euro]), or 3 (KWD [Kuwaiti Dinar] / BHD [Bahraini Dinar]) decimal places; `NUMERIC(12, 2)` (extensible to `NUMERIC(14, 4)` if sub-cent fuel/wholesale pricing is added) is explicit and SQL (Structured Query Language)-standard.
* **Trade-offs & Mitigations:** GIN (Generalized Inverted Index) trigram indexes increase write amplification ($15\%$–$25\%$ overhead on inserts). Mitigated by batching CSV (Comma-Separated Values) writes in 1,000-row chunks and keeping `product_name` updates conditional in `ON CONFLICT DO UPDATE` so unchanged rows avoid unnecessary index churn.

---

### ADR-002 (Architectural Decision Record 002): Asynchronous Chunked CSV (Comma-Separated Values) Ingestion, Idempotency & Partial-Success Reporting
* **Context:** Store feeds range from 500-row daily deltas to 50,000-row full-catalog refreshes. Synchronous HTTP (Hypertext Transfer Protocol) ingestion causes gateway timeouts (`504 Gateway Timeout`), memory spikes, and all-or-nothing failures when a single row has a malformed price or date.
* **Decision:**
  1. `POST /api/v1/feeds/upload` performs fast header validation and SHA-256 (Secure Hash Algorithm 256-bit) checksum computation while streaming the upload to disk, creates an `ingestion_jobs` record (`PENDING`), and returns HTTP (Hypertext Transfer Protocol) `202 Accepted` with `job_id` immediately.
  2. Background ingestion streams the CSV (Comma-Separated Values) line-by-line in bounded chunks (1,000 rows per transaction).
  3. **Intra-chunk deduplication:** Before executing `INSERT ... ON CONFLICT (store_id, sku, effective_date) DO UPDATE`, duplicate keys within the same chunk are resolved deterministically (last-row-wins, matching sequential feed semantics). This prevents PostgreSQL's runtime error: `ON CONFLICT DO UPDATE command cannot affect row a second time`.
  4. **Partial success:** Each row is validated via Pydantic v2 (version 2) before staging. Invalid rows are persisted to `ingestion_job_errors` (with `row_number`, `column_name`, `raw_value`, `error_message`, and `raw_row` stored as JSONB [Binary JavaScript Object Notation]) while valid rows commit. Terminal status becomes `COMPLETED` (0 errors), `PARTIAL_SUCCESS` (some valid + some invalid), or `FAILED` (fatal file error or 0 valid rows).
  5. **Idempotency:** Supports optional `Idempotency-Key` header (returns existing job if replayed) and natural-key upsert (update or insert) semantics so re-uploading the same CSV (Comma-Separated Values) file is inherently safe and non-duplicative.
* **Alternatives Considered:**
  * *All-or-nothing transaction:* One bad date on row 48,912 rejects 48,911 valid store price updates before store opening—unacceptable operationally.
  * *PostgreSQL `COPY` into staging table:* Fast for clean bulk loads, but lacks row-level Pydantic validation, formula-injection sanitization, and granular column error attribution without complex staging SQL (Structured Query Language).
* **Trade-offs & Mitigations:** Partial commits mean a failed mid-file crash leaves earlier chunks committed. Mitigated by idempotent upserts—re-running the file safely converges to the exact target state.

---

### ADR-003 (Architectural Decision Record 003): Optimistic Concurrency Control (`version` Column & HTTP [Hypertext Transfer Protocol] `409 Conflict`)
* **Context:** Regional analysts and store ops (operations) teams can open the same pricing record concurrently, or a background ERP (Enterprise Resource Planning) CSV (Comma-Separated Values) feed may overwrite a price while an analyst is editing it in the UI (User Interface). Silent "last write wins" overwrites cause direct revenue leakage.
* **Decision:**
  1. Maintain an integer `version` column (starting at `1`) on `price_records`.
  2. Every `PUT /api/v1/prices/{id}` request must supply the `version` originally read by the client.
  3. The update executes atomically: `UPDATE price_records SET ..., version = version + 1 WHERE id = :id AND version = :expected_version`.
  4. If `0` rows match (and the record exists), the API (Application Programming Interface) returns `HTTP 409 Conflict` with a structured payload containing the latest server record and version, prompting the SPA (Single Page Application) to alert the user and offer a one-click refresh.
  5. CSV (Comma-Separated Values) bulk upserts also increment `version = price_records.version + 1` whenever `price` or `product_name` actually changes, protecting UI (User Interface) users from overwriting fresher ERP (Enterprise Resource Planning) updates.
* **Alternatives Considered:**
  * *Pessimistic row locking (`SELECT ... FOR UPDATE`):* Holds DB (Database) connections open across human think-time, fails across stateless HTTP (Hypertext Transfer Protocol) requests, and risks deadlocks during CSV (Comma-Separated Values) batch runs.
  * *Timestamp-based comparison (`updated_at`):* Vulnerable to clock skew and sub-millisecond collisions during high-throughput batch updates.
* **Trade-offs & Mitigations:** Requires clients to track and submit `version`. Cleanly encapsulated in the SPA's (Single Page Application's) TypeScript types and Edit Modal state.

---

### ADR-004 (Architectural Decision Record 004): Transactional Immutable Audit Trail (`price_audit_logs`)
* **Context:** Retail pricing is subject to financial audits, promotional compliance checks, and regulatory scrutiny (e.g., EU [European Union] Omnibus Directive requiring proof of prior 30-day lowest price). Teams must trace every price change to either a specific CSV (Comma-Separated Values) upload job or a specific human editor.
* **Decision:**
  1. Persist every creation and modification in an append-only `price_audit_logs` table capturing `action`, `source` (`CSV_FEED`, `MANUAL_UI`, `API`), `changed_by`, `job_id`, `previous_price`, `new_price`, `previous_product_name`, `new_product_name`, `previous_version`, `new_version`, `change_reason`, and UTC (Coordinated Universal Time) `changed_at`.
  2. Write audit logs inside the **same ACID (Atomicity, Consistency, Isolation, Durability) DB (Database) transaction** as the price mutation. For batch CSV (Comma-Separated Values) upserts, snapshot existing rows for the chunk's `(store_id, sku, effective_date)` keys prior to the upsert so inserts vs. actual value changes are accurately logged in bulk without $N+1$ queries (and no-op [no-operation] identical re-uploads do not bloat the audit log).
  3. Enforce immutability in production via DB (Database) role grants (`INSERT`/`SELECT` only for the application role; no `UPDATE`/`DELETE`).
* **Alternatives Considered:**
  * *Application-only structured logs:* Not queryable inside the UI (User Interface) per pricing record and vulnerable to log-pipeline drops.
  * *DB (Database) triggers:* Obscures application metadata (`changed_by`, `job_id`, `change_reason`) unless passed via session-local `SET LOCAL` GUCs (Grand Unified Configuration parameters), complicating connection pooling.
* **Trade-offs & Mitigations:** Increases write I/O (Input/Output) for bulk CSV (Comma-Separated Values) feeds. Mitigated by bulk-inserting audit rows per 1,000-row chunk and skipping no-op (no-operation) rows where neither `price` nor `product_name` changed.

---

### ADR-005 (Architectural Decision Record 005): Multi-Country Extensibility (Currency, Timezones & Localization)
* **Context:** Operating Multiple stores across NA (North America), EMEA (Europe, Middle East, and Africa), and APAC (Asia-Pacific) means CSV (Comma-Separated Values) feeds contain `Store ID` (Identifier) without an explicit currency column, while prices are denominated in local store currencies (USD [United States Dollar], EUR [Euro], GBP [British Pound Sterling], INR [Indian Rupee], JPY [Japanese Yen]) and take effect on local store calendar dates.
* **Decision:**
  1. Introduce a `stores` reference table storing `country_code` (ISO [International Organization for Standardization] 3166-1 alpha-2), `region_code`, `currency_code` (ISO [International Organization for Standardization] 4217), and `timezone` (IANA [Internet Assigned Numbers Authority] TZ [Time Zone]).
  2. During ingestion, resolve `currency_code` from `stores` (with controlled auto-registration for unrecognized store IDs [Identifiers] in demo/onboarding environments using a configurable default, or strict reject mode in production via config [configuration] flag `STRICT_STORE_VALIDATION`). Denormalize `currency_code` onto `price_records` for fast reads and historical currency preservation.
  3. Store business `effective_date` as a timezone-naive SQL (Structured Query Language) `DATE` (representing the store's local business day) and all system/audit timestamps (`created_at`, `updated_at`, `changed_at`) as UTC (Coordinated Universal Time) `TIMESTAMPTZ` (Timestamp with Time Zone).
  4. Format prices in the React SPA (Single Page Application) via `Intl.NumberFormat` (Internationalization Number Formatter) driven by each record's `currency_code`.
* **Alternatives Considered:**
  * *Converting all prices to USD (United States Dollar) at ingestion:* Destroys exact local shelf prices due to FX (Foreign Exchange) fluctuations and breaks POS (Point of Sale) register sync (synchronization).
  * *Storing `effective_date` as `TIMESTAMPTZ` (Timestamp with Time Zone):* Causes off-by-one-day bugs when an analyst in London views a Tokyo store's midnight effective date.
* **Trade-offs & Mitigations:** Cross-country price-range searches compare nominal numeric values unless filtered by `store_id` or `currency_code`. In production, optionally support `currency_code` filter and FX (Foreign Exchange)-normalized reporting views.

---

### ADR-006 (Architectural Decision Record 006): CSV (Comma-Separated Values) Security & Defense-in-Depth
* **Context:** Accepting file uploads from Multiple distributed store endpoints introduces risks of OOM (Out of Memory) denial-of-service, malformed encoding attacks, SQL (Structured Query Language) injection, and CSV (Comma-Separated Values) Formula Injection (DDE [Dynamic Data Exchange] attacks when analysts export error reports and open them in Microsoft Excel).
* **Decision:**
  1. **Upload Guardrails:** Validate `.csv` extension, allowed MIME (Multipurpose Internet Mail Extensions) types (`text/csv`, `application/vnd.ms-excel`, `text/plain`), UTF-8 (Unicode Transformation Format - 8-bit) / UTF-8-BOM (Byte Order Mark) decoding, required header schema, and hard file size limit (`MAX_UPLOAD_SIZE_MB`, default 50 MB [Megabytes] locally; presigned S3 [Simple Storage Service] upload up to 500 MB [Megabytes] in prod [production]).
  2. **Constant-Memory Streaming:** Read uploads in 64 KB (Kilobytes) chunks to a spooled file and parse incrementally via Python's `csv.DictReader` generator—never `await file.read()` into RAM (Random Access Memory).
  3. **CSV (Comma-Separated Values) Formula Injection Neutralization:** Reject or sanitize leading formula triggers (`=`, `+`, `-`, `@`, `\t`, `\r`) in string fields (`store_id`, `sku`, `product_name`) during validation, and prefix dangerous cells with a single quote (`'`) when generating downloadable CSV (Comma-Separated Values) error reports.
  4. **Zero SQL (Structured Query Language) Injection Surface:** Exclusively use SQLAlchemy 2.0 parameterized Core / ORM (Object-Relational Mapping) expressions and strict allowlists for dynamic `sort_by` and `sort_order` query parameters.
* **Alternatives Considered:**
  * *Loading entire CSV (Comma-Separated Values) into Pandas DataFrame:* Consumes $5\times$–$10\times$ raw file size in RAM (Random Access Memory), risking container OOM (Out of Memory) crashes under concurrent uploads, and introduces heavy dependency bloat.
* **Trade-offs & Mitigations:** Rejecting leading `=`/`@` characters could flag bizarre SKU (Stock Keeping Unit) codes if an ERP (Enterprise Resource Planning) system uses them; mitigated by restricting `store_id` and `sku` to safe alphanumeric/hyphen/underscore patterns (`^[A-Za-z0-9._-]+$`) while flagging formula characters in `product_name`.

---

## 4. Capacity Estimation & NFR (Non-Functional Requirement) Mapping

### Back-of-the-Envelope Capacity Estimation (Multiple Global Stores)

| Metric | Baseline Assumption | Calculation | Design Target |
| :--- | :--- | :--- | :--- |
| **Active Catalog Size** | Multiple stores $\times$ 20,000 active SKUs (Stock Keeping Units)/store (range: 10k [10,000]–50k [50,000]) | $3{,}000 \times 20{,}000$ | **60M (60 Million) active rows** (up to 150M [150 Million] upper bound) |
| **Daily Delta Ingestion** | $\approx 5\%$ of SKUs (Stock Keeping Units) change price/day across all stores | $60\text{M} \times 5\%$ | **3M (3 Million) delta rows/day** ($\approx 270\text{ MB}$ [Megabytes] raw CSV [Comma-Separated Values]/day) |
| **Peak Ingestion Spike** | Regional midnight rollout or major promo (promotional) event (500 stores $\times$ 10k [10,000] SKUs in 15 min [minutes]) | $5{,}000{,}000 \div 900\text{ s}$ | **$\approx 5{,}600$ rows/sec (second)** (Design for **15,000 rows/sec** burst) |
| **Storage Footprint (24 Mo [Months])** | $\approx 450$ bytes/row effective (tuple + B-tree [Balanced Tree] + GIN [Generalized Inverted Index] trigram + $20\%$ bloat) | $(60\text{M} + 2.19\text{B deltas}) \times 450\text{ B}$ | **$\approx 1.0\text{ TB}$ (Terabyte) hot DB (Database)** (pruned monthly via partitions); $\approx 300\text{ GB}$ (Gigabytes)/yr (year) audit logs |
| **Search Traffic — Read QPS (Queries Per Second)** | Multiple store leads + 500 analysts; $15\%$ peak concurrency, 1 query/2s (seconds) | $525\text{ active users} \times 0.5\text{ QPS}$ ($2\times$ promo burst) | **$\approx 150$ QPS (Queries Per Second) avg (average) / 500 QPS peak** |
| **Manual Edit Traffic — Write TPS (Transactions Per Second)** | Targeted analyst overrides and store corrections | $\approx 2\%$–$5\%$ of read volume | **$\approx 5$ TPS (Transactions Per Second) avg (average) / 25 TPS peak** |
| **Worker Sizing — Prod (Production)** | 1,000-row batch upsert $\approx 60\text{ ms}$ (milliseconds)/batch per worker ($\approx 16\text{k}$ [16,000] rows/sec per 10 workers) | 10–16 async (asynchronous) ingestion workers | **$< 3\text{ min}$ (minutes) SLA (Service Level Agreement)** for 1M (1 Million)-row regional batch |

### NFR (Non-Functional Requirement)-to-Architecture Control Matrix

| NFR (Non-Functional Requirement) Category | Enterprise Target / SLO (Service Level Objective) | Concrete Architectural Controls |
| :--- | :--- | :--- |
| **Scalability** | Support Multiple stores and 150M+ (150 Million+) records without downtime | Stateless FastAPI pods (Kubernetes HPA [Horizontal Pod Autoscaler] on CPU [Central Processing Unit] / RPS [Requests Per Second]); decoupled Kafka / Azure Service Bus + Worker Pool scaling on queue depth; PostgreSQL declarative monthly `RANGE` partitioning; Read Replicas for search traffic; PgBouncer transaction pooling. |
| **Performance / Latency** | Search p95 (95th Percentile) $< 250\text{ ms}$ (milliseconds), p99 (99th Percentile) $< 500\text{ ms}$; Edit p95 $< 150\text{ ms}$; Upload ACK (Acknowledgment) $< 300\text{ ms}$ | Composite B-tree (Balanced Tree) indexes covering `(store_id, effective_date DESC, sku)` and `(sku, effective_date DESC)`; `pg_trgm` (PostgreSQL Trigram Extension) GIN (Generalized Inverted Index) index for substring product search; keyset/bounded server-side pagination (`page_size` $\le 100$); async (asynchronous) `202 Accepted` upload decoupling; Redis caching for hot job status & store metadata. |
| **HA (High Availability) & DR (Disaster Recovery)** | **$99.95\%$ uptime** ($\approx 4.38$ hrs [hours]/yr [year]); **RPO (Recovery Point Objective) $< 1\text{ min}$ (minute)**, **RTO (Recovery Time Objective) $< 15\text{ min}$ (minutes)** | Multi-AZ (Multiple Availability Zones) Kubernetes deployment (min [minimum] 3 replicas, PodDisruptionBudgets); PostgreSQL Multi-AZ synchronous standby + automated failover (Patroni / RDS [Relational Database Service] Multi-AZ); continuous WAL (Write-Ahead Log) archiving for PITR (Point-in-Time Recovery) + cross-region encrypted snapshots; DLQ (Dead-Letter Queue) replay for failed ingestion jobs. |
| **Data Integrity** | Zero lost updates; exact penny precision; $100\%$ edit traceability | `NUMERIC(12, 2)` + `CHECK (price >= 0)`; natural unique constraint `(store_id, sku, effective_date)`; optimistic locking (`version` -> HTTP [Hypertext Transfer Protocol] `409 Conflict`); transactional `price_audit_logs`; intra-chunk deduplication + SHA-256 (Secure Hash Algorithm 256-bit) checksum & `Idempotency-Key`. |
| **Security & Compliance — GDPR (General Data Protection Regulation) / SOX (Sarbanes-Oxley Act)** | Zero unauthorized cross-region edits; encrypted data in transit & at rest; audit non-repudiation | TLS (Transport Layer Security) 1.3 everywhere + KMS (Key Management Service) AES-256 (Advanced Encryption Standard 256-bit) at rest; OIDC (OpenID Connect) / JWT (JSON Web Token) AuthN (Authentication) + Store/Country RBAC (Role-Based Access Control); WAF (Web Application Firewall) + rate limiting; streaming upload size caps + CSV (Comma-Separated Values) formula-injection sanitization; parameterized SQLAlchemy queries; non-root Docker containers; GDPR (General Data Protection Regulation) data minimization (storing opaque operator IDs [Identifiers] rather than raw PII [Personally Identifiable Information] in pricing tables; regional residency via EU [European Union] / US [United States] DB [Database] clusters if legally mandated). |
| **Observability** | MTTD (Mean Time to Detect) $< 5\text{ min}$ (minutes); end-to-end trace correlation from UI (User Interface) upload to DB (Database) upsert | Structured JSON (JavaScript Object Notation) logging with `correlation_id` & `job_id`; OpenTelemetry distributed tracing across API (Application Programming Interface) -> Queue -> Worker -> PostgreSQL; Prometheus RED (Rate, Errors, and Duration) metrics (request rate, error rate, duration, ingestion rows/sec, chunk failures, `409 Conflict` rate); `/health` liveness/readiness probes. |
| **Maintainability** | Zero-downtime deployments; $< 15\text{ min}$ (minutes) new-engineer local onboarding | Clean layered architecture (`api -> services -> repositories -> models`); strict TS (TypeScript) + Pydantic v2 (version 2) contracts; SQLAlchemy 2.0 + versioned SQL (Structured Query Language) / Alembic migrations; automated `pytest` integration suite; one-command `docker compose up --build` local stack. |

---

## 5. Assumptions

### Business & Domain Assumptions
1. **Uniqueness Semantics:** For any given `(Store ID [Identifier], SKU [Stock Keeping Unit], Date)`, there is at most one active retail price record. Multiple prices for the same store and SKU (Stock Keeping Unit) across different dates represent scheduled or historical price timelines.
2. **Currency Ownership:** Pricing feeds do not include a currency column; currency is derived from the store's country/store master metadata (`stores` table). Each store operates in a single base currency.
3. **Price Validity:** Retail prices must be non-negative ($\ge 0.00$; zero is permitted for promotional freebies/samples, while negative values are rejected). Extreme upper bounds are guarded by `NUMERIC(12, 2)`.
4. **No Hard Deletes:** Pricing records are never hard-deleted by users to preserve historical audit integrity; corrections are made via versioned edits or superseding dated feeds.

### CSV (Comma-Separated Values) Data Format & Upsert (Update or Insert) Semantics
5. **Expected CSV (Comma-Separated Values) Headers:** Files must contain the five canonical headers (matched case-insensitively with whitespace trimming): `Store ID`, `SKU`, `Product Name`, `Price`, `Date`.
6. **Date Format:** `Date` values follow ISO (International Organization for Standardization) 8601 (`YYYY-MM-DD` [Year-Month-Day]). Ambiguous regional formats (e.g., `03/04/2026`) are rejected with a clear row-level error to prevent US (United States) (`MM/DD` [Month/Day]) vs. EU (European Union) (`DD/MM` [Day/Month]) misinterpretation.
7. **Upsert (Update or Insert) Behavior:** Re-uploading a `(Store ID, SKU, Date)` tuple updates `Product Name` and `Price`, increments `version`, and writes a `CSV_UPDATE` audit entry only if values actually changed. Duplicate keys within the same CSV (Comma-Separated Values) file resolve using **last-row-wins** semantics.
8. **Encoding:** CSV (Comma-Separated Values) files are UTF-8 (Unicode Transformation Format - 8-bit) (with or without BOM [Byte Order Mark]) to support multi-country product names (e.g., `Café`, `München`, `東京`).

### Scale & Volume Assumptions
9. **Feed Pattern:** Daily store feeds primarily deliver price deltas ($\approx 5\%$ of catalog), while full-store refreshes (10k [10,000]–50k [50,000] rows) occur periodically for new store launches or major seasonal resets.
10. **Search Expectations:** Analysts primarily filter by `store_id`, `sku`, `date_from`/`date_to`, `min_price`/`max_price`, and partial case-insensitive `product_name`, viewing paginated tables of 20–100 records per page.

### Multi-Country & Security Assumptions
11. **Store Master Auto-Provisioning (Local Demo Mode):** The local DB (Database) seeds realistic multi-country stores — US (United States), UK (United Kingdom), DE (Germany), IN (India), JP (Japan), CA (Canada), AU (Australia). If a CSV (Comma-Separated Values) file references a new `Store ID` (Identifier) not yet in `stores`, the reference implementation auto-registers it with default metadata (`US` [United States] / `USD` [United States Dollar]) when `STRICT_STORE_VALIDATION=false` so evaluators can test arbitrary store IDs (Identifiers) seamlessly, while production enforces `STRICT_STORE_VALIDATION=true` against the ERP (Enterprise Resource Planning) Store Master.
12. **AuthN (Authentication) Boundary:** In production, an upstream API (Application Programming Interface) Gateway / OIDC (OpenID Connect) provider injects verified identity claims. Locally, authentication is abstracted behind a clean `X-Actor-Id` header (configurable in the UI [User Interface] header bar) so reviewers can test multi-user audit trails and concurrent `409 Conflict` edits without configuring an external IdP (Identity Provider).

---

## 6. Proposed Repository Directory Structure

```text
retail-pricing-platform/
├── docker-compose.yml
├── README.md
├── sample-data/
│   ├── sample_pricing_feed.csv          # Valid multi-country retail pricing feed (CSV = Comma-Separated Values)
│   └── sample_with_errors.csv           # Mixed valid + malformed rows for partial-success demo
├── backend/
│   ├── Dockerfile
│   ├── pyproject.toml
│   ├── pytest.ini
│   ├── alembic/                         # Production migration scaffold + SQL (Structured Query Language) init alignment
│   └── app/
│       ├── __init__.py
│       ├── main.py                      # FastAPI app factory, CORS (Cross-Origin Resource Sharing), lifespan, exception handlers
│       ├── core/
│       │   ├── config.py                # Pydantic Settings (DB [Database] URL [Uniform Resource Locator], upload limits, chunk size)
│       │   ├── database.py              # Async (Asynchronous) SQLAlchemy 2.0 engine, session factory, DB init (initialization)
│       │   └── security.py              # Actor dependency, CSV (Comma-Separated Values) formula-injection checks, validators
│       ├── models/
│       │   ├── __init__.py
│       │   └── pricing.py               # Store, PriceRecord, IngestionJob, IngestionJobError, PriceAuditLog
│       ├── schemas/
│       │   ├── __init__.py
│       │   └── pricing.py               # Pydantic v2 (version 2) request/response DTOs (Data Transfer Objects), conflict error schema
│       ├── repositories/
│       │   ├── __init__.py
│       │   ├── price_repository.py      # Multi-criteria search, batch upsert (update or insert), optimistic lock update
│       │   └── job_repository.py        # Job lifecycle state machine & row error persistence
│       ├── services/
│       │   ├── __init__.py
│       │   ├── csv_ingestion_service.py # Streaming parser, chunking, intra-chunk dedup (deduplication), audit diffing
│       │   └── pricing_service.py       # Search, edit with HTTP 409 handling, audit history retrieval
│       ├── api/
│       │   ├── __init__.py
│       │   ├── health.py                # GET /health — DB (Database) connectivity check
│       │   └── v1/
│       │       ├── __init__.py
│       │       ├── router.py            # API (Application Programming Interface) v1 (version 1) router aggregator
│       │       ├── feeds.py             # POST /feeds/upload, GET /feeds/jobs, GET /feeds/jobs/{id}
│       │       └── prices.py            # GET /prices, PUT /prices/{id}, GET /prices/{id}/audit, GET /stores
│       └── db/
│           ├── init.sql                 # PostgreSQL 17 DDL (Data Definition Language) + extensions + seed stores
│           └── seed.py                  # Idempotent multi-country store seeder on startup
│   └── tests/
│       ├── conftest.py                  # Async (Asynchronous) test client & isolated DB (Database) transaction/table fixtures
│       ├── test_feeds.py                # Valid CSV, malformed partial-success CSV, deduplication, injection
│       └── test_prices.py               # Multi-criteria search, pagination, audit logs, HTTP 409 conflict
└── frontend/
    ├── Dockerfile
    ├── nginx.conf                       # SPA (Single Page Application) fallback routing + /api reverse proxy to FastAPI
    ├── package.json
    ├── tsconfig.json                    # TS (TypeScript) compiler configuration
    ├── vite.config.ts
    ├── index.html                       # HTML (HyperText Markup Language) entry document
    └── src/
        ├── main.tsx                     # React 19 root + TanStack QueryClientProvider
        ├── App.tsx                      # Enterprise shell, tab switcher, operator identity selector
        ├── index.css                    # Tailwind CSS (Cascading Style Sheets) v4 entry
        ├── types/
        │   └── pricing.ts               # Strict TS (TypeScript) interfaces matching Pydantic schemas
        ├── api/
        │   └── pricingApi.ts            # Typed Fetch client + ConflictError class
        ├── utils/
        │   └── formatters.ts            # Intl (Internationalization) currency/date formatting + safe CSV error export
        └── components/
            ├── FeedUploadPanel.tsx      # Drag-and-drop upload, live job polling, error table & CSV export
            ├── PriceSearchPanel.tsx     # Multi-criteria filter bar, sortable paginated table
            ├── EditPriceModal.tsx       # Validated edit modal with HTTP 409 Conflict banner & refresh action
            └── AuditHistoryDrawer.tsx   # Slide-over timeline showing CSV vs Manual UI (User Interface) price diffs
```

---

## 7. Database Schema — PostgreSQL 17 DDL (Data Definition Language)

### Core Transactional Schema (`backend/app/db/init.sql`)

```sql
-- Enable extensions:
--   pgcrypto -> UUID (Universally Unique Identifier) generation
--   pg_trgm  -> PostgreSQL Trigram Extension for fast substring search
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Multi-Country Store Master
--    VARCHAR = Variable Character; CHAR = Fixed-Length Character
--    TIMESTAMPTZ = Timestamp with Time Zone; UTC = Coordinated Universal Time
--    US = United States; NA = North America; USD = United States Dollar
CREATE TABLE IF NOT EXISTS stores (
    store_id       VARCHAR(32)  PRIMARY KEY,
    store_name     VARCHAR(150) NOT NULL,
    country_code   CHAR(2)      NOT NULL DEFAULT 'US',
    region_code    VARCHAR(16)  NOT NULL DEFAULT 'NA',
    currency_code  CHAR(3)      NOT NULL DEFAULT 'USD',
    timezone       VARCHAR(64)  NOT NULL DEFAULT 'UTC',
    is_active      BOOLEAN      NOT NULL DEFAULT TRUE,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    updated_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

-- 2. Asynchronous CSV (Comma-Separated Values) Ingestion Job Tracker
--    UUID = Universally Unique Identifier
CREATE TABLE IF NOT EXISTS ingestion_jobs (
    id               UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    filename         VARCHAR(255) NOT NULL,
    file_checksum    VARCHAR(64)  NOT NULL,
    idempotency_key  VARCHAR(128) UNIQUE,
    status           VARCHAR(32)  NOT NULL DEFAULT 'PENDING'
                     CHECK (status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIAL_SUCCESS', 'FAILED')),
    total_rows       INTEGER      NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
    processed_rows   INTEGER      NOT NULL DEFAULT 0 CHECK (processed_rows >= 0),
    inserted_rows    INTEGER      NOT NULL DEFAULT 0 CHECK (inserted_rows >= 0),
    updated_rows     INTEGER      NOT NULL DEFAULT 0 CHECK (updated_rows >= 0),
    failed_rows      INTEGER      NOT NULL DEFAULT 0 CHECK (failed_rows >= 0),
    uploaded_by      VARCHAR(128) NOT NULL DEFAULT 'system',
    error_summary    TEXT,
    created_at       TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
    started_at       TIMESTAMPTZ,
    completed_at     TIMESTAMPTZ
);

-- DESC = Descending
CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_created_at
    ON ingestion_jobs (created_at DESC);

-- 3. Row-Level Validation & Parsing Errors (Partial Success Support)
--    BIGSERIAL = Auto-incrementing 64-bit Integer; JSONB = Binary JavaScript Object Notation
CREATE TABLE IF NOT EXISTS ingestion_job_errors (
    id             BIGSERIAL    PRIMARY KEY,
    job_id         UUID         NOT NULL REFERENCES ingestion_jobs(id) ON DELETE CASCADE,
    row_number     INTEGER      NOT NULL,
    column_name    VARCHAR(64),
    raw_value      TEXT,
    error_message  TEXT         NOT NULL,
    raw_row        JSONB,
    created_at     TIMESTAMPTZ  NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ingestion_job_errors_job_row
    ON ingestion_job_errors (job_id, row_number);

-- 4. Core Pricing Records (Exact Monetary Precision + Natural Upsert Key + Optimistic Lock)
--    SKU = Stock Keeping Unit; UI = User Interface; API = Application Programming Interface
CREATE TABLE IF NOT EXISTS price_records (
    id                UUID           PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id          VARCHAR(32)    NOT NULL REFERENCES stores(store_id),
    sku               VARCHAR(64)    NOT NULL,
    product_name      VARCHAR(255)   NOT NULL,
    price             NUMERIC(12, 2) NOT NULL CHECK (price >= 0),
    currency_code     CHAR(3)        NOT NULL DEFAULT 'USD',
    effective_date    DATE           NOT NULL,
    version           INTEGER        NOT NULL DEFAULT 1 CHECK (version >= 1),
    last_modified_by  VARCHAR(128)   NOT NULL DEFAULT 'system',
    last_source       VARCHAR(32)    NOT NULL DEFAULT 'CSV_FEED'
                      CHECK (last_source IN ('CSV_FEED', 'MANUAL_UI', 'API')),
    created_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW(),
    updated_at        TIMESTAMPTZ    NOT NULL DEFAULT NOW(),

    CONSTRAINT uq_price_records_natural_key UNIQUE (store_id, sku, effective_date)
);

-- Composite B-tree (Balanced Tree) indexes for multi-criteria filtering & sorting
CREATE INDEX IF NOT EXISTS idx_price_records_store_date_sku
    ON price_records (store_id, effective_date DESC, sku);

CREATE INDEX IF NOT EXISTS idx_price_records_sku_date
    ON price_records (sku, effective_date DESC);

CREATE INDEX IF NOT EXISTS idx_price_records_effective_date
    ON price_records (effective_date DESC);

CREATE INDEX IF NOT EXISTS idx_price_records_price
    ON price_records (price);

-- GIN (Generalized Inverted Index) trigram index for fast case-insensitive partial product name search (ILIKE '%...%')
CREATE INDEX IF NOT EXISTS idx_price_records_product_name_trgm
    ON price_records USING GIN (LOWER(product_name) gin_trgm_ops);

-- 5. Immutable Append-Only Audit Trail
CREATE TABLE IF NOT EXISTS price_audit_logs (
    id                     BIGSERIAL      PRIMARY KEY,
    price_record_id        UUID           NOT NULL REFERENCES price_records(id) ON DELETE CASCADE,
    store_id               VARCHAR(32)    NOT NULL,
    sku                    VARCHAR(64)    NOT NULL,
    effective_date         DATE           NOT NULL,
    action                 VARCHAR(32)    NOT NULL
                           CHECK (action IN ('CREATE', 'UPDATE', 'CSV_INSERT', 'CSV_UPDATE')),
    source                 VARCHAR(32)    NOT NULL
                           CHECK (source IN ('CSV_FEED', 'MANUAL_UI', 'API')),
    changed_by             VARCHAR(128)   NOT NULL,
    job_id                 UUID           REFERENCES ingestion_jobs(id) ON DELETE SET NULL,
    previous_product_name  VARCHAR(255),
    new_product_name       VARCHAR(255)   NOT NULL,
    previous_price         NUMERIC(12, 2),
    new_price              NUMERIC(12, 2) NOT NULL,
    currency_code          CHAR(3)        NOT NULL,
    previous_version       INTEGER,
    new_version            INTEGER        NOT NULL,
    change_reason          VARCHAR(500),
    changed_at             TIMESTAMPTZ    NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_price_audit_logs_record_time
    ON price_audit_logs (price_record_id, changed_at DESC);

CREATE INDEX IF NOT EXISTS idx_price_audit_logs_job_id
    ON price_audit_logs (job_id)
    WHERE job_id IS NOT NULL;
```

### Production Partitioning Blueprint (Multiple Stores / Multi-Year Scale)

At 1B+ (1 Billion+) historical rows in production, `price_records` and `price_audit_logs` transition cleanly to declarative monthly `RANGE` partitioning (managed automatically via `pg_partman` [PostgreSQL Partition Manager]), preserving the exact same application queries and upsert (update or insert) conflict target:

```sql
-- Production Partitioned Variant (Monthly RANGE partitioning on effective_date)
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

-- Example monthly child partition (automated via pg_partman [PostgreSQL Partition Manager] in production)
CREATE TABLE price_records_2026_12
    PARTITION OF price_records_partitioned
    FOR VALUES FROM ('2026-12-01') TO ('2027-01-01');
```
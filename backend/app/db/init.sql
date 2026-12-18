-- Enable extensions for UUID generation and fast trigram substring search
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Multi-Country Store Master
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

-- 2. Asynchronous CSV Ingestion Job Tracker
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

CREATE INDEX IF NOT EXISTS idx_ingestion_jobs_created_at
    ON ingestion_jobs (created_at DESC);

-- 3. Row-Level Validation & Parsing Errors (Partial Success Support)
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

-- Composite B-tree indexes for multi-criteria filtering & sorting
CREATE INDEX IF NOT EXISTS idx_price_records_store_date_sku
    ON price_records (store_id, effective_date DESC, sku);

CREATE INDEX IF NOT EXISTS idx_price_records_sku_date
    ON price_records (sku, effective_date DESC);

CREATE INDEX IF NOT EXISTS idx_price_records_effective_date
    ON price_records (effective_date DESC);

CREATE INDEX IF NOT EXISTS idx_price_records_price
    ON price_records (price);

-- GIN trigram index for fast case-insensitive partial product name search (LOWER(product_name) LIKE '%...%')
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
"""SQLAlchemy 2.0 ORM models strictly matching backend/app/db/init.sql."""

from __future__ import annotations

import datetime as dt
import enum
import uuid
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    CHAR,
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.core.database import Base


class IngestionStatus(str, enum.Enum):
    PENDING = "PENDING"
    PROCESSING = "PROCESSING"
    COMPLETED = "COMPLETED"
    PARTIAL_SUCCESS = "PARTIAL_SUCCESS"
    FAILED = "FAILED"


class PriceSource(str, enum.Enum):
    CSV_FEED = "CSV_FEED"
    MANUAL_UI = "MANUAL_UI"
    API = "API"


class AuditAction(str, enum.Enum):
    CREATE = "CREATE"
    UPDATE = "UPDATE"
    CSV_INSERT = "CSV_INSERT"
    CSV_UPDATE = "CSV_UPDATE"


class Store(Base):
    """Multi-country retail store master table."""

    __tablename__ = "stores"

    store_id: Mapped[str] = mapped_column(String(32), primary_key=True)
    store_name: Mapped[str] = mapped_column(String(150), nullable=False)
    country_code: Mapped[str] = mapped_column(
        CHAR(2), nullable=False, server_default=text("'US'")
    )
    region_code: Mapped[str] = mapped_column(
        String(16), nullable=False, server_default=text("'NA'")
    )
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, server_default=text("'USD'")
    )
    timezone: Mapped[str] = mapped_column(
        String(64), nullable=False, server_default=text("'UTC'")
    )
    is_active: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("TRUE")
    )
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    price_records: Mapped[list[PriceRecord]] = relationship(
        "PriceRecord", back_populates="store", lazy="noload"
    )


class IngestionJob(Base):
    """Asynchronous CSV ingestion job lifecycle and progress tracker."""

    __tablename__ = "ingestion_jobs"
    __table_args__ = (
        CheckConstraint(
            "status IN ('PENDING', 'PROCESSING', 'COMPLETED', 'PARTIAL_SUCCESS', 'FAILED')",
            name="ck_ingestion_jobs_status",
        ),
        CheckConstraint("total_rows >= 0", name="ck_ingestion_jobs_total_rows"),
        CheckConstraint("processed_rows >= 0", name="ck_ingestion_jobs_processed_rows"),
        CheckConstraint("inserted_rows >= 0", name="ck_ingestion_jobs_inserted_rows"),
        CheckConstraint("updated_rows >= 0", name="ck_ingestion_jobs_updated_rows"),
        CheckConstraint("failed_rows >= 0", name="ck_ingestion_jobs_failed_rows"),
        Index("idx_ingestion_jobs_created_at", text("created_at DESC")),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    file_checksum: Mapped[str] = mapped_column(String(64), nullable=False)
    idempotency_key: Mapped[str | None] = mapped_column(
        String(128), unique=True, nullable=True
    )
    status: Mapped[str] = mapped_column(
        String(32), nullable=False, default=IngestionStatus.PENDING.value
    )
    total_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    processed_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    inserted_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    updated_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    failed_rows: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    uploaded_by: Mapped[str] = mapped_column(
        String(128), nullable=False, default="system"
    )
    error_summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    started_at: Mapped[dt.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    completed_at: Mapped[dt.datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    errors: Mapped[list[IngestionJobError]] = relationship(
        "IngestionJobError",
        back_populates="job",
        cascade="all, delete-orphan",
        order_by="IngestionJobError.row_number.asc()",
        lazy="noload",
    )


class IngestionJobError(Base):
    """Row-level validation and parsing error entries for partial-success reporting."""

    __tablename__ = "ingestion_job_errors"
    __table_args__ = (
        Index("idx_ingestion_job_errors_job_row", "job_id", "row_number"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    job_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("ingestion_jobs.id", ondelete="CASCADE"),
        nullable=False,
    )
    row_number: Mapped[int] = mapped_column(Integer, nullable=False)
    column_name: Mapped[str | None] = mapped_column(String(64), nullable=True)
    raw_value: Mapped[str | None] = mapped_column(Text, nullable=True)
    error_message: Mapped[str] = mapped_column(Text, nullable=False)
    raw_row: Mapped[dict[str, Any] | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    job: Mapped[IngestionJob] = relationship("IngestionJob", back_populates="errors")


class PriceRecord(Base):
    """Core store-level retail pricing record with exact NUMERIC(12,2) and optimistic locking."""

    __tablename__ = "price_records"
    __table_args__ = (
        CheckConstraint("price >= 0", name="ck_price_records_price_non_negative"),
        CheckConstraint("version >= 1", name="ck_price_records_version_positive"),
        CheckConstraint(
            "last_source IN ('CSV_FEED', 'MANUAL_UI', 'API')",
            name="ck_price_records_last_source",
        ),
        UniqueConstraint(
            "store_id",
            "sku",
            "effective_date",
            name="uq_price_records_natural_key",
        ),
        Index(
            "idx_price_records_store_date_sku",
            "store_id",
            text("effective_date DESC"),
            "sku",
        ),
        Index("idx_price_records_sku_date", "sku", text("effective_date DESC")),
        Index("idx_price_records_effective_date", text("effective_date DESC")),
        Index("idx_price_records_price", "price"),
    )

    id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        primary_key=True,
        default=uuid.uuid4,
        server_default=text("gen_random_uuid()"),
    )
    store_id: Mapped[str] = mapped_column(
        String(32), ForeignKey("stores.store_id"), nullable=False
    )
    sku: Mapped[str] = mapped_column(String(64), nullable=False)
    product_name: Mapped[str] = mapped_column(String(255), nullable=False)
    price: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    currency_code: Mapped[str] = mapped_column(
        CHAR(3), nullable=False, default="USD", server_default=text("'USD'")
    )
    effective_date: Mapped[dt.date] = mapped_column(Date, nullable=False)
    version: Mapped[int] = mapped_column(
        Integer, nullable=False, default=1, server_default=text("1")
    )
    last_modified_by: Mapped[str] = mapped_column(
        String(128), nullable=False, default="system", server_default=text("'system'")
    )
    last_source: Mapped[str] = mapped_column(
        String(32),
        nullable=False,
        default=PriceSource.CSV_FEED.value,
        server_default=text("'CSV_FEED'"),
    )
    created_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )
    updated_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
        onupdate=func.now(),
    )

    store: Mapped[Store] = relationship("Store", back_populates="price_records", lazy="noload")
    audit_logs: Mapped[list[PriceAuditLog]] = relationship(
        "PriceAuditLog",
        back_populates="price_record",
        cascade="all, delete-orphan",
        order_by="PriceAuditLog.changed_at.desc()",
        lazy="noload",
    )


class PriceAuditLog(Base):
    """Append-only immutable audit trail for every pricing creation and mutation."""

    __tablename__ = "price_audit_logs"
    __table_args__ = (
        CheckConstraint(
            "action IN ('CREATE', 'UPDATE', 'CSV_INSERT', 'CSV_UPDATE')",
            name="ck_price_audit_logs_action",
        ),
        CheckConstraint(
            "source IN ('CSV_FEED', 'MANUAL_UI', 'API')",
            name="ck_price_audit_logs_source",
        ),
        Index(
            "idx_price_audit_logs_record_time",
            "price_record_id",
            text("changed_at DESC"),
        ),
        Index(
            "idx_price_audit_logs_job_id",
            "job_id",
            postgresql_where=text("job_id IS NOT NULL"),
        ),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    price_record_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("price_records.id", ondelete="CASCADE"),
        nullable=False,
    )
    store_id: Mapped[str] = mapped_column(String(32), nullable=False)
    sku: Mapped[str] = mapped_column(String(64), nullable=False)
    effective_date: Mapped[dt.date] = mapped_column(Date, nullable=False)
    action: Mapped[str] = mapped_column(String(32), nullable=False)
    source: Mapped[str] = mapped_column(String(32), nullable=False)
    changed_by: Mapped[str] = mapped_column(String(128), nullable=False)
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("ingestion_jobs.id", ondelete="SET NULL"),
        nullable=True,
    )
    previous_product_name: Mapped[str | None] = mapped_column(
        String(255), nullable=True
    )
    new_product_name: Mapped[str] = mapped_column(String(255), nullable=False)
    previous_price: Mapped[Decimal | None] = mapped_column(Numeric(12, 2), nullable=True)
    new_price: Mapped[Decimal] = mapped_column(Numeric(12, 2), nullable=False)
    currency_code: Mapped[str] = mapped_column(CHAR(3), nullable=False)
    previous_version: Mapped[int | None] = mapped_column(Integer, nullable=True)
    new_version: Mapped[int] = mapped_column(Integer, nullable=False)
    change_reason: Mapped[str | None] = mapped_column(String(500), nullable=True)
    changed_at: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), nullable=False, server_default=func.now()
    )

    price_record: Mapped[PriceRecord] = relationship(
        "PriceRecord", back_populates="audit_logs"
    )


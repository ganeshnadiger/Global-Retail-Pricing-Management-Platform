"""Pydantic v2 schemas for pricing records, CSV ingestion jobs, errors, and audit logs."""

from __future__ import annotations

import datetime as dt
import enum
import uuid
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator

from app.core.security import (
    SKU_PATTERN,
    STORE_ID_PATTERN,
    sanitize_csv_text,
    validate_identifier,
)
from app.models.pricing import AuditAction, IngestionStatus, PriceSource

MAX_MONETARY_VALUE = Decimal("9999999999.99")
ISO_DATE_PATTERN_LEN = 10


class PriceSortBy(str, enum.Enum):
    EFFECTIVE_DATE = "effective_date"
    PRICE = "price"
    STORE_ID = "store_id"
    SKU = "sku"
    PRODUCT_NAME = "product_name"
    UPDATED_AT = "updated_at"
    CREATED_AT = "created_at"


class SortOrder(str, enum.Enum):
    ASC = "asc"
    DESC = "desc"


class HealthResponse(BaseModel):
    status: str
    database: str
    version: str
    timestamp: dt.datetime


class ErrorResponse(BaseModel):
    code: str
    message: str
    detail: Any | None = None


class StoreResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    store_id: str
    store_name: str
    country_code: str
    region_code: str
    currency_code: str
    timezone: str
    is_active: bool
    created_at: dt.datetime
    updated_at: dt.datetime

    @field_validator("country_code", "currency_code", mode="before")
    @classmethod
    def strip_char_fields(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value


class StoreListResponse(BaseModel):
    items: list[StoreResponse]
    total: int


class CSVRowInput(BaseModel):
    """Strict row-level Pydantic v2 validator for incoming CSV pricing feed rows."""

    model_config = ConfigDict(str_strip_whitespace=False)

    store_id: str
    sku: str
    product_name: str
    price: Decimal
    effective_date: dt.date

    @field_validator("store_id", mode="before")
    @classmethod
    def validate_store_id(cls, value: Any) -> str:
        if value is None:
            raise ValueError("Store ID is required.")
        return validate_identifier(str(value), STORE_ID_PATTERN, "Store ID")

    @field_validator("sku", mode="before")
    @classmethod
    def validate_sku(cls, value: Any) -> str:
        if value is None:
            raise ValueError("SKU is required.")
        return validate_identifier(str(value), SKU_PATTERN, "SKU")

    @field_validator("product_name", mode="before")
    @classmethod
    def validate_product_name(cls, value: Any) -> str:
        if value is None:
            raise ValueError("Product Name is required.")
        sanitized = sanitize_csv_text(str(value))
        if not sanitized:
            raise ValueError("Product Name cannot be empty.")
        if len(sanitized) > 255:
            raise ValueError("Product Name must not exceed 255 characters.")
        return sanitized

    @field_validator("price", mode="before")
    @classmethod
    def validate_price(cls, value: Any) -> Decimal:
        if value is None or str(value).strip() == "":
            raise ValueError("Price is required.")
        raw = str(value).strip()
        try:
            parsed = Decimal(raw)
        except InvalidOperation as exc:
            raise ValueError(f"Price '{raw}' is not a valid decimal number.") from exc

        if not parsed.is_finite():
            raise ValueError("Price must be a finite numeric value.")
        if parsed < Decimal("0"):
            raise ValueError("Price must be greater than or equal to 0.00.")
        if parsed > MAX_MONETARY_VALUE:
            raise ValueError(f"Price exceeds maximum allowed value ({MAX_MONETARY_VALUE}).")

        # Reject more than 2 decimal places to guarantee exact monetary representation
        exponent = parsed.as_tuple().exponent
        if isinstance(exponent, int) and exponent < -2:
            raise ValueError("Price must have at most 2 decimal places.")

        return parsed.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    @field_validator("effective_date", mode="before")
    @classmethod
    def validate_effective_date(cls, value: Any) -> dt.date:
        if isinstance(value, dt.date) and not isinstance(value, dt.datetime):
            return value
        if value is None or str(value).strip() == "":
            raise ValueError("Date is required.")
        raw = str(value).strip()
        # Enforce strict ISO-8601 YYYY-MM-DD (Assumption 6)
        if len(raw) != ISO_DATE_PATTERN_LEN or raw[4] != "-" or raw[7] != "-":
            raise ValueError(
                f"Date '{raw}' must strictly follow ISO-8601 format YYYY-MM-DD."
            )
        try:
            return dt.date.fromisoformat(raw)
        except ValueError as exc:
            raise ValueError(
                f"Date '{raw}' is not a valid calendar date in YYYY-MM-DD format."
            ) from exc


class IngestionJobErrorResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    row_number: int
    column_name: str | None = None
    raw_value: str | None = None
    error_message: str
    raw_row: dict[str, Any] | None = None
    created_at: dt.datetime


class IngestionJobSummaryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    filename: str
    file_checksum: str
    idempotency_key: str | None = None
    status: IngestionStatus
    total_rows: int
    processed_rows: int
    inserted_rows: int
    updated_rows: int
    failed_rows: int
    uploaded_by: str
    error_summary: str | None = None
    created_at: dt.datetime
    started_at: dt.datetime | None = None
    completed_at: dt.datetime | None = None


class IngestionJobDetailResponse(IngestionJobSummaryResponse):
    errors: list[IngestionJobErrorResponse] = Field(default_factory=list)
    errors_total: int = 0
    errors_truncated: bool = False


class IngestionJobListResponse(BaseModel):
    items: list[IngestionJobSummaryResponse]
    total: int
    page: int
    page_size: int
    total_pages: int


class FeedUploadResponse(BaseModel):
    job_id: uuid.UUID
    status: IngestionStatus
    filename: str
    file_checksum: str
    idempotency_key: str | None = None
    replayed: bool = False
    message: str


class PriceRecordResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    store_id: str
    sku: str
    product_name: str
    price: Decimal
    currency_code: str
    effective_date: dt.date
    version: int
    last_modified_by: str
    last_source: PriceSource
    created_at: dt.datetime
    updated_at: dt.datetime

    @field_validator("currency_code", mode="before")
    @classmethod
    def strip_currency(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value

    @field_serializer("price")
    def serialize_price(self, value: Decimal) -> str:
        return f"{value:.2f}"


class PriceSearchResponse(BaseModel):
    items: list[PriceRecordResponse]
    total: int
    page: int
    page_size: int
    total_pages: int


class PriceUpdateRequest(BaseModel):
    """Payload for PUT /api/v1/prices/{id} with mandatory optimistic lock version."""

    product_name: str = Field(..., min_length=1, max_length=255)
    price: Decimal = Field(..., ge=Decimal("0.00"), le=MAX_MONETARY_VALUE)
    version: int = Field(..., ge=1, description="Expected record version for optimistic concurrency control.")
    change_reason: str | None = Field(default=None, max_length=500)
    source: PriceSource = Field(default=PriceSource.MANUAL_UI)

    @field_validator("product_name", mode="before")
    @classmethod
    def sanitize_product_name(cls, value: Any) -> str:
        if value is None:
            raise ValueError("product_name is required.")
        sanitized = sanitize_csv_text(str(value))
        if not sanitized:
            raise ValueError("product_name cannot be blank.")
        if len(sanitized) > 255:
            raise ValueError("product_name must not exceed 255 characters.")
        return sanitized

    @field_validator("price", mode="before")
    @classmethod
    def normalize_price(cls, value: Any) -> Decimal:
        if value is None or str(value).strip() == "":
            raise ValueError("price is required.")
        try:
            parsed = Decimal(str(value).strip())
        except InvalidOperation as exc:
            raise ValueError("price must be a valid decimal number.") from exc
        if not parsed.is_finite():
            raise ValueError("price must be finite.")
        if parsed < Decimal("0"):
            raise ValueError("price must be greater than or equal to 0.00.")
        if parsed > MAX_MONETARY_VALUE:
            raise ValueError(f"price exceeds maximum allowed value ({MAX_MONETARY_VALUE}).")
        exponent = parsed.as_tuple().exponent
        if isinstance(exponent, int) and exponent < -2:
            raise ValueError("price must have at most 2 decimal places.")
        return parsed.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)

    @field_validator("change_reason", mode="before")
    @classmethod
    def clean_change_reason(cls, value: Any) -> str | None:
        if value is None:
            return None
        cleaned = str(value).strip()
        return cleaned if cleaned else None


class PriceConflictErrorResponse(BaseModel):
    """Structured HTTP 409 Conflict body returning latest server record (ADR-003)."""

    code: str = "VERSION_CONFLICT"
    message: str
    expected_version: int
    current_version: int
    latest_record: PriceRecordResponse


class PriceAuditLogResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    price_record_id: uuid.UUID
    store_id: str
    sku: str
    effective_date: dt.date
    action: AuditAction
    source: PriceSource
    changed_by: str
    job_id: uuid.UUID | None = None
    previous_product_name: str | None = None
    new_product_name: str
    previous_price: Decimal | None = None
    new_price: Decimal
    currency_code: str
    previous_version: int | None = None
    new_version: int
    change_reason: str | None = None
    changed_at: dt.datetime

    @field_validator("currency_code", mode="before")
    @classmethod
    def strip_currency(cls, value: str) -> str:
        return value.strip() if isinstance(value, str) else value

    @field_serializer("previous_price", "new_price")
    def serialize_decimal(self, value: Decimal | None) -> str | None:
        if value is None:
            return None
        return f"{value:.2f}"


class PriceAuditListResponse(BaseModel):
    price_record_id: uuid.UUID
    items: list[PriceAuditLogResponse]
    total: int

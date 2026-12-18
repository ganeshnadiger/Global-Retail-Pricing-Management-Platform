"""Streaming CSV ingestion service with chunked upserts, sanitization, and partial-success tracking."""

from __future__ import annotations

import csv
import hashlib
import logging
import math
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from fastapi import HTTPException, UploadFile, status
from pydantic import ValidationError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import Settings, get_settings
from app.core.database import AsyncSessionLocal
from app.core.security import validate_csv_upload_metadata
from app.models.pricing import IngestionStatus
from app.repositories.job_repository import JobRepository
from app.repositories.price_repository import PriceRepository
from app.schemas.pricing import (
    CSVRowInput,
    FeedUploadResponse,
    IngestionJobDetailResponse,
    IngestionJobErrorResponse,
    IngestionJobListResponse,
    IngestionJobSummaryResponse,
)

logger = logging.getLogger(__name__)

# Canonical CSV headers mapped from normalized lowercase header -> internal field key (Assumption 5)
CANONICAL_HEADER_MAP: dict[str, str] = {
    "store id": "store_id",
    "sku": "sku",
    "product name": "product_name",
    "price": "price",
    "date": "effective_date",
}

FIELD_TO_DISPLAY_COLUMN: dict[str, str] = {
    "store_id": "Store ID",
    "sku": "SKU",
    "product_name": "Product Name",
    "price": "Price",
    "effective_date": "Date",
}


@dataclass(frozen=True)
class SpooledUploadResult:
    """Result of streaming an uploaded CSV to disk and validating headers."""

    spool_path: Path
    filename: str
    file_checksum: str
    byte_size: int


class CSVIngestionService:
    """Handles streaming upload spooling, validation, chunked bulk upserts, and job tracking."""

    def __init__(
        self,
        session: AsyncSession,
        *,
        settings: Settings | None = None,
    ) -> None:
        self._session = session
        self._settings = settings or get_settings()
        self._job_repo = JobRepository(session)

    async def prepare_and_enqueue_upload(
        self,
        *,
        upload_file: UploadFile,
        actor: str,
        idempotency_key: str | None = None,
    ) -> tuple[FeedUploadResponse, Path | None]:
        """
        Validate upload metadata, stream CSV to disk in bounded 64KB chunks, verify canonical
        headers, enforce idempotency, and create the PENDING ingestion_jobs record.

        Returns (FeedUploadResponse, spooled_file_path_or_None_if_replayed).
        """
        safe_filename = validate_csv_upload_metadata(
            upload_file.filename,
            upload_file.content_type,
        )

        cleaned_idem_key = idempotency_key.strip() if idempotency_key else None
        if cleaned_idem_key == "":
            cleaned_idem_key = None
        if cleaned_idem_key and len(cleaned_idem_key) > 128:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Idempotency-Key header must not exceed 128 characters.",
            )

        # Fast-path idempotency check before spooling file bytes
        if cleaned_idem_key:
            existing_job = await self._job_repo.get_by_idempotency_key(cleaned_idem_key)
            if existing_job is not None:
                return (
                    FeedUploadResponse(
                        job_id=existing_job.id,
                        status=IngestionStatus(existing_job.status),
                        filename=existing_job.filename,
                        file_checksum=existing_job.file_checksum,
                        idempotency_key=existing_job.idempotency_key,
                        replayed=True,
                        message="Idempotent replay: returning existing ingestion job.",
                    ),
                    None,
                )

        spooled = await self._spool_and_validate_headers(
            upload_file=upload_file,
            safe_filename=safe_filename,
        )

        try:
            job = await self._job_repo.create_job(
                filename=spooled.filename,
                file_checksum=spooled.file_checksum,
                uploaded_by=actor,
                idempotency_key=cleaned_idem_key,
            )
        except IntegrityError:
            # Concurrent duplicate Idempotency-Key race condition
            await self._session.rollback()
            self._safe_unlink(spooled.spool_path)
            if cleaned_idem_key:
                existing_job = await self._job_repo.get_by_idempotency_key(
                    cleaned_idem_key
                )
                if existing_job is not None:
                    return (
                        FeedUploadResponse(
                            job_id=existing_job.id,
                            status=IngestionStatus(existing_job.status),
                            filename=existing_job.filename,
                            file_checksum=existing_job.file_checksum,
                            idempotency_key=existing_job.idempotency_key,
                            replayed=True,
                            message="Idempotent replay: returning existing ingestion job.",
                        ),
                        None,
                    )
            raise

        response = FeedUploadResponse(
            job_id=job.id,
            status=IngestionStatus(job.status),
            filename=job.filename,
            file_checksum=job.file_checksum,
            idempotency_key=job.idempotency_key,
            replayed=False,
            message="Pricing feed accepted for asynchronous chunked ingestion.",
        )
        return response, spooled.spool_path

    async def _spool_and_validate_headers(
        self,
        *,
        upload_file: UploadFile,
        safe_filename: str,
    ) -> SpooledUploadResult:
        """Stream UploadFile to disk in 64KB chunks while computing SHA-256 and checking size/headers."""
        spool_dir = self._settings.upload_spool_dir
        spool_dir.mkdir(parents=True, exist_ok=True)
        spool_path = spool_dir / f"{uuid.uuid4().hex}_{safe_filename}"

        hasher = hashlib.sha256()
        total_bytes = 0
        max_bytes = self._settings.max_upload_size_bytes
        buffer_size = self._settings.upload_stream_buffer_bytes

        try:
            with spool_path.open("wb") as out_fp:
                while True:
                    chunk = await upload_file.read(buffer_size)
                    if not chunk:
                        break
                    total_bytes += len(chunk)
                    if total_bytes > max_bytes:
                        raise HTTPException(
                            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
                            detail=(
                                f"Uploaded file exceeds maximum allowed size of "
                                f"{self._settings.max_upload_size_mb} MB."
                            ),
                        )
                    hasher.update(chunk)
                    out_fp.write(chunk)

            if total_bytes == 0:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail="Uploaded CSV file is empty.",
                )

            self._validate_csv_header_line(spool_path)
        except Exception:
            self._safe_unlink(spool_path)
            raise
        finally:
            await upload_file.close()

        return SpooledUploadResult(
            spool_path=spool_path,
            filename=safe_filename,
            file_checksum=hasher.hexdigest(),
            byte_size=total_bytes,
        )

    @staticmethod
    def _validate_csv_header_line(spool_path: Path) -> dict[str, str]:
        """Validate UTF-8 encoding and presence of all 5 canonical CSV headers."""
        try:
            with spool_path.open("r", encoding="utf-8-sig", newline="") as fp:
                reader = csv.reader(fp)
                raw_headers = next(reader, None)
        except UnicodeDecodeError as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="CSV file must be valid UTF-8 encoded text.",
            ) from exc
        except csv.Error as exc:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Malformed CSV header structure: {exc}",
            ) from exc

        if not raw_headers:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="CSV file does not contain a header row.",
            )

        normalized_to_raw: dict[str, str] = {}
        for header in raw_headers:
            norm = header.strip().lower()
            if norm and norm not in normalized_to_raw:
                normalized_to_raw[norm] = header

        missing = [
            FIELD_TO_DISPLAY_COLUMN[internal_key]
            for norm_name, internal_key in CANONICAL_HEADER_MAP.items()
            if norm_name not in normalized_to_raw
        ]
        if missing:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=(
                    f"Missing required CSV header(s): {', '.join(missing)}. "
                    "Required headers are: Store ID, SKU, Product Name, Price, Date."
                ),
            )

        return normalized_to_raw

    @staticmethod
    async def process_spooled_feed(
        *,
        job_id: uuid.UUID,
        spool_path: Path,
        actor: str,
        session_factory: async_sessionmaker[AsyncSession] | None = None,
        settings: Settings | None = None,
    ) -> None:
        """
        Background worker entrypoint: streams the spooled CSV file line-by-line in bounded
        chunks, validates rows with Pydantic v2, deduplicates intra-chunk natural keys
        (last-row-wins), upserts into PostgreSQL with transactional audit logs, and records
        row-level errors for partial-success visibility (ADR-002 & ADR-006).
        """
        active_settings = settings or get_settings()
        active_factory = session_factory or AsyncSessionLocal
        chunk_size = active_settings.ingestion_chunk_size

        total_rows = 0
        valid_rows_total = 0
        failed_rows_total = 0

        try:
            async with active_factory() as session:
                job_repo = JobRepository(session)
                price_repo = PriceRepository(session)

                await job_repo.mark_processing(job_id)

                try:
                    with spool_path.open("r", encoding="utf-8-sig", newline="") as fp:
                        reader = csv.DictReader(fp)
                        if not reader.fieldnames:
                            await job_repo.finalize_job(
                                job_id,
                                status=IngestionStatus.FAILED,
                                error_summary="CSV file does not contain a valid header row.",
                            )
                            return

                        header_lookup = {
                            name.strip().lower(): name
                            for name in reader.fieldnames
                            if name is not None and name.strip()
                        }

                        chunk_valid_rows: list[dict[str, Any]] = []
                        chunk_errors: list[dict[str, Any]] = []
                        chunk_raw_count = 0

                        for row_number, raw_row in enumerate(reader, start=2):
                            # Skip completely blank trailing lines cleanly
                            if _is_blank_row(raw_row):
                                continue

                            total_rows += 1
                            chunk_raw_count += 1

                            parsed_row, row_errors = _validate_csv_row(
                                row_number=row_number,
                                raw_row=raw_row,
                                header_lookup=header_lookup,
                            )

                            if row_errors:
                                chunk_errors.extend(row_errors)
                                failed_rows_total += 1
                            elif parsed_row is not None:
                                chunk_valid_rows.append(parsed_row)

                            if chunk_raw_count >= chunk_size:
                                chunk_valid_accepted, chunk_store_rejected = (
                                    await _flush_chunk(
                                        session=session,
                                        job_repo=job_repo,
                                        price_repo=price_repo,
                                        job_id=job_id,
                                        actor=actor,
                                        valid_rows=chunk_valid_rows,
                                        errors=chunk_errors,
                                        raw_row_count=chunk_raw_count,
                                    )
                                )
                                valid_rows_total += chunk_valid_accepted
                                failed_rows_total += chunk_store_rejected
                                chunk_valid_rows.clear()
                                chunk_errors.clear()
                                chunk_raw_count = 0

                        # Flush final partial chunk
                        if chunk_raw_count > 0:
                            chunk_valid_accepted, chunk_store_rejected = (
                                await _flush_chunk(
                                    session=session,
                                    job_repo=job_repo,
                                    price_repo=price_repo,
                                    job_id=job_id,
                                    actor=actor,
                                    valid_rows=chunk_valid_rows,
                                    errors=chunk_errors,
                                    raw_row_count=chunk_raw_count,
                                )
                            )
                            valid_rows_total += chunk_valid_accepted
                            failed_rows_total += chunk_store_rejected

                except UnicodeDecodeError as exc:
                    await session.rollback()
                    await job_repo.finalize_job(
                        job_id,
                        status=IngestionStatus.FAILED,
                        error_summary=f"UTF-8 decoding failed while streaming CSV: {exc}",
                    )
                    logger.warning(
                        "CSV ingestion job %s failed due to UTF-8 decoding error.",
                        job_id,
                    )
                    return
                except csv.Error as exc:
                    await session.rollback()
                    await job_repo.finalize_job(
                        job_id,
                        status=IngestionStatus.FAILED,
                        error_summary=f"CSV parsing error: {exc}",
                    )
                    logger.warning(
                        "CSV ingestion job %s failed due to CSV parse error: %s",
                        job_id,
                        exc,
                    )
                    return
                except Exception as exc:
                    await session.rollback()
                    await job_repo.finalize_job(
                        job_id,
                        status=IngestionStatus.FAILED,
                        error_summary=f"Unexpected ingestion error: {type(exc).__name__}",
                    )
                    logger.exception(
                        "Unexpected failure while processing CSV ingestion job %s.",
                        job_id,
                    )
                    return

                # Determine deterministic terminal status (ADR-002)
                if total_rows == 0:
                    final_status = IngestionStatus.FAILED
                    summary = "CSV file contained headers but no data rows."
                elif failed_rows_total == 0:
                    final_status = IngestionStatus.COMPLETED
                    summary = None
                elif valid_rows_total > 0:
                    final_status = IngestionStatus.PARTIAL_SUCCESS
                    summary = (
                        f"Completed with partial success: {valid_rows_total} valid row(s) "
                        f"processed and {failed_rows_total} row(s) failed validation."
                    )
                else:
                    final_status = IngestionStatus.FAILED
                    summary = (
                        f"All {failed_rows_total} data row(s) failed validation; "
                        "no pricing records were committed."
                    )

                await job_repo.finalize_job(
                    job_id,
                    status=final_status,
                    error_summary=summary,
                )
                logger.info(
                    "Finished ingestion job %s with status=%s total=%d valid=%d failed=%d",
                    job_id,
                    final_status.value,
                    total_rows,
                    valid_rows_total,
                    failed_rows_total,
                )
        finally:
            CSVIngestionService._safe_unlink(spool_path)

    async def list_jobs(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
    ) -> IngestionJobListResponse:
        items, total = await self._job_repo.list_jobs(page=page, page_size=page_size)
        total_pages = math.ceil(total / page_size) if total > 0 else 0
        return IngestionJobListResponse(
            items=[IngestionJobSummaryResponse.model_validate(job) for job in items],
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )

    async def get_job_detail(
        self,
        job_id: uuid.UUID,
        *,
        error_limit: int = 500,
    ) -> IngestionJobDetailResponse | None:
        job, errors, errors_total = await self._job_repo.get_job_with_errors(
            job_id, error_limit=error_limit
        )
        if job is None:
            return None

        summary = IngestionJobSummaryResponse.model_validate(job)
        return IngestionJobDetailResponse(
            **summary.model_dump(),
            errors=[IngestionJobErrorResponse.model_validate(e) for e in errors],
            errors_total=errors_total,
            errors_truncated=errors_total > len(errors),
        )

    @staticmethod
    def _safe_unlink(path: Path) -> None:
        try:
            if path.exists():
                path.unlink()
        except OSError:
            logger.warning("Failed to remove temporary spooled file %s.", path)


def _is_blank_row(raw_row: dict[Any, Any]) -> bool:
    for key, val in raw_row.items():
        if key is None:
            if isinstance(val, list) and any(str(v).strip() for v in val if v is not None):
                return False
        elif val is not None and str(val).strip() != "":
            return False
    return True


def _sanitize_raw_row_for_jsonb(raw_row: dict[Any, Any]) -> dict[str, Any]:
    """Convert csv.DictReader row (which may include None key for extra columns) into safe JSONB."""
    safe: dict[str, Any] = {}
    for key, val in raw_row.items():
        k_str = "__extra_columns__" if key is None else str(key)
        if isinstance(val, list):
            safe[k_str] = [str(item) if item is not None else "" for item in val]
        elif val is None:
            safe[k_str] = None
        else:
            safe[k_str] = str(val).replace("\x00", "")
    return safe


def _validate_csv_row(
    *,
    row_number: int,
    raw_row: dict[Any, Any],
    header_lookup: dict[str, str],
) -> tuple[dict[str, Any] | None, list[dict[str, Any]]]:
    """Validate a single CSV row via Pydantic v2 and return either a clean row dict or error entries."""
    safe_raw_row = _sanitize_raw_row_for_jsonb(raw_row)

    # Detect structural column overflow (extra unquoted commas on a row)
    if None in raw_row and raw_row[None]:
        return (
            None,
            [
                {
                    "row_number": row_number,
                    "column_name": None,
                    "raw_value": ", ".join(str(x) for x in raw_row[None]),
                    "error_message": (
                        "Row contains extra unexpected columns beyond the CSV header definition."
                    ),
                    "raw_row": safe_raw_row,
                }
            ],
        )

    extracted: dict[str, Any] = {}
    for norm_header, internal_key in CANONICAL_HEADER_MAP.items():
        actual_header = header_lookup[norm_header]
        extracted[internal_key] = raw_row.get(actual_header)

    try:
        validated = CSVRowInput.model_validate(extracted)
    except ValidationError as exc:
        row_errors: list[dict[str, Any]] = []
        for err in exc.errors():
            loc = err.get("loc", ())
            field_key = str(loc[0]) if loc else None
            display_col = (
                FIELD_TO_DISPLAY_COLUMN.get(field_key, field_key)
                if field_key
                else None
            )
            raw_val = extracted.get(field_key) if field_key else None
            msg = err.get("msg", "Invalid field value.")
            if msg.startswith("Value error, "):
                msg = msg[len("Value error, ") :]

            row_errors.append(
                {
                    "row_number": row_number,
                    "column_name": display_col,
                    "raw_value": str(raw_val) if raw_val is not None else None,
                    "error_message": msg,
                    "raw_row": safe_raw_row,
                }
            )
        return None, row_errors

    return (
        {
            "row_number": row_number,
            "store_id": validated.store_id,
            "sku": validated.sku,
            "product_name": validated.product_name,
            "price": validated.price,
            "effective_date": validated.effective_date,
            "raw_row": safe_raw_row,
        },
        [],
    )


async def _flush_chunk(
    *,
    session: AsyncSession,
    job_repo: JobRepository,
    price_repo: PriceRepository,
    job_id: uuid.UUID,
    actor: str,
    valid_rows: list[dict[str, Any]],
    errors: list[dict[str, Any]],
    raw_row_count: int,
) -> tuple[int, int]:
    """
    Atomically commit one bounded chunk:
    1. Intra-chunk natural key deduplication (last-row-wins, ADR-002).
    2. Bulk PostgreSQL ON CONFLICT DO UPDATE + transactional price_audit_logs.
    3. Bulk insert row-level errors (validation + strict store rejection).
    4. Increment ingestion_jobs counters in the same transaction.
    """
    # Intra-chunk deduplication: last occurrence of (store_id, sku, effective_date) wins
    dedup_map: dict[tuple[str, str, Any], dict[str, Any]] = {}
    for row in valid_rows:
        natural_key = (row["store_id"], row["sku"], row["effective_date"])
        dedup_map[natural_key] = row

    deduped_rows = list(dedup_map.values())
    raw_failed_row_count = len({err["row_number"] for err in errors})

    stats = await price_repo.bulk_upsert_chunk(
        rows=deduped_rows,
        job_id=job_id,
        actor=actor,
    )

    all_errors = list(errors)
    store_rejected_count = len(stats.rejected_store_errors)
    if stats.rejected_store_errors:
        all_errors.extend(stats.rejected_store_errors)

    await job_repo.bulk_insert_errors(job_id, all_errors, commit=False)
    await job_repo.increment_progress(
        job_id,
        total_rows_delta=raw_row_count,
        processed_rows_delta=raw_row_count,
        inserted_rows_delta=stats.inserted,
        updated_rows_delta=stats.updated,
        failed_rows_delta=raw_failed_row_count + store_rejected_count,
        commit=False,
    )
    await session.commit()

    valid_accepted = len(valid_rows) - store_rejected_count
    return valid_accepted, store_rejected_count

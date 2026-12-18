"""Repository for CSV ingestion job lifecycle tracking and row-level error storage."""

from __future__ import annotations

import datetime as dt
import uuid
from typing import Any

from sqlalchemy import func, insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.pricing import IngestionJob, IngestionJobError, IngestionStatus


class JobRepository:
    """Encapsulates persistence operations for ingestion_jobs and ingestion_job_errors."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def get_by_idempotency_key(self, idempotency_key: str) -> IngestionJob | None:
        stmt = select(IngestionJob).where(
            IngestionJob.idempotency_key == idempotency_key
        )
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def create_job(
        self,
        *,
        filename: str,
        file_checksum: str,
        uploaded_by: str,
        idempotency_key: str | None = None,
    ) -> IngestionJob:
        job = IngestionJob(
            filename=filename,
            file_checksum=file_checksum,
            idempotency_key=idempotency_key,
            status=IngestionStatus.PENDING.value,
            uploaded_by=uploaded_by,
        )
        self._session.add(job)
        await self._session.commit()
        await self._session.refresh(job)
        return job

    async def mark_processing(self, job_id: uuid.UUID) -> None:
        now = dt.datetime.now(dt.timezone.utc)
        stmt = (
            update(IngestionJob)
            .where(IngestionJob.id == job_id)
            .values(
                status=IngestionStatus.PROCESSING.value,
                started_at=now,
            )
        )
        await self._session.execute(stmt)
        await self._session.commit()

    async def increment_progress(
        self,
        job_id: uuid.UUID,
        *,
        total_rows_delta: int = 0,
        processed_rows_delta: int = 0,
        inserted_rows_delta: int = 0,
        updated_rows_delta: int = 0,
        failed_rows_delta: int = 0,
        commit: bool = False,
    ) -> None:
        stmt = (
            update(IngestionJob)
            .where(IngestionJob.id == job_id)
            .values(
                total_rows=IngestionJob.total_rows + total_rows_delta,
                processed_rows=IngestionJob.processed_rows + processed_rows_delta,
                inserted_rows=IngestionJob.inserted_rows + inserted_rows_delta,
                updated_rows=IngestionJob.updated_rows + updated_rows_delta,
                failed_rows=IngestionJob.failed_rows + failed_rows_delta,
            )
        )
        await self._session.execute(stmt)
        if commit:
            await self._session.commit()

    async def bulk_insert_errors(
        self,
        job_id: uuid.UUID,
        errors: list[dict[str, Any]],
        *,
        commit: bool = False,
    ) -> None:
        if not errors:
            return
        payload = [
            {
                "job_id": job_id,
                "row_number": err["row_number"],
                "column_name": err.get("column_name"),
                "raw_value": err.get("raw_value"),
                "error_message": err["error_message"],
                "raw_row": err.get("raw_row"),
            }
            for err in errors
        ]
        await self._session.execute(insert(IngestionJobError), payload)
        if commit:
            await self._session.commit()

    async def finalize_job(
        self,
        job_id: uuid.UUID,
        *,
        status: IngestionStatus,
        error_summary: str | None = None,
    ) -> None:
        now = dt.datetime.now(dt.timezone.utc)
        stmt = (
            update(IngestionJob)
            .where(IngestionJob.id == job_id)
            .values(
                status=status.value,
                error_summary=error_summary,
                completed_at=now,
            )
        )
        await self._session.execute(stmt)
        await self._session.commit()

    async def get_job_with_errors(
        self,
        job_id: uuid.UUID,
        *,
        error_limit: int = 500,
    ) -> tuple[IngestionJob | None, list[IngestionJobError], int]:
        job_stmt = select(IngestionJob).where(IngestionJob.id == job_id)
        job_res = await self._session.execute(job_stmt)
        job = job_res.scalar_one_or_none()
        if job is None:
            return None, [], 0

        count_stmt = select(func.count(IngestionJobError.id)).where(
            IngestionJobError.job_id == job_id
        )
        errors_total = int((await self._session.execute(count_stmt)).scalar_one())

        err_stmt = (
            select(IngestionJobError)
            .where(IngestionJobError.job_id == job_id)
            .order_by(IngestionJobError.row_number.asc(), IngestionJobError.id.asc())
            .limit(error_limit)
        )
        errors = list((await self._session.execute(err_stmt)).scalars().all())
        return job, errors, errors_total

    async def list_jobs(
        self,
        *,
        page: int = 1,
        page_size: int = 20,
    ) -> tuple[list[IngestionJob], int]:
        count_stmt = select(func.count(IngestionJob.id))
        total = int((await self._session.execute(count_stmt)).scalar_one())

        offset = (page - 1) * page_size
        stmt = (
            select(IngestionJob)
            .order_by(IngestionJob.created_at.desc())
            .offset(offset)
            .limit(page_size)
        )
        items = list((await self._session.execute(stmt)).scalars().all())
        return items, total


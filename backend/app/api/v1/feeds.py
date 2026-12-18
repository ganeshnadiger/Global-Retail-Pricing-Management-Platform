"""CSV pricing feed upload and asynchronous ingestion job status endpoints."""

from __future__ import annotations

import uuid

from fastapi import (
    APIRouter,
    BackgroundTasks,
    Depends,
    File,
    Header,
    Query,
    UploadFile,
    status,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.security import get_current_actor
from app.schemas.pricing import (
    ErrorResponse,
    FeedUploadResponse,
    IngestionJobDetailResponse,
    IngestionJobListResponse,
)
from app.services.csv_ingestion_service import CSVIngestionService
from app.services.pricing_service import RecordNotFoundError

router = APIRouter(prefix="/feeds", tags=["Pricing Feeds"])


@router.post(
    "/upload",
    response_model=FeedUploadResponse,
    status_code=status.HTTP_202_ACCEPTED,
    responses={
        400: {"model": ErrorResponse},
        413: {"model": ErrorResponse},
        415: {"model": ErrorResponse},
    },
    summary="Upload a store pricing CSV feed for asynchronous chunked ingestion",
)
async def upload_pricing_feed(
    background_tasks: BackgroundTasks,
    file: UploadFile = File(..., description="UTF-8 CSV file with Store ID, SKU, Product Name, Price, Date headers."),
    idempotency_key: str | None = Header(default=None, alias="Idempotency-Key"),
    actor: str = Depends(get_current_actor),
    session: AsyncSession = Depends(get_db_session),
) -> FeedUploadResponse:
    service = CSVIngestionService(session)
    response, spool_path = await service.prepare_and_enqueue_upload(
        upload_file=file,
        actor=actor,
        idempotency_key=idempotency_key,
    )

    if spool_path is not None and not response.replayed:
        background_tasks.add_task(
            CSVIngestionService.process_spooled_feed,
            job_id=response.job_id,
            spool_path=spool_path,
            actor=actor,
        )

    return response


@router.get(
    "/jobs",
    response_model=IngestionJobListResponse,
    summary="List recent CSV ingestion jobs with pagination",
)
async def list_ingestion_jobs(
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    session: AsyncSession = Depends(get_db_session),
) -> IngestionJobListResponse:
    service = CSVIngestionService(session)
    return await service.list_jobs(page=page, page_size=page_size)


@router.get(
    "/jobs/{job_id}",
    response_model=IngestionJobDetailResponse,
    responses={404: {"model": ErrorResponse}},
    summary="Retrieve ingestion job status, row counters, and row-level validation errors",
)
async def get_ingestion_job(
    job_id: uuid.UUID,
    error_limit: int = Query(default=500, ge=1, le=2000),
    session: AsyncSession = Depends(get_db_session),
) -> IngestionJobDetailResponse:
    service = CSVIngestionService(session)
    detail = await service.get_job_detail(job_id, error_limit=error_limit)
    if detail is None:
        raise RecordNotFoundError(f"Ingestion job '{job_id}' was not found.")
    return detail

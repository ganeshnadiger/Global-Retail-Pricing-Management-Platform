"""Liveness and readiness health check endpoint."""

from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Response, status

from app.core.config import get_settings
from app.core.database import check_db_health
from app.schemas.pricing import HealthResponse

router = APIRouter(tags=["Health"])


@router.get(
    "/health",
    response_model=HealthResponse,
    summary="Service and PostgreSQL health probe",
)
async def health_check(response: Response) -> HealthResponse:
    settings = get_settings()
    db_ok = await check_db_health()
    if not db_ok:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE

    return HealthResponse(
        status="ok" if db_ok else "degraded",
        database="connected" if db_ok else "unreachable",
        version=settings.app_version,
        timestamp=dt.datetime.now(dt.timezone.utc),
    )

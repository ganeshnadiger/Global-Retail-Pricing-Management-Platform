"""Multi-criteria pricing search, optimistic-locked updates, audit history, and store lookups."""

from __future__ import annotations

import datetime as dt
import uuid
from decimal import Decimal

from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_db_session
from app.core.security import get_current_actor
from app.schemas.pricing import (
    ErrorResponse,
    PriceAuditListResponse,
    PriceConflictErrorResponse,
    PriceRecordResponse,
    PriceSearchResponse,
    PriceSortBy,
    PriceUpdateRequest,
    SortOrder,
    StoreListResponse,
)
from app.services.pricing_service import PricingService

router = APIRouter(tags=["Pricing Records & Stores"])


@router.get(
    "/prices",
    response_model=PriceSearchResponse,
    responses={400: {"model": ErrorResponse}},
    summary="Search store-level pricing records with multi-criteria filters, sorting, and pagination",
)
async def search_prices(
    store_id: str | None = Query(default=None, max_length=32),
    sku: str | None = Query(default=None, max_length=64),
    product_name: str | None = Query(
        default=None,
        max_length=255,
        description="Case-insensitive substring match backed by pg_trgm GIN index.",
    ),
    currency_code: str | None = Query(default=None, min_length=3, max_length=3),
    date_from: dt.date | None = Query(default=None),
    date_to: dt.date | None = Query(default=None),
    min_price: Decimal | None = Query(default=None, ge=Decimal("0.00")),
    max_price: Decimal | None = Query(default=None, ge=Decimal("0.00")),
    sort_by: PriceSortBy = Query(default=PriceSortBy.EFFECTIVE_DATE),
    sort_order: SortOrder = Query(default=SortOrder.DESC),
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
    session: AsyncSession = Depends(get_db_session),
) -> PriceSearchResponse:
    service = PricingService(session)
    return await service.search_prices(
        store_id=store_id,
        sku=sku,
        product_name=product_name,
        currency_code=currency_code,
        date_from=date_from,
        date_to=date_to,
        min_price=min_price,
        max_price=max_price,
        sort_by=sort_by,
        sort_order=sort_order,
        page=page,
        page_size=page_size,
    )


@router.get(
    "/prices/{record_id}",
    response_model=PriceRecordResponse,
    responses={404: {"model": ErrorResponse}},
    summary="Fetch a single pricing record by UUID",
)
async def get_price_record(
    record_id: uuid.UUID,
    session: AsyncSession = Depends(get_db_session),
) -> PriceRecordResponse:
    service = PricingService(session)
    return await service.get_price_by_id(record_id)


@router.put(
    "/prices/{record_id}",
    response_model=PriceRecordResponse,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": PriceConflictErrorResponse},
        422: {"model": ErrorResponse},
    },
    summary="Update a pricing record with optimistic concurrency control (version) and audit logging",
)
async def update_price_record(
    record_id: uuid.UUID,
    payload: PriceUpdateRequest,
    actor: str = Depends(get_current_actor),
    session: AsyncSession = Depends(get_db_session),
) -> PriceRecordResponse:
    service = PricingService(session)
    return await service.update_price(
        record_id=record_id,
        payload=payload,
        actor=actor,
    )


@router.get(
    "/prices/{record_id}/audit",
    response_model=PriceAuditListResponse,
    responses={404: {"model": ErrorResponse}},
    summary="Retrieve the immutable audit history for a pricing record",
)
async def get_price_audit_history(
    record_id: uuid.UUID,
    limit: int = Query(default=100, ge=1, le=500),
    session: AsyncSession = Depends(get_db_session),
) -> PriceAuditListResponse:
    service = PricingService(session)
    return await service.get_audit_history(record_id, limit=limit)


@router.get(
    "/stores",
    response_model=StoreListResponse,
    summary="List registered multi-country retail stores and their currencies",
)
async def list_stores(
    active_only: bool = Query(default=True),
    session: AsyncSession = Depends(get_db_session),
) -> StoreListResponse:
    service = PricingService(session)
    return await service.list_stores(active_only=active_only)

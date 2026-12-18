"""Pricing domain service: multi-criteria search, optimistic-locked edits, and audit history."""

from __future__ import annotations

import datetime as dt
import math
import uuid
from decimal import Decimal

from sqlalchemy.ext.asyncio import AsyncSession

from app.repositories.price_repository import PriceRepository
from app.schemas.pricing import (
    PriceAuditListResponse,
    PriceAuditLogResponse,
    PriceConflictErrorResponse,
    PriceRecordResponse,
    PriceSearchResponse,
    PriceSortBy,
    PriceUpdateRequest,
    SortOrder,
    StoreListResponse,
    StoreResponse,
)


class RecordNotFoundError(Exception):
    """Raised when a requested pricing record or job does not exist."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class InvalidQueryParameterError(Exception):
    """Raised when filter parameters violate logical invariants (e.g. date_from > date_to)."""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class OptimisticLockConflictError(Exception):
    """Raised on stale version edit to return structured HTTP 409 Conflict (ADR-003)."""

    def __init__(self, payload: PriceConflictErrorResponse) -> None:
        super().__init__(payload.message)
        self.payload = payload


class PricingService:
    """Orchestrates pricing queries, optimistic locking, store lookups, and audit reads."""

    def __init__(self, session: AsyncSession) -> None:
        self._repo = PriceRepository(session)

    async def list_stores(self, *, active_only: bool = True) -> StoreListResponse:
        stores = await self._repo.list_stores(active_only=active_only)
        items = [StoreResponse.model_validate(store) for store in stores]
        return StoreListResponse(items=items, total=len(items))

    async def search_prices(
        self,
        *,
        store_id: str | None = None,
        sku: str | None = None,
        product_name: str | None = None,
        currency_code: str | None = None,
        date_from: dt.date | None = None,
        date_to: dt.date | None = None,
        min_price: Decimal | None = None,
        max_price: Decimal | None = None,
        sort_by: PriceSortBy = PriceSortBy.EFFECTIVE_DATE,
        sort_order: SortOrder = SortOrder.DESC,
        page: int = 1,
        page_size: int = 20,
    ) -> PriceSearchResponse:
        if date_from is not None and date_to is not None and date_from > date_to:
            raise InvalidQueryParameterError(
                "date_from must be less than or equal to date_to."
            )

        if min_price is not None and max_price is not None and min_price > max_price:
            raise InvalidQueryParameterError(
                "min_price must be less than or equal to max_price."
            )

        records, total = await self._repo.search_prices(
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

        total_pages = math.ceil(total / page_size) if total > 0 else 0
        return PriceSearchResponse(
            items=[PriceRecordResponse.model_validate(record) for record in records],
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )

    async def get_price_by_id(self, record_id: uuid.UUID) -> PriceRecordResponse:
        record = await self._repo.get_by_id(record_id)
        if record is None:
            raise RecordNotFoundError(f"Pricing record '{record_id}' was not found.")
        return PriceRecordResponse.model_validate(record)

    async def update_price(
        self,
        *,
        record_id: uuid.UUID,
        payload: PriceUpdateRequest,
        actor: str,
    ) -> PriceRecordResponse:
        result = await self._repo.update_price_with_optimistic_lock(
            record_id=record_id,
            product_name=payload.product_name,
            price=payload.price,
            expected_version=payload.version,
            actor=actor,
            source=payload.source,
            change_reason=payload.change_reason,
        )

        if result.not_found:
            raise RecordNotFoundError(f"Pricing record '{record_id}' was not found.")

        if result.conflict_record is not None:
            latest = PriceRecordResponse.model_validate(result.conflict_record)
            conflict_payload = PriceConflictErrorResponse(
                code="VERSION_CONFLICT",
                message=(
                    f"Record has been modified by '{latest.last_modified_by}' "
                    f"(expected version {payload.version}, current server version is "
                    f"{latest.version}). Refresh the record before saving again."
                ),
                expected_version=payload.version,
                current_version=latest.version,
                latest_record=latest,
            )
            raise OptimisticLockConflictError(conflict_payload)

        assert result.updated_record is not None
        return PriceRecordResponse.model_validate(result.updated_record)

    async def get_audit_history(
        self,
        record_id: uuid.UUID,
        *,
        limit: int = 100,
    ) -> PriceAuditListResponse:
        exists, logs, total = await self._repo.get_audit_history(
            record_id, limit=limit
        )
        if not exists:
            raise RecordNotFoundError(f"Pricing record '{record_id}' was not found.")

        return PriceAuditListResponse(
            price_record_id=record_id,
            items=[PriceAuditLogResponse.model_validate(entry) for entry in logs],
            total=total,
        )

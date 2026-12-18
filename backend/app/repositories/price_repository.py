"""Repository for pricing records, bulk CSV upserts, optimistic locking, and audit logs."""

from __future__ import annotations

import datetime as dt
import uuid
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

from sqlalchemy import asc, desc, func, insert, or_, select, tuple_, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.models.pricing import (
    AuditAction,
    PriceAuditLog,
    PriceRecord,
    PriceSource,
    Store,
)
from app.schemas.pricing import PriceSortBy, SortOrder


@dataclass(frozen=True)
class UpsertChunkStats:
    inserted: int
    updated: int
    unchanged: int
    rejected_store_errors: list[dict[str, Any]]


@dataclass(frozen=True)
class OptimisticLockResult:
    updated_record: PriceRecord | None
    conflict_record: PriceRecord | None
    not_found: bool = False


SORT_COLUMN_ALLOWLIST = {
    PriceSortBy.EFFECTIVE_DATE: PriceRecord.effective_date,
    PriceSortBy.PRICE: PriceRecord.price,
    PriceSortBy.STORE_ID: PriceRecord.store_id,
    PriceSortBy.SKU: PriceRecord.sku,
    PriceSortBy.PRODUCT_NAME: PriceRecord.product_name,
    PriceSortBy.UPDATED_AT: PriceRecord.updated_at,
    PriceSortBy.CREATED_AT: PriceRecord.created_at,
}


class PriceRepository:
    """Encapsulates parameterized SQLAlchemy 2.0 queries for stores, prices, and audit logs."""

    def __init__(self, session: AsyncSession) -> None:
        self._session = session

    async def list_stores(self, *, active_only: bool = True) -> list[Store]:
        stmt = select(Store)
        if active_only:
            stmt = stmt.where(Store.is_active.is_(True))
        stmt = stmt.order_by(Store.country_code.asc(), Store.store_id.asc())
        result = await self._session.execute(stmt)
        return list(result.scalars().all())

    async def resolve_store_currencies(
        self,
        store_ids: set[str],
    ) -> tuple[dict[str, str], set[str]]:
        """
        Resolve store_id -> currency_code from the stores master table (ADR-005).
        When strict_store_validation is False, auto-registers unknown store_ids with
        default multi-country metadata so demo/onboarding feeds succeed cleanly.
        """
        if not store_ids:
            return {}, set()

        stmt = select(Store.store_id, Store.currency_code).where(
            Store.store_id.in_(store_ids)
        )
        rows = (await self._session.execute(stmt)).all()
        currency_map: dict[str, str] = {
            row.store_id: row.currency_code.strip() for row in rows
        }

        missing = store_ids - set(currency_map.keys())
        if not missing:
            return currency_map, set()

        settings = get_settings()
        if settings.strict_store_validation:
            return currency_map, missing

        new_store_rows = [
            {
                "store_id": sid,
                "store_name": f"Retail Store {sid}",
                "country_code": settings.default_store_country_code,
                "region_code": settings.default_store_region_code,
                "currency_code": settings.default_store_currency_code,
                "timezone": settings.default_store_timezone,
                "is_active": True,
            }
            for sid in sorted(missing)
        ]
        insert_stmt = (
            pg_insert(Store)
            .values(new_store_rows)
            .on_conflict_do_nothing(index_elements=[Store.store_id])
        )
        await self._session.execute(insert_stmt)

        for sid in missing:
            currency_map[sid] = settings.default_store_currency_code

        return currency_map, set()

    async def bulk_upsert_chunk(
        self,
        *,
        rows: list[dict[str, Any]],
        job_id: uuid.UUID,
        actor: str,
    ) -> UpsertChunkStats:
        """
        Execute an idempotent chunked PostgreSQL INSERT ... ON CONFLICT DO UPDATE
        with pre-upsert snapshot diffing and bulk transactional audit log inserts
        (ADR-001, ADR-002, ADR-004).

        Caller is responsible for intra-chunk natural key deduplication before invoking.
        """
        if not rows:
            return UpsertChunkStats(0, 0, 0, [])

        unique_store_ids = {row["store_id"] for row in rows}
        currency_map, rejected_stores = await self.resolve_store_currencies(
            unique_store_ids
        )

        rejected_store_errors: list[dict[str, Any]] = []
        eligible_rows: list[dict[str, Any]] = []
        for row in rows:
            if row["store_id"] in rejected_stores:
                rejected_store_errors.append(
                    {
                        "row_number": row["row_number"],
                        "column_name": "Store ID",
                        "raw_value": row["store_id"],
                        "error_message": (
                            f"Store ID '{row['store_id']}' does not exist in the Store Master "
                            "(STRICT_STORE_VALIDATION is enabled)."
                        ),
                        "raw_row": row.get("raw_row"),
                    }
                )
            else:
                eligible_rows.append(row)

        if not eligible_rows:
            return UpsertChunkStats(0, 0, 0, rejected_store_errors)

        # 1. Snapshot existing rows for this chunk's natural keys in a single query
        natural_keys = [
            (r["store_id"], r["sku"], r["effective_date"]) for r in eligible_rows
        ]
        existing_stmt = select(
            PriceRecord.id,
            PriceRecord.store_id,
            PriceRecord.sku,
            PriceRecord.effective_date,
            PriceRecord.product_name,
            PriceRecord.price,
            PriceRecord.currency_code,
            PriceRecord.version,
        ).where(
            tuple_(
                PriceRecord.store_id,
                PriceRecord.sku,
                PriceRecord.effective_date,
            ).in_(natural_keys)
        )
        existing_rows = (await self._session.execute(existing_stmt)).all()
        existing_map: dict[tuple[str, str, dt.date], Any] = {
            (r.store_id, r.sku, r.effective_date): r for r in existing_rows
        }

        # 2. Execute bulk INSERT ... ON CONFLICT DO UPDATE (only mutating rows with real diffs)
        now = dt.datetime.now(dt.timezone.utc)
        upsert_values = [
            {
                "store_id": r["store_id"],
                "sku": r["sku"],
                "product_name": r["product_name"],
                "price": r["price"],
                "currency_code": currency_map[r["store_id"]],
                "effective_date": r["effective_date"],
                "version": 1,
                "last_modified_by": actor,
                "last_source": PriceSource.CSV_FEED.value,
                "created_at": now,
                "updated_at": now,
            }
            for r in eligible_rows
        ]

        insert_stmt = pg_insert(PriceRecord).values(upsert_values)
        upsert_stmt = (
            insert_stmt.on_conflict_do_update(
                constraint="uq_price_records_natural_key",
                set_={
                    "product_name": insert_stmt.excluded.product_name,
                    "price": insert_stmt.excluded.price,
                    "currency_code": insert_stmt.excluded.currency_code,
                    "version": PriceRecord.version + 1,
                    "last_modified_by": insert_stmt.excluded.last_modified_by,
                    "last_source": insert_stmt.excluded.last_source,
                    "updated_at": now,
                },
                where=or_(
                    PriceRecord.price != insert_stmt.excluded.price,
                    PriceRecord.product_name != insert_stmt.excluded.product_name,
                    PriceRecord.currency_code != insert_stmt.excluded.currency_code,
                ),
            )
            .returning(
                PriceRecord.id,
                PriceRecord.store_id,
                PriceRecord.sku,
                PriceRecord.effective_date,
                PriceRecord.product_name,
                PriceRecord.price,
                PriceRecord.currency_code,
                PriceRecord.version,
            )
        )

        affected_rows = (await self._session.execute(upsert_stmt)).all()

        # 3. Build bulk immutable audit entries for actual inserts & value updates
        audit_entries: list[dict[str, Any]] = []
        inserted_count = 0
        updated_count = 0

        for mutated in affected_rows:
            key = (mutated.store_id, mutated.sku, mutated.effective_date)
            prev = existing_map.get(key)
            if prev is None and mutated.version == 1:
                inserted_count += 1
                audit_entries.append(
                    {
                        "price_record_id": mutated.id,
                        "store_id": mutated.store_id,
                        "sku": mutated.sku,
                        "effective_date": mutated.effective_date,
                        "action": AuditAction.CSV_INSERT.value,
                        "source": PriceSource.CSV_FEED.value,
                        "changed_by": actor,
                        "job_id": job_id,
                        "previous_product_name": None,
                        "new_product_name": mutated.product_name,
                        "previous_price": None,
                        "new_price": mutated.price,
                        "currency_code": mutated.currency_code.strip(),
                        "previous_version": None,
                        "new_version": mutated.version,
                        "change_reason": f"CSV feed ingestion (job {job_id})",
                        "changed_at": now,
                    }
                )
            else:
                updated_count += 1
                audit_entries.append(
                    {
                        "price_record_id": mutated.id,
                        "store_id": mutated.store_id,
                        "sku": mutated.sku,
                        "effective_date": mutated.effective_date,
                        "action": AuditAction.CSV_UPDATE.value,
                        "source": PriceSource.CSV_FEED.value,
                        "changed_by": actor,
                        "job_id": job_id,
                        "previous_product_name": prev.product_name if prev else None,
                        "new_product_name": mutated.product_name,
                        "previous_price": prev.price if prev else None,
                        "new_price": mutated.price,
                        "currency_code": mutated.currency_code.strip(),
                        "previous_version": prev.version if prev else mutated.version - 1,
                        "new_version": mutated.version,
                        "change_reason": f"CSV feed upsert (job {job_id})",
                        "changed_at": now,
                    }
                )

        if audit_entries:
            await self._session.execute(insert(PriceAuditLog), audit_entries)

        unchanged_count = len(eligible_rows) - inserted_count - updated_count
        return UpsertChunkStats(
            inserted=inserted_count,
            updated=updated_count,
            unchanged=unchanged_count,
            rejected_store_errors=rejected_store_errors,
        )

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
    ) -> tuple[list[PriceRecord], int]:
        """Multi-criteria dynamic search using parameterized SQLAlchemy expressions."""
        conditions = []

        if store_id and store_id.strip():
            conditions.append(PriceRecord.store_id == store_id.strip())

        if sku and sku.strip():
            conditions.append(PriceRecord.sku == sku.strip())

        if product_name and product_name.strip():
            # Uses LOWER(product_name) LIKE '%term%' to directly engage idx_price_records_product_name_trgm
            term = product_name.strip().lower()
            conditions.append(
                func.lower(PriceRecord.product_name).contains(term, autoescape=True)
            )

        if currency_code and currency_code.strip():
            conditions.append(
                PriceRecord.currency_code == currency_code.strip().upper()
            )

        if date_from is not None:
            conditions.append(PriceRecord.effective_date >= date_from)

        if date_to is not None:
            conditions.append(PriceRecord.effective_date <= date_to)

        if min_price is not None:
            conditions.append(PriceRecord.price >= min_price)

        if max_price is not None:
            conditions.append(PriceRecord.price <= max_price)

        count_stmt = select(func.count(PriceRecord.id))
        data_stmt = select(PriceRecord)

        if conditions:
            count_stmt = count_stmt.where(*conditions)
            data_stmt = data_stmt.where(*conditions)

        total = int((await self._session.execute(count_stmt)).scalar_one())

        sort_column = SORT_COLUMN_ALLOWLIST[sort_by]
        order_expr = (
            asc(sort_column) if sort_order == SortOrder.ASC else desc(sort_column)
        )
        offset = (page - 1) * page_size

        data_stmt = (
            data_stmt.order_by(order_expr, asc(PriceRecord.id))
            .offset(offset)
            .limit(page_size)
        )
        items = list((await self._session.execute(data_stmt)).scalars().all())
        return items, total

    async def get_by_id(self, record_id: uuid.UUID) -> PriceRecord | None:
        stmt = select(PriceRecord).where(PriceRecord.id == record_id)
        result = await self._session.execute(stmt)
        return result.scalar_one_or_none()

    async def update_price_with_optimistic_lock(
        self,
        *,
        record_id: uuid.UUID,
        product_name: str,
        price: Decimal,
        expected_version: int,
        actor: str,
        source: PriceSource,
        change_reason: str | None = None,
    ) -> OptimisticLockResult:
        """
        Atomically update a pricing record guarded by WHERE id = :id AND version = :expected_version
        and insert an immutable price_audit_logs entry in the same ACID transaction (ADR-003 & ADR-004).
        """
        existing = await self.get_by_id(record_id)
        if existing is None:
            return OptimisticLockResult(
                updated_record=None,
                conflict_record=None,
                not_found=True,
            )

        if existing.version != expected_version:
            return OptimisticLockResult(
                updated_record=None,
                conflict_record=existing,
                not_found=False,
            )

        now = dt.datetime.now(dt.timezone.utc)
        prev_product_name = existing.product_name
        prev_price = existing.price
        prev_version = existing.version

        update_stmt = (
            update(PriceRecord)
            .where(
                PriceRecord.id == record_id,
                PriceRecord.version == expected_version,
            )
            .values(
                product_name=product_name,
                price=price,
                version=PriceRecord.version + 1,
                last_modified_by=actor,
                last_source=source.value,
                updated_at=now,
            )
            .returning(PriceRecord)
        )

        result = await self._session.execute(update_stmt)
        updated = result.scalar_one_or_none()

        if updated is None:
            # Concurrent writer updated the row between our read and conditional UPDATE
            await self._session.rollback()
            latest = await self.get_by_id(record_id)
            return OptimisticLockResult(
                updated_record=None,
                conflict_record=latest,
                not_found=(latest is None),
            )

        audit_log = PriceAuditLog(
            price_record_id=updated.id,
            store_id=updated.store_id,
            sku=updated.sku,
            effective_date=updated.effective_date,
            action=AuditAction.UPDATE.value,
            source=source.value,
            changed_by=actor,
            job_id=None,
            previous_product_name=prev_product_name,
            new_product_name=updated.product_name,
            previous_price=prev_price,
            new_price=updated.price,
            currency_code=updated.currency_code.strip(),
            previous_version=prev_version,
            new_version=updated.version,
            change_reason=change_reason,
            changed_at=now,
        )
        self._session.add(audit_log)
        await self._session.commit()
        await self._session.refresh(updated)

        return OptimisticLockResult(
            updated_record=updated,
            conflict_record=None,
            not_found=False,
        )

    async def get_audit_history(
        self,
        record_id: uuid.UUID,
        *,
        limit: int = 100,
    ) -> tuple[bool, list[PriceAuditLog], int]:
        """Return audit log history for a pricing record ordered newest-first."""
        exists_stmt = select(PriceRecord.id).where(PriceRecord.id == record_id)
        exists = (await self._session.execute(exists_stmt)).scalar_one_or_none()
        if exists is None:
            return False, [], 0

        count_stmt = select(func.count(PriceAuditLog.id)).where(
            PriceAuditLog.price_record_id == record_id
        )
        total = int((await self._session.execute(count_stmt)).scalar_one())

        stmt = (
            select(PriceAuditLog)
            .where(PriceAuditLog.price_record_id == record_id)
            .order_by(PriceAuditLog.changed_at.desc(), PriceAuditLog.id.desc())
            .limit(limit)
        )
        items = list((await self._session.execute(stmt)).scalars().all())
        return True, items, total

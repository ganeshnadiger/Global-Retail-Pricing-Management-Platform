"""Idempotent multi-country store master seeder (ADR-005 & Assumption 11)."""

from __future__ import annotations

import logging
from typing import Any

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.pricing import Store

logger = logging.getLogger(__name__)

DEFAULT_SEED_STORES: list[dict[str, Any]] = [
    {
        "store_id": "STR-US-001",
        "store_name": "New York Fifth Avenue Flagship",
        "country_code": "US",
        "region_code": "NA",
        "currency_code": "USD",
        "timezone": "America/New_York",
        "is_active": True,
    },
    {
        "store_id": "STR-US-002",
        "store_name": "San Francisco Market Street",
        "country_code": "US",
        "region_code": "NA",
        "currency_code": "USD",
        "timezone": "America/Los_Angeles",
        "is_active": True,
    },
    {
        "store_id": "STR-US-003",
        "store_name": "Chicago Michigan Avenue",
        "country_code": "US",
        "region_code": "NA",
        "currency_code": "USD",
        "timezone": "America/Chicago",
        "is_active": True,
    },
    {
        "store_id": "STR-UK-001",
        "store_name": "London Oxford Street",
        "country_code": "GB",
        "region_code": "EMEA",
        "currency_code": "GBP",
        "timezone": "Europe/London",
        "is_active": True,
    },
    {
        "store_id": "STR-UK-002",
        "store_name": "Manchester Trafford Centre",
        "country_code": "GB",
        "region_code": "EMEA",
        "currency_code": "GBP",
        "timezone": "Europe/London",
        "is_active": True,
    },
    {
        "store_id": "STR-DE-001",
        "store_name": "Munich Marienplatz",
        "country_code": "DE",
        "region_code": "EMEA",
        "currency_code": "EUR",
        "timezone": "Europe/Berlin",
        "is_active": True,
    },
    {
        "store_id": "STR-DE-002",
        "store_name": "Berlin Kurfürstendamm",
        "country_code": "DE",
        "region_code": "EMEA",
        "currency_code": "EUR",
        "timezone": "Europe/Berlin",
        "is_active": True,
    },
    {
        "store_id": "STR-IN-001",
        "store_name": "Bengaluru Indiranagar Flagship",
        "country_code": "IN",
        "region_code": "APAC",
        "currency_code": "INR",
        "timezone": "Asia/Kolkata",
        "is_active": True,
    },
    {
        "store_id": "STR-IN-002",
        "store_name": "Mumbai Bandra West",
        "country_code": "IN",
        "region_code": "APAC",
        "currency_code": "INR",
        "timezone": "Asia/Kolkata",
        "is_active": True,
    },
    {
        "store_id": "STR-JP-001",
        "store_name": "Tokyo Shibuya Crossing",
        "country_code": "JP",
        "region_code": "APAC",
        "currency_code": "JPY",
        "timezone": "Asia/Tokyo",
        "is_active": True,
    },
    {
        "store_id": "STR-CA-001",
        "store_name": "Toronto Eaton Centre",
        "country_code": "CA",
        "region_code": "NA",
        "currency_code": "CAD",
        "timezone": "America/Toronto",
        "is_active": True,
    },
    {
        "store_id": "STR-AU-001",
        "store_name": "Sydney Pitt Street Mall",
        "country_code": "AU",
        "region_code": "APAC",
        "currency_code": "AUD",
        "timezone": "Australia/Sydney",
        "is_active": True,
    },
]


async def seed_stores(session: AsyncSession) -> int:
    """Idempotently seed multi-country retail stores into the stores table."""
    stmt = (
        pg_insert(Store)
        .values(DEFAULT_SEED_STORES)
        .on_conflict_do_nothing(index_elements=[Store.store_id])
        .returning(Store.store_id)
    )
    result = await session.execute(stmt)
    inserted_ids = result.scalars().all()
    await session.commit()
    if inserted_ids:
        logger.info("Seeded %d multi-country store records.", len(inserted_ids))
    return len(inserted_ids)
"""Pytest async fixtures using PostgreSQL 17 and httpx.AsyncClient."""

from __future__ import annotations

import os
from collections.abc import AsyncGenerator

import httpx
import pytest
import pytest_asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.pool import NullPool

import app.core.database as db_module
import app.services.csv_ingestion_service as ingestion_module
from app.core.config import get_settings
from app.db.seed import seed_stores
from app.main import create_app


@pytest.fixture(scope="session")
def test_database_url() -> str:
    """Resolve PostgreSQL async URL for integration testing."""
    return os.getenv("TEST_DATABASE_URL") or get_settings().database_url


@pytest_asyncio.fixture(scope="session")
async def test_engine(test_database_url: str) -> AsyncGenerator[AsyncEngine, None]:
    """Create a NullPool asyncpg engine so tests never encounter cross-loop pool issues."""
    engine = create_async_engine(
        test_database_url,
        poolclass=NullPool,
        echo=False,
    )
    await db_module.init_db(target_engine=engine)
    yield engine
    await engine.dispose()


@pytest_asyncio.fixture(scope="function")
async def session_factory(
    test_engine: AsyncEngine,
    monkeypatch: pytest.MonkeyPatch,
) -> AsyncGenerator[async_sessionmaker[AsyncSession], None]:
    """Reset mutable tables before each test and wire app/background tasks to test_engine."""
    factory = async_sessionmaker(
        bind=test_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
        autocommit=False,
    )

    # Clean state before every test for deterministic isolation
    async with test_engine.begin() as conn:
        await conn.execute(
            text(
                "TRUNCATE TABLE price_audit_logs, price_records, "
                "ingestion_job_errors, ingestion_jobs RESTART IDENTITY CASCADE"
            )
        )
    async with factory() as seed_session:
        await seed_stores(seed_session)

    monkeypatch.setattr(db_module, "engine", test_engine)
    monkeypatch.setattr(db_module, "AsyncSessionLocal", factory)
    monkeypatch.setattr(ingestion_module, "AsyncSessionLocal", factory)

    yield factory


@pytest_asyncio.fixture(scope="function")
async def async_client(
    session_factory: async_sessionmaker[AsyncSession],
) -> AsyncGenerator[httpx.AsyncClient, None]:
    """Yield an httpx AsyncClient wired directly to the FastAPI ASGI application."""
    test_app = create_app()

    async def override_get_db_session() -> AsyncGenerator[AsyncSession, None]:
        async with session_factory() as session:
            try:
                yield session
            except Exception:
                await session.rollback()
                raise

    test_app.dependency_overrides[db_module.get_db_session] = override_get_db_session

    transport = httpx.ASGITransport(app=test_app)
    async with httpx.AsyncClient(
        transport=transport,
        base_url="http://testserver",
    ) as client:
        yield client

    test_app.dependency_overrides.clear()

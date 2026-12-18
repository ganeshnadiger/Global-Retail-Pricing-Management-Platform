"""Async SQLAlchemy 2.0 engine, session dependency, and DDL schema initializer."""

from __future__ import annotations

import logging
from collections.abc import AsyncGenerator
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.core.config import get_settings

logger = logging.getLogger(__name__)

INIT_SQL_PATH = Path(__file__).resolve().parent.parent / "db" / "init.sql"


class Base(DeclarativeBase):
    """Declarative base class for all SQLAlchemy ORM models."""


settings = get_settings()

engine: AsyncEngine = create_async_engine(
    settings.database_url,
    echo=settings.db_echo,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_timeout=settings.db_pool_timeout,
    pool_pre_ping=True,
)

AsyncSessionLocal: async_sessionmaker[AsyncSession] = async_sessionmaker(
    bind=engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autoflush=False,
    autocommit=False,
)


def _split_sql_statements(sql_script: str) -> list[str]:
    """Split a DDL SQL file into executable statements, stripping single-line comments."""
    cleaned_lines: list[str] = []
    for raw_line in sql_script.splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("--"):
            continue
        cleaned_lines.append(raw_line)

    joined = "\n".join(cleaned_lines)
    return [stmt.strip() for stmt in joined.split(";") if stmt.strip()]


async def init_db(target_engine: AsyncEngine | None = None) -> None:
    """Run PostgreSQL 17 DDL initialization script and seed default multi-country stores."""
    active_engine = target_engine or engine
    if not INIT_SQL_PATH.exists():
        raise FileNotFoundError(f"Database DDL file not found at {INIT_SQL_PATH}")

    sql_script = INIT_SQL_PATH.read_text(encoding="utf-8")
    statements = _split_sql_statements(sql_script)

    async with active_engine.begin() as conn:
        for statement in statements:
            await conn.execute(text(statement))

    logger.info(
        "Executed %d PostgreSQL DDL statements from %s.",
        len(statements),
        INIT_SQL_PATH.name,
    )

    from app.db.seed import seed_stores

    session_factory = async_sessionmaker(
        bind=active_engine,
        class_=AsyncSession,
        expire_on_commit=False,
        autoflush=False,
        autocommit=False,
    )
    async with session_factory() as session:
        await seed_stores(session)


async def check_db_health() -> bool:
    """Verify live PostgreSQL connectivity for the /health endpoint."""
    try:
        async with engine.connect() as conn:
            result = await conn.execute(text("SELECT 1"))
            return result.scalar() == 1
    except Exception:
        logger.exception("Database health check failed.")
        return False


async def get_db_session() -> AsyncGenerator[AsyncSession, None]:
    """FastAPI dependency yielding an async database session."""
    async with AsyncSessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


async def dispose_engine() -> None:
    """Cleanly close database connection pool on application shutdown."""
    await engine.dispose()

"""Application configuration via Pydantic Settings v2."""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Annotated

from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    """Environment-driven settings for the Retail Pricing Management Platform."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Application metadata
    app_name: str = "Global Retail Pricing Management Platform"
    app_version: str = "1.0.0"
    environment: str = "local"
    log_level: str = "INFO"

    # Database connection (PostgreSQL 17 + asyncpg)
    database_url: str = (
        "postgresql+asyncpg://pricing_user:pricing_pass@localhost:5432/pricing_db"
    )
    db_pool_size: int = Field(default=10, ge=1, le=100)
    db_max_overflow: int = Field(default=20, ge=0, le=100)
    db_pool_timeout: int = Field(default=30, ge=1, le=120)
    db_echo: bool = False

    # CORS configuration (comma-separated string or JSON list)
    cors_origins: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "http://localhost:3000",
            "http://localhost:5173",
            "http://127.0.0.1:3000",
            "http://127.0.0.1:5173",
        ]
    )

    # CSV upload & streaming ingestion guardrails (ADR-002 & ADR-006)
    max_upload_size_mb: int = Field(default=50, ge=1, le=500)
    upload_stream_buffer_bytes: int = Field(default=65536, ge=4096, le=1048576)
    ingestion_chunk_size: int = Field(default=1000, ge=10, le=10000)
    upload_spool_dir: Path = Path("/tmp/pricing_uploads")
    allowed_csv_mime_types: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [
            "text/csv",
            "application/vnd.ms-excel",
            "text/plain",
            "application/csv",
        ]
    )

    # Multi-country store validation mode (ADR-005 & Assumption 11)
    strict_store_validation: bool = False
    default_store_country_code: str = "US"
    default_store_region_code: str = "NA"
    default_store_currency_code: str = "USD"
    default_store_timezone: str = "UTC"

    # Actor header abstraction for local RBAC / audit traceability (Assumption 12)
    default_actor_id: str = "regional-analyst@globalretail.com"

    @property
    def max_upload_size_bytes(self) -> int:
        return self.max_upload_size_mb * 1024 * 1024

    @field_validator("cors_origins", "allowed_csv_mime_types", mode="before")
    @classmethod
    def parse_list_setting(cls, value: object) -> list[str]:
        if isinstance(value, list):
            return [str(item).strip() for item in value if str(item).strip()]
        if isinstance(value, str):
            stripped = value.strip()
            if stripped.startswith("[") and stripped.endswith("]"):
                import json

                parsed = json.loads(stripped)
                return [str(item).strip() for item in parsed if str(item).strip()]
            return [item.strip() for item in stripped.split(",") if item.strip()]
        return []


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()
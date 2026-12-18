"""Security helpers: operator identity dependency, upload guardrails, and CSV sanitization."""

from __future__ import annotations

import re
from pathlib import Path

from fastapi import Header, HTTPException, status

from app.core.config import get_settings

# Leading triggers that spreadsheet applications (Excel / Calc) interpret as executable formulas
FORMULA_INJECTION_PREFIXES: tuple[str, ...] = ("=", "+", "-", "@", "\t", "\r")

# Strict safe identifier patterns for store_id and sku (ADR-006)
STORE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$")
SKU_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
ACTOR_ID_PATTERN = re.compile(r"^[A-Za-z0-9@._+\-\s]{1,128}$")


def get_current_actor(
    x_actor_id: str | None = Header(default=None, alias="X-Actor-Id"),
) -> str:
    """Resolve current operator identity from X-Actor-Id header (OIDC boundary in prod)."""
    settings = get_settings()
    if x_actor_id is None or not x_actor_id.strip():
        return settings.default_actor_id

    candidate = x_actor_id.strip()
    if len(candidate) > 128 or not ACTOR_ID_PATTERN.match(candidate):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid X-Actor-Id header format.",
        )
    return candidate


def validate_csv_upload_metadata(
    filename: str | None,
    content_type: str | None,
) -> str:
    """Validate uploaded file extension and MIME type before streaming to disk (ADR-006)."""
    settings = get_settings()

    if not filename or not filename.strip():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Uploaded file must have a valid filename.",
        )

    safe_name = Path(filename.strip()).name
    if Path(safe_name).suffix.lower() != ".csv":
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Only .csv files are supported for pricing feed uploads.",
        )

    if content_type:
        base_mime = content_type.split(";", 1)[0].strip().lower()
        allowed = {mime.lower() for mime in settings.allowed_csv_mime_types}
        if base_mime and base_mime not in allowed:
            raise HTTPException(
                status_code=status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
                detail=(
                    f"Unsupported content type '{base_mime}'. "
                    f"Allowed MIME types: {', '.join(sorted(allowed))}."
                ),
            )

    return safe_name


def has_formula_injection_prefix(value: str) -> bool:
    """Return True if a text value begins with a spreadsheet formula trigger."""
    if not value:
        return False
    # Check raw leading character and leading character after stripping spaces
    return value[0] in FORMULA_INJECTION_PREFIXES or value.lstrip(" ").startswith(
        FORMULA_INJECTION_PREFIXES
    )


def sanitize_csv_text(value: str) -> str:
    """
    Clean free-text fields (such as Product Name) and reject leading CSV formula
    injection triggers (=, +, -, @, tab, CR) during validation (ADR-006).

    Rejecting formula-prefixed values ensures dangerous payloads like '=SUM(A1)' are
    blocked from price_records and surfaced in ingestion_job_errors instead.
    """
    raw_without_null = value.replace("\x00", "")
    if has_formula_injection_prefix(raw_without_null):
        stripped = raw_without_null.lstrip(" ")
        trigger = stripped[0] if stripped else raw_without_null[0]
        raise ValueError(
            f"Field contains a disallowed leading formula character ({trigger!r})."
        )

    # Normalize embedded line breaks and surrounding whitespace inside single-cell text
    cleaned = raw_without_null.replace("\r", " ").replace("\n", " ").strip()
    if has_formula_injection_prefix(cleaned):
        raise ValueError(
            f"Field contains a disallowed leading formula character ({cleaned[0]!r})."
        )

    return cleaned


def validate_identifier(value: str, pattern: re.Pattern[str], field_name: str) -> str:
    """Validate safe identifier format for store_id or sku and reject formula prefixes."""
    cleaned = value.replace("\x00", "").strip()
    if not cleaned:
        raise ValueError(f"{field_name} cannot be empty.")
    if has_formula_injection_prefix(cleaned):
        raise ValueError(
            f"{field_name} contains a disallowed leading formula character ('{cleaned[0]}')."
        )
    if not pattern.match(cleaned):
        raise ValueError(
            f"{field_name} '{cleaned}' must start with an alphanumeric character and "
            "contain only letters, numbers, '.', '_', or '-'."
        )
    return cleaned

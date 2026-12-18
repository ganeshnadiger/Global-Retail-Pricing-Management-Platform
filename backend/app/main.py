"""FastAPI application entrypoint, structured JSON logging, CORS, lifespan, and exception handlers."""

from __future__ import annotations

import contextvars
import datetime as dt
import json
import logging
import time
import uuid
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI, HTTPException, Request, status
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.api.health import router as health_router
from app.api.v1.router import api_v1_router
from app.core.config import get_settings
from app.core.database import dispose_engine, init_db
from app.schemas.pricing import ErrorResponse
from app.services.pricing_service import (
    InvalidQueryParameterError,
    OptimisticLockConflictError,
    RecordNotFoundError,
)

correlation_id_ctx: contextvars.ContextVar[str] = contextvars.ContextVar(
    "correlation_id", default="-"
)


class StructuredJsonFormatter(logging.Formatter):
    """Emit structured JSON logs with UTC timestamps and correlation_id."""

    def format(self, record: logging.LogRecord) -> str:
        payload = {
            "timestamp": dt.datetime.now(dt.timezone.utc).isoformat(),
            "level": record.levelname,
            "logger": record.name,
            "correlation_id": correlation_id_ctx.get("-"),
            "message": record.getMessage(),
        }
        if record.exc_info:
            payload["exception"] = self.formatException(record.exc_info)
        return json.dumps(payload, default=str)


def configure_logging(log_level: str) -> None:
    root_logger = logging.getLogger()
    root_logger.setLevel(log_level.upper())

    handler = logging.StreamHandler()
    handler.setFormatter(StructuredJsonFormatter())

    root_logger.handlers.clear()
    root_logger.addHandler(handler)


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    settings = get_settings()
    settings.upload_spool_dir.mkdir(parents=True, exist_ok=True)
    await init_db()
    logging.getLogger(__name__).info(
        "Started %s v%s (environment=%s).",
        settings.app_name,
        settings.app_version,
        settings.environment,
    )
    try:
        yield
    finally:
        await dispose_engine()
        logging.getLogger(__name__).info("Shutdown complete; database pool disposed.")


def create_app() -> FastAPI:
    settings = get_settings()
    configure_logging(settings.log_level)

    app = FastAPI(
        title=settings.app_name,
        version=settings.app_version,
        description=(
            "Enterprise multi-country retail pricing platform supporting asynchronous "
            "chunked CSV ingestion, multi-criteria indexed search, optimistic concurrency "
            "control (HTTP 409), and immutable transactional audit trails."
        ),
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_credentials=True,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=["*"],
        expose_headers=["X-Correlation-Id"],
    )

    @app.middleware("http")
    async def request_correlation_and_logging_middleware(request: Request, call_next):
        corr_id = request.headers.get("X-Correlation-Id") or uuid.uuid4().hex
        token = correlation_id_ctx.set(corr_id)
        start = time.perf_counter()
        try:
            response = await call_next(request)
            duration_ms = round((time.perf_counter() - start) * 1000.0, 2)
            response.headers["X-Correlation-Id"] = corr_id
            logging.getLogger("app.http").info(
                "%s %s -> %d (%.2fms)",
                request.method,
                request.url.path,
                response.status_code,
                duration_ms,
            )
            return response
        finally:
            correlation_id_ctx.reset(token)

    @app.exception_handler(OptimisticLockConflictError)
    async def optimistic_lock_conflict_handler(
        _request: Request,
        exc: OptimisticLockConflictError,
    ) -> JSONResponse:
        return JSONResponse(
            status_code=status.HTTP_409_CONFLICT,
            content=exc.payload.model_dump(mode="json"),
        )

    @app.exception_handler(RecordNotFoundError)
    async def record_not_found_handler(
        _request: Request,
        exc: RecordNotFoundError,
    ) -> JSONResponse:
        body = ErrorResponse(code="NOT_FOUND", message=exc.message)
        return JSONResponse(
            status_code=status.HTTP_404_NOT_FOUND,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(InvalidQueryParameterError)
    async def invalid_query_param_handler(
        _request: Request,
        exc: InvalidQueryParameterError,
    ) -> JSONResponse:
        body = ErrorResponse(code="INVALID_QUERY_PARAMETER", message=exc.message)
        return JSONResponse(
            status_code=status.HTTP_400_BAD_REQUEST,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(RequestValidationError)
    async def request_validation_handler(
        _request: Request,
        exc: RequestValidationError,
    ) -> JSONResponse:
        body = ErrorResponse(
            code="VALIDATION_ERROR",
            message="Request payload or query parameters failed validation.",
            detail=exc.errors(),
        )
        return JSONResponse(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(HTTPException)
    async def http_exception_handler(
        _request: Request,
        exc: HTTPException,
    ) -> JSONResponse:
        message = exc.detail if isinstance(exc.detail, str) else "HTTP request error."
        detail = None if isinstance(exc.detail, str) else exc.detail
        body = ErrorResponse(
            code=f"HTTP_{exc.status_code}",
            message=message,
            detail=detail,
        )
        return JSONResponse(
            status_code=exc.status_code,
            content=body.model_dump(mode="json"),
        )

    @app.exception_handler(Exception)
    async def unhandled_exception_handler(
        _request: Request,
        exc: Exception,
    ) -> JSONResponse:
        logging.getLogger(__name__).exception("Unhandled server exception: %s", exc)
        body = ErrorResponse(
            code="INTERNAL_SERVER_ERROR",
            message="An unexpected internal server error occurred.",
        )
        return JSONResponse(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            content=body.model_dump(mode="json"),
        )

    app.include_router(health_router)
    app.include_router(api_v1_router)
    return app


app = create_app()

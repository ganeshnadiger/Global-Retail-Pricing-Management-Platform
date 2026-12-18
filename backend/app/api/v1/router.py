"""API v1 router aggregator."""

from __future__ import annotations

from fastapi import APIRouter

from app.api.v1 import feeds, prices

api_v1_router = APIRouter(prefix="/api/v1")
api_v1_router.include_router(feeds.router)
api_v1_router.include_router(prices.router)

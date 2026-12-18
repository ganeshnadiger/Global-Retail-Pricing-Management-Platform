"""Integration tests for multi-criteria search, pagination, edits, audit trail, and HTTP 409."""

from __future__ import annotations

import httpx
import pytest


SEED_CSV = (
    "Store ID,SKU,Product Name,Price,Date\n"
    "STR-US-001,SKU-A1,Alpine Espresso Roast 500g,14.99,2026-12-01\n"
    "STR-US-001,SKU-A2,Alpine Decaf Espresso 500g,15.49,2026-12-05\n"
    "STR-US-002,SKU-B1,Classic Arabica Coffee Beans,11.25,2026-12-03\n"
    "STR-UK-001,SKU-A1,Alpine Espresso Roast 500g,12.00,2026-12-02\n"
    "STR-DE-001,SKU-C1,Munich Pretzel Salt Pack,2.50,2026-12-06\n"
)


async def _ingest_seed_csv(async_client: httpx.AsyncClient) -> None:
    resp = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("seed_prices.csv", SEED_CSV.encode("utf-8"), "text/csv")},
        headers={"X-Actor-Id": "nightly-erp@globalretail.com"},
    )
    assert resp.status_code == 202


@pytest.mark.asyncio
async def test_health_and_stores_endpoints(async_client: httpx.AsyncClient) -> None:
    health_resp = await async_client.get("/health")
    assert health_resp.status_code == 200
    health_data = health_resp.json()
    assert health_data["status"] == "ok"
    assert health_data["database"] == "connected"

    stores_resp = await async_client.get("/api/v1/stores")
    assert stores_resp.status_code == 200
    stores_data = stores_resp.json()
    assert stores_data["total"] >= 10
    store_ids = {s["store_id"] for s in stores_data["items"]}
    assert {"STR-US-001", "STR-UK-001", "STR-DE-001", "STR-IN-001"}.issubset(store_ids)


@pytest.mark.asyncio
async def test_multi_criteria_search_sorting_and_pagination(
    async_client: httpx.AsyncClient,
) -> None:
    await _ingest_seed_csv(async_client)

    # 1. Partial case-insensitive product_name + price range + date range
    resp = await async_client.get(
        "/api/v1/prices",
        params={
            "product_name": "espresso",
            "min_price": "12.00",
            "max_price": "15.00",
            "date_from": "2026-12-01",
            "date_to": "2026-12-04",
            "sort_by": "price",
            "sort_order": "asc",
        },
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["total"] == 2
    assert [item["store_id"] for item in body["items"]] == ["STR-UK-001", "STR-US-001"]
    assert [item["price"] for item in body["items"]] == ["12.00", "14.99"]

    # 2. Pagination check across all 5 records sorted by price desc
    page1 = (
        await async_client.get(
            "/api/v1/prices",
            params={"sort_by": "price", "sort_order": "desc", "page": 1, "page_size": 2},
        )
    ).json()
    assert page1["total"] == 5
    assert page1["total_pages"] == 3
    assert len(page1["items"]) == 2
    assert page1["items"][0]["price"] == "15.49"

    page3 = (
        await async_client.get(
            "/api/v1/prices",
            params={"sort_by": "price", "sort_order": "desc", "page": 3, "page_size": 2},
        )
    ).json()
    assert len(page3["items"]) == 1
    assert page3["items"][0]["price"] == "2.50"

    # 3. Invalid filter invariant (date_from > date_to) -> 400
    bad_range = await async_client.get(
        "/api/v1/prices",
        params={"date_from": "2026-12-10", "date_to": "2026-12-01"},
    )
    assert bad_range.status_code == 400
    assert bad_range.json()["code"] == "INVALID_QUERY_PARAMETER"


@pytest.mark.asyncio
async def test_successful_edit_audit_log_and_optimistic_lock_409_conflict(
    async_client: httpx.AsyncClient,
) -> None:
    await _ingest_seed_csv(async_client)

    search = (
        await async_client.get(
            "/api/v1/prices",
            params={"store_id": "STR-US-001", "sku": "SKU-A1"},
        )
    ).json()
    assert search["total"] == 1
    original = search["items"][0]
    record_id = original["id"]
    assert original["version"] == 1
    assert original["price"] == "14.99"

    # Analyst A saves an update with version=1 -> 200 OK, version becomes 2
    update_resp = await async_client.put(
        f"/api/v1/prices/{record_id}",
        json={
            "product_name": "Alpine Espresso Roast 500g (Holiday Edition)",
            "price": "13.49",
            "version": 1,
            "change_reason": "Weekend regional promotion override",
            "source": "MANUAL_UI",
        },
        headers={"X-Actor-Id": "analyst-alice@globalretail.com"},
    )
    assert update_resp.status_code == 200
    updated = update_resp.json()
    assert updated["version"] == 2
    assert updated["price"] == "13.49"
    assert updated["product_name"] == "Alpine Espresso Roast 500g (Holiday Edition)"
    assert updated["last_modified_by"] == "analyst-alice@globalretail.com"
    assert updated["last_source"] == "MANUAL_UI"

    # Analyst B attempts a concurrent edit using stale version=1 -> 409 Conflict
    stale_resp = await async_client.put(
        f"/api/v1/prices/{record_id}",
        json={
            "product_name": "Alpine Espresso Roast 500g",
            "price": "16.00",
            "version": 1,
            "change_reason": "Stale margin adjustment",
            "source": "MANUAL_UI",
        },
        headers={"X-Actor-Id": "analyst-bob@globalretail.com"},
    )
    assert stale_resp.status_code == 409
    conflict = stale_resp.json()
    assert conflict["code"] == "VERSION_CONFLICT"
    assert conflict["expected_version"] == 1
    assert conflict["current_version"] == 2
    assert conflict["latest_record"]["id"] == record_id
    assert conflict["latest_record"]["price"] == "13.49"
    assert conflict["latest_record"]["version"] == 2

    # Verify immutable audit log contains both CSV_INSERT and Analyst A's UPDATE (and NOT rejected B)
    audit_resp = await async_client.get(f"/api/v1/prices/{record_id}/audit")
    assert audit_resp.status_code == 200
    audit = audit_resp.json()
    assert audit["total"] == 2
    assert audit["items"][0]["action"] == "UPDATE"
    assert audit["items"][0]["source"] == "MANUAL_UI"
    assert audit["items"][0]["changed_by"] == "analyst-alice@globalretail.com"
    assert audit["items"][0]["previous_price"] == "14.99"
    assert audit["items"][0]["new_price"] == "13.49"
    assert audit["items"][0]["previous_version"] == 1
    assert audit["items"][0]["new_version"] == 2
    assert audit["items"][0]["change_reason"] == "Weekend regional promotion override"
    assert audit["items"][1]["action"] == "CSV_INSERT"
    assert audit["items"][1]["new_version"] == 1

"""Integration tests for CSV feed ingestion, partial errors, idempotency, and security."""

from __future__ import annotations

import httpx
import pytest


@pytest.mark.asyncio
async def test_valid_csv_ingestion_and_idempotent_upsert(
    async_client: httpx.AsyncClient,
) -> None:
    """Verify valid multi-country CSV upload, intra-chunk dedup, upsert, and audit logging."""
    csv_v1 = (
        "Store ID,SKU,Product Name,Price,Date\n"
        "STR-US-001,SKU-1001,Organic Whole Milk 1L,4.99,2026-12-01\n"
        "STR-UK-001,SKU-1002,Artisan Sourdough Loaf,3.50,2026-12-01\n"
        "STR-IN-001,SKU-1003,Darjeeling First Flush Tea,450.00,2026-12-02\n"
        # Intra-chunk duplicate key: last-row-wins -> price must settle at 5.25
        "STR-US-001,SKU-1001,Organic Whole Milk 1L,5.25,2026-12-01\n"
    )

    upload_resp = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("daily_feed_v1.csv", csv_v1.encode("utf-8"), "text/csv")},
        headers={"X-Actor-Id": "erp-sync@globalretail.com"},
    )
    assert upload_resp.status_code == 202
    upload_data = upload_resp.json()
    assert upload_data["replayed"] is False
    job_id = upload_data["job_id"]

    # Background task finishes under ASGI transport; verify terminal job state
    job_resp = await async_client.get(f"/api/v1/feeds/jobs/{job_id}")
    assert job_resp.status_code == 200
    job_data = job_resp.json()
    assert job_data["status"] == "COMPLETED"
    assert job_data["total_rows"] == 4
    assert job_data["processed_rows"] == 4
    assert job_data["inserted_rows"] == 3
    assert job_data["updated_rows"] == 0
    assert job_data["failed_rows"] == 0
    assert job_data["errors"] == []

    # Confirm deduplicated value & multi-country store currencies
    search_resp = await async_client.get("/api/v1/prices", params={"sku": "SKU-1001"})
    assert search_resp.status_code == 200
    items = search_resp.json()["items"]
    assert len(items) == 1
    assert items[0]["price"] == "5.25"
    assert items[0]["currency_code"] == "USD"
    assert items[0]["version"] == 1
    record_id = items[0]["id"]

    # Re-upload with one changed price and one unchanged price (idempotent upsert check)
    csv_v2 = (
        "Store ID,SKU,Product Name,Price,Date\n"
        "STR-US-001,SKU-1001,Organic Whole Milk 1L,5.75,2026-12-01\n"
        "STR-UK-001,SKU-1002,Artisan Sourdough Loaf,3.50,2026-12-01\n"
    )
    upload_v2 = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("daily_feed_v2.csv", csv_v2.encode("utf-8"), "text/csv")},
        headers={"X-Actor-Id": "erp-sync@globalretail.com"},
    )
    assert upload_v2.status_code == 202
    job_v2 = (await async_client.get(f"/api/v1/feeds/jobs/{upload_v2.json()['job_id']}")).json()
    assert job_v2["status"] == "COMPLETED"
    assert job_v2["inserted_rows"] == 0
    assert job_v2["updated_rows"] == 1
    assert job_v2["failed_rows"] == 0

    # Verify version incremented to 2 and audit log recorded both CSV_INSERT and CSV_UPDATE
    audit_resp = await async_client.get(f"/api/v1/prices/{record_id}/audit")
    assert audit_resp.status_code == 200
    audit_items = audit_resp.json()["items"]
    assert len(audit_items) == 2
    assert audit_items[0]["action"] == "CSV_UPDATE"
    assert audit_items[0]["previous_price"] == "5.25"
    assert audit_items[0]["new_price"] == "5.75"
    assert audit_items[0]["new_version"] == 2
    assert audit_items[1]["action"] == "CSV_INSERT"
    assert audit_items[1]["new_price"] == "5.25"
    assert audit_items[1]["new_version"] == 1


@pytest.mark.asyncio
async def test_malformed_partial_success_csv_and_formula_sanitization(
    async_client: httpx.AsyncClient,
) -> None:
    """Verify partial-success handling, row-level errors, and CSV formula-injection rejection."""
    mixed_csv = (
        "\ufeffStore ID,SKU,Product Name,Price,Date\n"
        # Row 2: Invalid formula trigger in Product Name (rejected to prevent CSV formula injection)
        "STR-DE-001,SKU-2001,=CMD|' /C calc'!A0,12.50,2026-12-05\n"
        # Row 3: Invalid negative price
        "STR-US-001,SKU-2002,Espresso Beans,-4.00,2026-12-05\n"
        # Row 4: Invalid ambiguous date format (not YYYY-MM-DD)
        "STR-US-001,SKU-2003,Sparkling Water,1.99,05/12/2026\n"
        # Row 5: Invalid SKU with formula injection prefix
        "STR-US-001,+SKU-2004,Orange Juice,3.20,2026-12-05\n"
        # Row 6: Invalid price with > 2 decimal places
        "STR-US-001,SKU-2005,Green Tea,2.999,2026-12-05\n"
        # Row 7: Valid row
        "STR-JP-001,SKU-2006,Matcha Powder 100g,1800,2026-12-05\n"
    )

    resp = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("mixed_errors.csv", mixed_csv.encode("utf-8"), "text/csv")},
        headers={"X-Actor-Id": "store-ops@globalretail.com"},
    )
    assert resp.status_code == 202
    job_id = resp.json()["job_id"]

    job_detail = (await async_client.get(f"/api/v1/feeds/jobs/{job_id}")).json()
    assert job_detail["status"] == "PARTIAL_SUCCESS"
    assert job_detail["total_rows"] == 6
    assert job_detail["processed_rows"] == 6
    assert job_detail["inserted_rows"] == 1
    assert job_detail["failed_rows"] == 5
    assert job_detail["errors_total"] == 5

    error_rows = {err["row_number"]: err for err in job_detail["errors"]}
    assert set(error_rows.keys()) == {2, 3, 4, 5, 6}
    assert error_rows[2]["column_name"] == "Product Name"
    assert error_rows[2]["raw_value"] == "=CMD|' /C calc'!A0"
    assert error_rows[3]["column_name"] == "Price"
    assert error_rows[4]["column_name"] == "Date"
    assert error_rows[5]["column_name"] == "SKU"
    assert error_rows[6]["column_name"] == "Price"

    # Confirm formula-injection payload in Product Name was rejected and not persisted
    de_search = await async_client.get("/api/v1/prices", params={"sku": "SKU-2001"})
    assert de_search.status_code == 200
    assert de_search.json()["items"] == []

    # Confirm the valid multi-country row was persisted with its store currency
    jp_search = await async_client.get("/api/v1/prices", params={"sku": "SKU-2006"})
    assert jp_search.status_code == 200
    jp_record = jp_search.json()["items"][0]
    assert jp_record["price"] == "1800.00"
    assert jp_record["currency_code"] == "JPY"


@pytest.mark.asyncio
async def test_upload_guardrails_headers_mime_and_idempotency_key(
    async_client: httpx.AsyncClient,
) -> None:
    """Verify missing header rejection, MIME/extension validation, and Idempotency-Key replay."""
    # Missing required headers -> 400
    bad_headers_csv = "Store ID,SKU,Price\nSTR-US-001,SKU-1,9.99\n"
    resp_bad_headers = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("bad_headers.csv", bad_headers_csv.encode("utf-8"), "text/csv")},
    )
    assert resp_bad_headers.status_code == 400
    assert "Missing required CSV header" in resp_bad_headers.json()["message"]

    # Non-.csv extension -> 400
    resp_bad_ext = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("payload.exe", b"Store ID,SKU,Product Name,Price,Date\n", "text/csv")},
    )
    assert resp_bad_ext.status_code == 400

    # Unsupported MIME type -> 415
    resp_bad_mime = await async_client.post(
        "/api/v1/feeds/upload",
        files={
            "file": (
                "prices.csv",
                b"Store ID,SKU,Product Name,Price,Date\n",
                "application/pdf",
            )
        },
    )
    assert resp_bad_mime.status_code == 415

    # Idempotency-Key replay -> same job_id returned with replayed=True
    valid_csv = (
        "Store ID,SKU,Product Name,Price,Date\n"
        "STR-US-002,SKU-9001,Almond Butter,8.49,2026-12-10\n"
    )
    first = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("idem.csv", valid_csv.encode("utf-8"), "text/csv")},
        headers={"Idempotency-Key": "batch-2026-12-10-us002"},
    )
    assert first.status_code == 202
    assert first.json()["replayed"] is False

    second = await async_client.post(
        "/api/v1/feeds/upload",
        files={"file": ("idem.csv", valid_csv.encode("utf-8"), "text/csv")},
        headers={"Idempotency-Key": "batch-2026-12-10-us002"},
    )
    assert second.status_code == 202
    assert second.json()["replayed"] is True
    assert second.json()["job_id"] == first.json()["job_id"]

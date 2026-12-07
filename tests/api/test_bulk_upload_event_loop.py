"""Bulk uploads must not block the event loop, and must log their duration.

Production runs one uvicorn worker. An ``async def`` route that calls a
blocking parser holds that worker's event loop for the whole upload, so every
other request (page loads, logins) waits too: a slow Master Results upload on
Azure froze the site for everyone. A plain ``def`` route runs in FastAPI's
thread pool instead.
"""
from __future__ import annotations

import inspect
import io
import sys
from unittest.mock import MagicMock, patch

from fastapi.routing import APIRoute
from structlog.testing import capture_logs

from backend.api.main import app
from backend.services.bulk_uploads.master_bulk_upload import MasterUploadResult

_MASTER_MODULE = "backend.services.bulk_uploads.master_bulk_upload"


def _bulk_upload_post_routes() -> list[APIRoute]:
    return [
        r for r in app.routes
        if isinstance(r, APIRoute)
        and r.path.startswith("/api/bulk-uploads/")
        and "POST" in r.methods
    ]


def test_every_bulk_upload_post_route_runs_off_the_event_loop():
    routes = _bulk_upload_post_routes()
    assert len(routes) >= 15, [r.path for r in routes]
    async_routes = [
        r.path for r in routes
        if inspect.iscoroutinefunction(r.endpoint)
        or inspect.iscoroutinefunction(inspect.unwrap(r.endpoint))
    ]
    assert async_routes == [], (
        "These bulk-upload routes are async def and would block the single "
        f"production worker while their parser runs: {async_routes}"
    )


def _post_master(client, service: MagicMock):
    fake_mod = MagicMock()
    fake_mod.MasterBulkUploadService = service
    with patch.dict(sys.modules, {_MASTER_MODULE: fake_mod}), capture_logs() as logs:
        resp = client.post(
            "/api/bulk-uploads/master-results",
            files={"file": ("master.xlsx", io.BytesIO(b"x" * 2048), "application/vnd.ms-excel")},
        )
    return resp, logs


def test_upload_logs_started_then_finished_with_duration(client):
    service = MagicMock()
    service.from_bytes_ex.return_value = MasterUploadResult(created=2, updated=1, skipped=0)

    resp, logs = _post_master(client, service)

    assert resp.status_code == 200
    events = [e["event"] for e in logs]
    assert events.index("bulk_upload_started") < events.index("bulk_upload_finished")
    started = next(e for e in logs if e["event"] == "bulk_upload_started")
    finished = next(e for e in logs if e["event"] == "bulk_upload_finished")
    assert started["upload_type"] == "master-results"
    assert started["file_kb"] == 2.0
    assert finished["upload_type"] == "master-results"
    assert finished["outcome"] == "ok"
    assert isinstance(finished["duration_s"], float) and finished["duration_s"] >= 0
    assert "peak_rss_mb" in finished


def test_upload_logs_finished_even_when_the_parser_fails(client):
    service = MagicMock()
    service.from_bytes_ex.side_effect = ValueError("bad sheet")

    resp, logs = _post_master(client, service)

    assert resp.status_code == 200
    assert resp.json()["errors"] == ["bad sheet"]
    finished = [e for e in logs if e["event"] == "bulk_upload_finished"]
    assert len(finished) == 1
    assert finished[0]["outcome"] == "ok"   # handled by the route: a response was returned


def test_upload_logs_raised_outcome_when_the_route_raises(client):
    """A 403 from the deletion gate propagates as an HTTPException."""
    with capture_logs() as logs:
        resp = client.post(
            "/api/bulk-uploads/experiment-deletion",
            files={"file": ("del.xlsx", io.BytesIO(b"x"), "application/vnd.ms-excel")},
        )
    assert resp.status_code == 403
    finished = [e for e in logs if e["event"] == "bulk_upload_finished"]
    assert len(finished) == 1
    assert finished[0]["outcome"] == "raised"

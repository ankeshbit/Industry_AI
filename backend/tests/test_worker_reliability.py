"""
Regression tests for background worker reliability, PostgreSQL-compatible atomic claiming,
ownership fencing on failure, retry recovery, graceful shutdown, and API/job synchronization.
"""

import threading
import time
from datetime import datetime, timedelta
from unittest.mock import patch

import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from backend.app import worker
from backend.app.config import settings
from backend.app.migrations import ensure_database_schema
from backend.app.models.analysis import AnalysisResult
from backend.app.models.job import Job
from backend.app.services.queue_service import (
    claim_job_by_id,
    claim_next_job,
    enqueue_job,
    execute_job_synchronous,
    requeue_stale_jobs,
)


def test_transient_retry_recovery_clears_stale_error_fields(db_session, tenant_fixture):
    """When a job fails transiently (RETRY_WAIT) and succeeds on retry, stale error_code/user_message must be cleared."""
    org_id = tenant_fixture["org"].id
    job, _ = enqueue_job(
        db=db_session,
        org_id=org_id,
        job_type="VALIDATE_DATASET",
        payload={"dataset_version_id": "retry-clean-dv"},
    )

    claimed1 = claim_next_job(db_session, worker_id="worker-1")
    assert claimed1 is not None and claimed1.attempt == 1

    with patch(
        "backend.app.services.queue_service.compute_quality_score_and_report",
        side_effect=RuntimeError("Temporary connection hiccup"),
    ):
        execute_job_synchronous(db_session, claimed1, worker_id="worker-1")

    db_session.refresh(claimed1)
    assert claimed1.status == "RETRY_WAIT"
    assert claimed1.claimed_by is None
    assert claimed1.current_step == "RETRY_WAIT"
    assert claimed1.error_code == "TRANSIENT_ERROR"
    assert "Temporary connection hiccup" in (claimed1.user_message or "")

    # Fast-forward run_after so next worker poll promotes and retries it
    claimed1.run_after = datetime.utcnow() - timedelta(seconds=1)
    db_session.commit()

    claimed2 = claim_next_job(db_session, worker_id="worker-2")
    assert claimed2 is not None and claimed2.attempt == 2
    assert claimed2.error_code is None
    assert claimed2.user_message is None

    with patch(
        "backend.app.services.queue_service.compute_quality_score_and_report",
        return_value=object(),
    ):
        execute_job_synchronous(db_session, claimed2, worker_id="worker-2")

    db_session.refresh(claimed2)
    assert claimed2.status == "SUCCEEDED"
    assert claimed2.progress_percent == 100
    assert claimed2.error_code is None
    assert claimed2.user_message is None
    assert claimed2.finished_at is not None


def test_stale_worker_failure_cannot_overwrite_reclaimed_job(db_session, tenant_fixture):
    """
    If worker-1's lease expires and worker-2 reclaims the job (attempt=2),
    an exception later handled by worker-1 MUST NOT overwrite worker-2's RUNNING job.
    """
    org_id = tenant_fixture["org"].id
    job, _ = enqueue_job(
        db=db_session,
        org_id=org_id,
        job_type="VALIDATE_DATASET",
        payload={"dataset_version_id": "fenced-failure-dv"},
    )

    claimed1 = claim_next_job(db_session, worker_id="worker-1")
    assert claimed1 is not None and claimed1.attempt == 1

    bind = db_session.get_bind()
    SessionFactory = sessionmaker(bind=bind, autocommit=False, autoflush=False)

    entered_step = threading.Event()
    reclaimed = threading.Event()

    def slow_then_fail(*args, **kwargs):
        entered_step.set()
        assert reclaimed.wait(timeout=5), "Timed out waiting for worker-2 reclaim"
        raise RuntimeError("Worker-1 failed after losing lease")

    # Pass an unattached snapshot representing worker-1's claimed job before takeover
    def worker1_run():
        s1 = SessionFactory()
        try:
            j1 = s1.query(Job).filter(Job.id == job.id).first()
            with patch(
                "backend.app.services.queue_service.compute_quality_score_and_report",
                side_effect=slow_then_fail,
            ):
                execute_job_synchronous(s1, j1, worker_id="worker-1")
        finally:
            s1.close()

    t1 = threading.Thread(target=worker1_run)
    t1.start()
    assert entered_step.wait(timeout=5)

    # Simulate stale heartbeat expiry & reclaim by worker-2 in another session
    s2 = SessionFactory()
    try:
        s2.query(Job).filter(Job.id == job.id).update(
            {"heartbeat_at": datetime.utcnow() - timedelta(seconds=120)},
            synchronize_session=False,
        )
        s2.commit()
        claimed2 = claim_next_job(s2, worker_id="worker-2")
        assert claimed2 is not None
        assert claimed2.status == "RUNNING"
        assert claimed2.claimed_by == "worker-2"
        assert claimed2.attempt == 2
    finally:
        s2.close()
        reclaimed.set()

    t1.join(timeout=5)
    assert not t1.is_alive()

    db_session.expire_all()
    latest = db_session.query(Job).filter(Job.id == job.id).first()
    assert latest.status == "RUNNING"
    assert latest.claimed_by == "worker-2"
    assert latest.attempt == 2
    assert latest.error_code is None


def test_requeue_stale_jobs_recovers_null_heartbeat_stuck_rows(db_session, tenant_fixture):
    """A RUNNING job missing heartbeat_at whose started_at expired must not remain stuck forever."""
    job = Job(
        organisation_id=tenant_fixture["org"].id,
        job_type="VALIDATE_DATASET",
        status="RUNNING",
        payload={"dataset_version_id": "null-hb"},
        attempt=1,
        max_attempts=3,
        claimed_by="crashed-worker",
        heartbeat_at=None,
        started_at=datetime.utcnow() - timedelta(seconds=120),
    )
    db_session.add(job)
    db_session.commit()

    recovered = requeue_stale_jobs(db_session, stale_timeout_seconds=30)
    assert recovered == 1

    db_session.refresh(job)
    assert job.status == "QUEUED"
    assert job.claimed_by is None
    assert job.current_step == "REQUEUED_STALE_HEARTBEAT"


def test_worker_graceful_shutdown_completes_inflight_job_and_disposes_engine(tmp_path, monkeypatch):
    """Worker shutdown signal stops claiming new work without corrupting in-flight jobs and disposes DB pool."""
    db_file = tmp_path / "worker_shutdown.db"
    test_eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    ensure_database_schema(test_eng, allow_auto_migrate=True)
    TestSession = sessionmaker(bind=test_eng, autocommit=False, autoflush=False)

    # Seed an org + 2 queued jobs
    from backend.app.models.auth import Organisation

    s = TestSession()
    org = Organisation(name="Worker Org", slug="worker-org", status="ACTIVE")
    s.add(org)
    s.flush()
    j1, _ = enqueue_job(s, org.id, "VALIDATE_DATASET", {"dataset_version_id": "j1"})
    j2, _ = enqueue_job(s, org.id, "VALIDATE_DATASET", {"dataset_version_id": "j2"})
    j1_id, j2_id = j1.id, j2.id
    s.close()

    stop_event = threading.Event()
    dispose_called = False
    orig_dispose = test_eng.dispose

    def tracked_dispose():
        nonlocal dispose_called
        dispose_called = True
        orig_dispose()

    def inflight_validation(*args, **kwargs):
        # Signal shutdown WHILE job 1 is running
        stop_event.set()
        return object()

    monkeypatch.setattr(worker, "engine", test_eng)
    monkeypatch.setattr(worker, "SessionLocal", TestSession)
    monkeypatch.setattr(test_eng, "dispose", tracked_dispose)
    monkeypatch.setattr(worker, "HEARTBEAT_FILE", tmp_path / "hb.txt")

    with patch(
        "backend.app.services.queue_service.compute_quality_score_and_report",
        side_effect=inflight_validation,
    ):
        worker.run_worker_loop(
            worker_id="graceful-worker",
            poll_interval=0.05,
            stop_event=stop_event,
        )

    assert dispose_called is True
    assert (tmp_path / "hb.txt").exists()

    verify = TestSession()
    try:
        r1 = verify.query(Job).filter(Job.id == j1_id).first()
        r2 = verify.query(Job).filter(Job.id == j2_id).first()
        # In-flight job finished cleanly; queued job was NOT started after shutdown signal
        assert r1.status == "SUCCEEDED"
        assert r2.status == "QUEUED"
    finally:
        verify.close()
        orig_dispose()


def test_worker_startup_database_retry_and_recovery_after_restart(tmp_path, monkeypatch):
    """
    1. Worker tolerates transient DB startup unavailability up to db_connect_retries.
    2. After an unclean restart leaves a RUNNING stale job, the restarted worker recovers & completes it.
    """
    db_file = tmp_path / "worker_restart.db"
    test_eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})
    ensure_database_schema(test_eng, allow_auto_migrate=True)
    TestSession = sessionmaker(bind=test_eng, autocommit=False, autoflush=False)

    from backend.app.models.auth import Organisation

    s = TestSession()
    org = Organisation(name="Restart Worker Org", slug="restart-worker-org", status="ACTIVE")
    s.add(org)
    s.flush()
    stale_job = Job(
        organisation_id=org.id,
        job_type="VALIDATE_DATASET",
        status="RUNNING",
        payload={"dataset_version_id": "stale-after-crash"},
        attempt=1,
        max_attempts=3,
        claimed_by="dead-worker-pid-999",
        started_at=datetime.utcnow() - timedelta(seconds=300),
        heartbeat_at=datetime.utcnow() - timedelta(seconds=300),
    )
    s.add(stale_job)
    s.commit()
    stale_id = stale_job.id
    s.close()

    attempts = {"n": 0}

    def flaky_db_check(_eng=None):
        attempts["n"] += 1
        if attempts["n"] < 2:
            raise RuntimeError("Database still starting up")
        return {"connected": True, "dialect": "sqlite", "url": "sqlite:///test"}

    monkeypatch.setattr(worker, "engine", test_eng)
    monkeypatch.setattr(worker, "SessionLocal", TestSession)
    monkeypatch.setattr(worker, "check_database_connection", flaky_db_check)
    monkeypatch.setattr(worker, "HEARTBEAT_FILE", tmp_path / "hb_restart.txt")

    with patch(
        "backend.app.services.queue_service.compute_quality_score_and_report",
        return_value=object(),
    ):
        worker.run_worker_loop(
            worker_id="restarted-worker",
            poll_interval=0.01,
            max_iterations=1,
            db_connect_retries=3,
            db_connect_retry_delay=0.01,
        )

    assert attempts["n"] == 2
    verify = TestSession()
    try:
        recovered = verify.query(Job).filter(Job.id == stale_id).first()
        assert recovered.status == "SUCCEEDED"
        assert recovered.attempt == 2
        assert recovered.claimed_by == "restarted-worker"
    finally:
        verify.close()
        test_eng.dispose()


def test_async_mode_api_enqueues_without_inline_execution_and_jobs_list_syncs_fields(
    client, tenant_fixture, db_session, monkeypatch
):
    """
    When JOB_EXECUTION_MODE='async', POST /analyses returns 202 QUEUED without executing inline,
    duplicate Idempotency-Key returns the existing job without duplicate creation,
    and GET /api/v1/jobs exposes full frontend synchronization fields (including error_code/user_message/result_id).
    """
    import io
    from backend.app.models.dataset import Dataset, DatasetVersion
    from backend.app.models.machine import Machine

    monkeypatch.setattr(settings, "JOB_EXECUTION_MODE", "async")

    # 1. Create machine + dataset + CSV + valid mapping + compatibility check
    m = client.post(
        "/api/v1/machines",
        json={"asset_tag": "ASYNC-01", "name": "Async Lathe", "category_code": "GENERAL_MACHINE_TOOL"},
        headers=tenant_fixture["headers"],
    ).json()
    ds = client.post(
        f"/api/v1/machines/{m['id']}/datasets",
        json={"name": "Async Dataset"},
        headers=tenant_fixture["headers"],
    ).json()
    csv_bytes = (
        "Air temperature [K],Process temperature [K],Rotational speed [rpm],Torque [Nm],Tool wear [min]\n"
        "298.1,308.6,1551,42.8,0\n"
        "298.2,308.7,1408,46.3,3\n"
        "298.1,308.5,1498,49.4,5\n"
        "298.2,308.6,1433,39.5,7\n"
        "298.2,308.7,1408,40.0,9\n"
    ).encode("utf-8")
    vid = client.post(
        f"/api/v1/datasets/{ds['id']}/versions/upload",
        files={"file": ("async.csv", io.BytesIO(csv_bytes), "text/csv")},
        headers=tenant_fixture["headers"],
    ).json()["dataset_version_id"]

    client.put(
        f"/api/v1/dataset-versions/{vid}/mappings/ai4i_failure_no_type",
        json={
            "mappings": {
                "air_temperature": {"column": "Air temperature [K]", "unit": "K"},
                "process_temperature": {"column": "Process temperature [K]", "unit": "K"},
                "rotational_speed": {"column": "Rotational speed [rpm]", "unit": "rpm"},
                "torque": {"column": "Torque [Nm]", "unit": "Nm"},
                "tool_wear": {"column": "Tool wear [min]", "unit": "min"},
            }
        },
        headers=tenant_fixture["headers"],
    )
    chk_list = client.post(
        f"/api/v1/dataset-versions/{vid}/compatibility-checks",
        json={"profile_id": "ai4i_failure_no_type"},
        headers=tenant_fixture["headers"],
    ).json()
    chk = chk_list[0]

    headers_idem = {**tenant_fixture["headers"], "Idempotency-Key": "async-idem-001"}
    payload = {
        "compatibility_check_id": chk["id"],
        "acknowledged_reason_codes": chk.get("requires_acknowledgement", []),
        "limitation_acknowledged": True,
    }
    res1 = client.post("/api/v1/analyses", json=payload, headers=headers_idem)
    assert res1.status_code == 202, res1.text
    data1 = res1.json()
    assert data1["status"] == "QUEUED"
    assert data1["analysis_result_id"] is None

    # Duplicate request with same Idempotency-Key returns same job without duplication
    res2 = client.post("/api/v1/analyses", json=payload, headers=headers_idem)
    assert res2.status_code == 202
    assert res2.json()["job_id"] == data1["job_id"]
    assert db_session.query(Job).filter(Job.id == data1["job_id"]).count() == 1

    # Verify /api/v1/jobs exposes full frontend Job interface fields while QUEUED and after FAILED
    list_queued = client.get("/api/v1/jobs", headers=tenant_fixture["headers"]).json()
    item_q = next(j for j in list_queued if j["id"] == data1["job_id"])
    assert item_q["status"] == "QUEUED"
    assert item_q["attempt"] == 0
    assert item_q["analysis_result_id"] is None

    # Simulate permanent failure in worker execution
    from fastapi import HTTPException
    claimed = claim_next_job(db_session, worker_id="async-worker-test")
    assert claimed is not None and claimed.id == data1["job_id"]
    with patch(
        "backend.app.services.queue_service.execute_analysis",
        side_effect=HTTPException(
            status_code=422,
            detail={"error": {"code": "INCOMPATIBLE", "message": "Schema incompatible"}},
        ),
    ):
        execute_job_synchronous(db_session, claimed, worker_id="async-worker-test")

    list_failed = client.get("/api/v1/jobs", headers=tenant_fixture["headers"]).json()
    item_f = next(j for j in list_failed if j["id"] == data1["job_id"])
    assert item_f["status"] == "FAILED"
    assert item_f["error_code"] == "INCOMPATIBLE"
    assert item_f["user_message"] == "Schema incompatible"
    assert item_f["finished_at"] is not None

    detail_failed = client.get(f"/api/v1/jobs/{data1['job_id']}", headers=tenant_fixture["headers"]).json()
    assert detail_failed["error_code"] == "INCOMPATIBLE"
    assert detail_failed["user_message"] == "Schema incompatible"


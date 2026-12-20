"""
Regression tests for backend configuration, PostgreSQL connectivity, SQLAlchemy session/pooling,
Alembic migrations, CLI seeding, startup/shutdown lifecycle, foreign keys, and persistence.
"""

import os
import subprocess
import sys
from pathlib import Path
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import sessionmaker

from backend.app.config import Settings, normalize_database_url, resolve_database_url, settings
from backend.app.database import build_connect_args, check_database_connection, create_configured_engine, get_db
from backend.app.main import app
from backend.app.migrations import ensure_database_schema, verify_database_schema
from backend.app.models.auth import Organisation, Plant, User
from backend.app.models.compatibility import PipelineProfile
from backend.app.models.machine import Machine, MachineCategory
from backend.app.models.model import ModelEvaluation, ModelVersion
from backend.app.seed import seed_database


REPO_ROOT = Path(__file__).resolve().parents[2]


def test_missing_or_blank_database_url_fails_without_sqlite_fallback(tmp_path):
    """
    DATABASE_URL must never silently fall back to SQLite or :memory: when unset or blank
    in development or production.
    """
    with pytest.raises(RuntimeError, match="DATABASE_URL is not configured"):
        resolve_database_url("")

    with pytest.raises(RuntimeError, match="DATABASE_URL is not configured"):
        resolve_database_url("   ")

    with pytest.raises(RuntimeError, match="In-memory databases are not permitted"):
        resolve_database_url("sqlite:///:memory:")

    # Run subprocess from an isolated directory without .env so dotenv cannot inject DATABASE_URL
    isolated_cwd = tmp_path / "no_env_cwd"
    isolated_cwd.mkdir()

    for app_env in ("development", "production"):
        env = {
            **os.environ,
            "APP_ENV": app_env,
            "PYTHONPATH": str(REPO_ROOT),
            "SECRET_KEY": "a-strong-non-default-test-secret-key-at-least-32-chars",
        }
        env["DATABASE_URL"] = ""
        proc = subprocess.run(
            [
                sys.executable,
                "-c",
                "import sys; sys.path.insert(0, r'" + str(REPO_ROOT) + "'); import backend.app.database",
            ],
            cwd=isolated_cwd,
            env=env,
            capture_output=True,
            text=True,
        )
        assert proc.returncode != 0
        assert "DATABASE_URL" in (proc.stderr + proc.stdout)
        assert not (isolated_cwd / "industria_ai.db").exists()


def test_postgres_url_normalization_and_connect_args():
    """Verify PostgreSQL URL driver normalization, engine pooling/timeout, and SSL policy."""
    assert normalize_database_url("postgres://u:p@host:5432/db") == "postgresql+psycopg2://u:p@host:5432/db"
    assert normalize_database_url("postgresql://u:p@host:5432/db") == "postgresql+psycopg2://u:p@host:5432/db"

    local_args = build_connect_args("postgresql+psycopg2://u:p@localhost:5432/db")
    assert local_args == {}

    neon_args = build_connect_args("postgresql+psycopg2://u:p@ep-cool-pooler.us-east-2.aws.neon.tech/db")
    assert neon_args["sslmode"] == "require"

    pg_eng = create_configured_engine("postgresql+psycopg2://u:p@localhost:5432/db")
    try:
        assert pg_eng.pool.size() == 10
        assert pg_eng.pool._pre_ping is True
    finally:
        pg_eng.dispose()

    explicit_args = build_connect_args(
        "postgresql+psycopg2://u:p@localhost:5432/db?sslmode=disable&connect_timeout=12"
    )
    assert "connect_timeout" not in explicit_args
    assert "sslmode" not in explicit_args


def test_get_db_rolls_back_failed_transaction_and_closes_session():
    """get_db() must roll back failed transactions and close the session even when exceptions occur."""
    gen = get_db()
    session = next(gen)
    rollback_calls = []
    close_calls = []

    orig_rollback = session.rollback
    orig_close = session.close

    def tracked_rollback():
        rollback_calls.append(True)
        orig_rollback()

    def tracked_close():
        close_calls.append(True)
        orig_close()

    session.rollback = tracked_rollback
    session.close = tracked_close

    with pytest.raises(RuntimeError, match="boom"):
        gen.throw(RuntimeError("boom"))

    assert len(rollback_calls) == 1
    assert len(close_calls) == 1


def test_lifespan_repeated_restarts_and_shutdown_disposal(tmp_path, monkeypatch):
    """Repeated startup/shutdown cycles must remain idempotent and dispose pooled DB connections cleanly."""
    from backend.app import main as main_mod
    from backend.app import database as db_mod

    db_file = tmp_path / "restart_lifecycle.db"
    isolated_engine = create_configured_engine(f"sqlite:///{db_file}")
    IsolatedSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=isolated_engine)

    dispose_count = 0
    orig_dispose = isolated_engine.dispose

    def tracked_dispose():
        nonlocal dispose_count
        dispose_count += 1
        orig_dispose()

    monkeypatch.setattr(isolated_engine, "dispose", tracked_dispose)
    monkeypatch.setattr(db_mod, "engine", isolated_engine)
    monkeypatch.setattr(db_mod, "SessionLocal", IsolatedSessionLocal)
    monkeypatch.setattr(main_mod, "engine", isolated_engine)
    monkeypatch.setattr(main_mod, "SessionLocal", IsolatedSessionLocal)

    # Boot twice cleanly to simulate container/process restarts
    with TestClient(app) as client1:
        r1 = client1.get("/health/ready")
        assert r1.status_code == 200
        assert r1.json()["schema"] == "at_head"

    with TestClient(app) as client2:
        r2 = client2.get("/health/ready")
        assert r2.status_code == 200
        assert r2.json()["status"] == "ready"

    assert dispose_count == 2

    check_session = IsolatedSessionLocal()
    try:
        assert check_session.query(MachineCategory).count() == 5
        assert check_session.query(PipelineProfile).count() == 2
        assert check_session.query(ModelVersion).count() == 2
    finally:
        check_session.close()


def test_seed_cli_entrypoint_populates_migrated_db_and_fails_on_empty_db(tmp_path):
    """python -m backend.app.seed must verify Alembic schema, seed idempotently, and fail loudly on empty DBs."""
    empty_db = tmp_path / "empty.db"
    env_base = {
        **os.environ,
        "APP_ENV": "testing",
        "PYTHONPATH": str(REPO_ROOT),
        "SECRET_KEY": settings.SECRET_KEY,
    }

    fail_proc = subprocess.run(
        [sys.executable, "-m", "backend.app.seed"],
        cwd=REPO_ROOT,
        env={**env_base, "DATABASE_URL": f"sqlite:///{empty_db}"},
        capture_output=True,
        text=True,
    )
    assert fail_proc.returncode != 0
    assert "alembic" in (fail_proc.stderr + fail_proc.stdout).lower()

    migrated_db = tmp_path / "migrated.db"
    mig_engine = create_configured_engine(f"sqlite:///{migrated_db}")
    try:
        ensure_database_schema(mig_engine, allow_auto_migrate=True)
    finally:
        mig_engine.dispose()

    for _ in range(2):
        ok_proc = subprocess.run(
            [sys.executable, "-m", "backend.app.seed"],
            cwd=REPO_ROOT,
            env={**env_base, "DATABASE_URL": f"sqlite:///{migrated_db}"},
            capture_output=True,
            text=True,
        )
        assert ok_proc.returncode == 0, ok_proc.stderr

    verify_engine = create_engine(f"sqlite:///{migrated_db}")
    try:
        with verify_engine.connect() as conn:
            assert conn.execute(text("SELECT COUNT(*) FROM machine_categories")).scalar() == 5
            assert conn.execute(text("SELECT COUNT(*) FROM model_versions")).scalar() == 2
            assert conn.execute(text("SELECT COUNT(*) FROM model_evaluations")).scalar() > 0
    finally:
        verify_engine.dispose()


def test_unreachable_database_reports_redacted_error_and_503(monkeypatch):
    """Unreachable database checks must fail cleanly, redact credentials, and return HTTP 503 on /health/ready."""
    from backend.app import main as main_mod

    bad_url = "postgresql+psycopg2://pguser:SuperSecretPgPassword@127.0.0.1:59999/nonexistent"
    bad_engine = create_engine(bad_url, connect_args={"connect_timeout": 1})
    try:
        monkeypatch.setattr(settings, "DATABASE_URL", bad_url)
        with pytest.raises(RuntimeError) as exc_info:
            check_database_connection(bad_engine)

        err_msg = str(exc_info.value)
        assert "SuperSecretPgPassword" not in err_msg
        assert "Database connectivity check failed" in err_msg

        monkeypatch.setattr(main_mod, "engine", bad_engine)
        client = TestClient(app, raise_server_exceptions=False)
        resp = client.get("/health/ready")
        assert resp.status_code == 503
        body = resp.json()
        assert body["status"] == "not_ready"
        assert body["database"].startswith("disconnected:")
        assert "SuperSecretPgPassword" not in body["database"]
    finally:
        bad_engine.dispose()


def test_foreign_key_restrict_and_persistence_across_engine_restart(tmp_path):
    """Verify FK constraints prevent orphan corruption and committed rows persist across engine restarts."""
    db_file = tmp_path / "persistence.db"
    url = f"sqlite:///{db_file}"

    eng1 = create_configured_engine(url)
    Session1 = sessionmaker(autocommit=False, autoflush=False, bind=eng1)
    ensure_database_schema(eng1, allow_auto_migrate=True)

    s1 = Session1()
    try:
        seed_database(s1)
        org = Organisation(name="Persist Corp", slug="persist-corp", status="ACTIVE")
        s1.add(org)
        s1.flush()
        plant = Plant(organisation_id=org.id, code="MAIN", name="Main Plant", is_default=True)
        s1.add(plant)
        s1.flush()
        machine = Machine(
            organisation_id=org.id,
            plant_id=plant.id,
            asset_tag="CNC-PERSIST-01",
            name="Persisted Mill",
            category_code="GENERAL_MACHINE_TOOL",
        )
        s1.add(machine)
        s1.commit()
        org_id = org.id
        machine_id = machine.id

        # RESTRICT foreign key must reject deleting Plant while Machine references it
        with pytest.raises(IntegrityError):
            s1.execute(text("DELETE FROM plants WHERE id = :pid"), {"pid": plant.id})
            s1.commit()
        s1.rollback()
    finally:
        s1.close()
        eng1.dispose()

    # Reopen completely fresh engine + session simulating full process restart
    eng2 = create_configured_engine(url)
    Session2 = sessionmaker(autocommit=False, autoflush=False, bind=eng2)
    s2 = Session2()
    try:
        verify_database_schema(eng2)
        reloaded = s2.query(Machine).filter(Machine.id == machine_id, Machine.organisation_id == org_id).first()
        assert reloaded is not None
        assert reloaded.asset_tag == "CNC-PERSIST-01"
        assert reloaded.name == "Persisted Mill"
    finally:
        s2.close()
        eng2.dispose()

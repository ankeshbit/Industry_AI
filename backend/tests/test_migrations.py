"""
Tests for Authoritative Alembic Schema Migrations & Startup Readiness Enforcement.

Verifies:
1. All SQLAlchemy model metadata matches Alembic migrations (no schema drift).
2. Fresh database initialization via Alembic works cleanly and repeatedly without duplicates.
3. Upgrading an existing database from an earlier revision preserves existing user/org records.
4. API startup, worker startup, and /health/ready fail fast with clear diagnostics when schema
   is missing or unmigrated in production / RUN_MIGRATIONS_ON_STARTUP=false mode.
5. Migration errors are never silently swallowed.
6. URL-encoded credentials containing '%' work safely in Alembic configuration.
7. main.py no longer uses Base.metadata.create_all(), and Docker config bundles Alembic properly.
"""

from pathlib import Path
from unittest.mock import patch

import pytest
from alembic import command
from sqlalchemy import create_engine, inspect, text

from backend.app.config import settings
from backend.app.database import Base, build_connect_args, normalize_database_url
from backend.app.migrations import (
    build_alembic_config,
    ensure_database_schema,
    get_expected_head_revisions,
    run_alembic_migrations,
    verify_database_schema,
)
from backend.app.seed import seed_database


def test_main_uses_alembic_not_create_all_and_docker_bundles_alembic():
    """Verify Base.metadata.create_all() is removed from main.py and Docker configs bundle Alembic."""
    repo_root = Path(__file__).resolve().parent.parent.parent
    main_src = (repo_root / "backend" / "app" / "main.py").read_text(encoding="utf-8")
    assert "create_all(" not in main_src
    assert "ensure_database_schema" in main_src
    assert "verify_database_schema" in main_src

    dockerfile_src = (repo_root / "Dockerfile.backend").read_text(encoding="utf-8")
    assert "COPY alembic /app/alembic" in dockerfile_src
    assert "COPY alembic.ini /app/alembic.ini" in dockerfile_src
    assert "alembic heads" in dockerfile_src

    compose_src = (repo_root / "docker-compose.yml").read_text(encoding="utf-8")
    assert "alembic upgrade head && python -m backend.app.seed" in compose_src
    assert 'RUN_MIGRATIONS_ON_STARTUP: "false"' in compose_src


def test_build_alembic_config_handles_percent_encoded_passwords():
    """URL-encoded '%' characters in DATABASE_URL must not break ConfigParser interpolation."""
    url_with_pct = "postgresql://user_name:p%40ss%23word@localhost:5432/industria_ai"
    cfg = build_alembic_config(database_url=url_with_pct)
    resolved = cfg.get_main_option("sqlalchemy.url")
    assert resolved == "postgresql+psycopg2://user_name:p%40ss%23word@localhost:5432/industria_ai"


def test_build_connect_args_ssl_behavior():
    """Local Docker/CI Postgres uses safe non-forced SSL while Neon/prod requires SSL."""
    assert build_connect_args("sqlite:///./local.db") == {"check_same_thread": False}
    assert build_connect_args("postgresql://app:pw@db:5432/industria_ai") == {}
    assert build_connect_args("postgresql://app:pw@localhost:5432/industria_ai") == {}
    neon_args = build_connect_args("postgresql://app:pw@ep-cool-pooler.us-east-2.aws.neon.tech/neondb")
    assert neon_args.get("sslmode") == "require"


def test_fresh_migration_schema_parity_and_idempotent_repeated_startup(tmp_path):
    """Empty DB migrates cleanly to head, matches all SQLAlchemy tables/columns, and restarts cleanly."""
    db_file = tmp_path / "fresh_mig.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})

    # Unmigrated DB must fail strict verification when auto-migrate is disabled
    with pytest.raises(RuntimeError, match="alembic upgrade head"):
        ensure_database_schema(eng, allow_auto_migrate=False)

    # Migrate and verify repeatedly (simulating application restarts)
    for _ in range(3):
        status_info = ensure_database_schema(eng, allow_auto_migrate=True)
        assert status_info["status"] == "at_head"
        assert set(status_info["current_heads"]) == get_expected_head_revisions()

    insp = inspect(eng)
    db_tables = set(insp.get_table_names()) - {"alembic_version"}
    model_tables = set(Base.metadata.tables.keys())
    assert db_tables == model_tables

    for table_name in model_tables:
        db_cols = {c["name"] for c in insp.get_columns(table_name)}
        model_cols = {c.name for c in Base.metadata.tables[table_name].columns}
        assert db_cols == model_cols, f"Column drift in table '{table_name}'"

    # Verify repeated seeding does not duplicate seeded records
    from sqlalchemy.orm import sessionmaker

    LocalSession = sessionmaker(bind=eng)
    for _ in range(2):
        s = LocalSession()
        try:
            seed_database(s)
        finally:
            s.close()

    with eng.connect() as conn:
        cat_count = conn.execute(text("SELECT COUNT(*) FROM machine_categories")).scalar()
        prof_count = conn.execute(text("SELECT COUNT(*) FROM pipeline_profiles")).scalar()
        model_count = conn.execute(text("SELECT COUNT(*) FROM model_versions")).scalar()
        assert cat_count == 5
        assert prof_count == 2
        assert model_count == 2

    eng.dispose()


def test_upgrade_existing_database_preserves_user_and_org_records(tmp_path):
    """Upgrading from initial revision 435228d85a04 -> head preserves existing rows."""
    db_file = tmp_path / "existing_mig.db"
    db_url = f"sqlite:///{db_file}"
    eng = create_engine(db_url, connect_args={"check_same_thread": False})
    cfg = build_alembic_config(database_url=db_url)

    # Simulate an existing DB created at initial schema 001
    command.upgrade(cfg, "435228d85a04")

    with eng.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO organisations (id, name, slug, status, created_at) "
                "VALUES ('org-keep', 'Legacy Plant Co', 'legacy-plant', 'ACTIVE', '2026-01-01 00:00:00')"
            )
        )
        conn.execute(
            text(
                "INSERT INTO users (id, organisation_id, email, full_name, password_hash, role, "
                "is_active, failed_login_count, created_at) "
                "VALUES ('usr-keep', 'org-keep', 'legacy@plant.com', 'Legacy Admin', 'hash', "
                "'ORG_ADMIN', 1, 0, '2026-01-01 00:00:00')"
            )
        )

    # Trying to verify before upgrade must fail cleanly
    with pytest.raises(RuntimeError, match="alembic upgrade head"):
        verify_database_schema(eng)

    # Upgrade existing DB to head
    run_alembic_migrations(eng)
    verify_info = verify_database_schema(eng)
    assert verify_info["status"] == "at_head"

    # Existing records must remain intact and receive migrated defaults (token_version = 1)
    with eng.connect() as conn:
        org_row = conn.execute(text("SELECT id, name FROM organisations WHERE id='org-keep'")).fetchone()
        user_row = conn.execute(
            text("SELECT id, email, token_version FROM users WHERE id='usr-keep'")
        ).fetchone()
        assert org_row == ("org-keep", "Legacy Plant Co")
        assert user_row == ("usr-keep", "legacy@plant.com", 1)

    eng.dispose()


def test_worker_and_migration_fail_loudly_without_silent_swallowing(tmp_path, monkeypatch):
    """Worker and migration runner raise clear diagnostics instead of swallowing errors."""
    db_file = tmp_path / "unmigrated_worker.db"
    eng = create_engine(f"sqlite:///{db_file}", connect_args={"check_same_thread": False})

    from backend.app import worker

    monkeypatch.setattr(worker, "engine", eng)
    monkeypatch.setattr(settings, "RUN_MIGRATIONS_ON_STARTUP", False)

    with pytest.raises(RuntimeError, match="alembic upgrade head"):
        worker.run_worker_loop(worker_id="fail-fast-worker", poll_interval=0.01, max_iterations=1)

    # Migration command failure must raise clearly rather than being swallowed
    with patch("backend.app.migrations.command.upgrade", side_effect=OSError("disk full")):
        with pytest.raises(RuntimeError, match="Alembic migration failed.*disk full"):
            run_alembic_migrations(eng)

    eng.dispose()

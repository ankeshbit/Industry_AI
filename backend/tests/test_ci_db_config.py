"""
Regression tests for CI PostgreSQL service health-check configuration
and backend test database isolation.
"""

import os
from pathlib import Path
import yaml

from backend.app.config import settings


def test_ci_postgres_healthcheck_uses_configured_role_and_database():
    """CI postgres health check must pass configured POSTGRES_USER and POSTGRES_DB (never default 'root')."""
    repo_root = Path(__file__).resolve().parents[2]
    ci_path = repo_root / ".github" / "workflows" / "ci.yml"
    ci_data = yaml.safe_load(ci_path.read_text(encoding="utf-8"))

    pg_service = ci_data["jobs"]["backend-tests"]["services"]["postgres"]
    pg_env = pg_service["env"]
    options = pg_service["options"]

    pg_user = pg_env["POSTGRES_USER"]
    pg_db = pg_env["POSTGRES_DB"]
    pg_pass = pg_env["POSTGRES_PASSWORD"]

    assert f"-U {pg_user}" in options
    assert f"-d {pg_db}" in options
    assert "-h 127.0.0.1" in options
    assert "--health-cmd pg_isready --health-interval" not in options

    expected_url = f"postgresql://{pg_user}:{pg_pass}@localhost:5432/{pg_db}"
    steps = {s["name"]: s for s in ci_data["jobs"]["backend-tests"]["steps"]}
    for step_name in (
        "Verify PostgreSQL test database connectivity",
        "Run Alembic migrations against PostgreSQL",
        "Seed database",
        "Run pytest test suite",
    ):
        assert steps[step_name]["env"]["DATABASE_URL"] == expected_url


def test_backend_tests_do_not_connect_to_unintended_external_database():
    """Backend test suite must use either explicit test DATABASE_URL or isolated temp SQLite, never .env production/Neon."""
    explicit_url = os.environ.get("DATABASE_URL")
    if explicit_url:
        assert "neon.tech" not in settings.DATABASE_URL.lower()
    else:
        assert settings.DATABASE_URL.startswith("sqlite:///")
        assert "test_lifespan.db" in settings.DATABASE_URL

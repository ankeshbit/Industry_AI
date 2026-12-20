"""
Security Audit Regression Tests for Authentication, JWT Validation, Refresh Rotation Races,
Session Persistence, Role-Based Access Control, and Tenant Isolation.
"""

import threading
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta

import jwt as pyjwt
import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import sessionmaker

from backend.app.config import settings
from backend.app.main import app
from backend.app.migrations import ensure_database_schema
from backend.app.database import create_configured_engine
from backend.app.models.auth import Organisation, Plant, RefreshToken, User
from backend.app.seed import seed_database
from backend.app.services.auth_service import (
    create_access_token,
    hash_password,
    login_user,
    rotate_refresh_token,
)


def test_jwt_requires_exp_token_version_and_access_token_type(client, tenant_fixture):
    """JWTs missing exp, missing token_version, or carrying wrong token_type must be rejected."""
    user = tenant_fixture["user"]
    org = tenant_fixture["org"]
    now = datetime.utcnow()

    # 1. Missing 'exp' claim (never-expiring token)
    no_exp_token = pyjwt.encode(
        {
            "sub": user.id,
            "org_id": org.id,
            "role": user.role,
            "token_version": user.token_version or 1,
            "token_type": "access",
            "iat": now,
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    assert client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {no_exp_token}"}).status_code == 401

    # 2. Expired token
    expired_token = pyjwt.encode(
        {
            "sub": user.id,
            "org_id": org.id,
            "role": user.role,
            "token_version": user.token_version or 1,
            "token_type": "access",
            "iat": now - timedelta(minutes=30),
            "exp": now - timedelta(minutes=5),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    res_exp = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {expired_token}"})
    assert res_exp.status_code == 401
    assert res_exp.json()["error"]["code"] == "TOKEN_EXPIRED"

    # 3. Missing token_version (legacy/stripped claim bypass attempt)
    missing_tv_token = pyjwt.encode(
        {
            "sub": user.id,
            "org_id": org.id,
            "role": user.role,
            "token_type": "access",
            "iat": now,
            "exp": now + timedelta(minutes=10),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    res_tv = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {missing_tv_token}"})
    assert res_tv.status_code == 401
    assert res_tv.json()["error"]["code"] == "TOKEN_REVOKED"

    # 4. Wrong token_type (e.g., reset/refresh confusion)
    wrong_type_token = pyjwt.encode(
        {
            "sub": user.id,
            "org_id": org.id,
            "role": user.role,
            "token_version": user.token_version or 1,
            "token_type": "refresh",
            "iat": now,
            "exp": now + timedelta(minutes=10),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    assert client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {wrong_type_token}"}).status_code == 401

    # 5. Tampered sub / user_id manipulation
    tampered = pyjwt.encode(
        {
            "sub": "00000000-0000-0000-0000-000000000000",
            "org_id": org.id,
            "role": "ORG_ADMIN",
            "token_version": 1,
            "token_type": "access",
            "iat": now,
            "exp": now + timedelta(minutes=10),
        },
        settings.SECRET_KEY,
        algorithm=settings.ALGORITHM,
    )
    assert client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {tampered}"}).status_code == 401


def test_concurrent_refresh_rotation_is_atomic_and_blocks_double_minting(db_session, tenant_fixture):
    """Two simultaneous /auth/refresh attempts with the same token must never both mint fresh tokens."""
    user = tenant_fixture["user"]
    login_res = login_user(db_session, user.email, "SuperSecretPassword123!")
    shared_refresh = login_res["refresh_token"]

    bind = db_session.get_bind()
    SessionFactory = sessionmaker(bind=bind, autocommit=False, autoflush=False)
    barrier = threading.Barrier(2)
    outcomes = []

    def try_rotate():
        s = SessionFactory()
        try:
            barrier.wait()
            res = rotate_refresh_token(s, shared_refresh)
            outcomes.append(("OK", res["refresh_token"]))
        except Exception as exc:
            status_code = getattr(exc, "status_code", 500)
            outcomes.append(("ERR", status_code))
        finally:
            s.close()

    with ThreadPoolExecutor(max_workers=2) as pool:
        f1 = pool.submit(try_rotate)
        f2 = pool.submit(try_rotate)
        f1.result()
        f2.result()

    successes = [o for o in outcomes if o[0] == "OK"]
    failures = [o for o in outcomes if o[0] == "ERR"]
    assert len(successes) == 1, f"Expected exactly 1 rotation winner, got {outcomes}"
    assert len(failures) == 1 and failures[0][1] == 401


def test_suspended_organisation_blocks_login_refresh_and_api_access(client, tenant_fixture, db_session):
    """Suspending an organisation must block login, refresh rotation, and authenticated endpoints."""
    org = tenant_fixture["org"]
    user = tenant_fixture["user"]

    login_ok = client.post(
        "/api/v1/auth/login",
        json={"email": user.email, "password": "SuperSecretPassword123!"},
    )
    assert login_ok.status_code == 200
    tokens = login_ok.json()

    org.status = "SUSPENDED"
    db_session.commit()

    # Protected API rejects inactive organisation
    me_res = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {tokens['access_token']}"})
    assert me_res.status_code == 403
    assert me_res.json()["error"]["code"] == "ORGANISATION_INACTIVE"

    # Login rejects inactive organisation
    login_blocked = client.post(
        "/api/v1/auth/login",
        json={"email": user.email, "password": "SuperSecretPassword123!"},
    )
    assert login_blocked.status_code == 403

    # Refresh rejects inactive organisation
    refresh_blocked = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": tokens["refresh_token"]},
    )
    assert refresh_blocked.status_code == 403


def test_admin_user_creation_password_policy_and_role_change_revokes_sessions(client, tenant_fixture, db_session):
    """
    1. POST /users rejects banned common passwords even if >= 12 chars.
    2. PATCH /users/{id} (demote role / deactivate) revokes both existing access JWTs and refresh tokens.
    """
    admin_hdr = tenant_fixture["headers"]

    weak_create = client.post(
        "/api/v1/users",
        json={
            "email": "weakpw@acmeprecision.com",
            "full_name": "Weak Pw",
            "role": "ENGINEER",
            "password": "password12345",
        },
        headers=admin_hdr,
    )
    assert weak_create.status_code == 422
    assert weak_create.json()["error"]["code"] == "COMMON_PASSWORD"

    # Create valid engineer user
    created = client.post(
        "/api/v1/users",
        json={
            "email": "eng.revoked@acmeprecision.com",
            "full_name": "Target Engineer",
            "role": "ENGINEER",
            "password": "ValidEngineerPassword2026!",
        },
        headers=admin_hdr,
    )
    assert created.status_code == 201
    target_id = created.json()["id"]

    # Login two concurrent sessions for Target Engineer
    s1 = client.post(
        "/api/v1/auth/login",
        json={"email": "eng.revoked@acmeprecision.com", "password": "ValidEngineerPassword2026!"},
    ).json()
    s2 = client.post(
        "/api/v1/auth/login",
        json={"email": "eng.revoked@acmeprecision.com", "password": "ValidEngineerPassword2026!"},
    ).json()

    # Session 1 logout must NOT invalidate Session 2
    assert client.post("/api/v1/auth/logout", json={"refresh_token": s1["refresh_token"]}).status_code == 200
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": s1["refresh_token"]}).status_code == 401
    s2_refreshed = client.post("/api/v1/auth/refresh", json={"refresh_token": s2["refresh_token"]})
    assert s2_refreshed.status_code == 200
    s2_tokens = s2_refreshed.json()

    # Admin demotes Target Engineer -> VIEWER
    demote = client.patch(
        f"/api/v1/users/{target_id}",
        json={"role": "VIEWER"},
        headers=admin_hdr,
    )
    assert demote.status_code == 200

    # Both old access token AND active refresh token from before demotion must fail immediately
    assert client.get(
        "/api/v1/users/me",
        headers={"Authorization": f"Bearer {s2_tokens['access_token']}"},
    ).status_code == 401
    assert client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": s2_tokens["refresh_token"]},
    ).status_code == 401


def test_session_persists_across_backend_restart_and_no_secrets_leaked(tmp_path, monkeypatch):
    """
    Access and refresh tokens issued before a backend restart remain valid after restart,
    and auth endpoints never leak password_hash, token_hash, or SECRET_KEY.
    """
    from backend.app import main as main_mod
    from backend.app import database as db_mod

    db_file = tmp_path / "auth_restart.db"
    eng1 = create_configured_engine(f"sqlite:///{db_file}")
    ensure_database_schema(eng1, allow_auto_migrate=True)
    Session1 = sessionmaker(autocommit=False, autoflush=False, bind=eng1)

    s = Session1()
    seed_database(s)
    org = Organisation(name="Restart Auth Org", slug="restart-auth-org", status="ACTIVE")
    s.add(org)
    s.flush()
    s.add(Plant(organisation_id=org.id, code="MAIN", name="Main", is_default=True))
    s.add(
        User(
            organisation_id=org.id,
            email="persist.auth@example.com",
            full_name="Persist Auth",
            password_hash=hash_password("PersistAuthPassword123!"),
            role="ORG_ADMIN",
            is_active=True,
        )
    )
    s.commit()
    s.close()

    monkeypatch.setattr(db_mod, "engine", eng1)
    monkeypatch.setattr(db_mod, "SessionLocal", Session1)
    monkeypatch.setattr(main_mod, "engine", eng1)
    monkeypatch.setattr(main_mod, "SessionLocal", Session1)

    with TestClient(app) as c1:
        # Override app.dependency_overrides cleared
        from backend.app.database import get_db

        def _db1():
            dbs = Session1()
            try:
                yield dbs
            finally:
                dbs.close()

        app.dependency_overrides[get_db] = _db1
        try:
            login_res = c1.post(
                "/api/v1/auth/login",
                json={"email": "persist.auth@example.com", "password": "PersistAuthPassword123!"},
            )
            assert login_res.status_code == 200
            body = login_res.json()
            assert "password_hash" not in str(body)
            assert "token_hash" not in str(body)
            assert settings.SECRET_KEY not in str(body)

            cfg_res = c1.get("/api/v1/auth/config").json()
            assert settings.SECRET_KEY not in str(cfg_res)
        finally:
            app.dependency_overrides.clear()

    # Simulate complete backend engine/process restart with a brand new engine
    eng2 = create_configured_engine(f"sqlite:///{db_file}")
    Session2 = sessionmaker(autocommit=False, autoflush=False, bind=eng2)
    monkeypatch.setattr(db_mod, "engine", eng2)
    monkeypatch.setattr(db_mod, "SessionLocal", Session2)
    monkeypatch.setattr(main_mod, "engine", eng2)
    monkeypatch.setattr(main_mod, "SessionLocal", Session2)

    with TestClient(app) as c2:
        from backend.app.database import get_db

        def _db2():
            dbs = Session2()
            try:
                yield dbs
            finally:
                dbs.close()

        app.dependency_overrides[get_db] = _db2
        try:
            me_after = c2.get(
                "/api/v1/users/me",
                headers={"Authorization": f"Bearer {body['access_token']}"},
            )
            assert me_after.status_code == 200
            assert me_after.json()["email"] == "persist.auth@example.com"

            refresh_after = c2.post(
                "/api/v1/auth/refresh",
                json={"refresh_token": body["refresh_token"]},
            )
            assert refresh_after.status_code == 200
            assert refresh_after.json()["refresh_token"] != body["refresh_token"]
        finally:
            app.dependency_overrides.clear()
            eng2.dispose()

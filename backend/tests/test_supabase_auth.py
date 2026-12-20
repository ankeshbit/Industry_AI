"""
Unit and Integration Tests for Supabase Authentication (Hybrid Mode)
Verifies:
1. /api/v1/auth/config endpoint
2. Supabase JWT token verification with local secret
3. Supabase user auto-provisioning and organisation creation (in fresh DB and multi-org mode)
4. Single-org enforcement blocking unauthorized second-org creation
5. Protected endpoint access with Supabase bearer token
6. Rejection of forged / invalid / expired Supabase tokens
"""

import time
import uuid
import jwt
import pytest

from backend.app.config import settings
from backend.app.models.auth import User, Organisation


@pytest.fixture
def mock_supabase_env(monkeypatch):
    test_secret = "test-supabase-jwt-secret-xyz-1234567890"
    test_url = "https://example-project.supabase.co"
    test_anon = "test-anon-key-abc"
    monkeypatch.setattr(settings, "SUPABASE_URL", test_url)
    monkeypatch.setattr(settings, "SUPABASE_JWT_SECRET", test_secret)
    monkeypatch.setattr(settings, "SUPABASE_ANON_KEY", test_anon)
    return {
        "url": test_url,
        "jwt_secret": test_secret,
        "anon_key": test_anon
    }


def test_auth_config_endpoint(client, mock_supabase_env):
    """Verifies that /auth/config reports the active provider and Supabase settings."""
    res = client.get("/api/v1/auth/config")
    assert res.status_code == 200
    data = res.json()
    assert data["auth_provider"] == "supabase"
    assert data["supabase_url"] == mock_supabase_env["url"]
    assert data["supabase_anon_key"] == mock_supabase_env["anon_key"]


def test_auth_config_endpoint_local_when_disabled(client, monkeypatch):
    """Verifies that /auth/config reports 'local' when Supabase is disabled."""
    monkeypatch.setattr(settings, "SUPABASE_URL", "")
    monkeypatch.setattr(settings, "SUPABASE_JWT_SECRET", "")
    monkeypatch.setattr(settings, "SUPABASE_ANON_KEY", "")
    res = client.get("/api/v1/auth/config")
    assert res.status_code == 200
    data = res.json()
    assert data["auth_provider"] == "local"
    assert data["supabase_url"] is None
    assert data["supabase_anon_key"] is None


def test_supabase_token_auto_provisioning_and_auth(client, db_session, mock_supabase_env, monkeypatch):
    """Verifies that a valid Supabase JWT authenticates and provisions user + org in isolated test DB."""
    monkeypatch.setattr(settings, "MULTI_ORG_ENABLED", True)

    unique_id = uuid.uuid4().hex[:8]
    sb_uid = str(uuid.uuid4())
    sb_email = f"engineer-{unique_id}@supabase-test.com"
    sb_org_name = f"Supabase Robotics {unique_id}"

    now_ts = int(time.time())
    payload = {
        "sub": sb_uid,
        "email": sb_email,
        "role": "authenticated",
        "aud": "authenticated",
        "iss": f"{mock_supabase_env['url']}/auth/v1",
        "iat": now_ts,
        "exp": now_ts + 3600,
        "user_metadata": {
            "full_name": "Test Supabase Engineer",
            "organisation_name": sb_org_name
        }
    }

    token = jwt.encode(payload, mock_supabase_env["jwt_secret"], algorithm="HS256")
    headers = {"Authorization": f"Bearer {token}"}
    res = client.get("/api/v1/users/me", headers=headers)
    assert res.status_code == 200, res.text
    user_data = res.json()
    assert user_data["email"] == sb_email
    assert user_data["full_name"] == "Test Supabase Engineer"
    assert user_data["organisation"]["name"] == sb_org_name

    # Verify user exists in isolated test DB
    user = db_session.query(User).filter(User.email == sb_email).first()
    assert user is not None
    assert user.email == sb_email
    assert user.password_hash == "SUPABASE_MANAGED_AUTH"
    assert user.organisation is not None

    # Verify single-org mode blocks provisioning a second org for a different user
    monkeypatch.setattr(settings, "MULTI_ORG_ENABLED", False)
    payload_second = {
        "sub": str(uuid.uuid4()),
        "email": f"second-{unique_id}@supabase-test.com",
        "role": "authenticated",
        "aud": "authenticated",
        "iss": f"{mock_supabase_env['url']}/auth/v1",
        "iat": now_ts,
        "exp": now_ts + 3600,
        "user_metadata": {
            "full_name": "Second User",
            "organisation_name": "Second Org"
        }
    }
    token_second = jwt.encode(payload_second, mock_supabase_env["jwt_secret"], algorithm="HS256")
    res_blocked = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token_second}"})
    assert res_blocked.status_code == 403
    assert res_blocked.json()["error"]["code"] == "MULTI_ORG_DISABLED"


def test_invalid_supabase_token_rejected(client, mock_supabase_env):
    """Verifies that a token signed with an invalid secret is rejected."""
    wrong_secret = "completely-wrong-secret-signature"
    now_ts = int(time.time())
    payload = {
        "sub": str(uuid.uuid4()),
        "email": "hacker@evil.com",
        "aud": "authenticated",
        "exp": now_ts + 3600
    }
    forged_token = jwt.encode(payload, wrong_secret, algorithm="HS256")
    res = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {forged_token}"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "INVALID_TOKEN"


def test_supabase_expired_token_rejected(client, mock_supabase_env):
    """Verifies that an expired Supabase token is rejected with TOKEN_EXPIRED."""
    now_ts = int(time.time())
    payload = {
        "sub": str(uuid.uuid4()),
        "email": "expired.user@supabase.test",
        "aud": "authenticated",
        "exp": now_ts - 300,
        "iat": now_ts - 3600
    }
    expired_token = jwt.encode(payload, mock_supabase_env["jwt_secret"], algorithm="HS256")
    res = client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {expired_token}"})
    assert res.status_code == 401
    assert res.json()["error"]["code"] == "TOKEN_EXPIRED"

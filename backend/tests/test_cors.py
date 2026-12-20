"""
CORS Configuration & Enforcement Tests for INDUSTRIA AI.

Verifies:
1. CORS_ORIGINS parsing (comma-separated, JSON list, trailing-slash normalization, validation).
2. Local Vite & Docker frontend origins are explicitly allowed without wildcard '*'.
3. Preflight OPTIONS requests succeed for allowed origins with credentials and auth headers.
4. Unconfigured origins are rejected on preflight and receive no Access-Control-Allow-Origin header.
5. Authenticated API requests work end-to-end from configured frontend origins.
"""

import pytest
from starlette.middleware.cors import CORSMiddleware

from backend.app.config import parse_cors_origins, settings, validate_cors_origins
from backend.app.main import app


def test_parse_and_validate_cors_origins():
    """Verify comma-separated, JSON list, default local dev origins, and validation rules."""
    # Default development origins exclude '*' and include Vite + Docker frontend ports
    dev_defaults = parse_cors_origins("", app_env="development", frontend_url="http://localhost:3000")
    assert "*" not in dev_defaults
    assert dev_defaults == [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ]

    # Comma-separated with whitespace, trailing slashes, and duplicates
    csv_parsed = parse_cors_origins(
        " http://localhost:3000/ , https://app.industria.ai/ , http://localhost:3000 ",
        app_env="production",
    )
    assert csv_parsed == ["http://localhost:3000", "https://app.industria.ai"]

    # JSON array format
    json_parsed = parse_cors_origins(
        '["https://app.industria.ai/", "http://127.0.0.1:3000"]',
        app_env="production",
    )
    assert json_parsed == ["https://app.industria.ai", "http://127.0.0.1:3000"]

    # Validation rejects wildcard in production and malformed origins in any env
    with pytest.raises(RuntimeError, match="Wildcard"):
        validate_cors_origins(["*"], "production")

    with pytest.raises(RuntimeError, match="Invalid CORS origin"):
        validate_cors_origins(["https://app.industria.ai/subpath"], "development")

    with pytest.raises(RuntimeError, match="Invalid CORS origin"):
        validate_cors_origins(["not-a-valid-origin"], "development")

    # Active app settings must never default to wildcard
    assert "*" not in settings.CORS_ORIGINS


def test_cors_middleware_options_on_app():
    """CORSMiddleware must be configured directly from settings.CORS_ORIGINS without wildcard+credentials."""
    cors_mw = [m for m in app.user_middleware if m.cls is CORSMiddleware]
    assert len(cors_mw) == 1
    opts = cors_mw[0].kwargs
    assert opts["allow_origins"] == settings.CORS_ORIGINS
    assert opts["allow_credentials"] is True
    assert "*" not in opts["allow_origins"]


@pytest.mark.parametrize(
    "allowed_origin",
    [
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ],
)
def test_configured_origins_and_preflight_allowed(client, allowed_origin):
    """Requests and OPTIONS preflight from configured Vite/Docker origins succeed with credentials."""
    preflight = client.options(
        "/api/v1/users/me",
        headers={
            "Origin": allowed_origin,
            "Access-Control-Request-Method": "GET",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight.status_code == 200
    assert preflight.headers.get("access-control-allow-origin") == allowed_origin
    assert preflight.headers.get("access-control-allow-credentials") == "true"
    assert "Authorization" in preflight.headers.get("access-control-allow-headers", "")

    normal_get = client.get(
        "/api/v1/auth/config",
        headers={"Origin": allowed_origin},
    )
    assert normal_get.status_code == 200
    assert normal_get.headers.get("access-control-allow-origin") == allowed_origin
    assert normal_get.headers.get("access-control-allow-credentials") == "true"


@pytest.mark.parametrize(
    "disallowed_origin",
    [
        "https://evil.example.com",
        "http://localhost:9999",
    ],
)
def test_unconfigured_origin_rejected_by_cors_policy(client, disallowed_origin):
    """Unconfigured origins must fail preflight and receive no Access-Control-Allow-Origin header."""
    preflight = client.options(
        "/api/v1/users/me",
        headers={
            "Origin": disallowed_origin,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "Authorization, Content-Type",
        },
    )
    assert preflight.status_code == 400
    assert "Disallowed CORS origin" in preflight.text
    assert "access-control-allow-origin" not in preflight.headers

    normal_get = client.get(
        "/api/v1/auth/config",
        headers={"Origin": disallowed_origin},
    )
    assert normal_get.status_code == 200
    assert "access-control-allow-origin" not in normal_get.headers


def test_authenticated_requests_from_allowed_origin(client, tenant_fixture):
    """Authenticated requests with Authorization header succeed from allowed origin."""
    allowed_origin = "http://localhost:3000"
    headers = {
        **tenant_fixture["headers"],
        "Origin": allowed_origin,
    }
    resp = client.get("/api/v1/users/me", headers=headers)
    assert resp.status_code == 200
    assert resp.json()["email"] == "admin@acmeprecision.com"
    assert resp.headers.get("access-control-allow-origin") == allowed_origin
    assert resp.headers.get("access-control-allow-credentials") == "true"

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from pydantic import ValidationError

from app.core.config import Settings
from app.core.security import verify_password
from app.db.session import Base, get_db
from app.main import app
from app.schemas.auth import LoginRequest
from app.scripts.seed_demo_accounts import DEMO_ACCOUNTS
from app.models.user import User

ALLOWED_ORIGIN = "http://localhost:5173"
PASSWORD = "correct horse battery staple"


@pytest.fixture()
def auth_client():
    engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    Base.metadata.create_all(bind=engine)
    testing_session = sessionmaker(bind=engine, autoflush=False, expire_on_commit=False)

    def override_get_db():
        with testing_session() as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as client:
        yield client, testing_session
    app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)
    engine.dispose()


def auth_headers(origin=ALLOWED_ORIGIN):
    return {"Origin": origin}


def register(client, *, email="customer@example.com", password=PASSWORD, headers=None):
    return client.post(
        "/api/v1/auth/register",
        json={"email": email, "password": password},
        headers=headers or auth_headers(),
    )


def test_demo_account_emails_are_accepted_by_login_schema():
    for email, _role in DEMO_ACCOUNTS:
        request = LoginRequest(email=email, password=PASSWORD)
        assert request.email == email


def test_register_creates_customer_hashes_password_and_sets_http_only_cookie(auth_client):
    client, session_factory = auth_client

    response = register(client, email="Customer@Example.com")

    assert response.status_code == 201
    body = response.json()
    assert body["email"] == "customer@example.com"
    assert body["role"] == "CUSTOMER"
    assert "password" not in body
    assert "password_hash" not in body

    cookie = response.headers["set-cookie"].lower()
    assert "flowforge_access_token=" in cookie
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert "path=/" in cookie

    with session_factory() as session:
        user = session.scalar(select(User).where(User.email == "customer@example.com"))
        assert user is not None
        assert user.password_hash != PASSWORD
        assert verify_password(PASSWORD, user.password_hash)


def test_registration_rejects_duplicate_email(auth_client):
    client, _ = auth_client
    assert register(client).status_code == 201

    response = register(client, email="CUSTOMER@example.com")

    assert response.status_code == 409


def test_public_registration_cannot_assign_admin_role(auth_client):
    client, _ = auth_client

    response = client.post(
        "/api/v1/auth/register",
        json={"email": "admin@example.com", "password": PASSWORD, "role": "ADMIN"},
        headers=auth_headers(),
    )

    assert response.status_code == 422


def test_registration_rejects_untrusted_origin(auth_client):
    client, _ = auth_client

    response = register(client, headers=auth_headers("https://attacker.example"))

    assert response.status_code == 403


def test_login_sets_cookie_and_me_restores_current_user(auth_client):
    client, _ = auth_client
    register(client)

    client.cookies.clear()
    response = client.post(
        "/api/v1/auth/login",
        json={"email": "CUSTOMER@example.com", "password": PASSWORD},
        headers=auth_headers(),
    )

    assert response.status_code == 200
    assert response.json()["email"] == "customer@example.com"
    assert "httponly" in response.headers["set-cookie"].lower()

    me = client.get("/api/v1/auth/me")
    assert me.status_code == 200
    assert me.json()["role"] == "CUSTOMER"


def test_login_uses_same_generic_error_for_unknown_email_and_wrong_password(auth_client):
    client, _ = auth_client
    register(client)

    unknown = client.post(
        "/api/v1/auth/login",
        json={"email": "missing@example.com", "password": PASSWORD},
        headers=auth_headers(),
    )
    wrong_password = client.post(
        "/api/v1/auth/login",
        json={"email": "customer@example.com", "password": "incorrect password"},
        headers=auth_headers(),
    )

    assert unknown.status_code == wrong_password.status_code == 401
    assert unknown.json() == wrong_password.json()


def test_inactive_account_cannot_login(auth_client):
    client, session_factory = auth_client
    register(client)

    with session_factory() as session:
        user = session.scalar(select(User).where(User.email == "customer@example.com"))
        user.is_active = False
        session.commit()

    response = client.post(
        "/api/v1/auth/login",
        json={"email": "customer@example.com", "password": PASSWORD},
        headers=auth_headers(),
    )

    assert response.status_code == 401
    assert response.json()["detail"] == "Invalid email or password."


def test_me_rejects_missing_or_invalid_cookie(auth_client):
    client, _ = auth_client

    assert client.get("/api/v1/auth/me").status_code == 401
    client.cookies.set("flowforge_access_token", "not-a-valid-jwt")
    assert client.get("/api/v1/auth/me").status_code == 401


def test_logout_clears_auth_cookie(auth_client):
    client, _ = auth_client
    register(client)

    response = client.post("/api/v1/auth/logout", headers=auth_headers())

    assert response.status_code == 204
    assert "max-age=0" in response.headers["set-cookie"].lower()
    assert client.get("/api/v1/auth/me").status_code == 401


def test_cors_preflight_allows_configured_origin_with_credentials(auth_client):
    client, _ = auth_client

    response = client.options(
        "/api/v1/auth/login",
        headers={
            "Origin": ALLOWED_ORIGIN,
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type",
        },
    )

    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == ALLOWED_ORIGIN
    assert response.headers["access-control-allow-credentials"] == "true"


def test_settings_reject_wildcard_cors_origins():
    with pytest.raises(ValidationError):
        Settings(cors_allowed_origins="*")


def test_production_requires_strong_jwt_secret_and_https_origins():
    with pytest.raises(ValidationError):
        Settings(app_env="production")

    settings = Settings(
        app_env="production",
        jwt_secret_key="a" * 64,
        cors_allowed_origins="https://flowforge.example",
    )
    assert settings.secure_auth_cookie is True

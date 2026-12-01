from functools import lru_cache

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    app_name: str = "FlowForge"
    app_env: str = "development"
    log_level: str = "INFO"
    database_url: str = "postgresql+psycopg://flowforge:flowforge_dev@localhost:5432/flowforge"
    rabbitmq_url: str = "amqp://flowforge:flowforge_dev@localhost:5672/%2F"
    outbox_batch_size: int = 10
    outbox_poll_interval_seconds: float = 2.0
    outbox_lease_seconds: int = 60
    publisher_reconnect_seconds: float = 5.0
    worker_reconnect_seconds: float = 5.0
    worker_max_retries: int = 3
    worker_retry_delay_ms: int = 5000
    jwt_secret_key: str = "flowforge-development-only-secret-change-before-deployment"
    jwt_issuer: str = "flowforge"
    jwt_access_token_minutes: int = 30
    cors_allowed_origins: str = "http://localhost:5173,http://127.0.0.1:5173"
    auth_cookie_secure: bool | None = None

    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    @property
    def allowed_origins(self) -> list[str]:
        return [origin.strip() for origin in self.cors_allowed_origins.split(",") if origin.strip()]

    @property
    def secure_auth_cookie(self) -> bool:
        if self.auth_cookie_secure is not None:
            return self.auth_cookie_secure
        return self.app_env.lower() not in {"development", "dev", "test"}

    @model_validator(mode="after")
    def validate_authentication_settings(self):
        if "*" in self.allowed_origins:
            raise ValueError("CORS_ALLOWED_ORIGINS must be an explicit allowlist; wildcard origins are not allowed.")
        if self.app_env.lower() in {"production", "prod"}:
            if len(self.jwt_secret_key) < 32 or self.jwt_secret_key.startswith("flowforge-development-only"):
                raise ValueError("Production requires a strong JWT_SECRET_KEY of at least 32 characters.")
            if any(not origin.startswith("https://") for origin in self.allowed_origins):
                raise ValueError("Production CORS origins must use HTTPS.")
            if self.auth_cookie_secure is False:
                raise ValueError("AUTH_COOKIE_SECURE cannot be disabled in production.")
        return self


@lru_cache
def get_settings() -> Settings:
    """Return cached application settings."""
    return Settings()

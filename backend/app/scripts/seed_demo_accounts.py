"""Seed local recruiter demo accounts.

Run explicitly with:
    python -m app.scripts.seed_demo_accounts

This command is intentionally restricted to APP_ENV=development.
"""
import sys

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.security import hash_password
from app.db.session import SessionLocal
from app.models.user import User, UserRole

DEMO_PASSWORD = "FlowForge-Demo-Local-2026!"
DEMO_ACCOUNTS = (
    ("recruiter@flowforge.local", UserRole.CUSTOMER.value),
    ("admin@flowforge.local", UserRole.ADMIN.value),
)


def seed_demo_accounts(db: Session, *, app_env: str) -> tuple[int, int]:
    """Create missing local demo users without changing existing accounts."""
    if app_env.lower() != "development":
        raise RuntimeError("Demo accounts can only be seeded when APP_ENV=development.")

    created = 0
    skipped = 0
    for email, role in DEMO_ACCOUNTS:
        existing = db.scalar(select(User).where(User.email == email))
        if existing is not None:
            skipped += 1
            continue

        db.add(
            User(
                email=email,
                password_hash=hash_password(DEMO_PASSWORD),
                role=role,
                is_active=True,
            )
        )
        created += 1

    db.commit()
    return created, skipped


def main() -> None:
    settings = get_settings()
    try:
        with SessionLocal() as db:
            created, skipped = seed_demo_accounts(db, app_env=settings.app_env)
    except RuntimeError as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1) from exc

    print(f"Demo account seeding complete: {created} created, {skipped} already existed.")
    print("Existing accounts were left unchanged.")


if __name__ == "__main__":
    main()

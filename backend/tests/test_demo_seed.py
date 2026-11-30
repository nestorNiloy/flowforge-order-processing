import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.core.security import hash_password, verify_password
from app.db.session import Base
from app.models.user import User, UserRole
from app.scripts.seed_demo_accounts import DEMO_ACCOUNTS, DEMO_PASSWORD, seed_demo_accounts

CUSTOMER_DEMO_EMAIL = DEMO_ACCOUNTS[0][0]
ADMIN_DEMO_EMAIL = DEMO_ACCOUNTS[1][0]


@pytest.fixture()
def seed_session():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(bind=engine, tables=[User.__table__])
    with Session(engine) as session:
        yield session
    engine.dispose()


def test_seed_creates_customer_and_admin_demo_accounts(seed_session):
    created, skipped = seed_demo_accounts(seed_session, app_env="development")

    assert (created, skipped) == (2, 0)
    customer = seed_session.scalar(select(User).where(User.email == "recruiter@example.com"))
    admin = seed_session.scalar(select(User).where(User.email == "admin@example.com"))

    assert customer.role == UserRole.CUSTOMER.value
    assert admin.role == UserRole.ADMIN.value
    assert verify_password(DEMO_PASSWORD, customer.password_hash)
    assert verify_password(DEMO_PASSWORD, admin.password_hash)


def test_seed_is_idempotent_and_does_not_change_existing_passwords(seed_session):
    seed_demo_accounts(seed_session, app_env="development")
    before = {
        user.email: user.password_hash
        for user in seed_session.scalars(select(User)).all()
    }

    created, skipped = seed_demo_accounts(seed_session, app_env="development")

    after = {
        user.email: user.password_hash
        for user in seed_session.scalars(select(User)).all()
    }
    assert (created, skipped) == (0, 2)
    assert before == after


def test_seed_never_promotes_or_demotes_existing_accounts(seed_session):
    existing_customer = User(
        email="recruiter@example.com",
        password_hash=hash_password("existing customer password"),
        role=UserRole.ADMIN.value,
    )
    existing_admin = User(
        email="admin@example.com",
        password_hash=hash_password("existing admin password"),
        role=UserRole.CUSTOMER.value,
    )
    seed_session.add_all([existing_customer, existing_admin])
    seed_session.commit()
    existing_hashes = (existing_customer.password_hash, existing_admin.password_hash)

    created, skipped = seed_demo_accounts(seed_session, app_env="development")

    seed_session.refresh(existing_customer)
    seed_session.refresh(existing_admin)
    assert (created, skipped) == (0, 2)
    assert existing_customer.role == UserRole.ADMIN.value
    assert existing_admin.role == UserRole.CUSTOMER.value
    assert (existing_customer.password_hash, existing_admin.password_hash) == existing_hashes


def test_seed_refuses_non_development_environment(seed_session):
    with pytest.raises(RuntimeError, match="APP_ENV=development"):
        seed_demo_accounts(seed_session, app_env="production")

    assert seed_session.scalar(select(User.id)) is None

import pytest
from sqlalchemy import create_engine
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.db.session import Base
from app.models.user import User, UserRole


@pytest.fixture()
def user_session():
    engine = create_engine("sqlite://")
    Base.metadata.create_all(bind=engine, tables=[User.__table__])
    with Session(engine) as session:
        yield session
    engine.dispose()


def test_user_defaults_to_active_customer(user_session):
    user = User(email="customer@example.test", password_hash="$argon2id$example")
    user_session.add(user)
    user_session.commit()
    user_session.refresh(user)

    assert user.role == UserRole.CUSTOMER.value
    assert user.is_active is True
    assert user.created_at is not None
    assert user.password_hash.startswith("$argon2id$")


def test_user_email_must_be_unique(user_session):
    user_session.add_all(
        [
            User(email="duplicate@example.test", password_hash="hash-one"),
            User(email="duplicate@example.test", password_hash="hash-two"),
        ]
    )

    with pytest.raises(IntegrityError):
        user_session.commit()


@pytest.mark.parametrize("email", ["MixedCase@example.test", " customer@example.test", ""])
def test_database_rejects_non_normalized_email(user_session, email):
    user_session.add(User(email=email, password_hash="hash"))

    with pytest.raises(IntegrityError):
        user_session.commit()


def test_database_rejects_unknown_role(user_session):
    user_session.add(
        User(
            email="invalid-role@example.test",
            password_hash="hash",
            role="SUPERUSER",
        )
    )

    with pytest.raises(IntegrityError):
        user_session.commit()


def test_admin_role_is_supported(user_session):
    user = User(
        email="admin@example.test",
        password_hash="$argon2id$example",
        role=UserRole.ADMIN.value,
    )
    user_session.add(user)
    user_session.commit()

    assert user.role == "ADMIN"

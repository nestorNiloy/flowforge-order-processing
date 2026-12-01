"""Add user accounts and optional order ownership.

Revision ID: 0006_users_and_order_ownership
Revises: 0005_create_worker_tables
"""
from alembic import op
import sqlalchemy as sa

revision = "0006_users_and_order_ownership"
down_revision = "0005_create_worker_tables"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "users",
        sa.Column("id", sa.Integer(), primary_key=True),
        sa.Column("email", sa.String(length=320), nullable=False),
        sa.Column("password_hash", sa.String(length=255), nullable=False),
        sa.Column(
            "role",
            sa.String(length=20),
            server_default="CUSTOMER",
            nullable=False,
        ),
        sa.Column(
            "is_active",
            sa.Boolean(),
            server_default=sa.true(),
            nullable=False,
        ),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.UniqueConstraint("email", name="uq_users_email"),
        sa.CheckConstraint(
            "email = lower(trim(email)) AND length(email) > 0",
            name="ck_users_email_normalized",
        ),
        sa.CheckConstraint(
            "role IN ('CUSTOMER', 'ADMIN')",
            name="ck_users_role_valid",
        ),
    )

    op.add_column(
        "orders",
        sa.Column("user_id", sa.Integer(), nullable=True),
    )
    op.create_foreign_key(
        "fk_orders_user_id_users",
        "orders",
        "users",
        ["user_id"],
        ["id"],
        ondelete="RESTRICT",
    )
    op.create_index("ix_orders_user_id", "orders", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_orders_user_id", table_name="orders")
    op.drop_constraint("fk_orders_user_id_users", "orders", type_="foreignkey")
    op.drop_column("orders", "user_id")
    op.drop_table("users")

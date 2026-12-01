from datetime import datetime, timezone
from decimal import Decimal
from uuid import uuid4

from sqlalchemy import func, select, update
from sqlalchemy.orm import Session, selectinload

from app.models.order import Order, OrderItem, OrderStatus
from app.models.outbox_event import OutboxEvent
from app.models.processed_message import OrderProcessingResult
from app.models.product import Product
from app.schemas.order import OrderCreate


class ProductNotFoundError(Exception):
    def __init__(self, product_id: int):
        self.product_id = product_id


class InsufficientStockError(Exception):
    def __init__(self, product_id: int):
        self.product_id = product_id


def create_order(db: Session, payload: OrderCreate, *, user_id: int) -> Order:
    """Create an order, reserve stock, and record its event atomically.

    The conditional UPDATE is the concurrency boundary: PostgreSQL only decrements
    stock when enough units remain, preventing read-then-write overselling. The
    outbox insert shares this transaction, so neither the order nor event can
    commit independently.
    """
    with db.begin():
        snapshots: list[tuple[int, str, Decimal, int]] = []
        total = Decimal("0.00")

        for item in sorted(payload.items, key=lambda line: line.product_id):
            exists = db.scalar(select(Product.id).where(Product.id == item.product_id))
            if exists is None:
                raise ProductNotFoundError(item.product_id)

            reserved = db.execute(
                update(Product)
                .where(
                    Product.id == item.product_id,
                    Product.available_quantity >= item.quantity,
                )
                .values(available_quantity=Product.available_quantity - item.quantity)
                .returning(Product.id, Product.name, Product.unit_price)
            ).one_or_none()

            if reserved is None:
                raise InsufficientStockError(item.product_id)

            product_id, product_name, unit_price = reserved
            total += unit_price * item.quantity
            snapshots.append((product_id, product_name, unit_price, item.quantity))

        order = Order(
            customer_reference=f"FF-{uuid4().hex.upper()}",
            user_id=user_id,
            status=OrderStatus.CONFIRMED.value,
            total_amount=total,
        )
        order.items = [
            OrderItem(
                product_id=product_id,
                product_name_snapshot=product_name,
                unit_price_snapshot=unit_price,
                quantity=quantity,
            )
            for product_id, product_name, unit_price, quantity in snapshots
        ]
        db.add(order)
        db.flush()

        occurred_at = datetime.now(timezone.utc)
        event_id = str(uuid4())
        db.add(
            OutboxEvent(
                event_id=event_id,
                event_type="OrderCreated",
                schema_version=1,
                aggregate_type="order",
                aggregate_id=str(order.id),
                payload={
                    "event_id": event_id,
                    "event_type": "OrderCreated",
                    "schema_version": 1,
                    "occurred_at": occurred_at.isoformat(),
                    "order": {
                        "id": order.id,
                        "customer_reference": order.customer_reference,
                        "status": order.status,
                        "total_amount": format(total, ".2f"),
                        "items": [
                            {
                                "product_id": product_id,
                                "product_name": product_name,
                                "unit_price": format(unit_price, ".2f"),
                                "quantity": quantity,
                            }
                            for product_id, product_name, unit_price, quantity in snapshots
                        ],
                    },
                },
                status="PENDING",
                occurred_at=occurred_at,
            )
        )
        db.flush()
        db.refresh(order)
        return order


def get_order(
    db: Session, order_id: int, *, user_id: int | None = None
) -> Order | None:
    statement = select(Order).options(selectinload(Order.items)).where(Order.id == order_id)
    if user_id is not None:
        statement = statement.where(Order.user_id == user_id)
    return db.scalar(statement)


def get_order_processing_result(
    db: Session, order_id: int
) -> OrderProcessingResult | None:
    return db.scalar(
        select(OrderProcessingResult).where(OrderProcessingResult.order_id == order_id)
    )


def list_orders(
    db: Session,
    *,
    limit: int = 20,
    offset: int = 0,
    user_id: int | None = None,
) -> tuple[list[tuple[Order, str | None, datetime | None]], int]:
    """Return a bounded page, optionally restricted to one customer's orders."""
    count_statement = select(func.count()).select_from(Order)
    rows_statement = (
        select(
            Order,
            OrderProcessingResult.processing_status,
            OrderProcessingResult.processed_at,
        )
        .outerjoin(
            OrderProcessingResult,
            OrderProcessingResult.order_id == Order.id,
        )
        .options(selectinload(Order.items))
        .order_by(Order.created_at.desc(), Order.id.desc())
        .limit(limit)
        .offset(offset)
    )
    if user_id is not None:
        count_statement = count_statement.where(Order.user_id == user_id)
        rows_statement = rows_statement.where(Order.user_id == user_id)

    total = db.scalar(count_statement) or 0
    rows = db.execute(rows_statement).all()
    return [(order, processing_status, processed_at) for order, processing_status, processed_at in rows], total

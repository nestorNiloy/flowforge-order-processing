import os
from decimal import Decimal

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.core.auth import get_current_user
from app.db.session import Base, get_db
from app.main import app
from app.models import Order, OrderItem, OutboxEvent, Product, User, UserRole


TEST_DATABASE_URL = os.getenv("TEST_DATABASE_URL")
if TEST_DATABASE_URL:
    test_engine = create_engine(TEST_DATABASE_URL, pool_pre_ping=True)
else:
    test_engine = create_engine(
        "sqlite://",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

TestingSessionLocal = sessionmaker(bind=test_engine, autoflush=False, expire_on_commit=False)


@pytest.fixture()
def db_session():
    Base.metadata.drop_all(bind=test_engine)
    Base.metadata.create_all(bind=test_engine)
    session = TestingSessionLocal()
    try:
        yield session
    finally:
        session.close()
        Base.metadata.drop_all(bind=test_engine)


@pytest.fixture()
def test_user(db_session):
    user = User(
        email="order-owner@example.com",
        password_hash="not-used-in-order-tests",
        role=UserRole.CUSTOMER.value,
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture()
def client(db_session, test_user):
    def override_get_db():
        request_session = TestingSessionLocal()
        try:
            yield request_session
        finally:
            request_session.close()

    app.dependency_overrides[get_db] = override_get_db
    app.dependency_overrides[get_current_user] = lambda: test_user
    with TestClient(app, headers={"Origin": "http://localhost:5173"}) as test_client:
        yield test_client
    app.dependency_overrides.clear()


def add_product(db_session, *, sku="SKU-001", name="Mechanical Keyboard", price="79.90", quantity=10):
    product = Product(
        sku=sku,
        name=name,
        unit_price=price,
        available_quantity=quantity,
    )
    db_session.add(product)
    db_session.commit()
    db_session.refresh(product)
    return product


def order_payload(product_id, quantity=2):
    return {"items": [{"product_id": product_id, "quantity": quantity}]}


def test_create_order_reserves_stock_and_returns_price_snapshot(client, db_session):
    product = add_product(db_session)

    response = client.post("/api/v1/orders", json=order_payload(product.id, quantity=2))

    assert response.status_code == 201
    body = response.json()
    assert body["status"] == "CONFIRMED"
    assert body["total_amount"] == "159.80"
    assert body["items"][0]["product_name_snapshot"] == "Mechanical Keyboard"
    assert body["items"][0]["unit_price_snapshot"] == "79.90"
    assert body["items"][0]["quantity"] == 2

    db_session.refresh(product)
    assert product.available_quantity == 8

    events = db_session.query(OutboxEvent).all()
    assert len(events) == 1
    event = events[0]
    assert event.event_type == "OrderCreated"
    assert event.schema_version == 1
    assert event.aggregate_type == "order"
    assert event.aggregate_id == str(body["id"])
    assert event.status == "PENDING"
    assert event.payload["event_id"] == event.event_id
    assert event.payload["order"]["id"] == body["id"]
    assert event.payload["order"]["total_amount"] == "159.80"
    assert event.payload["order"]["items"][0]["product_name"] == "Mechanical Keyboard"


def test_order_item_keeps_snapshot_when_product_changes(client, db_session):
    product = add_product(db_session)
    created = client.post("/api/v1/orders", json=order_payload(product.id)).json()

    product.name = "Updated Keyboard"
    product.unit_price = "99.90"
    db_session.commit()

    response = client.get(f"/api/v1/orders/{created['id']}")

    assert response.status_code == 200
    assert response.json()["items"][0]["product_name_snapshot"] == "Mechanical Keyboard"
    assert response.json()["items"][0]["unit_price_snapshot"] == "79.90"


def test_unknown_product_returns_404(client):
    response = client.post("/api/v1/orders", json=order_payload(9999))

    assert response.status_code == 404
    assert response.json()["detail"]["product_id"] == 9999


def test_insufficient_stock_returns_409_without_creating_order(client, db_session):
    product = add_product(db_session, quantity=1)

    response = client.post("/api/v1/orders", json=order_payload(product.id, quantity=2))

    assert response.status_code == 409
    db_session.refresh(product)
    assert product.available_quantity == 1
    assert db_session.query(Order).count() == 0


def test_failed_multi_item_order_rolls_back_earlier_reservation(client, db_session):
    first = add_product(db_session, sku="SKU-001", quantity=5)
    second = add_product(db_session, sku="SKU-002", name="Mouse", price="25.00", quantity=1)
    payload = {
        "items": [
            {"product_id": first.id, "quantity": 3},
            {"product_id": second.id, "quantity": 2},
        ],
    }

    response = client.post("/api/v1/orders", json=payload)

    assert response.status_code == 409
    db_session.refresh(first)
    db_session.refresh(second)
    assert first.available_quantity == 5
    assert second.available_quantity == 1
    assert db_session.query(Order).count() == 0
    assert db_session.query(OrderItem).count() == 0
    assert db_session.query(OutboxEvent).count() == 0


def test_duplicate_product_lines_are_rejected(client):
    response = client.post(
        "/api/v1/orders",
        json={
            "items": [
                {"product_id": 1, "quantity": 1},
                {"product_id": 1, "quantity": 2},
            ],
        },
    )

    assert response.status_code == 422


def test_missing_order_returns_404(client):
    response = client.get("/api/v1/orders/123456")

    assert response.status_code == 404


@pytest.mark.skipif(
    not TEST_DATABASE_URL or not TEST_DATABASE_URL.startswith("postgresql"),
    reason="Concurrency behavior must be verified against PostgreSQL.",
)
def test_concurrent_orders_cannot_oversell_inventory(client, db_session):
    from concurrent.futures import ThreadPoolExecutor

    product = add_product(db_session, quantity=5)
    payload = order_payload(product.id, quantity=4)

    def submit():
        with TestClient(app, headers={"Origin": "http://localhost:5173"}) as concurrent_client:
            return concurrent_client.post("/api/v1/orders", json=payload).status_code

    with ThreadPoolExecutor(max_workers=2) as executor:
        statuses = list(executor.map(lambda _index: submit(), range(2)))

    assert sorted(statuses) == [201, 409]
    db_session.refresh(product)
    assert product.available_quantity == 1
    assert db_session.query(Order).count() == 1


def test_successful_order_creates_exactly_one_pending_outbox_event(client, db_session):
    product = add_product(db_session)

    response = client.post("/api/v1/orders", json=order_payload(product.id, quantity=3))

    assert response.status_code == 201
    event = db_session.query(OutboxEvent).one()
    assert event.status == "PENDING"
    assert event.attempts == 0
    assert event.event_id
    assert event.payload["order"]["items"][0]["quantity"] == 3


def test_failed_order_does_not_create_outbox_event(client, db_session):
    product = add_product(db_session, quantity=1)

    response = client.post("/api/v1/orders", json=order_payload(product.id, quantity=2))

    assert response.status_code == 409
    assert db_session.query(Order).count() == 0
    assert db_session.query(OutboxEvent).count() == 0


def test_list_products_returns_read_only_catalogue_in_stable_order(client, db_session):
    first = add_product(db_session, sku="SKU-001", name="Keyboard", price="79.90", quantity=8)
    second = add_product(db_session, sku="SKU-002", name="Mouse", price="25.00", quantity=0)

    response = client.get("/api/v1/products")

    assert response.status_code == 200
    assert response.json() == [
        {
            "id": first.id,
            "sku": "SKU-001",
            "name": "Keyboard",
            "unit_price": "79.90",
            "available_quantity": 8,
        },
        {
            "id": second.id,
            "sku": "SKU-002",
            "name": "Mouse",
            "unit_price": "25.00",
            "available_quantity": 0,
        },
    ]


def test_list_products_returns_empty_array_when_catalogue_is_empty(client):
    response = client.get("/api/v1/products")

    assert response.status_code == 200
    assert response.json() == []



def test_list_orders_returns_paginated_newest_first_with_processing_status(client, db_session):
    from datetime import datetime, timezone
    from app.models import OrderProcessingResult, ProcessedMessage

    product = add_product(db_session)
    first = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()
    second = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()

    processed_at = datetime.now(timezone.utc)
    event_id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    db_session.add(
        ProcessedMessage(
            event_id=event_id,
            event_type="OrderCreated",
            schema_version=1,
            aggregate_type="order",
            aggregate_id=str(first["id"]),
        )
    )
    db_session.flush()
    db_session.add(
        OrderProcessingResult(
            event_id=event_id,
            order_id=first["id"],
            customer_reference=first["customer_reference"],
            total_amount="79.90",
            processing_status="READY_FOR_FULFILLMENT",
            processed_at=processed_at,
        )
    )
    db_session.commit()

    response = client.get("/api/v1/orders?limit=1&offset=0")

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 2
    assert body["limit"] == 1
    assert body["offset"] == 0
    assert len(body["items"]) == 1
    assert body["items"][0]["id"] == second["id"]
    assert body["items"][0]["processing_status"] is None

    detail = client.get(f"/api/v1/orders/{first['id']}")
    assert detail.status_code == 200
    assert detail.json()["status"] == "CONFIRMED"
    assert detail.json()["processing_status"] == "READY_FOR_FULFILLMENT"
    assert detail.json()["processed_at"] is not None


def test_list_orders_returns_empty_page(client):
    response = client.get("/api/v1/orders")

    assert response.status_code == 200
    assert response.json() == {"items": [], "total": 0, "limit": 20, "offset": 0}


@pytest.mark.parametrize("query", ["?limit=0", "?limit=101", "?offset=-1"])
def test_list_orders_rejects_invalid_pagination(client, query):
    response = client.get(f"/api/v1/orders{query}")

    assert response.status_code == 422


def add_test_user(db_session, email, role=UserRole.CUSTOMER.value):
    user = User(email=email, password_hash="not-used-in-order-tests", role=role)
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


def test_order_creation_uses_authenticated_owner_and_generated_reference(client, db_session, test_user):
    product = add_product(db_session)

    forged = client.post(
        "/api/v1/orders",
        json={"customer_reference": "SOMEONE-ELSE", "items": [{"product_id": product.id, "quantity": 1}]},
    )
    assert forged.status_code == 422

    response = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1))

    assert response.status_code == 201
    body = response.json()
    assert body["customer_reference"].startswith("FF-")
    order = db_session.get(Order, body["id"])
    assert order.user_id == test_user.id


def test_customer_order_history_is_scoped_to_authenticated_customer(client, db_session, test_user):
    product = add_product(db_session)
    own_order = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()

    other_user = add_test_user(db_session, "another-customer@example.com")
    app.dependency_overrides[get_current_user] = lambda: other_user
    other_order = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()

    app.dependency_overrides[get_current_user] = lambda: test_user
    response = client.get("/api/v1/orders")

    assert response.status_code == 200
    body = response.json()
    assert body["total"] == 1
    assert [item["id"] for item in body["items"]] == [own_order["id"]]
    assert other_order["id"] != own_order["id"]


def test_customer_cannot_retrieve_another_customers_order(client, db_session, test_user):
    product = add_product(db_session)
    other_user = add_test_user(db_session, "private-customer@example.com")

    app.dependency_overrides[get_current_user] = lambda: other_user
    other_order = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()

    app.dependency_overrides[get_current_user] = lambda: test_user
    response = client.get(f"/api/v1/orders/{other_order['id']}")

    assert response.status_code == 404
    assert response.json()["detail"] == "Order not found"


def test_admin_can_view_all_customers_and_legacy_unowned_orders(client, db_session):
    product = add_product(db_session)
    first_order = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()

    other_user = add_test_user(db_session, "second-customer@example.com")
    app.dependency_overrides[get_current_user] = lambda: other_user
    second_order = client.post("/api/v1/orders", json=order_payload(product.id, quantity=1)).json()

    legacy_order = Order(
        customer_reference="PHASE4-LEGACY-ORDER",
        status="CONFIRMED",
        total_amount=Decimal("5.00"),
        user_id=None,
    )
    db_session.add(legacy_order)
    db_session.commit()
    db_session.refresh(legacy_order)

    admin = add_test_user(db_session, "flowforge-admin@example.com", UserRole.ADMIN.value)
    app.dependency_overrides[get_current_user] = lambda: admin

    response = client.get("/api/v1/orders")
    assert response.status_code == 200
    assert response.json()["total"] == 3
    visible_ids = {item["id"] for item in response.json()["items"]}
    assert visible_ids == {first_order["id"], second_order["id"], legacy_order.id}

    legacy_detail = client.get(f"/api/v1/orders/{legacy_order.id}")
    assert legacy_detail.status_code == 200
    assert legacy_detail.json()["customer_reference"] == "PHASE4-LEGACY-ORDER"


def test_order_endpoints_reject_unauthenticated_requests(client, test_user):
    app.dependency_overrides.pop(get_current_user)

    history = client.get("/api/v1/orders")
    creation = client.post("/api/v1/orders", json={"items": [{"product_id": 1, "quantity": 1}]})

    assert history.status_code == 401
    assert creation.status_code == 401

    app.dependency_overrides[get_current_user] = lambda: test_user

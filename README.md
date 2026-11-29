# FlowForge — Event-Driven Order Processing Platform

FlowForge is an event-driven order-processing application demonstrating reliable order creation, inventory consistency, asynchronous event delivery, idempotent message consumption, bounded retries, and recovery from service outages. It includes a React + TypeScript operations dashboard backed by a FastAPI API. It is a learning and portfolio system: downstream fulfilment is simulated, and it does not process real payments or ship real orders. It includes customer authentication and role-based order access.

## Project status

**Phase 1 — Foundation: complete**

FastAPI, PostgreSQL, SQLAlchemy, Alembic, Docker Compose and backend CI are in place.

**Phase 2 — Order domain: complete**

The API supports order creation and retrieval. Order creation reserves inventory in the same database transaction, using a conditional SQL update to prevent overselling. Order items preserve product-name and unit-price snapshots. The PostgreSQL test suite verifies rollback and concurrent inventory reservation.

**Phase 3 — Event-driven processing: complete**

- **3.0 — Architecture and branch setup:** complete.
- **3.1 — Transactional outbox:** complete. Each successful order and its versioned `OrderCreated` event commit atomically.
- **3.2 — RabbitMQ and publisher:** implementation and local end-to-end publishing verification complete. The publisher leases pending outbox rows, sends persistent messages to a durable RabbitMQ exchange/queue, and marks rows published only after broker confirmation.
- **3.3 — Idempotent worker:** implementation, local end-to-end processing, 22-test suite and GitHub Actions CI verified.
- **3.4 — Retry and dead-letter handling:** implementation, 24-test suite, GitHub Actions CI and live RabbitMQ/PostgreSQL runtime verification complete. A controlled failing event completed three bounded retries and was confirmed in the durable dead-letter queue.
- **3.5 — End-to-end verification:** complete. Real API-created orders were traced through the outbox, publisher, RabbitMQ, worker inbox and downstream result. Replaying the same event produced no duplicate result; publisher recovery after broker outage and worker recovery after restart were both verified locally.

See [docs/phase-3-architecture.md](docs/phase-3-architecture.md) for design and failure semantics.

**Phase 4 — Frontend and API integration: complete**

The React + TypeScript + Vite dashboard now supports an operations overview, product catalogue, paginated order history, order details, and order creation through the real API. The browser-to-database-to-worker workflow was verified locally: order #5 (`FLOWFORGE-P4-07-E2E-20261129`) reserved one unit of product 1, produced a `PUBLISHED` `OrderCreated` outbox event, and reached `READY_FOR_FULFILLMENT` in the worker result table. See [docs/PROJECT_CONTEXT.md](docs/PROJECT_CONTEXT.md) for checkpoint and CI evidence.

**Phase 5 — Authentication and multi-user access: in progress**

Customer registration and login use Argon2id password hashing and short-lived JWT sessions in HttpOnly cookies. Customers can access only their own orders; administrators retain the global operations view. See [the Phase 5 authentication design](docs/phase-5-authentication-design.md).

## Current architecture

- **FastAPI** validates requests and exposes the order API.
- **PostgreSQL** stores products, orders, order items, inventory, outbox events, processed-message inbox records and downstream processing results.
- **Outbox publisher** independently claims and publishes pending integration events.
- **RabbitMQ** provides durable primary, delayed-retry and dead-letter routes.
- **Order worker** consumes messages with manual acknowledgements, event-ID deduplication and bounded retry handling.
- **SQLAlchemy** manages persistence and atomic transactions.
- **Alembic** versions database schema changes.
- **Docker Compose** runs the API, database, broker, publisher and worker locally.
- **GitHub Actions** runs automated tests against PostgreSQL and RabbitMQ services.

The API does not depend on RabbitMQ availability. If the broker is down, order creation can continue and events remain pending in PostgreSQL.

## Run locally

Prerequisites: Docker Desktop with Docker Compose, Git and Python 3.12+.

~~~powershell
git clone https://github.com/nestorNiloy/flowforge-order-processing.git
cd flowforge-order-processing
docker compose up -d --build
~~~

In a second terminal, install and start the frontend:

~~~powershell
cd frontend
npm install --no-package-lock
npm run dev
~~~

Open http://localhost:5173/. The frontend uses the local API at http://localhost:8000. This repository currently does not track a frontend `package-lock.json`, so use `npm install --no-package-lock` rather than `npm ci` for local setup.

The API is available at http://localhost:8000; interactive documentation is at http://localhost:8000/docs. RabbitMQ's management UI is at http://localhost:15672 (development login: `flowforge` / `flowforge_dev`).

Check API/database connectivity at http://localhost:8000/health.


## Recruiter demo accounts (local development only)

After starting the Docker Compose stack, seed two demo accounts explicitly:

~~~powershell
docker compose exec -T api python -m app.scripts.seed_demo_accounts
~~~

| Role | Email |
|---|---|
| Customer | `recruiter@flowforge.local` |
| Admin | `admin@flowforge.local` |

**Demo password for both accounts:** `FlowForge-Demo-Local-2026!`

The seed command is not run automatically. It refuses to run unless `APP_ENV=development`, creates only missing accounts, and never resets an existing password or changes an existing role. These public demo credentials are intended only for a local portfolio instance; never use them in a hosted or production deployment.

## Database migrations

From the `backend/` directory, with the virtual environment activated:

~~~powershell
$env:DATABASE_URL = "postgresql+psycopg://flowforge:flowforge_dev@localhost:15432/flowforge"
alembic upgrade head
~~~

Migration `0005_create_worker_tables` adds the `processed_messages` inbox and `order_processing_results` downstream result table. Phase 3.4 adds no database migration. The API, publisher and worker containers connect to PostgreSQL internally through `db:5432`; the host uses port `15432`.

## Frontend

The frontend is a separate Vite development server. Keep it running in its own terminal while Docker Compose runs the backend services.

~~~powershell
cd frontend
npm install --no-package-lock
npm run dev
~~~

Open http://localhost:5173/. To verify a production build:

~~~powershell
npm run build
~~~

The frontend CI workflow installs dependencies and runs this production build. It currently uses `npm install` because no npm lockfile is committed.

## API

### Create an order

POST /api/v1/orders

~~~json
{
  "customer_reference": "demo-customer-001",
  "items": [
    {"product_id": 1, "quantity": 2}
  ]
}
~~~

A successful request returns 201 Created, an order ID, its confirmed status, total amount and immutable item snapshots. The order, inventory reservation and `OrderCreated` outbox event are committed in one PostgreSQL transaction.

- 404: a requested product does not exist.
- 409: a requested quantity is not available.
- 422: request validation fails, including duplicate product IDs or non-positive quantities.

### Browse products and order history

- `GET /api/v1/products` returns the product catalogue and current available inventory.
- `GET /api/v1/orders?limit=20&offset=0` returns paginated order history, newest first, with total count and pagination metadata.

### Retrieve an order

GET /api/v1/orders/{order_id}

Returns the order and its stored item snapshots, plus asynchronous processing information when available, or 404 when it does not exist.

## Run tests

From the repository root:

~~~powershell
$env:PYTHONPATH = "backend"
$env:TEST_DATABASE_URL = "postgresql+psycopg://flowforge:flowforge_dev@localhost:15432/flowforge_test"
$env:RABBITMQ_URL = "amqp://flowforge:flowforge_dev@localhost:5672/%2F"
python -m pytest backend/tests -v
~~~

The database tests require PostgreSQL because they verify transaction and row-locking behavior. RabbitMQ integration tests run when `RABBITMQ_URL` is set. GitHub Actions starts temporary PostgreSQL and RabbitMQ services for the full suite.

The test suite creates and drops its tables in `flowforge_test`; never point `TEST_DATABASE_URL` at a database containing data you need to keep.

## Publisher behavior

- Pending events are claimed in short database transactions using `FOR UPDATE SKIP LOCKED` and a time-limited lease.
- Broker I/O happens after the claim transaction commits; database locks are not held while waiting on RabbitMQ.
- Messages are persistent and routed through a durable exchange to a durable queue.
- Publisher confirms and mandatory routing are enabled.
- An event is marked `PUBLISHED` only after a positive broker confirmation.
- Failed sends return to the pending state with a short retry delay.
- A crash after broker confirmation but before the database update can cause redelivery. This is intentional at-least-once delivery.

## Worker behavior

- The worker consumes `OrderCreated` messages from the durable `flowforge.orders` queue with manual acknowledgements and a prefetch limit of one.
- It validates the event ID, event type, schema version and aggregate metadata before processing.
- A PostgreSQL inbox row with a unique event ID and a downstream `READY_FOR_FULFILLMENT` result are written in the same transaction.
- PostgreSQL `ON CONFLICT DO NOTHING` makes duplicate event delivery safe, including concurrent deliveries.
- The worker acknowledges only after the database transaction commits. Duplicate events are also acknowledged after confirming the prior processing record exists.
- Failed deliveries are republished to a durable retry queue with a per-message delay and an incremented retry-count header. The original delivery is acknowledged only after RabbitMQ confirms the retry handoff.
- The retry queue dead-letters expired messages back to the primary order exchange.
- After the configured retry limit (default: 3 retries), the worker publishes the message and failure reason to the durable `flowforge.orders.dlq` queue, then acknowledges the original delivery.
- If retry/DLQ publishing is not confirmed, the original delivery is negatively acknowledged with requeue enabled so it is not lost.
- The default retry delay is 5 seconds. Configure `WORKER_MAX_RETRIES` and `WORKER_RETRY_DELAY_MS` on the worker service to change the policy.

## Phase 3 end-to-end verification

The following runtime checks were completed with Docker Compose, PostgreSQL and RabbitMQ:

- **Successful order path:** an order created through `POST /api/v1/orders` produced a `PUBLISHED` outbox event, a processed-message inbox record and one `READY_FOR_FULFILLMENT` result with the same event ID.
- **Consumer idempotency:** the exact same event was replayed to `flowforge.events`; the inbox and downstream result counts remained one each for that event ID.
- **Publisher recovery:** RabbitMQ was stopped while the API and PostgreSQL remained available. A new order was accepted and its outbox event stayed `PENDING`; after RabbitMQ restarted, the publisher reconnected, published the event and the worker processed it.
- **Worker restart recovery:** with only the worker stopped, a new order was published and waited in `flowforge.orders`. Starting the worker caused it to reconnect, consume the waiting message and persist the downstream result.
- **Retry/DLQ:** a controlled invalid order reference was retried three times and retained in the durable dead-letter queue with its event ID and failure metadata.

### Repeatable runtime checks

Start the stack and inspect service health:

~~~powershell
docker compose up -d
docker compose ps
~~~

Create a real order using an existing product ID (replace `2` if your local database uses a different product):

~~~powershell
$payload = @{
    customer_reference = "FLOWFORGE-E2E-$([guid]::NewGuid().ToString())"
    items = @(
        @{
            product_id = 2
            quantity = 1
        }
    )
} | ConvertTo-Json -Depth 5

$order = Invoke-RestMethod -Method Post -Uri "http://localhost:8000/api/v1/orders" -ContentType "application/json" -Body $payload
$order
~~~

Inspect the outbox event for the returned order ID:

~~~powershell
docker compose exec -T db psql -U flowforge -d flowforge -c "SELECT id, event_id, event_type, aggregate_id, status, attempts, published_at, last_error FROM outbox_events WHERE aggregate_id = '$($order.id)';"
~~~

Verify the worker inbox and downstream result:

~~~powershell
docker compose exec -T db psql -U flowforge -d flowforge -c "SELECT pm.event_id, pm.aggregate_id, r.order_id, r.customer_reference, r.total_amount, r.processing_status FROM processed_messages pm JOIN order_processing_results r ON r.event_id = pm.event_id WHERE r.order_id = $($order.id);"
~~~

For broker recovery, stop only RabbitMQ, create another order through the API, confirm its outbox row remains `PENDING`, then run `docker compose start rabbitmq`. Wait for publisher reconnection and confirm the outbox row becomes `PUBLISHED` and the matching processing result appears.

For worker recovery, run `docker compose stop worker`, create another order, confirm its outbox row is `PUBLISHED` and that `flowforge.orders` has a ready message, then run `docker compose start worker`. Confirm the matching processing result appears.

### Operational safety

- These checks create real sample orders and reserve product inventory. Use a dedicated test product with sufficient stock.
- Do not use `docker compose down -v`, delete database volumes, or purge queues as routine cleanup; those actions destroy persistent test data or messages.
- The intentional failure-injection message in `flowforge.orders.dlq` is diagnostic evidence. Inspect it with a non-destructive get/requeue operation; do not purge it unless you deliberately decide to discard that evidence.
- The test suite uses the separate `flowforge_test` database. Never point `TEST_DATABASE_URL` at a database containing data you need to keep.

## Engineering principles

- Reserve inventory and persist the order atomically.
- Use conditional database updates rather than unsafe read-then-write stock checks.
- Preserve historical product details on order items.
- Keep schema changes versioned and reviewable.
- Publish integration events through a transactional outbox rather than dual-writing to the database and broker.
- Design consumers for at-least-once delivery and idempotent processing.
- Test success paths, validation failures, rollback behavior, concurrency and failure recovery.

## Scope

This is a simulated order-processing backend. It does not process real payments, store real customer accounts or connect to a shipping provider.

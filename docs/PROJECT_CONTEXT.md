# FlowForge — Project Context, Technical History & Development Roadmap

> **Purpose of this document:** This is the canonical, repository-backed handover for the FlowForge project. It records the system's purpose, architecture, implementation history, verified behavior, working conventions, current repository state, and the next development plan. It is written for both the project owner and a future ChatGPT conversation that needs to resume work without relying on earlier chat threads.
>
> **Last verified:** 2026-11-29  
> **Repository:** https://github.com/nestorNiloy/flowforge-order-processing  
> **Current default branch:** `main`  
> **Phase 4 merge commit:** `5b2f06d2eb4d9c2cef582d9f21ae100d4c125856`  
> **Phase 4 pull request:** [#4 — Complete Phase 4 frontend and API integration](https://github.com/nestorNiloy/flowforge-order-processing/pull/4) (merged 2026-11-29)  
> **Current development state:** Phase 4 is released on `main`; the next phase is to be scoped before implementation.

---

## 1. How to use this document when continuing the project

At the start of every new development conversation:

1. Read this file first: `docs/PROJECT_CONTEXT.md`.
2. Inspect the live GitHub repository and the current branch/commit. This document is a handover, not a substitute for checking the actual repository.
3. Read the relevant implementation and test files before changing code.
4. Check the latest GitHub Actions result for the exact commit/branch before asking the user to rebuild or run local tests.
5. Find the **Current checkpoint** section near the end. Continue from the first checkpoint marked `NOT STARTED` or `IN PROGRESS`.
6. After completing a checkpoint, update this file in the same development phase/PR and tell the user the exact checkpoint ID and title that was completed.

### Project-owner working preferences

These are important constraints for anyone assisting with the project:

- Act as the technical lead and guide implementation in clear, manageable phases.
- Prefer implementing changes directly in GitHub rather than asking the user to manually write application code.
- Give exact PowerShell commands for local operations.
- Explain backend, database, messaging and distributed-systems concepts clearly, assuming the owner is still learning these topics. Use practical examples and explain why a decision matters.
- Preserve working functionality. Avoid unnecessary rewrites and unrelated refactors.
- Verify GitHub Actions CI before asking for local rebuilds/tests.
- Never assume a command succeeded; inspect its actual output.
- Work in English only.
- When continuing development, inspect the latest repository state and relevant previous project discussions before making changes.
- The user prefers larger, coherent command batches once the workflow is understood, but use smaller steps for unfamiliar GitHub screens or risky operations.
- Never run destructive cleanup (for example `docker compose down -v`, database volume deletion, or queue purges) without explicit discussion and approval.

---

## 2. Project overview

**FlowForge** is an event-driven order-processing platform demonstrating reliable order creation, inventory consistency, asynchronous event delivery, idempotent message consumption, bounded retries, dead-letter handling and recovery from service outages.

It is a backend engineering and portfolio/learning project. It simulates downstream order processing. It does **not** process real payments, manage real customer accounts, initiate real fulfilment, or connect to a shipping provider.

### Main engineering problem

A successful order must reserve inventory and be recorded consistently. The system must then communicate the order to an independent downstream processor without losing the event if RabbitMQ or a service is temporarily unavailable.

A direct database-write-plus-message-publish approach is unsafe because PostgreSQL and RabbitMQ do not share one ordinary atomic transaction. FlowForge solves this with a **transactional outbox**:

- The API commits the order, inventory reservation and outbox event together in PostgreSQL.
- A separate publisher delivers the durable outbox event to RabbitMQ.
- A separate worker consumes the message and records its processing effect in PostgreSQL.
- Stable event IDs and a unique inbox constraint make duplicate delivery safe.
- Failed processing is retried a bounded number of times, then routed to a durable dead-letter queue (DLQ).

### Technology stack currently in the repository

| Concern | Technology |
|---|---|
| HTTP API | Python, FastAPI, Uvicorn |
| Request/response validation | Pydantic |
| Persistence / ORM | SQLAlchemy 2 |
| Database | PostgreSQL 16 |
| Schema migrations | Alembic |
| Asynchronous broker | RabbitMQ 3.13 (management image) |
| AMQP client | Pika |
| Local orchestration | Docker Compose |
| Automated tests | pytest, FastAPI TestClient, PostgreSQL and RabbitMQ integration services |
| CI | GitHub Actions |
| Frontend | React + TypeScript + Vite (`frontend/`); dashboard, product catalogue, paginated orders, order detail and order creation |

The backend currently uses Python 3.12 in GitHub Actions. The README's local prerequisites specify Python 3.12+ and Docker Desktop with Docker Compose.

---

## 3. System architecture

### 3.1 Current runtime services

Docker Compose currently defines five services:

1. **api** — FastAPI HTTP application.
2. **db** — PostgreSQL database; persistent Docker volume.
3. **rabbitmq** — RabbitMQ broker; persistent Docker volume and management UI.
4. **publisher** — independent process that claims and publishes outbox rows.
5. **worker** — independent process that consumes order events and persists downstream processing results.

The API depends on PostgreSQL, not RabbitMQ. Publisher and worker depend on PostgreSQL and RabbitMQ. Publisher and worker have restart policies configured as `unless-stopped`.

### 3.2 End-to-end event flow

```text
Browser / API client
       |
       | POST /api/v1/orders
       v
    FastAPI
       |
       | one PostgreSQL transaction
       | - reserve product stock
       | - insert order
       | - insert order_items snapshots
       | - insert OrderCreated outbox event
       v
   PostgreSQL
       |
       | publisher claims pending rows
       | using FOR UPDATE SKIP LOCKED + lease
       v
 Outbox publisher
       |
       | persistent AMQP message
       | mandatory routing + publisher confirms
       v
    RabbitMQ
       |
       | durable flowforge.orders queue
       v
 Independent worker
       |
       | validate event and metadata
       | transactionally insert inbox + result
       | acknowledge only after commit
       v
   PostgreSQL
       |
       +--> processed_messages (inbox)
       |
       +--> order_processing_results
              status = READY_FOR_FULFILLMENT
```

### 3.3 Failure and recovery paths

- **RabbitMQ unavailable:** order creation still succeeds if PostgreSQL is available. The event remains in the outbox as pending and is published after the broker returns.
- **Publisher crash after claiming:** a time-limited lease eventually expires, making the row eligible for another publisher attempt.
- **Publisher crash after broker confirmation but before marking the outbox row published:** the event can be published again. This is expected at-least-once delivery; the consumer's event-ID idempotency protects the downstream effect.
- **Worker unavailable:** RabbitMQ retains the message in its durable queue. A restarted worker resumes consuming it.
- **Worker processing failure:** it republishes to the durable retry route with an incremented retry-count header and delay. The original delivery is acknowledged only after the retry handoff is confirmed.
- **Retry limit exhausted:** the message and failure metadata are sent to the durable DLQ. The original delivery is acknowledged only after DLQ handoff is confirmed.
- **Retry/DLQ handoff cannot be confirmed:** the original delivery is negatively acknowledged with requeue enabled, preventing silent loss.

### 3.4 Event contract

The first integration event is `OrderCreated`, schema version `1`.

The event includes:

- `event_id`: globally unique UUID and idempotency key.
- `event_type`: `OrderCreated`.
- `schema_version`: `1`.
- `occurred_at`: UTC timestamp.
- `order`: immutable order facts, including order ID, customer reference, status, total and item details.
- RabbitMQ headers identify `aggregate_type=order` and `aggregate_id=<order ID>`.

Item name and unit-price snapshots are included so that later product edits do not change the meaning of an already-created order.

### 3.5 Delivery semantics

The design is **at-least-once delivery with idempotent consumption**, not exactly-once message delivery.

A broker or process failure can cause the same event to be delivered more than once. The worker uses the stable event ID and a unique database constraint in `processed_messages` to prevent duplicate downstream effects. The inbox record and `order_processing_results` row are committed in one PostgreSQL transaction.

With the default retry limit of three, a message can have up to four processing attempts: the initial attempt plus three retries. The retry delay defaults to 5,000 ms.

---

## 4. Database model and migrations

The current migration chain is:

| Migration | Purpose |
|---|---|
| `0001_create_products` | Product catalogue and stock fields |
| `0002_create_orders` | Orders and order items, constraints and relationships |
| `0003_create_outbox` | Transactional outbox events |
| `0004_outbox_leases` | Outbox claim/lease fields for safe publisher coordination |
| `0005_create_worker_tables` | Processed-message inbox and downstream processing results |

### Main tables

- **products** — SKU, name, unit price, available quantity and timestamps. Price and stock are constrained to non-negative values.
- **orders** — customer reference, status, total amount and creation timestamp.
- **order_items** — product foreign key, quantity and immutable product-name/unit-price snapshots. A product can appear only once per order.
- **outbox_events** — stable event ID, event type, schema version, aggregate metadata, JSON payload, status, attempt information, publication/error fields and lease data.
- **processed_messages** — inbox record keyed uniquely by event ID, with event metadata and processing timestamp.
- **order_processing_results** — simulated downstream result associated with the event and order; current successful status is `READY_FOR_FULFILLMENT`.

Use Alembic for schema changes. Do not edit an already-applied migration to change a deployed schema; create a new migration.

---

## 5. Completed implementation history

### Phase 1 — Foundation: COMPLETE
The initial foundation established:

- FastAPI application and health/system routes.
- PostgreSQL connection and SQLAlchemy session/base setup.
- Alembic migration infrastructure.
- Docker Compose development environment.
- Backend dependency management.
- Initial GitHub Actions workflow for automated backend tests.

The current health route checks database connectivity by executing `SELECT 1`. It returns a healthy response when the database is reachable and HTTP 503 when database connectivity fails.

**Historical note:** The repository's current README and code establish the completed foundation. Avoid inventing historical test counts or commit identifiers that are not verified in Git history.

### Phase 2 — Order domain: COMPLETE

Implemented order creation and retrieval:

- `POST /api/v1/orders` creates an order.
- `GET /api/v1/orders/{order_id}` retrieves an order and its item snapshots.
- `GET /api/v1/products` returns the read-only product catalogue (ID, SKU, name, unit price and available quantity), ordered by product ID.
- Request validation rejects blank customer references, invalid product IDs/quantities, empty item lists and duplicate product lines.
- Product-not-found returns HTTP 404.
- Insufficient inventory returns HTTP 409.
- Invalid request data returns HTTP 422.
- Order creation reserves inventory in the same database transaction as the order.
- A conditional SQL `UPDATE` decrements stock only when enough quantity remains. This is the concurrency boundary that prevents overselling; it avoids an unsafe read-then-write check.
- Products are processed in stable product-ID order to reduce deadlock risk for orders containing overlapping products.
- If any line fails, the entire transaction rolls back: earlier stock reservations, order rows and related writes are not partially committed.
- Order items store product name and unit-price snapshots, preserving historical order facts if a product changes later.

PostgreSQL integration tests verify the concurrent reservation behavior. The test suite also verifies rollback for a multi-item order, snapshots, validation and error cases.

### Phase 3 — Event-driven processing: COMPLETE AND MERGED

Phase 3 was developed in incremental feature branches and merged through **PR #3**, which is closed and merged into `main`.

PR: https://github.com/nestorNiloy/flowforge-order-processing/pull/3

#### Phase 3.0 — Architecture and branch setup: COMPLETE

Defined the transactional-outbox approach, event contract, delivery semantics, failure model and acceptance criteria before implementation.

#### Phase 3.1 — Transactional outbox: COMPLETE

- Added `OutboxEvent` model and migration `0003_create_outbox`.
- Successful order creation writes exactly one versioned `OrderCreated` outbox event in the same transaction as the order and stock reservation.
- Failed order creation does not leave an outbox event.
- Event payload contains immutable order/item facts.
- Migration applied successfully.
- Historical test result: 13 tests passed at the Phase 3.1 checkpoint.

#### Phase 3.2 — RabbitMQ and publisher: COMPLETE

- Added RabbitMQ to Docker Compose with a health check, persistent volume and management port.
- Added a separate publisher process.
- Declared durable exchanges and queues.
- Publisher claims rows using PostgreSQL `FOR UPDATE SKIP LOCKED` and expiring leases.
- Database claim transaction commits before network I/O; no database lock is held while waiting on RabbitMQ.
- Messages are persistent, mandatory routing is enabled, and publisher confirms are used.
- Outbox rows become `PUBLISHED` only after broker confirmation.
- Failed sends release/retry the outbox row.
- A real order was traced through outbox publication into RabbitMQ.

#### Phase 3.3 — Idempotent worker: COMPLETE

- Added a separate worker process.
- Added migration `0005_create_worker_tables` for `processed_messages` and `order_processing_results`.
- Worker validates event ID, event type, schema version and aggregate metadata.
- Inbox insertion and downstream result creation happen in one database transaction.
- Unique event ID plus `ON CONFLICT DO NOTHING` makes duplicate deliveries safe.
- Worker uses manual acknowledgements and acknowledges only after database commit.
- Historical test result: 22 tests passed and GitHub Actions passed.

#### Phase 3.4 — Bounded retries and dead-letter queue: COMPLETE

- Added durable retry exchange/queue and durable dead-letter exchange/queue.
- Default maximum retries: 3.
- Default delay: 5,000 ms.
- Retry metadata includes `x-flowforge-retry-count`.
- Exhausted messages include `x-flowforge-failure-reason`.
- Retry/DLQ handoff must be broker-confirmed before the original delivery is acknowledged.
- Failed handoff requeues the original.
- Historical test result: 24 tests passed, with two non-fatal deprecation warnings; GitHub Actions passed.
- A live failure-injection test published a structurally valid event referencing a deliberately nonexistent order ID. It failed on the PostgreSQL foreign-key constraint, completed three delayed retries and arrived in the durable DLQ with its event ID and failure metadata intact.

#### Phase 3.5 — End-to-end verification: COMPLETE

Real runtime checks were performed with Docker Compose, PostgreSQL and RabbitMQ:

1. **Successful end-to-end order:** Order ID 2, total EUR 39.90, event ID `4743ac69-006c-45b7-8e20-210304f48610`. The same event ID appeared in the outbox, inbox and downstream result. The result status was `READY_FOR_FULFILLMENT`.
2. **Idempotency replay:** The exact same event was republished using the configured `flowforge` RabbitMQ user. The database still contained exactly one inbox record and one processing result for that event ID.
3. **Publisher recovery after broker outage:** RabbitMQ was stopped while API, database and publisher remained running. Order ID 3 was created successfully; its outbox row stayed `PENDING` while the broker was down. After RabbitMQ restarted, publisher reconnected, the row became `PUBLISHED`, and the worker persisted the result. Event ID: `b59b1f76-e130-4322-a083-5cc9cb044957`.
4. **Worker restart recovery:** Only the worker was stopped. Order ID 4 was created successfully. Its event was published and waited in `flowforge.orders` (one ready message). After the worker restarted, logs confirmed processing and PostgreSQL contained the expected `READY_FOR_FULFILLMENT` result. Event ID: `1a828076-6543-4207-88c9-472e0ee36e91`.
5. **Retry/DLQ:** The intentional failure-injection event was preserved in `flowforge.orders.dlq`. It should not be purged as routine cleanup.

Transient RabbitMQ connection errors during restart were expected and recovered automatically. Pika emitted a `BlockingConnection` deprecation warning; it did not prevent successful processing.

### Phase 3 merge and latest CI

- PR #3 merged into `main` on 2026-11-29.
- Merge commit: `adc5fffa82b47437a4b85aee0c535d0f9aafe041`.
- GitHub Actions run: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46258653045
- The `test` check completed successfully on the merge commit.
- The owner synchronized local `main` using `git pull --ff-only origin main` and confirmed:
  `## main...origin/main`.

---

## 6. Current repository structure

The repository tree at the start of Phase 4 contains the following key paths:

```text
.
├── .env.example
├── .github/
│   └── workflows/
│       ├── backend-ci.yml
│       └── frontend-ci.yml
├── README.md
├── backend/
│   ├── Dockerfile
│   ├── alembic.ini
│   ├── requirements.txt
│   ├── app/
│   │   ├── main.py
│   │   ├── core/config.py
│   │   ├── db/session.py
│   │   ├── messaging/
│   │   │   ├── publisher.py
│   │   │   ├── topology.py
│   │   │   └── worker.py
│   │   ├── models/
│   │   │   ├── order.py
│   │   │   ├── outbox_event.py
│   │   │   ├── processed_message.py
│   │   │   └── product.py
│   │   ├── routers/orders.py
│   │   ├── routers/products.py
│   │   ├── schemas/order.py
│   │   ├── schemas/product.py
│   │   └── services/order_service.py
│   ├── migrations/
│   │   └── versions/
│   │       ├── 0001_create_products.py
│   │       ├── 0002_create_orders.py
│   │       ├── 0003_create_outbox.py
│   │       ├── 0004_outbox_leases.py
│   │       └── 0005_create_worker_tables.py
│   └── tests/
│       ├── test_health.py
│       ├── test_orders.py
│       ├── test_publisher.py
│       └── test_worker.py
├── frontend/
│   ├── package.json
│   ├── vite.config.ts
│   └── src/
│       ├── App.tsx
│       ├── main.tsx
│       ├── styles.css
│       └── vite-env.d.ts
├── docker-compose.yml
└── docs/
    ├── phase-3-architecture.md
    └── PROJECT_CONTEXT.md
```

**Frontend implementation result (Phase 4):** The repository contains a React + TypeScript + Vite application under `frontend/`, with a separate Frontend CI workflow. The dashboard, read-only product catalogue, paginated order history, order details and order-creation workflow are implemented and have passed browser-to-database-to-worker runtime verification.

### Important backend files to inspect before frontend integration

| File | Why it matters |
|---|---|
| `backend/app/main.py` | FastAPI app construction and router registration |
| `backend/app/routers/orders.py` | Existing HTTP order endpoints |
| `backend/app/schemas/order.py` | Request and response contracts |
| `backend/app/services/order_service.py` | Transactional order creation and retrieval |
| `backend/app/models/product.py` | Product and stock fields |
| `backend/app/models/order.py` | Order statuses and item snapshots |
| `backend/app/messaging/publisher.py` | Outbox publication and broker recovery |
| `backend/app/messaging/worker.py` | Consumer, idempotency, retries and DLQ |
| `backend/app/messaging/topology.py` | RabbitMQ exchanges and queues |
| `docker-compose.yml` | Local service topology and ports |
| `backend/tests/` | Existing test conventions and regression protection |
| `.github/workflows/backend-ci.yml` | Current backend CI behavior |

---

## 7. Current API capabilities and gaps

The currently registered order router uses the prefix `/api/v1/orders`.

| Method | Path | Current behavior |
|---|---|---|
| POST | `/api/v1/orders` | Create an order and reserve stock |
| GET | `/api/v1/orders/{order_id}` | Retrieve one order with item snapshots |
| GET | `/` | Return application name and running status |
| GET | `/health` | Check application/database health |

FastAPI interactive API documentation is available at `http://localhost:8000/docs` while the local stack is running.
### Gaps for a usable frontend

The current backend does not expose a product-list endpoint or an order-list endpoint. The current order GET route requires a known order ID. Therefore, a dashboard cannot yet browse the catalogue or display a history of orders.

The frontend phase should first agree and implement the smallest API contract it needs, likely:

- `GET /api/v1/products` — list products and available inventory.
- `GET /api/v1/orders` — list orders, with bounded pagination and deterministic ordering.
- Keep `GET /api/v1/orders/{order_id}` for details.
- Keep `POST /api/v1/orders` for order creation.

Do not add speculative CRUD, authentication, payment or shipping endpoints. Product creation/update endpoints may be useful for demo setup or administration, but should be decided explicitly rather than assumed.

### Processing visibility caveat

The order's synchronous status currently uses the order-domain values `CONFIRMED` and `CANCELLED`. The downstream processing result uses `READY_FOR_FULFILLMENT`. These are different concepts and live in different tables.

The UI must not imply that `CONFIRMED` means the asynchronous worker has finished. If we expose processing status, the API should return it explicitly from the associated processing result (or clearly show a pending state when no result exists). Do not infer success from the order status.

---

### Phase 4 agreed scope (P4-01)

The owner approved the initial Phase 4 scope on 2026-11-29. Implement a single-user internal operations dashboard first. Authentication, payment processing, product editing/management, and external fulfilment integrations are explicitly deferred to later phases; do not introduce them during the initial dashboard work.

#### Initial user journeys

1. View an operations dashboard with order counts and recent orders.
2. Browse a read-only product catalogue showing SKU, name, unit price, and available inventory.
3. Browse paginated order history, newest first, with stable ordering.
4. Open an order to inspect customer reference, creation time, total, and immutable item snapshots.
5. Create an order by entering a customer reference, selecting one or more products and quantities, reviewing the total, and submitting.
6. See order status and asynchronous processing status as separate concepts. An order can be CONFIRMED before a worker result exists; only a persisted processing result may be displayed as READY_FOR_FULFILLMENT.

#### Agreed API additions

- `GET /api/v1/products`: read-only product catalogue; expose product ID, SKU, name, unit price, and available quantity.
- `GET /api/v1/orders?limit=20&offset=0`: paginated order history, default limit 20, maximum 100, newest first with deterministic tie-breaking by order ID. Response envelope: `items`, `total`, `limit`, `offset`.
- Extend order read/create responses with nullable processing fields sourced from `order_processing_results`, including `processing_status` and `processed_at`. Preserve existing order fields and routes.
- Preserve existing create-order behavior and HTTP semantics: 201 success, 404 unknown product, 409 insufficient stock, 422 invalid request.
- Configure CORS only for the local frontend development origin during development; do not allow arbitrary origins by default.

#### Frontend direction

- Separate React + TypeScript + Vite application, served independently and communicating with FastAPI over HTTP.
- Initial views: dashboard, read-only product catalogue, order history/detail, and create-order workflow.
- Keep dependencies and state management modest. Do not rewrite the backend or alter the outbox, publisher, RabbitMQ, worker, inbox, retry, or DLQ architecture.
- Handle validation, stock conflicts, missing products, server errors, and network failures with clear user-facing feedback.

## 8. Phase 4 — Frontend and API integration (COMPLETE)

### Goal

Build a clean, practical order-management interface that demonstrates the completed backend through real user workflows. This should be a functional application, not only a static landing page.

### Proposed initial user workflows

1. **Dashboard / order overview**
   - Show recent orders and their references, IDs, totals, timestamps and order status.
   - Show downstream processing status separately when available.
2. **Product catalogue and inventory**
   - Browse product names, SKUs, unit prices and available quantities.
   - Clearly indicate unavailable/out-of-stock products.
3. **Create an order**
   - Select one or more products and quantities.
   - Validate input and submit to the existing order API.
   - Display useful responses for insufficient stock, missing products and invalid input.
4. **Order detail**
   - Show order item snapshots, quantities, prices and total.
   - Show asynchronous processing status without conflating it with order status.
5. **Developer/demo visibility**
   - Make the event-driven nature understandable without exposing internal broker controls to ordinary users.
   - Optionally show event ID and processing timeline in a detail/technical panel if the API can expose it safely and clearly.

### Frontend technology direction

The frontend is not present yet, so the stack is a Phase 4 decision. The preferred starting direction is a small **React + TypeScript + Vite** application, with a styling approach chosen after inspecting the current repository and agreeing the UI design.

Reasons:
- React is suitable for the dashboard, catalogue, order form and detail views.
- TypeScript gives explicit API types and catches contract mismatches.
- Vite provides a simple development/build workflow.
- Keep the frontend independent from the Python backend at first; communicate through the documented HTTP API.
- Do not introduce a complex state-management framework unless the application actually needs one.

The owner has previous React/Vite experience from a portfolio project. Reuse that familiarity where helpful, but do not copy unrelated portfolio code or add dependencies without a reason.

### Proposed API contract additions (to validate before coding)

- Product list response: product ID, SKU, name, unit price, available quantity.
- Order list response: order ID, customer reference, order status, total amount, created timestamp; include processing status only if joined safely and defined in the API contract.
- Order detail response: current existing order representation plus explicitly modeled processing information if required.
- Pagination: use a small, bounded page size and stable ordering. Avoid loading an unbounded order table.
- Error responses: preserve meaningful HTTP status codes and a consistent JSON shape.

We should inspect existing schemas and tests before settling exact response envelopes. Keep existing API behavior backward compatible.

### Phase 4 checkpoints

These IDs are permanent references. Update the status and evidence in this document whenever a checkpoint is completed.

| ID | Checkpoint | Completion evidence | Initial status |
|---|---|---|---|
| **P4-00** | Baseline inspection and project handover | Current `main`, backend structure, endpoints, CI and this context document inspected/recorded; Phase 4 branch synchronized locally and clean | COMPLETE |
| **P4-01** | API and UI requirements agreed | User journeys, fields, pagination, status semantics and error handling documented and approved | COMPLETE |
| **P4-02** | Frontend architecture and scaffold | React/TypeScript/Vite scaffolded; dev/build scripts work in Frontend CI; frontend structure documented | COMPLETE |
| **P4-03** | Read-only product catalogue | Product-list endpoint tested; UI displays product catalogue and stock correctly | COMPLETE |
| **P4-04** | Order history and detail API | Paginated order-list endpoint and detail/processing contract tested; existing order GET remains compatible | COMPLETE |
| **P4-05** | Dashboard and order views | UI displays order history, details, totals, timestamps and distinct order/processing states | COMPLETE |
| **P4-06** | Order creation workflow | UI submits valid orders through the real API and handles 404/409/422 responses; implementation and successful browser submission verified | COMPLETE |
| **P4-07** | End-to-end frontend integration | Browser workflow creates an order and shows the persisted order and downstream processing result; PostgreSQL confirms stock reservation, published outbox event and worker result | COMPLETE |
| **P4-08** | Frontend/backend CI and documentation | Frontend/backend CI evidence recorded; README and this file explain setup, architecture and demo | COMPLETE (2026-11-29) |
| **P4-09** | Phase 4 release checkpoint | PR #4 merged to `main`; local `main` fast-forwarded to merge commit; final documentation and ignore rules updated | COMPLETE (2026-11-29) |

**Checkpoint rule:** A checkpoint is complete only when its listed evidence has been observed. Writing code or opening a PR alone does not complete a checkpoint. If a checkpoint is partially done, mark it `IN PROGRESS` and record what remains.

### Suggested implementation order

1. Complete P4-00 and P4-01 before changing application behavior.
2. Decide the UI's data contract and status presentation.
3. Implement and test the minimal read endpoints.
4. Scaffold the frontend and connect it to the API.
5. Build catalogue, dashboard, detail and order-creation workflows.
6. Add integration/build checks to CI.
7. Update README and this handover document, verify CI, merge and synchronize.

---

## 9. Local development environment

### Repository location on the owner's Windows machine

`C:\Users\niloy\Projects\flowforge-order-processing`

The owner uses PowerShell and typically has a Python virtual environment activated, shown by the `(.venv)` prompt.

### Local service ports

| Service | Host address / port |
|---|---|
| FastAPI | `http://localhost:8000` |
| FastAPI interactive docs | `http://localhost:8000/docs` |
| FastAPI health | `http://localhost:8000/health` |
| PostgreSQL | `localhost:15432` → container 5432 |
| RabbitMQ AMQP | `localhost:5672` |
| RabbitMQ management UI | `http://localhost:15672` |

The PostgreSQL host mapping `15432:5432` is intentional. Preserve it unless a deliberate port change is agreed. Inside Docker Compose, services connect to PostgreSQL at `db:5432`.

Development-only credentials currently in Compose:
- PostgreSQL database/user/password: `flowforge` / `flowforge` / `flowforge_dev`.
- RabbitMQ user/password: `flowforge` / `flowforge_dev`.

These are local development credentials, not production secrets. Do not reuse them for a public deployment.

### Common PowerShell commands

Run from the repository root:

```powershell
# Check branch and working tree
git status --short --branch

# Update the current branch without creating a merge commit
git pull --ff-only

# Start/rebuild the local stack (only when appropriate)
docker compose up -d --build

# Inspect running services
docker compose ps

# Follow service logs
docker compose logs --tail 100 api publisher worker

# Inspect RabbitMQ queues
docker compose exec -T rabbitmq rabbitmqctl list_queues name messages_ready messages_unacknowledged

# Stop or start one service without taking down the others
docker compose stop worker
docker compose start worker
docker compose stop rabbitmq
docker compose start rabbitmq
```

### Run backend tests locally

The README documents these commands. The test database must be separate from the development database:

```powershell
$env:PYTHONPATH = "backend"
$env:TEST_DATABASE_URL = "postgresql+psycopg://flowforge:flowforge_dev@localhost:15432/flowforge_test"
$env:RABBITMQ_URL = "amqp://flowforge:flowforge_dev@localhost:5672/%2F"
python -m pytest backend/tests -v
```

The test suite creates and drops its tables in `flowforge_test`. **Never set `TEST_DATABASE_URL` to the development database or any database containing data that must be retained.**

### Start the stack
```powershell
docker compose up -d
docker compose ps
```

Do not automatically rebuild every service after a documentation-only change. Check CI first and rebuild only when code or image configuration requires it.

---

## 10. Operational safety and retained test evidence

- Do not run `docker compose down -v` as routine cleanup. The `-v` flag removes persistent database and broker volumes.
- Do not purge RabbitMQ queues as routine cleanup.
- The intentional failure-injection message with event ID `c8346bcd-5744-43d9-a31b-d489a2977d8e` was deliberately retained in `flowforge.orders.dlq` as Phase 3 evidence. Do not remove it without explicit agreement.
- The Phase 3.5 local database contains test orders and a dedicated test product from the runtime walkthrough. Its exact contents may change or be reset locally; do not assume IDs or stock levels in future sessions without querying the database.
- Product ID 2 was used as the dedicated Phase 3.5 test product. It started with stock 10; orders 2, 3 and 4 reserved 2, 1 and 1 units respectively. The last observed quantity was therefore 6, but always query current stock before using it.
- The first test event for order ID 2 was deliberately replayed to verify idempotency; exactly one inbox record and one processing result remained.
- The intentional invalid event used nonexistent order ID 999999999. Its foreign-key error was expected and is not an application defect.
- Pika's `BlockingConnection` deprecation warning is known and non-fatal in the verified environment. Treat a future Pika 2 migration as a separate maintenance task, not as a reason to destabilize the completed Phase 3 work.
- The API currently simulates fulfilment readiness; it does not actually fulfil or ship an order.

---

## 11. Git workflow and verification rules

- `main` is the integration branch.
- Implement each phase or meaningful increment on a dedicated feature branch created from the latest `main`.
- Prefer focused commits and pull requests with a clear summary, implementation details and verification evidence.
- Check GitHub Actions for the exact latest commit before asking the owner to rebuild/test locally.
- If CI fails, inspect the failing job and logs before changing code.
- After a PR is merged, have the owner synchronize local `main` with `git switch main` and `git pull --ff-only origin main`, then verify `git status --short --branch`.
- Do not assume a PR was merged merely because it was created or closed; inspect the actual merged state and merge commit.
- Do not overwrite or reset local work. Check `git status` before switching branches or pulling.

### Phase 3 merge evidence

- PR #3: https://github.com/nestorNiloy/flowforge-order-processing/pull/3
- Merge commit: `adc5fffa82b47437a4b85aee0c535d0f9aafe041`
- CI run: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46258653045
- CI conclusion: success.

---

## 12. Historical snapshot: repository at the beginning of Phase 4

> This section records the baseline before Phase 4 work. It is intentionally retained as project history; do not treat its branch, commit, or frontend statements as current.

### Confirmed facts

- Phase 1, Phase 2 and Phase 3 are complete.
- Phase 3 is merged into `main`.
- The latest known `main` commit is `adc5fffa82b47437a4b85aee0c535d0f9aafe041`.
- The latest known GitHub Actions run on that merge commit passed.
- The owner locally switched to `main`, pulled with fast-forward-only and observed a clean, synchronized working tree.
- The owner fetched `origin`, switched to track `origin/feature/phase-4-foundation`, and observed `## feature/phase-4-foundation...origin/feature/phase-4-foundation` with no changes.
- The repository contains a complete backend implementation but no frontend application.
- The API supports create, retrieve-by-ID, paginated order history and optional downstream processing status; product listing is implemented at `GET /api/v1/products`.
- The React + TypeScript + Vite frontend and separate Frontend CI workflow are present on `feature/phase-4-foundation`.
- P4-03 product catalogue passed Backend CI and Frontend CI on commit `3c1808acb05670cb1b0b3bbf7aeed8c5fb57fb39`.
- P4-04 order history/detail API passed Backend CI on commit `1a0c81cd26a5b2d162b00efafa2dcd254712b3b8`; run: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46263418843.

### Phase 4 branch (historical)

The `feature/phase-4-foundation` branch carried the Phase 4 implementation and documentation before PR #4 was merged. Its work is now integrated into `main`.

---

## 13. Checkpoint log and continuation handoff

### Current checkpoint

**Phase 4 — released; next step is Phase 5 scope planning.**

- **P4-08 — Frontend/backend CI and documentation: COMPLETE (2026-11-29).** Frontend CI passed on application commit `bdfc9a484de2aceb213ff416dfb7dbef032e9e8b` (run [#46265835524](https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46265835524)); backend CI passed on documentation commit `2bd58f53afe9185eb6aa40d94f69c69bcea4889f` (run [#46272251363](https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46272251363)). Backend CI also passed on the preceding README commit (run [#46272246730](https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46272246730)).
- **P4-09 — Phase 4 release checkpoint: COMPLETE (2026-11-29).** PR [#4](https://github.com/nestorNiloy/flowforge-order-processing/pull/4) was merged to `main` at `5b2f06d2eb4d9c2cef582d9f21ae100d4c125856`. The owner confirmed GitHub displayed three successful PR checks before merging.
- Local synchronization was verified from the owner's PowerShell output: `git switch main` succeeded; `git pull --ff-only origin main` fast-forwarded from `adc5fff` to `5b2f06d`; `git log -1 --oneline` showed the PR #4 merge commit.
- At the time of synchronization, Git reported only generated, untracked `frontend/.vite/` and `frontend/node_modules/`. The root `.gitignore` has since been updated to ignore `.vite/` and `node_modules/`; the owner should pull the documentation/housekeeping commits to receive that rule locally.
- Post-merge CI: GitHub Actions independently confirms Backend CI run [#46274383395](https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46274383395) and Frontend CI run [#46274383396](https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46274383396) both completed successfully on the exact merge commit `5b2f06d2eb4d9c2cef582d9f21ae100d4c125856`.
- Phase 4 runtime evidence remains: order #5 (`FLOWFORGE-P4-07-E2E-20261129`) was persisted as `CONFIRMED` for `12.50`; product 1 stock decreased from 4 to 3; outbox event `6344c398-55a0-4a6d-a5bb-b38fe099d87d` was `PUBLISHED`; the worker stored the same event ID with `READY_FOR_FULFILLMENT`.
- The next development phase is not yet committed. Agree its scope and acceptance criteria before creating a feature branch or changing application code.

**Completed checkpoint: P4-07 — End-to-end frontend integration**

- Status: `COMPLETE` (2026-11-29).
- Owner confirmed the dashboard, Products, Orders and Create order browser workflows behaved as expected.
- Created order #5 using customer reference `FLOWFORGE-P4-07-E2E-20261129`, product ID 1, quantity 1; persisted total `12.50` and status `CONFIRMED`.
- Verified inventory reservation: product 1 available quantity decreased from 4 to 3.
- Verified outbox event `6344c398-55a0-4a6d-a5bb-b38fe099d87d`, type `OrderCreated`, aggregate ID `5`, status `PUBLISHED`.
- Verified `order_processing_results` persisted the same event ID with status `READY_FOR_FULFILLMENT`.
- Migration current/head both `0005_create_worker_tables`; `/health` returned `status=ok`, `database=connected`; product and order list API checks succeeded.

**Completed checkpoint: P4-06 — Order creation workflow**

- Status: `COMPLETE` (2026-11-29).
- Implementation is present in `frontend/src/App.tsx` and `frontend/src/styles.css`: customer reference, multiple product lines, live catalogue selection, out-of-stock disabling, quantity validation, duplicate-product prevention, submit to `POST /api/v1/orders`, and user-facing handling for 404/409/422.
- Successful creation refreshes catalogue and order history, then opens the newly created order detail.
- Application commit: `bdfc9a484de2aceb213ff416dfb7dbef032e9e8b`.
- Backend CI passed: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46265835565.
- Frontend CI passed: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46265835524.

**Completed checkpoint: P4-05 — Dashboard and order views**

- Status: `COMPLETE` (2026-11-29).
- Added the dashboard metrics/recent activity view, paginated order history, distinct order and asynchronous processing states, and order detail with customer reference, timestamps, item snapshots, quantities, unit prices and total.
- Added refresh behavior for order history and processing details, including refreshing both views together.
- Frontend CI passed on commit `1b07149f8692408c965ef9648caf05cf8cbaf0cd`: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46263737841.

**Completed checkpoint: P4-01 — API and UI requirements agreed**

- Status: `COMPLETE` (2026-11-29).
- Owner approved the single-user dashboard scope and explicitly deferred authentication, payment processing, product editing/management, and external fulfilment integrations to later phases.
- Recorded user journeys, product/order fields, paginated order-history contract, separate order and asynchronous processing status semantics, error handling, and local CORS constraints in the Phase 4 agreed-scope section.
- Documentation commit: `5e293dc9b1c53c21087f1b5c5368aa314fef365e`; Backend CI passed: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46262269409.

**Completed checkpoint: P4-02 — Frontend architecture and scaffold**

- Status: `COMPLETE` (2026-11-29).
- Added a separate React + TypeScript + Vite application under `frontend/` with development, production-build, and preview scripts.
- Added a responsive dashboard shell; it intentionally displays no fabricated operational data and is not yet connected to the API.
- Added Frontend CI to install dependencies and run the TypeScript/Vite production build.
- Scaffold commit: `73e0d79a13e52617bcd7bbd42a9438a306aec958`.
- Frontend CI passed: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46262393983.
- Existing backend CI also passed on the same commit: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46262393909.

**Completed checkpoint: P4-00 — Baseline inspection and project handover**

- Status: `COMPLETE` (2026-11-29).
- Inspected current `main` tree at commit `adc5fffa82b47437a4b85aee0c535d0f9aafe041`.
- Confirmed current API routes, order schemas/service, database models/migrations, Docker Compose services, test files and backend CI workflow.
- Confirmed there is no frontend directory or frontend package/build configuration.
- Created `feature/phase-4-foundation` from `main`.
- Verified branch head `cb1aed2b2f0e98c8fe81cd354fb6a9280718d155` and the successful CI run for that commit: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46259932029.
- Owner fetched the remote branch, switched to track it locally, and confirmed a clean working tree: `## feature/phase-4-foundation...origin/feature/phase-4-foundation`.

### Completed checkpoint history

| ID | Title | Status | Evidence |
|---|---|---|---|
| P1 | Foundation | COMPLETE | FastAPI, PostgreSQL, SQLAlchemy, Alembic, Docker Compose and CI in repository |
| P2 | Order domain | COMPLETE | Atomic order/stock transaction, snapshots, validation, rollback and PostgreSQL concurrency tests |
| P3.1 | Transactional outbox | COMPLETE | Migration 0003; atomic outbox; historical 13-test result |
| P3.2 | Publisher and RabbitMQ | COMPLETE | Durable topology, confirms, leases, local publishing verification |
| P3.3 | Idempotent worker | COMPLETE | Inbox/result transaction; 22 tests and CI passed |
| P3.4 | Retry and DLQ | COMPLETE | 24 tests and CI passed; live three-retry/DLQ verification |
| P3.5 | End-to-end verification | COMPLETE | Real order path, replay idempotency, broker outage recovery and worker restart recovery |
| P3-MERGE | Phase 3 merged | COMPLETE | PR #3 merged to main at `adc5fff`; CI passed |

### Update protocol after every checkpoint

Whenever a checkpoint is completed:

1. Verify the actual evidence (test output, API response, browser behavior, CI result, merge state, etc.).
2. Update that checkpoint's status to `COMPLETE` and add a short dated evidence note.
3. Update **Current checkpoint** to the next checkpoint ID.
4. Commit the documentation update with the related implementation work where practical.
5. Tell the owner explicitly: **“Completed checkpoint: [ID] — [exact title].”**
6. If the checkpoint is only partly complete, leave it `IN PROGRESS` and state what evidence remains.

### Completed checkpoint: P4-03 — Read-only product catalogue

- Status: `COMPLETE` (2026-11-29).
- Added `GET /api/v1/products`, returning ID, SKU, name, unit price and available quantity in stable ID order.
- Added Pydantic read schema and backend tests for populated and empty catalogues.
- Added local-development CORS allowlist for Vite origins only; no wildcard origins.
- Connected the frontend Products view to the API, including loading, empty and error states.
- Backend CI passed: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46262880770.
- Frontend CI passed: https://github.com/nestorNiloy/flowforge-order-processing/actions/runs/46262880774.
- Both runs verified on commit `3c1808acb05670cb1b0b3bbf7aeed8c5fb57fb39`.
- Live browser/API workflow remains to be manually exercised during the later integration checkpoint.

### Handover summary for the next conversation

FlowForge Phase 1–3 and Phase 4 are complete. Phase 4's React + TypeScript frontend is integrated with the FastAPI order API; the dashboard, product catalogue, paginated order history, order detail and order creation were verified in the browser. The browser-created order was traced through PostgreSQL, the transactional outbox, RabbitMQ and the worker result. PR [#4](https://github.com/nestorNiloy/flowforge-order-processing/pull/4) merged to `main` on 2026-11-29 at `5b2f06d2eb4d9c2cef582d9f21ae100d4c125856`. Local `main` was synchronized to that merge commit. Documentation and ignore-rule follow-up commits are now on `main`; the owner should run `git pull --ff-only origin main` to receive them. Authentication, payment processing, product management and external fulfilment remain possible future scope, not approved implementation work.

**Do not claim a checkpoint is complete without checking its evidence.**
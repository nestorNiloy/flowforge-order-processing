import { useEffect, useState } from "react";
import type { FormEvent } from "react";

type Product = {
  id: number;
  sku: string;
  name: string;
  unit_price: string;
  available_quantity: number;
};

type OrderSummary = {
  id: number;
  customer_reference: string;
  status: string;
  total_amount: string;
  created_at: string;
  processing_status: string | null;
  processed_at: string | null;
};

type OrderItem = {
  product_id: number;
  product_name_snapshot: string;
  unit_price_snapshot: string;
  quantity: number;
};

type OrderDetail = OrderSummary & { items: OrderItem[] };

type OrderPage = {
  items: OrderSummary[];
  total: number;
  limit: number;
  offset: number;
};

type View = "overview" | "orders" | "products" | "create";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";
const PAGE_SIZE = 10;

const navigation: { label: string; number: string; view: View }[] = [
  { label: "Overview", number: "01", view: "overview" },
  { label: "Orders", number: "02", view: "orders" },
  { label: "Products", number: "03", view: "products" },
  { label: "Create order", number: "04", view: "create" },
];

const euro = new Intl.NumberFormat("en-DE", { style: "currency", currency: "EUR" });
const dateTime = new Intl.DateTimeFormat("en-GB", {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatDate(value: string) {
  return dateTime.format(new Date(value));
}

function StatusPill({ value, kind }: { value: string | null; kind: "order" | "processing" }) {
  if (!value) {
    return <span className="state-pill state-pending">Awaiting event processing</span>;
  }
  const normalized = value.toLowerCase().replaceAll("_", " ");
  const className = kind === "processing" && value === "READY_FOR_FULFILLMENT"
    ? "state-pill state-success"
    : "state-pill state-neutral";
  return <span className={className}>{normalized}</span>;
}

function App() {
  const [activeView, setActiveView] = useState<View>("overview");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState("");
  const [productsRefreshKey, setProductsRefreshKey] = useState(0);
  const [orders, setOrders] = useState<OrderSummary[]>([]);
  const [ordersTotal, setOrdersTotal] = useState(0);
  const [ordersOffset, setOrdersOffset] = useState(0);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState("");
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);
  const [orderDetail, setOrderDetail] = useState<OrderDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailRefreshKey, setDetailRefreshKey] = useState(0);
  const [ordersRefreshKey, setOrdersRefreshKey] = useState(0);
  const [customerReference, setCustomerReference] = useState("");
  const [orderLines, setOrderLines] = useState([{ productId: "", quantity: "1" }]);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderSubmitError, setOrderSubmitError] = useState("");
  const [createdOrderNotice, setCreatedOrderNotice] = useState("");

  useEffect(() => {
    if (activeView !== "products") return;
    const controller = new AbortController();
    async function loadProducts() {
      setProductsLoading(true);
      setProductsError("");
      try {
        const response = await fetch(`${API_BASE_URL}/api/v1/products`, { signal: controller.signal });
        if (!response.ok) throw new Error(`The catalogue request failed (HTTP ${response.status}).`);
        setProducts(await response.json() as Product[]);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setProductsError(error instanceof Error ? error.message : "Unable to load the product catalogue.");
      } finally {
        if (!controller.signal.aborted) setProductsLoading(false);
      }
    }
    void loadProducts();
    return () => controller.abort();
  }, [activeView, productsRefreshKey]);

  useEffect(() => {
    if (activeView !== "orders" && activeView !== "overview") return;
    const controller = new AbortController();
    async function loadOrders() {
      setOrdersLoading(true);
      setOrdersError("");
      try {
        const offset = activeView === "overview" ? 0 : ordersOffset;
        const response = await fetch(
          `${API_BASE_URL}/api/v1/orders?limit=${PAGE_SIZE}&offset=${offset}`,
          { signal: controller.signal },
        );
        if (!response.ok) throw new Error(`The order history request failed (HTTP ${response.status}).`);
        const page = await response.json() as OrderPage;
        setOrders(page.items);
        setOrdersTotal(page.total);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setOrdersError(error instanceof Error ? error.message : "Unable to load order history.");
      } finally {
        if (!controller.signal.aborted) setOrdersLoading(false);
      }
    }
    void loadOrders();
    return () => controller.abort();
  }, [activeView, ordersOffset, ordersRefreshKey]);

  useEffect(() => {
    if (selectedOrderId === null) {
      setOrderDetail(null);
      setDetailError("");
      return;
    }
    const controller = new AbortController();
    async function loadOrderDetail() {
      setDetailLoading(true);
      setDetailError("");
      setOrderDetail(null);
      try {
        const response = await fetch(`${API_BASE_URL}/api/v1/orders/${selectedOrderId}`, {
          signal: controller.signal,
        });
        if (response.status === 404) throw new Error("This order no longer exists.");
        if (!response.ok) throw new Error(`The order detail request failed (HTTP ${response.status}).`);
        setOrderDetail(await response.json() as OrderDetail);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setDetailError(error instanceof Error ? error.message : "Unable to load order details.");
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    }
    void loadOrderDetail();
    return () => controller.abort();
  }, [selectedOrderId, detailRefreshKey]);

  const pageTitle = navigation.find((item) => item.view === activeView)?.label ?? "Overview";
  const processedOnPage = orders.filter((order) => order.processing_status !== null).length;
  const pendingOnPage = orders.length - processedOnPage;

  function refreshOrders() {\n    setOrdersRefreshKey((value) => value + 1);\n  }\n\n  function updateOrderLine(index: number, field: "productId" | "quantity", value: string) {\n    setOrderLines((current) => current.map((line, lineIndex) =>\n      lineIndex === index ? { ...line, [field]: value } : line,\n    ));\n  }\n\n  async function submitOrder(event: FormEvent<HTMLFormElement>) {\n    event.preventDefault();\n    setOrderSubmitError("");\n    const reference = customerReference.trim();\n    const items = orderLines.map((line) => ({\n      product_id: Number(line.productId),\n      quantity: Number(line.quantity),\n    }));\n    if (!reference) {\n      setOrderSubmitError("Enter a customer reference.");\n      return;\n    }\n    if (items.some((item) => !Number.isInteger(item.product_id) || item.product_id <= 0 ||\n      !Number.isInteger(item.quantity) || item.quantity <= 0)) {\n      setOrderSubmitError("Choose a product and enter a quantity greater than zero for every line.");\n      return;\n    }\n    if (new Set(items.map((item) => item.product_id)).size !== items.length) {\n      setOrderSubmitError("Each product can appear only once. Adjust the quantity on its existing line.");\n      return;\n    }\n    setSubmittingOrder(true);\n    try {\n      const response = await fetch(`${API_BASE_URL}/api/v1/orders`, {\n        method: "POST",\n        headers: { "Content-Type": "application/json" },\n        body: JSON.stringify({ customer_reference: reference, items }),\n      });\n      if (!response.ok) {\n        const body = await response.json().catch(() => null) as { detail?: unknown } | null;\n        const detail = body?.detail;\n        if (response.status === 404 || response.status === 409) {\n          const issue = detail && typeof detail === "object" ? detail as { message?: string; product_id?: number } : {};\n          const product = products.find((entry) => entry.id === issue.product_id);\n          const productLabel = product ? `“${product.name}”` : `product #${issue.product_id ?? "unknown"}`;\n          throw new Error(response.status === 404\n            ? `${productLabel} could not be found. Refresh the catalogue and try again.`\n            : `Not enough available stock for ${productLabel}. Refresh the catalogue and adjust the quantity.`);\n        }\n        if (response.status === 422) {\n          const messages = Array.isArray(detail)\n            ? detail.map((entry) => typeof entry === "object" && entry !== null && "msg" in entry ? String(entry.msg) : "Invalid order data")\n            : [typeof detail === "string" ? detail : "Check the customer reference and order items."];\n          throw new Error(`The order is invalid: ${messages.join("; ")}`);\n        }\n        throw new Error(`Order creation failed (HTTP ${response.status}).`);\n      }\n      const created = await response.json() as { id: number };\n      setCustomerReference("");\n      setOrderLines([{ productId: "", quantity: "1" }]);\n      setProductsRefreshKey((value) => value + 1);\n      setOrdersOffset(0);\n      setOrdersRefreshKey((value) => value + 1);\n      setCreatedOrderNotice(`Order #${created.id} was created and inventory was reserved. Background processing may still be pending.`);\n      setSelectedOrderId(created.id);\n      setActiveView("orders");\n    } catch (error) {\n      setOrderSubmitError(error instanceof Error ? error.message : "Unable to create the order. Check your connection and try again.");\n    } finally {\n      setSubmittingOrder(false);\n    }\n  }\n\n  function openOrders() {
    setOrdersOffset(0);
    setSelectedOrderId(null);
    setActiveView("orders");
  }

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="FlowForge home" onClick={(event) => {
          event.preventDefault();
          setSelectedOrderId(null);
          setActiveView("overview");
        }}>
          <span className="brand-mark">F</span>
          <span><strong>FlowForge</strong><small>ORDER OPERATIONS</small></span>
        </a>
        <div className="sidebar-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {navigation.map((item) => (
            <button
              className={activeView === item.view ? "nav-link active" : "nav-link"}
              key={item.number}
              onClick={() => {
                setSelectedOrderId(null);
                if (item.view === "orders") { setOrdersOffset(0); setOrdersRefreshKey((value) => value + 1); }
                setActiveView(item.view);
              }}
              type="button"
            >
              <span className="nav-indicator" />{item.label}
            </button>
          ))}
        </nav>
        <div className="sidebar-footer"><span className="status-dot" />Connected to API workspace</div>
      </aside>

      <main className="main-content" id="workspace">
        <header className="topbar">
          <div><span className="eyebrow">OPERATIONS / WORKSPACE</span><h1>{pageTitle}</h1></div>
          <div className="environment"><span className="environment-dot" />DEVELOPMENT</div>
        </header>

        {activeView === "products" ? (
          <section className="catalogue">
            <div className="section-heading catalogue-heading">
              <div><span className="eyebrow">INVENTORY / CATALOGUE</span><h2>Products</h2>
                <p className="section-description">Live product and available-stock information from the FlowForge API.</p>
              </div>
            </div>
            {productsLoading && <div className="catalogue-message">Loading product catalogue…</div>}
            {productsError && <div className="catalogue-message error-message" role="alert">
              <strong>Could not load products</strong><span>{productsError}</span>
            </div>}
            {!productsLoading && !productsError && products.length === 0 && (
              <div className="catalogue-message">No products are currently available in the catalogue.</div>
            )}
            {!productsLoading && !productsError && products.length > 0 && <>
              <div className="catalogue-summary"><span>{products.length} {products.length === 1 ? "product" : "products"}</span><span>Read-only inventory</span></div>
              <div className="product-table-wrap"><table className="product-table">
                <thead><tr><th>PRODUCT</th><th>SKU</th><th>UNIT PRICE</th><th>AVAILABLE</th></tr></thead>
                <tbody>{products.map((product) => <tr key={product.id}>
                  <td><span className="product-name">{product.name}</span><span className="product-id">ID / {product.id}</span></td>
                  <td className="sku-cell">{product.sku}</td>
                  <td className="price-cell">{euro.format(Number(product.unit_price))}</td>
                  <td><span className={product.available_quantity > 0 ? "stock-pill" : "stock-pill out-of-stock"}>
                    {product.available_quantity.toLocaleString("en-DE")} units
                  </span></td>
                </tr>)}</tbody>
              </table></div>
            </>}
          </section>
        ) : activeView === "create" ? (\n          <section className="create-order-view">\n            <div className="section-heading catalogue-heading">\n              <div><span className="eyebrow">ORDER MANAGEMENT / NEW ORDER</span><h2>Create an order</h2>\n                <p className="section-description">Choose catalogue products and quantities. Stock is reserved atomically when the API accepts the order.</p>\n              </div>\n            </div>\n            {productsLoading && <div className="catalogue-message">Loading available products…</div>}\n            {productsError && <div className="catalogue-message error-message" role="alert">{productsError}\n              <button className="refresh-button" type="button" onClick={() => setProductsRefreshKey((value) => value + 1)}>Reload catalogue</button>\n            </div>}\n            {!productsLoading && !productsError && products.length === 0 && (\n              <div className="catalogue-message">There are no products in the catalogue. Add inventory before creating an order.</div>\n            )}\n            {!productsLoading && !productsError && products.length > 0 && (\n              <form className="order-form" onSubmit={submitOrder}>\n                <label className="form-field"><span>CUSTOMER REFERENCE</span>\n                  <input value={customerReference} onChange={(event) => setCustomerReference(event.target.value)}\n                    maxLength={100} required placeholder="e.g. WEB-ORDER-1042" />\n                </label>\n                <div className="form-lines-heading"><h3>Order items</h3><span>{orderLines.length} {orderLines.length === 1 ? "line" : "lines"}</span></div>\n                {orderLines.map((line, index) => (\n                  <div className="order-form-line" key={index}>\n                    <label className="form-field product-select"><span>PRODUCT</span>\n                      <select value={line.productId} required onChange={(event) => updateOrderLine(index, "productId", event.target.value)}>\n                        <option value="">Select a product</option>\n                        {products.map((product) => (\n                          <option key={product.id} value={product.id} disabled={product.available_quantity <= 0 || orderLines.some((other, otherIndex) => otherIndex !== index && other.productId === String(product.id))}>\n                            {product.name} · {euro.format(Number(product.unit_price))} · {product.available_quantity} available\n                          </option>\n                        ))}\n                      </select>\n                    </label>\n                    <label className="form-field quantity-field"><span>QUANTITY</span>\n                      <input type="number" min="1" max="100000" step="1" required value={line.quantity}\n                        onChange={(event) => updateOrderLine(index, "quantity", event.target.value)} />\n                    </label>\n                    <button className="remove-line-button" type="button" disabled={orderLines.length === 1}\n                      onClick={() => setOrderLines((current) => current.filter((_, lineIndex) => lineIndex !== index))}>Remove</button>\n                  </div>\n                ))}\n                <button className="add-line-button" type="button" onClick={() => setOrderLines((current) => [...current, { productId: "", quantity: "1" }])}>+ Add another product</button>\n                {orderSubmitError && <div className="catalogue-message error-message" role="alert">{orderSubmitError}</div>}\n                <div className="order-form-footer">\n                  <p>Final stock availability is checked by the backend during the database transaction.</p>\n                  <button className="submit-order-button" type="submit" disabled={submittingOrder || products.length === 0}>\n                    {submittingOrder ? "Creating order…" : "Create order"}\n                  </button>\n                </div>\n              </form>\n            )}\n          </section>\n        ) : activeView === "orders" ? (
          <section className="orders-view">
            <div className="section-heading catalogue-heading">
              <div><span className="eyebrow">ORDER MANAGEMENT / HISTORY</span><h2>Order history</h2>
                <p className="section-description">Orders are listed newest first. Processing status is recorded separately by the background worker.</p>
              </div>
              <button className="refresh-button" type="button" onClick={refreshOrders}>Refresh orders</button>
            </div>
            {createdOrderNotice && <div className="catalogue-message success-message" role="status">{createdOrderNotice}</div>}\n            {ordersLoading && <div className="catalogue-message">Loading order history…</div>}
            {ordersError && <div className="catalogue-message error-message" role="alert">
              <strong>Could not load orders</strong><span>{ordersError}</span>
              <button className="refresh-button" type="button" onClick={refreshOrders}>Try again</button>
            </div>}
            {!ordersLoading && !ordersError && orders.length === 0 && (
              <div className="catalogue-message">No orders have been created yet.</div>
            )}
            {!ordersLoading && !ordersError && orders.length > 0 && <>
              <div className="catalogue-summary"><span>{ordersTotal.toLocaleString("en-DE")} total orders</span>
                <span>Showing {ordersOffset + 1}–{Math.min(ordersOffset + orders.length, ordersTotal)}</span>
              </div>
              <div className="order-table-wrap"><table className="order-table">
                <thead><tr><th>ORDER</th><th>CUSTOMER REF.</th><th>CREATED</th><th>ORDER STATUS</th><th>PROCESSING</th><th>TOTAL</th></tr></thead>
                <tbody>{orders.map((order) => <tr key={order.id}>
                  <td><button className="order-link" type="button" onClick={() => setSelectedOrderId(order.id)}>#{order.id} · View</button></td>
                  <td>{order.customer_reference}</td><td>{formatDate(order.created_at)}</td>
                  <td><StatusPill value={order.status} kind="order" /></td>
                  <td><StatusPill value={order.processing_status} kind="processing" /></td>
                  <td className="price-cell">{euro.format(Number(order.total_amount))}</td>
                </tr>)}</tbody>
              </table></div>
              <div className="pagination">
                <span>Page {Math.floor(ordersOffset / PAGE_SIZE) + 1} of {Math.max(1, Math.ceil(ordersTotal / PAGE_SIZE))}</span>
                <div>
                  <button className="refresh-button" type="button" disabled={ordersOffset === 0 || ordersLoading}
                    onClick={() => setOrdersOffset(Math.max(0, ordersOffset - PAGE_SIZE))}>Previous</button>
                  <button className="refresh-button" type="button" disabled={ordersOffset + PAGE_SIZE >= ordersTotal || ordersLoading}
                    onClick={() => setOrdersOffset(ordersOffset + PAGE_SIZE)}>Next</button>
                </div>
              </div>
            </>}
            {selectedOrderId !== null && <section className="order-detail" aria-live="polite">
              <div className="detail-heading"><div><span className="eyebrow">ORDER / DETAIL</span><h2>Order #{selectedOrderId}</h2></div>
                <div className="detail-actions"><button className="refresh-button" type="button" onClick={() => { setDetailRefreshKey((value) => value + 1); refreshOrders(); }}>Refresh processing</button>\n                  <button className="refresh-button" type="button" onClick={() => setSelectedOrderId(null)}>Close detail</button></div>
              </div>
              {detailLoading && <div className="catalogue-message">Loading order details…</div>}
              {detailError && <div className="catalogue-message error-message" role="alert">{detailError}</div>}
              {orderDetail && <>
                <div className="detail-grid">
                  <div><span className="detail-label">CUSTOMER REFERENCE</span><strong>{orderDetail.customer_reference}</strong></div>
                  <div><span className="detail-label">CREATED</span><strong>{formatDate(orderDetail.created_at)}</strong></div>
                  <div><span className="detail-label">ORDER STATUS</span><StatusPill value={orderDetail.status} kind="order" /></div>
                  <div><span className="detail-label">PROCESSING STATUS</span><StatusPill value={orderDetail.processing_status} kind="processing" /></div>
                  <div><span className="detail-label">PROCESSED AT</span><strong>{orderDetail.processed_at ? formatDate(orderDetail.processed_at) : "Not processed yet"}</strong></div>
                  <div><span className="detail-label">ORDER TOTAL</span><strong>{euro.format(Number(orderDetail.total_amount))}</strong></div>
                </div>
                <h3 className="detail-subtitle">Items · immutable order snapshots</h3>
                <div className="order-table-wrap"><table className="order-table">
                  <thead><tr><th>PRODUCT SNAPSHOT</th><th>PRODUCT ID</th><th>QUANTITY</th><th>UNIT PRICE</th><th>LINE TOTAL</th></tr></thead>
                  <tbody>{orderDetail.items.map((item) => <tr key={item.product_id}>
                    <td>{item.product_name_snapshot}</td><td>{item.product_id}</td><td>{item.quantity}</td>
                    <td>{euro.format(Number(item.unit_price_snapshot))}</td>
                    <td>{euro.format(Number(item.unit_price_snapshot) * item.quantity)}</td>
                  </tr>)}</tbody>
                </table></div>
              </>}
            </section>}
          </section>
        ) : (
          <>
            <section className="welcome-panel">
              <div className="welcome-copy"><span className="eyebrow accent">EVENT-DRIVEN ORDER PROCESSING</span>
                <h2>One clear view of your order operations.</h2>
                <p>Monitor orders, inventory reservations, and asynchronous processing from one workspace.</p>
              </div>
              <div className="flow-graphic" aria-hidden="true"><span className="flow-node">ORDER</span><span className="flow-line" />
                <span className="flow-node highlighted">EVENT</span><span className="flow-line" /><span className="flow-node">WORKER</span>
              </div>
            </section>
            <section className="section-heading"><div><span className="eyebrow">YOUR WORKSPACE</span><h2>Operations at a glance</h2></div>
              <span className="coming-soon">LIVE API SUMMARY</span></section>
            {ordersError ? <div className="catalogue-message error-message" role="alert">{ordersError}</div> :
              ordersLoading ? <div className="catalogue-message">Loading recent order activity…</div> : <>
                <section className="summary-grid">
                  <article className="summary-card"><span className="module-index">01 / ORDERS</span><strong>{ordersTotal.toLocaleString("en-DE")}</strong><span>Total orders recorded</span></article>
                  <article className="summary-card"><span className="module-index">02 / PROCESSED</span><strong>{processedOnPage}</strong><span>Processed in latest {orders.length} orders</span></article>
                  <article className="summary-card"><span className="module-index">03 / PENDING</span><strong>{pendingOnPage}</strong><span>Awaiting worker result in latest {orders.length}</span></article>
                </section>
                <section className="section-heading"><div><span className="eyebrow">LATEST ACTIVITY</span><h2>Recent orders</h2></div>
                  <div><button className="text-action" type="button" onClick={refreshOrders}>Refresh activity</button>\n                <button className="text-action" type="button" onClick={openOrders}>View all orders →</button></div></section>
                {orders.length === 0 ? <div className="catalogue-message">No orders yet. Create an order through the API to see it here.</div> :
                  <div className="order-table-wrap"><table className="order-table">
                    <thead><tr><th>ORDER</th><th>CUSTOMER REF.</th><th>ORDER STATUS</th><th>PROCESSING</th><th>TOTAL</th></tr></thead>
                    <tbody>{orders.slice(0, 5).map((order) => <tr key={order.id}>
                      <td><button className="order-link" type="button" onClick={() => { setSelectedOrderId(order.id); setActiveView("orders"); }}>#{order.id} · View</button></td>
                      <td>{order.customer_reference}</td><td><StatusPill value={order.status} kind="order" /></td>
                      <td><StatusPill value={order.processing_status} kind="processing" /></td>
                      <td className="price-cell">{euro.format(Number(order.total_amount))}</td>
                    </tr>)}</tbody>
                  </table></div>}
              </>}
            <section className="section-heading"><div><span className="eyebrow">INVENTORY</span><h2>Product availability</h2></div>
              <div><button className="text-action" type="button" onClick={() => setActiveView("products")}>Open catalogue →</button>\n                <button className="text-action" type="button" onClick={() => setActiveView("create")}>Create order →</button></div></section>
          </>
        )}

        <footer className="page-footer"><span>FLOWFORGE · EVENT-DRIVEN ORDER PROCESSING</span><span>PHASE 4 · FOUNDATION</span></footer>
      </main>
    </div>
  );
}

export default App;

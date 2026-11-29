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
type AuthUser = { id: number; email: string; role: "CUSTOMER" | "ADMIN"; created_at: string };

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";
const PAGE_SIZE = 10;

function apiFetch(path: string, init: RequestInit = {}) {
  return fetch(`${API_BASE_URL}${path}`, { ...init, credentials: "include" });
}

const adminNavigation: { label: string; number: string; view: View }[] = [
  { label: "Overview", number: "01", view: "overview" },
  { label: "Orders", number: "02", view: "orders" },
  { label: "Products", number: "03", view: "products" },
  { label: "Create order", number: "04", view: "create" },
];

const customerNavigation: { label: string; number: string; view: View }[] = [
  { label: "Overview", number: "01", view: "overview" },
  { label: "My orders", number: "02", view: "orders" },
  { label: "Browse products", number: "03", view: "products" },
  { label: "New order", number: "04", view: "create" },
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
  const [orderLines, setOrderLines] = useState([{ productId: "", quantity: "1" }]);
  const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState("");
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [orderSubmitError, setOrderSubmitError] = useState("");
  const [createdOrderNotice, setCreatedOrderNotice] = useState("");
  const navigation = currentUser?.role === "ADMIN" ? adminNavigation : customerNavigation;

  useEffect(() => {
    const controller = new AbortController();
    async function restoreSession() {
      try {
        const response = await apiFetch("/api/v1/auth/me", { signal: controller.signal });
        if (response.status === 401) {
          setCurrentUser(null);
          return;
        }
        if (!response.ok) throw new Error(`Session check failed (HTTP ${response.status}).`);
        setCurrentUser(await response.json() as AuthUser);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setAuthError(error instanceof Error ? error.message : "Unable to connect to FlowForge.");
      } finally {
        if (!controller.signal.aborted) setAuthLoading(false);
      }
    }
    void restoreSession();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!currentUser || (activeView !== "products" && activeView !== "create")) return;
    const controller = new AbortController();
    async function loadProducts() {
      setProductsLoading(true);
      setProductsError("");
      try {
        const response = await apiFetch("/api/v1/products", { signal: controller.signal });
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
  }, [activeView, productsRefreshKey, currentUser]);

  useEffect(() => {
    if (!currentUser || (activeView !== "orders" && activeView !== "overview")) return;
    const controller = new AbortController();
    async function loadOrders() {
      setOrdersLoading(true);
      setOrdersError("");
      try {
        const offset = activeView === "overview" ? 0 : ordersOffset;
        const response = await apiFetch(
          `/api/v1/orders?limit=${PAGE_SIZE}&offset=${offset}`,
          { signal: controller.signal },
        );
        if (response.status === 401) {
          setAuthError("Your session expired. Sign in again.");
          setCurrentUser(null);
          return;
        }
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
  }, [activeView, ordersOffset, ordersRefreshKey, currentUser]);

  useEffect(() => {
    if (!currentUser || selectedOrderId === null) {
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
        const response = await apiFetch(`/api/v1/orders/${selectedOrderId}`, {
          signal: controller.signal,
        });
        if (response.status === 401) {
          setAuthError("Your session expired. Sign in again.");
          setCurrentUser(null);
          return;
        }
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
  }, [selectedOrderId, detailRefreshKey, currentUser]);

  const pageTitle = navigation.find((item) => item.view === activeView)?.label ?? "Overview";
  const processedOnPage = orders.filter((order) => order.processing_status !== null).length;
  const pendingOnPage = orders.length - processedOnPage;

  function refreshOrders() {
    setOrdersRefreshKey((value) => value + 1);
  }

  function updateOrderLine(index: number, field: "productId" | "quantity", value: string) {
    setOrderLines((current) => current.map((line, lineIndex) =>
      lineIndex === index ? { ...line, [field]: value } : line,
    ));
  }

  async function submitOrder(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setOrderSubmitError("");
    const items = orderLines.map((line) => ({
      product_id: Number(line.productId),
      quantity: Number(line.quantity),
    }));
    if (items.some((item) => !Number.isInteger(item.product_id) || item.product_id <= 0 ||
      !Number.isInteger(item.quantity) || item.quantity <= 0)) {
      setOrderSubmitError("Choose a product and enter a quantity greater than zero for every line.");
      return;
    }
    if (new Set(items.map((item) => item.product_id)).size !== items.length) {
      setOrderSubmitError("Each product can appear only once. Adjust the quantity on its existing line.");
      return;
    }
    setSubmittingOrder(true);
    try {
      const response = await apiFetch("/api/v1/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items }),
      });
      if (response.status === 401) {
        setAuthError("Your session expired. The order was not retried; sign in again.");
        setCurrentUser(null);
        return;
      }
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { detail?: unknown } | null;
        const detail = body?.detail;
        if (response.status === 404 || response.status === 409) {
          const issue = detail && typeof detail === "object" ? detail as { message?: string; product_id?: number } : {};
          const product = products.find((entry) => entry.id === issue.product_id);
          const productLabel = product ? `“${product.name}”` : `product #${issue.product_id ?? "unknown"}`;
          throw new Error(response.status === 404
            ? `${productLabel} could not be found. Refresh the catalogue and try again.`
            : `Not enough available stock for ${productLabel}. Refresh the catalogue and adjust the quantity.`);
        }
        if (response.status === 422) {
          const messages = Array.isArray(detail)
            ? detail.map((entry) => typeof entry === "object" && entry !== null && "msg" in entry ? String(entry.msg) : "Invalid order data")
            : [typeof detail === "string" ? detail : "Check the order items."];
          throw new Error(`The order is invalid: ${messages.join("; ")}`);
        }
        throw new Error(`Order creation failed (HTTP ${response.status}).`);
      }
      const created = await response.json() as { id: number };
      setOrderLines([{ productId: "", quantity: "1" }]);
      setProductsRefreshKey((value) => value + 1);
      setOrdersOffset(0);
      setOrdersRefreshKey((value) => value + 1);
      setCreatedOrderNotice(`Order #${created.id} was created and inventory was reserved. Background processing may still be pending.`);
      setSelectedOrderId(created.id);
      setActiveView("orders");
    } catch (error) {
      setOrderSubmitError(error instanceof Error ? error.message : "Unable to create the order. Check your connection and try again.");
    } finally {
      setSubmittingOrder(false);
    }
  }

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setAuthError("");
    setAuthSubmitting(true);
    try {
      const endpoint = authMode === "register" ? "/api/v1/auth/register" : "/api/v1/auth/login";
      const response = await apiFetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: authEmail, password: authPassword }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { detail?: unknown } | null;
        const detail = body?.detail;
        throw new Error(typeof detail === "string"
          ? detail
          : response.status === 409
            ? "An account with this email already exists."
            : response.status === 422
              ? "Enter a valid email and a password of at least 12 characters."
              : `Authentication failed (HTTP ${response.status}).`);
      }
      setCurrentUser(await response.json() as AuthUser);
      setAuthPassword("");
      setAuthError("");
      setActiveView("overview");
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to authenticate with FlowForge.");
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function signOut() {
    setAuthError("");
    try {
      const response = await apiFetch("/api/v1/auth/logout", { method: "POST" });
      if (!response.ok) throw new Error(`Sign out failed (HTTP ${response.status}).`);
      setCurrentUser(null);
      setActiveView("overview");
      setOrders([]);
      setOrdersTotal(0);
      setSelectedOrderId(null);
      setOrderDetail(null);
    } catch (error) {
      setAuthError(error instanceof Error ? error.message : "Unable to sign out.");
    }
  }

  function openOrders() {
    setOrdersOffset(0);
    setSelectedOrderId(null);
    setActiveView("orders");
  }

  if (authLoading) {
    return <main className="auth-shell"><section className="auth-panel">
      <span className="brand-mark">F</span><p className="eyebrow">FLOWFORGE / SECURE WORKSPACE</p>
      <h1>Restoring your session</h1><p className="auth-description">Checking your signed-in account…</p>
    </section></main>;
  }

  if (!currentUser) {
    return <main className="auth-shell">
      <section className="auth-panel">
        <div className="auth-brand"><span className="brand-mark">F</span><span><strong>FlowForge</strong><small>EVENT-DRIVEN ORDER PROCESSING</small></span></div>
        <span className="eyebrow accent">CUSTOMER PORTAL</span>
        <h1>{authMode === "login" ? "Welcome back." : "Create your account."}</h1>
        <p className="auth-description">{authMode === "login"
          ? "Sign in to manage your orders and track asynchronous processing."
          : "Register to browse the catalogue and place orders with FlowForge."}</p>
        <div className="auth-switch">
          <button type="button" className={authMode === "login" ? "selected" : ""} onClick={() => { setAuthMode("login"); setAuthError(""); }}>Sign in</button>
          <button type="button" className={authMode === "register" ? "selected" : ""} onClick={() => { setAuthMode("register"); setAuthError(""); }}>Create account</button>
        </div>
        <form className="auth-form" onSubmit={submitAuth}>
          <label className="form-field"><span>EMAIL ADDRESS</span>
            <input type="email" autoComplete="email" required maxLength={320} value={authEmail}
              onChange={(event) => setAuthEmail(event.target.value)} placeholder="you@example.com" />
          </label>
          <label className="form-field"><span>PASSWORD</span>
            <input type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"}
              required minLength={authMode === "register" ? 12 : 1} maxLength={128} value={authPassword}
              onChange={(event) => setAuthPassword(event.target.value)}
              placeholder={authMode === "register" ? "At least 12 characters" : "Your password"} />
          </label>
          {authError && <div className="catalogue-message error-message" role="alert">{authError}</div>}
          <button className="auth-submit" type="submit" disabled={authSubmitting}>
            {authSubmitting ? "Please wait…" : authMode === "login" ? "Sign in to FlowForge" : "Create customer account"}
          </button>
        </form>
        <p className="auth-footnote">Passwords are securely hashed. Your session is held in an HttpOnly cookie.</p>
      </section>
    </main>;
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
        <div className="sidebar-footer"><span className="status-dot" />Signed in as {currentUser.email}</div>
      </aside>

      <main className="main-content" id="workspace">
        <header className="topbar">
          <div><span className="eyebrow">{currentUser.role === "ADMIN" ? "OPERATIONS / WORKSPACE" : "CUSTOMER / WORKSPACE"}</span><h1>{pageTitle}</h1></div>
          <div className="account-actions">
            <div className="account-identity"><strong>{currentUser.email}</strong><span>{currentUser.role}</span></div>
            <button className="signout-button" type="button" onClick={signOut}>Sign out</button>
            {authError && <span className="account-error" role="alert">{authError}</span>}
          </div>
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
        ) : activeView === "create" ? (
          <section className="create-order-view">
            <div className="section-heading catalogue-heading">
              <div><span className="eyebrow">ORDER MANAGEMENT / NEW ORDER</span><h2>Create an order</h2>
                <p className="section-description">Choose catalogue products and quantities. Stock is reserved atomically when the API accepts the order.</p>
              </div>
            </div>
            {productsLoading && <div className="catalogue-message">Loading available products…</div>}
            {productsError && <div className="catalogue-message error-message" role="alert">{productsError}
              <button className="refresh-button" type="button" onClick={() => setProductsRefreshKey((value) => value + 1)}>Reload catalogue</button>
            </div>}
            {!productsLoading && !productsError && products.length === 0 && (
              <div className="catalogue-message">There are no products in the catalogue. Add inventory before creating an order.</div>
            )}
            {!productsLoading && !productsError && products.length > 0 && (
              <form className="order-form" onSubmit={submitOrder}>
                <div className="form-lines-heading"><h3>Order items</h3><span>{orderLines.length} {orderLines.length === 1 ? "line" : "lines"}</span></div>
                {orderLines.map((line, index) => (
                  <div className="order-form-line" key={index}>
                    <label className="form-field product-select"><span>PRODUCT</span>
                      <select value={line.productId} required onChange={(event) => updateOrderLine(index, "productId", event.target.value)}>
                        <option value="">Select a product</option>
                        {products.map((product) => (
                          <option key={product.id} value={product.id} disabled={product.available_quantity <= 0 || orderLines.some((other, otherIndex) => otherIndex !== index && other.productId === String(product.id))}>
                            {product.name} · {euro.format(Number(product.unit_price))} · {product.available_quantity} available
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="form-field quantity-field"><span>QUANTITY</span>
                      <input type="number" min="1" max="100000" step="1" required value={line.quantity}
                        onChange={(event) => updateOrderLine(index, "quantity", event.target.value)} />
                    </label>
                    <button className="remove-line-button" type="button" disabled={orderLines.length === 1}
                      onClick={() => setOrderLines((current) => current.filter((_, lineIndex) => lineIndex !== index))}>Remove</button>
                  </div>
                ))}
                <button className="add-line-button" type="button" onClick={() => setOrderLines((current) => [...current, { productId: "", quantity: "1" }])}>+ Add another product</button>
                {orderSubmitError && <div className="catalogue-message error-message" role="alert">{orderSubmitError}</div>}
                <div className="order-form-footer">
                  <p>Final stock availability is checked by the backend during the database transaction.</p>
                  <button className="submit-order-button" type="submit" disabled={submittingOrder || products.length === 0}>
                    {submittingOrder ? "Creating order…" : "Create order"}
                  </button>
                </div>
              </form>
            )}
          </section>
        ) : activeView === "orders" ? (
          <section className="orders-view">
            <div className="section-heading catalogue-heading">
              <div><span className="eyebrow">ORDER MANAGEMENT / HISTORY</span><h2>Order history</h2>
                <p className="section-description">Orders are listed newest first. Processing status is recorded separately by the background worker.</p>
              </div>
              <button className="refresh-button" type="button" onClick={refreshOrders}>Refresh orders</button>
            </div>
            {createdOrderNotice && <div className="catalogue-message success-message" role="status">{createdOrderNotice}</div>}
            {ordersLoading && <div className="catalogue-message">Loading order history…</div>}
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
                <div className="detail-actions"><button className="refresh-button" type="button" onClick={() => { setDetailRefreshKey((value) => value + 1); refreshOrders(); }}>Refresh processing</button>
                  <button className="refresh-button" type="button" onClick={() => setSelectedOrderId(null)}>Close detail</button></div>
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
              <div className="welcome-copy"><span className="eyebrow accent">{currentUser.role === "ADMIN" ? "EVENT-DRIVEN ORDER PROCESSING" : "YOUR CUSTOMER WORKSPACE"}</span>
                <h2>{currentUser.role === "ADMIN" ? "One clear view of your order operations." : "Your orders, from placement to processing."}</h2>
                <p>{currentUser.role === "ADMIN"
                  ? "Monitor orders across customers, inventory reservations, and asynchronous processing."
                  : "Browse the catalogue, place orders, and follow each order as background processing completes."}</p>
              </div>
              <div className="flow-graphic" aria-hidden="true"><span className="flow-node">ORDER</span><span className="flow-line" />
                <span className="flow-node highlighted">EVENT</span><span className="flow-line" /><span className="flow-node">WORKER</span>
              </div>
            </section>
            <section className="section-heading"><div><span className="eyebrow">YOUR WORKSPACE</span><h2>{currentUser.role === "ADMIN" ? "Operations at a glance" : "Your order activity"}</h2></div>
              <span className="coming-soon">LIVE API SUMMARY</span></section>
            {ordersError ? <div className="catalogue-message error-message" role="alert">{ordersError}</div> :
              ordersLoading ? <div className="catalogue-message">Loading recent order activity…</div> : <>
                <section className="summary-grid">
                  <article className="summary-card"><span className="module-index">01 / ORDERS</span><strong>{ordersTotal.toLocaleString("en-DE")}</strong><span>{currentUser.role === "ADMIN" ? "Total orders recorded" : "Orders you have placed"}</span></article>
                  <article className="summary-card"><span className="module-index">02 / PROCESSED</span><strong>{processedOnPage}</strong><span>Processed in latest {orders.length} orders</span></article>
                  <article className="summary-card"><span className="module-index">03 / PENDING</span><strong>{pendingOnPage}</strong><span>Awaiting worker result in latest {orders.length}</span></article>
                </section>
                <section className="section-heading"><div><span className="eyebrow">LATEST ACTIVITY</span><h2>{currentUser.role === "ADMIN" ? "Recent orders" : "Your recent orders"}</h2></div>
                  <div><button className="text-action" type="button" onClick={refreshOrders}>Refresh activity</button>
                <button className="text-action" type="button" onClick={openOrders}>View all orders →</button></div></section>
                {orders.length === 0 ? <div className="catalogue-message">{currentUser.role === "ADMIN" ? "No orders yet. Create an order to see activity here." : "You have not placed an order yet. Browse products to get started."}</div> :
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
            <section className="section-heading"><div><span className="eyebrow">INVENTORY</span><h2>{currentUser.role === "ADMIN" ? "Product availability" : "Browse the catalogue"}</h2></div>
              <div><button className="text-action" type="button" onClick={() => setActiveView("products")}>Open catalogue →</button>
                <button className="text-action" type="button" onClick={() => setActiveView("create")}>Create order →</button></div></section>
          </>
        )}

        <footer className="page-footer"><span>FLOWFORGE · EVENT-DRIVEN ORDER PROCESSING</span><span>PHASE 5 · AUTHENTICATED</span></footer>
      </main>
    </div>
  );
}

export default App;

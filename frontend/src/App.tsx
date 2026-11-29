import { useEffect, useState } from "react";

type Product = {
  id: number;
  sku: string;
  name: string;
  unit_price: string;
  available_quantity: number;
};

type View = "overview" | "orders" | "products";

const API_BASE_URL = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000";

const navigation: { label: string; number: string; view: View }[] = [
  { label: "Overview", number: "01", view: "overview" },
  { label: "Orders", number: "02", view: "orders" },
  { label: "Products", number: "03", view: "products" },
];

const euro = new Intl.NumberFormat("en-DE", {
  style: "currency",
  currency: "EUR",
});

function App() {
  const [activeView, setActiveView] = useState<View>("overview");
  const [products, setProducts] = useState<Product[]>([]);
  const [productsLoading, setProductsLoading] = useState(false);
  const [productsError, setProductsError] = useState("");

  useEffect(() => {
    if (activeView !== "products") return;

    const controller = new AbortController();
    async function loadProducts() {
      setProductsLoading(true);
      setProductsError("");
      try {
        const response = await fetch(`${API_BASE_URL}/api/v1/products`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error(`The catalogue request failed (HTTP ${response.status}).`);
        }
        const data: Product[] = await response.json();
        setProducts(data);
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return;
        setProductsError(
          error instanceof Error ? error.message : "Unable to load the product catalogue.",
        );
      } finally {
        if (!controller.signal.aborted) setProductsLoading(false);
      }
    }

    void loadProducts();
    return () => controller.abort();
  }, [activeView]);

  const pageTitle = navigation.find((item) => item.view === activeView)?.label ?? "Overview";

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="FlowForge home" onClick={(event) => {
          event.preventDefault();
          setActiveView("overview");
        }}>
          <span className="brand-mark">F</span>
          <span>
            <strong>FlowForge</strong>
            <small>ORDER OPERATIONS</small>
          </span>
        </a>

        <div className="sidebar-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {navigation.map((item) => (
            <button
              className={activeView === item.view ? "nav-link active" : "nav-link"}
              key={item.number}
              onClick={() => setActiveView(item.view)}
              type="button"
            >
              <span className="nav-indicator" />
              {item.label}
            </button>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="status-dot" />
          API integration in progress
        </div>
      </aside>

      <main className="main-content" id="workspace">
        <header className="topbar">
          <div>
            <span className="eyebrow">OPERATIONS / WORKSPACE</span>
            <h1>{pageTitle}</h1>
          </div>
          <div className="environment">
            <span className="environment-dot" />
            DEVELOPMENT
          </div>
        </header>

        {activeView === "products" ? (
          <section className="catalogue">
            <div className="section-heading catalogue-heading">
              <div>
                <span className="eyebrow">INVENTORY / CATALOGUE</span>
                <h2>Products</h2>
                <p className="section-description">
                  Live product and available-stock information from the FlowForge API.
                </p>
              </div>
              <button
                className="refresh-button"
                onClick={() => setActiveView("overview")}
                type="button"
              >
                Back to overview
              </button>
            </div>

            {productsLoading && <div className="catalogue-message">Loading product catalogue…</div>}
            {productsError && (
              <div className="catalogue-message error-message" role="alert">
                <strong>Could not load products</strong>
                <span>{productsError}</span>
                <button type="button" onClick={() => setActiveView("overview")}>
                  Return to overview
                </button>
              </div>
            )}
            {!productsLoading && !productsError && products.length === 0 && (
              <div className="catalogue-message">
                No products are currently available in the catalogue.
              </div>
            )}
            {!productsLoading && !productsError && products.length > 0 && (
              <>
                <div className="catalogue-summary">
                  <span>{products.length} {products.length === 1 ? "product" : "products"}</span>
                  <span>Read-only inventory</span>
                </div>
                <div className="product-table-wrap">
                  <table className="product-table">
                    <thead>
                      <tr>
                        <th>PRODUCT</th>
                        <th>SKU</th>
                        <th>UNIT PRICE</th>
                        <th>AVAILABLE</th>
                      </tr>
                    </thead>
                    <tbody>
                      {products.map((product) => (
                        <tr key={product.id}>
                          <td>
                            <span className="product-name">{product.name}</span>
                            <span className="product-id">ID / {product.id}</span>
                          </td>
                          <td className="sku-cell">{product.sku}</td>
                          <td className="price-cell">{euro.format(Number(product.unit_price))}</td>
                          <td>
                            <span className={product.available_quantity > 0 ? "stock-pill" : "stock-pill out-of-stock"}>
                              {product.available_quantity.toLocaleString("en-DE")} units
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        ) : activeView === "overview" ? (
          <>
            <section className="welcome-panel">
              <div className="welcome-copy">
                <span className="eyebrow accent">EVENT-DRIVEN ORDER PROCESSING</span>
                <h2>One clear view of your order operations.</h2>
                <p>
                  Monitor orders, inventory reservations, and asynchronous
                  processing from one workspace.
                </p>
              </div>
              <div className="flow-graphic" aria-hidden="true">
                <span className="flow-node">ORDER</span>
                <span className="flow-line" />
                <span className="flow-node highlighted">EVENT</span>
                <span className="flow-line" />
                <span className="flow-node">WORKER</span>
              </div>
            </section>

            <section className="section-heading">
              <div>
                <span className="eyebrow">YOUR WORKSPACE</span>
                <h2>Operations at a glance</h2>
              </div>
              <span className="coming-soon">MORE LIVE METRICS IN PROGRESS</span>
            </section>

            <section className="empty-grid" aria-label="Dashboard modules">
              <article className="module-card">
                <span className="module-index">01 / ORDERS</span>
                <h3>Order activity</h3>
                <p>Order counts and recent activity will appear here once connected.</p>
                <span className="module-state">Order API integration planned</span>
              </article>
              <article className="module-card">
                <span className="module-index">02 / INVENTORY</span>
                <h3>Product availability</h3>
                <p>Browse the live product catalogue and current available quantities.</p>
                <button className="text-action" onClick={() => setActiveView("products")} type="button">
                  Open product catalogue →
                </button>
              </article>
              <article className="module-card">
                <span className="module-index">03 / PROCESSING</span>
                <h3>Event processing</h3>
                <p>See when an order has a persisted downstream processing result.</p>
                <span className="module-state">Processing visibility planned</span>
              </article>
            </section>
          </>
        ) : (
          <div className="catalogue-message">
            Order history will be connected in the next API checkpoint.
          </div>
        )}

        <footer className="page-footer">
          <span>FLOWFORGE · EVENT-DRIVEN ORDER PROCESSING</span>
          <span>PHASE 4 · FOUNDATION</span>
        </footer>
      </main>
    </div>
  );
}

export default App;

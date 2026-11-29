const navigation = [
  { label: "Overview", number: "01" },
  { label: "Orders", number: "02" },
  { label: "Products", number: "03" },
];

function App() {
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <a className="brand" href="/" aria-label="FlowForge home">
          <span className="brand-mark">F</span>
          <span>
            <strong>FlowForge</strong>
            <small>ORDER OPERATIONS</small>
          </span>
        </a>

        <div className="sidebar-label">WORKSPACE</div>
        <nav aria-label="Main navigation">
          {navigation.map((item, index) => (
            <a
              className={index === 0 ? "nav-link active" : "nav-link"}
              href="#workspace"
              key={item.number}
            >
              <span className="nav-indicator" />
              {item.label}
            </a>
          ))}
        </nav>

        <div className="sidebar-footer">
          <span className="status-dot" />
          Backend integration pending
        </div>
      </aside>

      <main className="main-content" id="workspace">
        <header className="topbar">
          <div>
            <span className="eyebrow">OPERATIONS / WORKSPACE</span>
            <h1>Overview</h1>
          </div>
          <div className="environment">
            <span className="environment-dot" />
            DEVELOPMENT
          </div>
        </header>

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
          <span className="coming-soon">CONNECTING TO API IN NEXT CHECKPOINT</span>
        </section>

        <section className="empty-grid" aria-label="Dashboard modules">
          <article className="module-card">
            <span className="module-index">01 / ORDERS</span>
            <h3>Order activity</h3>
            <p>Order counts and recent activity will appear here once connected.</p>
            <span className="module-state">Awaiting API integration</span>
          </article>
          <article className="module-card">
            <span className="module-index">02 / INVENTORY</span>
            <h3>Product availability</h3>
            <p>Browse products and current available quantities.</p>
            <span className="module-state">Read-only catalogue planned</span>
          </article>
          <article className="module-card">
            <span className="module-index">03 / PROCESSING</span>
            <h3>Event processing</h3>
            <p>See when an order has a persisted downstream processing result.</p>
            <span className="module-state">Status visibility planned</span>
          </article>
        </section>

        <footer className="page-footer">
          <span>FLOWFORGE · EVENT-DRIVEN ORDER PROCESSING</span>
          <span>PHASE 4 · FOUNDATION</span>
        </footer>
      </main>
    </div>
  );
}

export default App;

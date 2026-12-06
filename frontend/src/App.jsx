import { useState, useEffect, useMemo, useRef } from "react";

// ── CONFIG ──────────────────────────────────────────────────────────────────
// Résolution de l'API :
//   1. VITE_API_URL si défini (override explicite)
//   2. localhost direct en dev (accès http://localhost:5173)
//   3. sinon, derrière Traefik : même origine + préfixe /crypto-tracker-api
//      (Traefik strip le préfixe et proxifie vers le backend :8000)
// Démo (VITE_DEMO) : base fictive ; les boutons qui appellent des API réelles sont désactivés
const DEMO = Boolean(import.meta.env.VITE_DEMO);

const API_BASE =
  import.meta.env.VITE_API_URL ||
  (window.location.hostname === "localhost"
    ? "http://localhost:8000"
    : `${window.location.origin}/crypto-tracker-api`);

const CHAIN_COLORS = {
  ethereum: "#627EEA",
  polygon:  "#8247E5",
  gnosis:   "#04795B",
  binance:  "#F0B90B",
  bitcoin:  "#F7931A",
};

const EXPLORERS = {
  ethereum: "https://etherscan.io/tx/",
  polygon:  "https://polygonscan.com/tx/",
  gnosis:   "https://gnosisscan.io/tx/",
  bitcoin:  "https://mempool.space/tx/",
};

function ExplorerLink({ hash, chain, short = true }) {
  const base = EXPLORERS[chain];
  const display = short ? `${hash.slice(0, 10)}…${hash.slice(-6)}` : hash;
  if (!base) return <code style={{ color: "#cbd5e1" }}>{display}</code>;
  return (
    <a
      href={`${base}${hash}`}
      target="_blank"
      rel="noopener noreferrer"
      style={{ color: "#818cf8", fontFamily: "monospace", textDecoration: "none", borderBottom: "1px dotted #4f46e5" }}
      title={hash}
    >
      {display}
    </a>
  );
}

const TYPE_LABELS = {
  swap:                 "Swap",
  trade:                "Trade",
  transfer:             "Transfer",
  deposit:              "Dépôt",
  withdrawal:           "Retrait",
  contract_interaction: "Contract",
  approval:             "Approval",
  other:                "Autre",
};

// ── COMPOSANTS DE BASE ──────────────────────────────────────────────────────

function Badge({ label, color }) {
  return (
    <span style={{
      display: "inline-block",
      padding: "2px 8px",
      borderRadius: 4,
      fontSize: 11,
      fontWeight: 600,
      letterSpacing: "0.03em",
      backgroundColor: color + "22",
      color: color,
      border: `1px solid ${color}44`,
    }}>
      {label}
    </span>
  );
}

function DirectionArrow({ direction }) {
  const cfg = {
    in:   { symbol: "↓", color: "#22c55e" },
    out:  { symbol: "↑", color: "#ef4444" },
    self: { symbol: "↔", color: "#94a3b8" },
  }[direction] || { symbol: "?", color: "#94a3b8" };
  return <span style={{ color: cfg.color, fontWeight: 700 }}>{cfg.symbol}</span>;
}

function TxRow({ tx, onExpand, expanded }) {
  const [detail, setDetail] = useState(null);
  const chainColor = CHAIN_COLORS[tx.source] || "#94a3b8";
  const date = new Date(tx.timestamp_utc).toLocaleString("fr-FR", {
    day: "2-digit", month: "2-digit", year: "2-digit",
    hour: "2-digit", minute: "2-digit",
  });

  useEffect(() => {
    if (expanded && !detail) {
      fetch(`${API_BASE}/transactions/${tx.id}`)
        .then(r => r.json())
        .then(setDetail);
    }
  }, [expanded]);

  return (
    <>
      <tr
        onClick={() => onExpand(tx.id)}
        style={{
          cursor: "pointer",
          borderBottom: "1px solid #1e293b",
          transition: "background 0.1s",
        }}
        onMouseEnter={e => e.currentTarget.style.background = "#0f172a"}
        onMouseLeave={e => e.currentTarget.style.background = "transparent"}
      >
        <td style={{ padding: "10px 12px", color: "#64748b", fontSize: 12 }}>
          <span style={{ color: "#334155", fontSize: 10, marginRight: 6, fontFamily: "monospace" }}>#{tx.id}</span>
          {date}
        </td>
        <td style={{ padding: "10px 12px" }}>
          <Badge label={tx.source} color={chainColor} />
          {tx.wallet_address && (
            <span style={{ color: "#334155", fontSize: 10, marginLeft: 6, fontFamily: "monospace" }}>
              {tx.wallet_address.slice(0, 6)}…{tx.wallet_address.slice(-4)}
            </span>
          )}
        </td>
        <td style={{ padding: "10px 12px" }}>
          <Badge label={TYPE_LABELS[tx.tx_type] || tx.tx_type} color="#475569" />
        </td>
        <td style={{ padding: "10px 12px", textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
          {tx.swap ? (
            <span style={{ fontFamily: "monospace", fontSize: 12 }}>
              <span style={{ color: "#ef4444" }}>
                {Number(tx.swap.amount_in_decimal).toFixed(4)} {tx.swap.token_in_symbol}
              </span>
              <span style={{ color: "#475569", margin: "0 4px" }}>→</span>
              <span style={{ color: "#22c55e" }}>
                {Number(tx.swap.amount_out_decimal).toFixed(4)} {tx.swap.token_out_symbol}
              </span>
            </span>
          ) : (
            <>
              <DirectionArrow direction={tx.direction} />
              {" "}
              <span style={{ color: "#e2e8f0", fontFamily: "monospace" }}>
                {tx.value_decimal != null ? Number(tx.value_decimal).toFixed(6) : "—"}
              </span>
              {" "}
              <span style={{ color: "#64748b", fontSize: 12 }}>{tx.asset || ""}</span>
            </>
          )}
          {tx.trade && (
            <div style={{ marginTop: 3, display: "flex", gap: 4, justifyContent: "flex-end", flexWrap: "wrap" }}>
              {tx.trade.eur != null && (
                <span style={{ fontSize: 10, background: "#1e3a5f", color: "#60a5fa", borderRadius: 4, padding: "1px 5px", fontFamily: "monospace" }}>
                  €{Number(tx.trade.eur).toFixed(2)}
                </span>
              )}
              {tx.trade.usd != null && tx.trade.quote_asset !== "EUR" && (
                <span style={{ fontSize: 10, background: "#1a3a2a", color: "#4ade80", borderRadius: 4, padding: "1px 5px", fontFamily: "monospace" }}>
                  ${Number(tx.trade.usd).toFixed(2)}
                </span>
              )}
              {tx.trade.eur == null && tx.trade.usd == null && tx.trade.quote_qty != null && (
                <span style={{ fontSize: 10, background: "#2a1f3a", color: "#a78bfa", borderRadius: 4, padding: "1px 5px", fontFamily: "monospace" }}>
                  {Number(tx.trade.quote_qty).toFixed(2)} {tx.trade.quote_asset}
                </span>
              )}
            </div>
          )}
        </td>
        <td style={{ padding: "10px 12px", color: "#64748b", fontSize: 12 }}>
          {tx.fee != null ? `${Number(tx.fee).toFixed(6)} ${tx.fee_asset || ""}` : "—"}
        </td>
        <td style={{ padding: "10px 12px" }}>
          <span style={{
            color: tx.status === "success" ? "#22c55e" : "#ef4444",
            fontSize: 11,
          }}>
            {tx.status === "success" ? "✓" : "✗"}
          </span>
        </td>
      </tr>
      {expanded && (
        <tr style={{ background: "#0a0f1a" }}>
          <td colSpan={6} style={{ padding: "12px 24px" }}>
            <TxDetail tx={detail || tx} />
          </td>
        </tr>
      )}
    </>
  );
}

function TxDetail({ tx }) {
  const [crossChain, setCrossChain] = useState(null);
  const shortHash = (h) => h ? `${h.slice(0, 10)}…${h.slice(-6)}` : "—";

  useEffect(() => {
    if (tx.id) {
      fetch(`${API_BASE}/transactions/${tx.id}/cross-chain`)
        .then(r => r.json())
        .then(data => { if (data) setCrossChain(data); });
    }
  }, [tx.id]);

  const Field = ({ label, children }) => (
    <div>
      <div style={{ color: "#475569", fontSize: 10, marginBottom: 3, textTransform: "uppercase", letterSpacing: "0.05em" }}>{label}</div>
      <div style={{ color: "#cbd5e1" }}>{children}</div>
    </div>
  );

  return (
    <div style={{ fontSize: 12, color: "#94a3b8", display: "flex", flexDirection: "column", gap: 16 }}>
      {/* Ligne 1 : identifiants + adresses */}
      <div style={{ display: "flex", gap: 32, flexWrap: "wrap" }}>
        <Field label="Hash / Order ID">
          {tx.tx_hash
            ? <ExplorerLink hash={tx.tx_hash} chain={tx.chain} />
            : <code>{tx.order_id || "—"}</code>}
        </Field>
        <Field label="From">
          <code>{shortHash(tx.from_address)}</code>
        </Field>
        <Field label="To">
          <code>{shortHash(tx.to_address)}</code>
        </Field>
        {tx.wallet_address && (
          <Field label="Wallet">
            <code>{shortHash(tx.wallet_address)}</code>
          </Field>
        )}
      </div>

      {/* Ligne 2 : montants + token */}
      <div style={{ display: "flex", gap: 32, flexWrap: "wrap" }}>
        {tx.value_decimal != null && (
          <Field label="Montant">
            <span style={{ fontFamily: "monospace" }}>{Number(tx.value_decimal).toFixed(8)} {tx.asset}</span>
          </Field>
        )}
        {tx.token_address && (
          <Field label="Token contract">
            <code>{shortHash(tx.token_address)}</code>
          </Field>
        )}
        {tx.fee != null && (
          <Field label="Fee">
            <span style={{ fontFamily: "monospace" }}>{Number(tx.fee).toFixed(8)} {tx.fee_asset}</span>
          </Field>
        )}
        {tx.fee_usd != null && (
          <Field label="Fee USD">
            <span style={{ fontFamily: "monospace" }}>${Number(tx.fee_usd).toFixed(4)}</span>
          </Field>
        )}
      </div>

      {/* Swap */}
      {tx.swap && (
        <div style={{ display: "flex", gap: 32, flexWrap: "wrap", padding: "10px 14px", background: "#0f172a", borderRadius: 8, border: "1px solid #1e293b" }}>
          <Field label="Swap in">
            <span style={{ color: "#ef4444", fontFamily: "monospace" }}>{Number(tx.swap.amount_in_decimal).toFixed(6)} {tx.swap.token_in_symbol}</span>
          </Field>
          <Field label="Swap out">
            <span style={{ color: "#22c55e", fontFamily: "monospace" }}>{Number(tx.swap.amount_out_decimal).toFixed(6)} {tx.swap.token_out_symbol}</span>
          </Field>
          <Field label="Rate">
            <span style={{ fontFamily: "monospace" }}>{Number(tx.swap.rate).toFixed(6)}</span>
          </Field>
          {tx.swap.router_label && (
            <Field label="Router">
              <span style={{ color: "#8247E5" }}>{tx.swap.router_label}</span>
            </Field>
          )}
        </div>
      )}

      {/* Trade Binance */}
      {tx.trade && (
        <div style={{ display: "flex", gap: 32, flexWrap: "wrap", padding: "10px 14px", background: "#0f172a", borderRadius: 8, border: "1px solid #1e3a5f" }}>
          <Field label="Pair">{tx.trade.pair}</Field>
          <Field label="Side">
            <span style={{ color: tx.trade.side === "BUY" ? "#22c55e" : "#ef4444" }}>{tx.trade.side}</span>
          </Field>
          <Field label="Quantité">
            <span style={{ fontFamily: "monospace" }}>{Number(tx.trade.qty).toFixed(8)}</span>
          </Field>
          <Field label="Prix unitaire">
            <span style={{ fontFamily: "monospace" }}>{Number(tx.trade.price).toFixed(2)} {tx.trade.quote_asset}</span>
          </Field>
          <Field label="Total payé">
            <span style={{ fontFamily: "monospace" }}>{Number(tx.trade.quote_qty).toFixed(2)} {tx.trade.quote_asset}</span>
          </Field>
          {tx.trade.eur != null && (
            <Field label="Valeur EUR">
              <span style={{ color: "#60a5fa", fontFamily: "monospace" }}>€{Number(tx.trade.eur).toFixed(2)}</span>
            </Field>
          )}
          {tx.trade.usd != null && tx.trade.quote_asset !== "EUR" && (
            <Field label="Valeur USD">
              <span style={{ color: "#4ade80", fontFamily: "monospace" }}>${Number(tx.trade.usd).toFixed(2)}</span>
            </Field>
          )}
        </div>
      )}

      {/* Cross-chain link */}
      {crossChain && (
        <div style={{ padding: "10px 14px", background: "#0a0f1a", borderRadius: 8, border: "1px solid #4f46e544" }}>
          <div style={{ color: "#818cf8", fontSize: 10, marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Bridge cross-chain · {crossChain.bridge} · {crossChain.confidence} confidence · Δ{Math.round(crossChain.time_delta_s / 60)} min
          </div>
          <div style={{ display: "flex", gap: 32, flexWrap: "wrap", fontSize: 12 }}>
            <div>
              <div style={{ color: "#475569", fontSize: 10, marginBottom: 3 }}>Tx liée ({crossChain.source})</div>
              <ExplorerLink hash={crossChain.tx_hash} chain={crossChain.chain || crossChain.source} />
            </div>
            <div>
              <div style={{ color: "#475569", fontSize: 10, marginBottom: 3 }}>Date</div>
              <span style={{ color: "#94a3b8" }}>{new Date(crossChain.timestamp_utc).toLocaleString("fr-FR")}</span>
            </div>
            <div>
              <div style={{ color: "#475569", fontSize: 10, marginBottom: 3 }}>Montant</div>
              <span style={{ color: crossChain.direction === "in" ? "#22c55e" : "#ef4444", fontFamily: "monospace" }}>
                {crossChain.direction === "in" ? "↓" : "↑"} {Number(crossChain.value_decimal).toFixed(8)} {crossChain.asset}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Contracts */}
      {tx.contracts && tx.contracts.length > 0 && (
        <div>
          <div style={{ color: "#475569", fontSize: 10, marginBottom: 6, textTransform: "uppercase", letterSpacing: "0.05em" }}>Contracts</div>
          <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            {tx.contracts.map((c, i) => (
              <div key={i} style={{ display: "flex", gap: 12, alignItems: "center" }}>
                <Badge label={c.role} color="#475569" />
                <code style={{ color: "#cbd5e1" }}>{shortHash(c.address)}</code>
                {c.label && <span style={{ color: "#64748b" }}>{c.label}</span>}
                {c.contract_type && <Badge label={c.contract_type} color="#334155" />}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── FILTRES ─────────────────────────────────────────────────────────────────

function Filters({ filters, onChange, wallets }) {
  const shortAddr = (a) => a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "";
  return (
    <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 24 }}>
      <FilterGroup
        label="Source"
        options={["all", ...Object.keys(CHAIN_COLORS)]}
        value={filters.source}
        onChange={v => onChange({ ...filters, source: v })}
        colors={CHAIN_COLORS}
      />
      <FilterGroup
        label="Type"
        options={["all", ...Object.keys(TYPE_LABELS)]}
        value={filters.type}
        onChange={v => onChange({ ...filters, type: v })}
        labelMap={TYPE_LABELS}
      />
      {wallets.length > 1 && (
        <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
          <span style={{ color: "#475569", fontSize: 11, marginRight: 4 }}>Wallet</span>
          {["all", ...wallets].map(w => (
            <button
              key={w}
              onClick={() => onChange({ ...filters, wallet: w })}
              style={{
                padding: "4px 10px",
                borderRadius: 5,
                border: "1px solid",
                borderColor: filters.wallet === w ? "#4f46e5" : "#1e293b",
                background: filters.wallet === w ? "#4f46e522" : "transparent",
                color: filters.wallet === w ? "#818cf8" : "#64748b",
                fontSize: 11,
                cursor: "pointer",
                fontWeight: filters.wallet === w ? 600 : 400,
                fontFamily: "monospace",
              }}
            >
              {w === "all" ? "Tout" : shortAddr(w)}
            </button>
          ))}
        </div>
      )}
      <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="text"
          placeholder="Rechercher hash, asset…"
          value={filters.search}
          onChange={e => onChange({ ...filters, search: e.target.value })}
          style={{
            background: "#0f172a",
            border: "1px solid #1e293b",
            borderRadius: 6,
            padding: "6px 12px",
            color: "#e2e8f0",
            fontSize: 13,
            outline: "none",
            width: 220,
          }}
        />
      </div>
    </div>
  );
}

function FilterGroup({ label, options, value, onChange, colors = {}, labelMap = {} }) {
  return (
    <div style={{ display: "flex", gap: 4, alignItems: "center" }}>
      <span style={{ color: "#475569", fontSize: 11, marginRight: 4 }}>{label}</span>
      {options.map(opt => (
        <button
          key={opt}
          onClick={() => onChange(opt)}
          style={{
            padding: "4px 10px",
            borderRadius: 5,
            border: "1px solid",
            borderColor: value === opt ? (colors[opt] || "#4f46e5") : "#1e293b",
            background: value === opt ? ((colors[opt] || "#4f46e5") + "22") : "transparent",
            color: value === opt ? (colors[opt] || "#818cf8") : "#64748b",
            fontSize: 11,
            cursor: "pointer",
            fontWeight: value === opt ? 600 : 400,
          }}
        >
          {opt === "all" ? "Tout" : (labelMap[opt] || opt)}
        </button>
      ))}
    </div>
  );
}

// ── STATS ────────────────────────────────────────────────────────────────────

function StatCard({ label, value, sub }) {
  return (
    <div style={{
      background: "#0f172a",
      border: "1px solid #1e293b",
      borderRadius: 10,
      padding: "16px 20px",
      minWidth: 140,
    }}>
      <div style={{ color: "#475569", fontSize: 11, marginBottom: 6 }}>{label}</div>
      <div style={{ color: "#e2e8f0", fontSize: 22, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{value}</div>
      {sub && <div style={{ color: "#64748b", fontSize: 11, marginTop: 4 }}>{sub}</div>}
    </div>
  );
}

function PaginationBtn({ label, onClick, active, disabled }) {
  return (
    <button onClick={onClick} disabled={disabled} style={{
      padding: "4px 10px", borderRadius: 5, border: "1px solid",
      borderColor: active ? "#4f46e5" : "#1e293b",
      background: active ? "#4f46e522" : "transparent",
      color: disabled ? "#1e293b" : active ? "#818cf8" : "#475569",
      cursor: disabled ? "default" : "pointer",
      fontSize: 12, fontFamily: "inherit",
    }}>{label}</button>
  );
}

function buildPageRange(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [];
  pages.push(1);
  if (current > 3) pages.push("…");
  for (let p = Math.max(2, current - 1); p <= Math.min(total - 1, current + 1); p++) pages.push(p);
  if (current < total - 2) pages.push("…");
  pages.push(total);
  return pages;
}

// ── APP ──────────────────────────────────────────────────────────────────────

const TH_STYLE = (right) => ({
  padding: "8px 12px",
  textAlign: right ? "right" : "left",
  color: "#475569", fontSize: 11, fontWeight: 600, letterSpacing: "0.05em",
});
const TD = (extra = {}) => ({ padding: "8px 12px", fontFamily: "monospace", ...extra });

function BtcCostBasis({ data: propData } = {}) {
  const [fetched, setFetched] = useState(null);

  useEffect(() => {
    if (!propData) {
      fetch(`${API_BASE}/stats/btc-cost-basis`)
        .then(r => r.json())
        .then(setFetched);
    }
  }, [propData]);

  const data = propData || fetched;
  if (!data) return null;

  const { binance, bridge, onchain = [], total_btc, total_eur, avg_price_eur } = data;
  const totalTrades = binance.length + bridge.length + onchain.length;

  const SectionHeader = ({ label, btc, eur }) => (
    <tr style={{ background: "#0d1625", borderBottom: "1px solid #1e293b", borderTop: "1px solid #1e293b" }}>
      <td colSpan={2} style={{ padding: "6px 12px", color: "#64748b", fontSize: 11, fontWeight: 600, letterSpacing: "0.06em", textTransform: "uppercase" }}>
        {label}
      </td>
      <td style={{ ...TD({ textAlign: "right", color: "#22c55e", fontSize: 11 }) }}>
        {btc.toFixed(6)}
      </td>
      <td />
      <td style={{ ...TD({ textAlign: "right", color: "#64748b", fontSize: 11 }) }}>
        {eur.toFixed(0)} €
      </td>
      <td />
    </tr>
  );

  return (
    <div style={{ marginTop: 40 }}>
      <h2 style={{ fontSize: 14, fontWeight: 600, color: "#94a3b8", marginBottom: 16, letterSpacing: "0.05em", textTransform: "uppercase" }}>
        Achats BTC — base de coût
      </h2>

      <div style={{ display: "flex", gap: 12, marginBottom: 20, flexWrap: "wrap" }}>
        <StatCard label="BTC accumulé" value={total_btc.toFixed(6)} sub="BTC" />
        <StatCard label="Total investi" value={`${total_eur.toFixed(0)} €`} />
        <StatCard label="Prix moyen" value={`${avg_price_eur.toFixed(0)} €`} sub="par BTC" />
        <StatCard label="Achats" value={totalTrades} sub={`${binance.length} Binance · ${bridge.length} bridge · ${onchain.length} on-chain`} />
      </div>

      <div style={{ overflowX: "auto", borderRadius: 10, border: "1px solid #1e293b" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #1e293b" }}>
              {[["Date", false], ["Source", false], ["BTC", true], ["Prix unitaire", true], ["Coût EUR", true], ["FX", false]].map(([h, r]) => (
                <th key={h} style={TH_STYLE(r)}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            <SectionHeader
              label="Binance"
              btc={binance.reduce((s, t) => s + t.qty, 0)}
              eur={binance.reduce((s, t) => s + (t.eur_value || 0), 0)}
            />
            {binance.map((t, i) => {
              const priceEur = t.quote_asset === "EUR" ? t.price : t.price * t.fx_rate;
              return (
                <tr key={`b${i}`} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={TD({ color: "#64748b" })}>{t.timestamp_utc.slice(0, 10)}</td>
                  <td style={{ padding: "8px 12px" }}><Badge label={t.pair} color={CHAIN_COLORS.bitcoin} /></td>
                  <td style={TD({ textAlign: "right", color: "#22c55e" })}>+{Number(t.qty).toFixed(6)}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0" })}>{priceEur.toFixed(0)} €</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{(t.eur_value || 0).toFixed(2)} €</td>
                  <td style={TD({ color: "#475569", fontSize: 11 })}>
                    {t.quote_asset === "EUR" ? "—" : `${t.quote_asset} × ${t.fx_rate?.toFixed(4)}`}
                  </td>
                </tr>
              );
            })}

            <SectionHeader
              label="Bridge (Symbiosis)"
              btc={bridge.reduce((s, t) => s + t.qty, 0)}
              eur={bridge.reduce((s, t) => s + (t.eur_value || 0), 0)}
            />
            {bridge.map((t, i) => {
              const priceEur = t.qty > 0 ? (t.eur_value || 0) / t.qty : 0;
              const isEur = ["EURE", "EUR", "XDAI"].includes(t.cost_asset?.toUpperCase());
              return (
                <tr key={`br${i}`} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={TD({ color: "#64748b" })}>{t.timestamp_utc.slice(0, 10)}</td>
                  <td style={{ padding: "8px 12px" }}><Badge label={`${t.bridge} / ${t.cost_asset}`} color="#6366f1" /></td>
                  <td style={TD({ textAlign: "right", color: "#22c55e" })}>+{Number(t.qty).toFixed(6)}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0" })}>{priceEur.toFixed(0)} €</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{(t.eur_value || 0).toFixed(2)} €</td>
                  <td style={TD({ color: "#475569", fontSize: 11 })}>
                    {isEur ? "—" : `${t.cost_asset} × ${t.fx_rate?.toFixed(4)}`}
                  </td>
                </tr>
              );
            })}
            <SectionHeader
              label="On-chain (swap)"
              btc={onchain.reduce((s, t) => s + t.qty, 0)}
              eur={onchain.reduce((s, t) => s + (t.eur_value || 0), 0)}
            />
            {onchain.map((t, i) => {
              const priceEur = t.qty > 0 ? (t.eur_value || 0) / t.qty : 0;
              return (
                <tr key={`oc${i}`} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={TD({ color: "#64748b" })}>{t.timestamp_utc.slice(0, 10)}</td>
                  <td style={{ padding: "8px 12px" }}>
                    <Badge label={`${t.cost_asset} → ${t.token_out_symbol}`} color="#0ea5e9" />
                    {t.note && <span style={{ marginLeft: 8, color: "#475569", fontSize: 11 }}>{t.note}</span>}
                  </td>
                  <td style={TD({ textAlign: "right", color: "#22c55e" })}>+{Number(t.qty).toFixed(6)}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0" })}>{priceEur.toFixed(0)} €</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{(t.eur_value || 0).toFixed(2)} €</td>
                  <td style={TD({ color: "#475569", fontSize: 11 })}>{`${t.cost_asset} × ${t.fx_rate?.toFixed(4)}`}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr style={{ background: "#0a0f1a", borderTop: "2px solid #1e293b" }}>
              <td colSpan={2} style={{ padding: "8px 12px", color: "#475569", fontSize: 11 }}>TOTAL</td>
              <td style={TD({ textAlign: "right", color: "#22c55e", fontWeight: 700 })}>{total_btc.toFixed(6)}</td>
              <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{avg_price_eur.toFixed(0)} €</td>
              <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 700 })}>{total_eur.toFixed(2)} €</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}

// ── GRAPHIQUE COURS BTC + ACHATS ────────────────────────────────────────────

// Couleurs validées (dataviz validate_palette, fond #0a0f1a, toutes paires) :
// jaune = Binance, violet = bridge, vert d'eau = swap on-chain
const PURCHASE_SOURCES = [
  { key: "binance", label: "Binance", color: "#c98500" },
  { key: "bridge", label: "Bridge", color: "#9085e9" },
  { key: "onchain", label: "On-chain", color: "#199e70" },
];
const DAY_MS = 86400000;
const fmtEur = v => `${Math.round(v).toLocaleString("fr-FR")} €`;
const fmtDate = ms => new Date(ms).toLocaleDateString("fr-FR", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

function BtcPriceChart({ cost }) {
  const [history, setHistory] = useState(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState(null);
  const boxRef = useRef(null);
  const ready = Boolean(history?.length && cost);

  useEffect(() => {
    fetch(`${API_BASE}/stats/btc-price-history`).then(r => r.json()).then(setHistory);
  }, []);

  useEffect(() => {
    if (!boxRef.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(boxRef.current);
    return () => ro.disconnect();
    // Le conteneur change quand les données arrivent (placeholder → graphique)
  }, [ready]);

  const purchases = useMemo(() => {
    if (!cost) return [];
    return PURCHASE_SOURCES.flatMap(src => (cost[src.key] || [])
      .filter(t => t.qty > 0 && t.eur_value)
      .map(t => ({
        ...src,
        t: Date.parse(t.timestamp_utc),
        qty: t.qty,
        eur: t.eur_value,
        price: t.eur_value / t.qty,
      })))
      .sort((a, b) => a.t - b.t);
  }, [cost]);

  const H = 320, M = { top: 16, right: 16, bottom: 28, left: 56 };

  const model = useMemo(() => {
    if (!ready || !purchases.length) return null;
    const x0 = purchases[0].t - 30 * DAY_MS;
    // Point au milieu du jour UTC : un achat tombe à côté de la bougie de son jour
    const line = history.map(d => ({ t: Date.parse(d.date) + DAY_MS / 2, v: d.close, high: d.high, low: d.low }))
      .filter(d => d.t >= x0);
    const byDay = Object.fromEntries(history.map(d => [d.date, d]));
    const x1 = Math.max(line[line.length - 1].t, purchases[purchases.length - 1].t);
    const maxV = Math.max(...line.map(d => d.v), ...purchases.map(p => p.price));
    const step = 20000;
    const yMax = Math.ceil(maxV * 1.05 / step) * step;
    const maxEur = Math.max(...purchases.map(p => p.eur));
    return { x0, x1, yMax, step, line, maxEur, byDay };
  }, [ready, history, purchases]);

  const innerW = Math.max(width - M.left - M.right, 100);
  const innerH = H - M.top - M.bottom;

  if (!model) {
    return <div ref={boxRef} style={{ height: H, color: "#475569", fontSize: 12 }}>{history ? "Pas de données de cours" : "Chargement du cours…"}</div>;
  }

  const { x0, x1, yMax, step, line, maxEur, byDay } = model;
  const sx = t => M.left + (t - x0) / (x1 - x0) * innerW;
  const sy = v => M.top + innerH - v / yMax * innerH;
  // Rayon ∝ √montant : la surface du point suit les euros investis
  const sr = eur => 4 + 7 * Math.sqrt(eur / maxEur);

  const path = line.map((d, i) => `${i ? "L" : "M"}${sx(d.t).toFixed(1)},${sy(d.v).toFixed(1)}`).join("");
  const yTicks = Array.from({ length: yMax / step + 1 }, (_, i) => i * step);
  const years = [];
  for (let y = new Date(x0).getUTCFullYear() + 1; Date.UTC(y, 0, 1) <= x1; y++) years.push(Date.UTC(y, 0, 1));
  const avg = cost.avg_price_eur;
  const last = line[line.length - 1];

  const onMove = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left, my = e.clientY - rect.top;
    // Un achat proche du curseur passe avant le cours du jour
    let best = null, bestD = 14;
    for (const p of purchases) {
      const d = Math.hypot(sx(p.t) - mx, sy(p.price) - my);
      if (d < Math.max(bestD, sr(p.eur) + 4) && (!best || d < bestD)) { best = p; bestD = d; }
    }
    if (best) return setHover({ kind: "buy", p: best, x: sx(best.t), y: sy(best.price) });
    if (mx < M.left || mx > M.left + innerW) return setHover(null);
    const t = x0 + (mx - M.left) / innerW * (x1 - x0);
    let lo = 0, hi = line.length - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (line[mid].t < t) lo = mid + 1; else hi = mid; }
    const d = lo > 0 && Math.abs(line[lo - 1].t - t) < Math.abs(line[lo].t - t) ? line[lo - 1] : line[lo];
    setHover({ kind: "day", d, x: sx(d.t), y: sy(d.v) });
  };

  const counts = Object.fromEntries(PURCHASE_SOURCES.map(s => [s.key, purchases.filter(p => p.key === s.key).length]));
  const legendItem = { display: "flex", alignItems: "center", gap: 6, color: "#94a3b8", fontSize: 11 };

  return (
    <div style={{ marginBottom: 32 }}>
      <h3 style={{ fontSize: 12, color: "#475569", marginBottom: 12, textTransform: "uppercase", letterSpacing: "0.05em" }}>
        Cours BTC et achats
      </h3>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 10 }}>
        <span style={legendItem}><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="#94a3b8" strokeWidth="2" /></svg>Cours BTC (€, clôture du jour)</span>
        <span style={legendItem}><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="#e2e8f0" strokeWidth="1.5" strokeDasharray="4 3" /></svg>Ton prix moyen</span>
        {PURCHASE_SOURCES.map(s => (
          <span key={s.key} style={legendItem}><svg width="10" height="10"><circle cx="5" cy="5" r="4.5" fill={s.color} /></svg>{s.label} ({counts[s.key]})</span>
        ))}
        <span style={{ ...legendItem, color: "#475569" }}>taille du point = montant investi</span>
      </div>
      <div ref={boxRef} style={{ position: "relative", background: "#0a0f1a", border: "1px solid #1e293b", borderRadius: 10 }}>
        <svg width={width} height={H} style={{ display: "block" }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
             role="img" aria-label={`Cours du bitcoin en euros et ${purchases.length} achats`}>
          {yTicks.map(v => (
            <g key={v}>
              <line x1={M.left} x2={M.left + innerW} y1={sy(v)} y2={sy(v)} stroke="#1e293b" strokeWidth="1" />
              <text x={M.left - 8} y={sy(v) + 4} textAnchor="end" fill="#475569" fontSize="10" fontFamily="monospace">{v ? `${v / 1000}k €` : "0"}</text>
            </g>
          ))}
          {years.map(t => (
            <text key={t} x={sx(t)} y={H - 8} textAnchor="middle" fill="#475569" fontSize="10" fontFamily="monospace">{new Date(t).getUTCFullYear()}</text>
          ))}
          <path d={path} fill="none" stroke="#94a3b8" strokeWidth="2" strokeLinejoin="round" />
          <line x1={M.left} x2={M.left + innerW} y1={sy(avg)} y2={sy(avg)} stroke="#e2e8f0" strokeWidth="1.5" strokeDasharray="4 3" opacity="0.8" />
          <text x={M.left + 6} y={sy(avg) - 6} fill="#e2e8f0" fontSize="11">Prix moyen {fmtEur(avg)}</text>
          <text x={sx(last.t) - 4} y={sy(last.v) + 18} textAnchor="end" fill="#e2e8f0" fontSize="11" fontWeight="600">{fmtEur(last.v)}</text>
          {hover?.kind === "day" && (
            <line x1={hover.x} x2={hover.x} y1={M.top} y2={M.top + innerH} stroke="#475569" strokeWidth="1" />
          )}
          {purchases.map((p, i) => (
            <circle key={i} cx={sx(p.t)} cy={sy(p.price)} r={sr(p.eur)} fill={p.color}
                    stroke="#0a0f1a" strokeWidth="2" opacity={hover?.kind === "buy" && hover.p !== p ? 0.45 : 1} />
          ))}
          {hover?.kind === "day" && <circle cx={hover.x} cy={hover.y} r="4" fill="#e2e8f0" stroke="#0a0f1a" strokeWidth="2" />}
        </svg>
        {hover && (
          <div style={{
            position: "absolute", pointerEvents: "none",
            left: Math.min(hover.x + 12, width - 200), top: Math.max(hover.y - 70, 4),
            background: "#0f172a", border: "1px solid #334155", borderRadius: 8,
            padding: "8px 10px", fontSize: 11, color: "#e2e8f0", minWidth: 170,
            fontVariantNumeric: "tabular-nums", boxShadow: "0 4px 12px #0008",
          }}>
            {hover.kind === "day" ? (
              <>
                <div style={{ color: "#64748b", marginBottom: 2 }}>{fmtDate(hover.d.t)}</div>
                <div style={{ fontWeight: 600 }}>{fmtEur(hover.d.v)} <span style={{ color: "#64748b", fontWeight: 400 }}>clôture</span></div>
                {hover.d.high != null && <div style={{ color: "#94a3b8" }}>du jour : {fmtEur(hover.d.low)} – {fmtEur(hover.d.high)}</div>}
                <div style={{ color: hover.d.v >= avg ? "#94a3b8" : "#64748b" }}>
                  {hover.d.v >= avg ? "+" : ""}{((hover.d.v / avg - 1) * 100).toFixed(0)} % vs ton prix moyen
                </div>
              </>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#64748b", marginBottom: 4 }}>
                  <svg width="8" height="8"><circle cx="4" cy="4" r="4" fill={hover.p.color} /></svg>
                  {hover.p.label} · {fmtDate(hover.p.t)}
                </div>
                <div style={{ fontWeight: 600 }}>+{hover.p.qty.toFixed(6)} BTC</div>
                <div>à {fmtEur(hover.p.price)} · {fmtEur(hover.p.eur)} investis</div>
                {(() => {
                  const day = byDay[new Date(hover.p.t).toISOString().slice(0, 10)];
                  if (!day || day.high == null) return null;
                  const inside = hover.p.price >= day.low && hover.p.price <= day.high;
                  return (
                    <div style={{ color: "#94a3b8", marginTop: 2 }}>
                      Fourchette du jour : {fmtEur(day.low)} – {fmtEur(day.high)}
                      {!inside && <div style={{ color: "#e2e8f0" }}>⚠ hors fourchette (frais ou taux de change)</div>}
                    </div>
                  );
                })()}
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ── PAGE RÉCAP BTC ──────────────────────────────────────────────────────────

function RecapPage() {
  const [holdings, setHoldings] = useState(null);
  const [cost, setCost] = useState(null);

  useEffect(() => {
    fetch(`${API_BASE}/stats/btc-holdings`).then(r => r.json()).then(setHoldings);
    fetch(`${API_BASE}/stats/btc-cost-basis`).then(r => r.json()).then(setCost);
  }, []);

  const pnlPct = (cost && holdings)
    ? ((holdings.total - cost.total_btc) / cost.total_btc * 100)
    : null;

  return (
    <div>
      <h2 style={{ fontSize: 14, fontWeight: 600, color: "#94a3b8", marginBottom: 20, letterSpacing: "0.05em", textTransform: "uppercase" }}>
        Récapitulatif BTC
      </h2>

      {/* Holdings */}
      <div style={{ marginBottom: 32 }}>
        <h3 style={{ fontSize: 12, color: "#475569", marginBottom: 12, textTransform: "uppercase", letterSpacing: "0.05em" }}>
          Holdings actuels
        </h3>
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <StatCard
            label="aEthWBTC (Aave)"
            value={holdings ? holdings.awbtc_aave.toFixed(6) : "…"}
            sub="BTC"
          />
          {holdings?.wbtc_wallet > 0 && (
            <StatCard
              label="WBTC (wallet)"
              value={holdings.wbtc_wallet.toFixed(6)}
              sub="BTC, pas encore sur Aave"
            />
          )}
          <StatCard
            label="BTC on-chain"
            value={holdings ? holdings.btc_onchain.toFixed(6) : "…"}
            sub="BTC"
          />
          <StatCard
            label="Total détenu"
            value={holdings ? holdings.total.toFixed(6) : "…"}
            sub="BTC"
          />
          {cost && holdings && (
            <StatCard
              label="vs. acquis"
              value={`${holdings.total >= cost.total_btc ? "+" : ""}${(holdings.total - cost.total_btc).toFixed(6)}`}
              sub={`${cost.total_btc.toFixed(6)} acquis`}
            />
          )}
        </div>
      </div>

      {/* Séparateur */}
      <div style={{ borderTop: "1px solid #1e293b", marginBottom: 32 }} />

      <BtcPriceChart cost={cost} />

      {/* Cost basis complet */}
      <BtcCostBasis data={cost} />
    </div>
  );
}

// ── PAGE ANNOTATIONS ────────────────────────────────────────────────────────

function AnnotateRow({ tx, onSaved }) {
  const [note, setNote] = useState(tx.note || "");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [detail, setDetail] = useState(null);

  useEffect(() => {
    if (expanded && !detail) {
      fetch(`${API_BASE}/transactions/${tx.id}`)
        .then(r => r.json())
        .then(setDetail);
    }
  }, [expanded]);

  const save = async () => {
    setSaving(true);
    await fetch(`${API_BASE}/transactions/${tx.id}/note`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ note }),
    });
    setSaving(false);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
    onSaved(tx.id, note);
  };

  const chainColor = CHAIN_COLORS[tx.chain] || CHAIN_COLORS[tx.source] || "#64748b";
  const hasNote = note.trim().length > 0;

  return (
    <>
      <tr style={{ borderBottom: expanded ? "none" : "1px solid #0f172a", background: tx.note ? "#0d1a0d" : "transparent" }}>
        {/* Toggle détails */}
        <td
          onClick={() => setExpanded(e => !e)}
          style={{ padding: "10px 8px 10px 12px", cursor: "pointer", color: "#475569", width: 24, userSelect: "none" }}
          title="Voir le détail"
        >
          <span style={{ display: "inline-block", transition: "transform 0.15s", transform: expanded ? "rotate(90deg)" : "none" }}>▶</span>
        </td>

        {/* Date + chain */}
        <td onClick={() => setExpanded(e => !e)} style={{ padding: "10px 12px", whiteSpace: "nowrap", cursor: "pointer" }}>
          <div style={{ color: "#64748b", fontSize: 11 }}>{tx.timestamp_utc.slice(0, 10)}</div>
          <Badge label={tx.chain || tx.source} color={chainColor} />
        </td>

        {/* Type + asset */}
        <td onClick={() => setExpanded(e => !e)} style={{ padding: "10px 12px", cursor: "pointer" }}>
          <div style={{ color: "#94a3b8", fontSize: 12 }}>{TYPE_LABELS[tx.tx_type] || tx.tx_type}</div>
          <div style={{ color: "#475569", fontSize: 11, marginTop: 2 }}>
            {tx.direction === "in" ? "↓" : tx.direction === "out" ? "↑" : "↔"}{" "}
            {tx.value_decimal != null && tx.value_decimal !== 0
              ? `${tx.value_decimal} ${tx.asset || ""}`
              : tx.token_in_symbol
                ? `${tx.token_in_symbol} → ${tx.token_out_symbol}`
                : tx.asset || "—"}
          </div>
        </td>

        {/* ID + Hash — lien explorateur */}
        <td style={{ padding: "10px 12px", fontSize: 11, maxWidth: 140 }}>
          <div style={{ color: "#334155", fontFamily: "monospace", fontSize: 10, marginBottom: 2 }}>#{tx.id}</div>
          {tx.tx_hash && <ExplorerLink hash={tx.tx_hash} chain={tx.chain} />}
        </td>

        {/* Note */}
        <td style={{ padding: "6px 12px", minWidth: 280 }}>
          <input
            value={note}
            onChange={e => { setNote(e.target.value); setSaved(false); }}
            onKeyDown={e => e.key === "Enter" && save()}
            placeholder="ex: dépôt Aave, farming, reward…"
            style={{
              width: "100%",
              background: "#0f172a",
              border: `1px solid ${hasNote ? "#1e3a1e" : "#1e293b"}`,
              borderRadius: 6,
              padding: "6px 10px",
              color: "#e2e8f0",
              fontSize: 12,
              fontFamily: "inherit",
              outline: "none",
              boxSizing: "border-box",
            }}
          />
        </td>

        {/* Bouton */}
        <td style={{ padding: "6px 12px", whiteSpace: "nowrap" }}>
          <button
            onClick={save}
            disabled={saving || note === (tx.note || "")}
            style={{
              padding: "5px 12px",
              borderRadius: 6,
              border: "none",
              background: saved ? "#14532d" : note !== (tx.note || "") ? "#4f46e5" : "#1e293b",
              color: saved ? "#4ade80" : note !== (tx.note || "") ? "#e2e8f0" : "#475569",
              cursor: note !== (tx.note || "") ? "pointer" : "default",
              fontSize: 11,
              fontFamily: "inherit",
              transition: "all 0.15s",
            }}
          >
            {saving ? "…" : saved ? "✓ Sauvé" : "Sauver"}
          </button>
        </td>
      </tr>

      {expanded && (
        <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #0f172a" }}>
          <td colSpan={6} style={{ padding: "12px 24px 16px 44px" }}>
            {detail
              ? <TxDetail tx={detail} />
              : <span style={{ color: "#475569", fontSize: 12 }}>Chargement du détail…</span>}
          </td>
        </tr>
      )}
    </>
  );
}

function PillGroup({ label, options, value, onChange }) {
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
      <span style={{ color: "#475569", fontSize: 11, minWidth: 36 }}>{label}</span>
      {options.map(opt => (
        <button key={opt} onClick={() => onChange(opt === value ? null : opt)} style={{
          padding: "3px 10px", borderRadius: 99, fontSize: 11, fontFamily: "inherit",
          border: "1px solid",
          borderColor: value === opt ? "#4f46e5" : "#1e293b",
          background: value === opt ? "#4f46e522" : "transparent",
          color: value === opt ? "#818cf8" : "#475569",
          cursor: "pointer",
        }}>{opt}</button>
      ))}
    </div>
  );
}

function AnnotatePage() {
  const [txs, setTxs] = useState(null);
  const [filter, setFilter] = useState("unannotated");
  const [counts, setCounts] = useState({ all: 0, unannotated: 0, annotated: 0 });
  const [chainFilter, setChainFilter] = useState(null);
  const [yearFilter, setYearFilter] = useState(null);

  const fetchFor = (f) => {
    const param = f === "annotated" ? "annotated=true" : f === "unannotated" ? "annotated=false" : "";
    const url = `${API_BASE}/transactions/unknown?limit=1000${param ? "&" + param : ""}`;
    setTxs(null);
    fetch(url).then(r => r.json()).then(data => {
      setTxs(data);
      if (f === "unannotated") {
        fetch(`${API_BASE}/transactions/unknown?limit=1000&annotated=true`)
          .then(r => r.json())
          .then(ann => setCounts({ unannotated: data.length, annotated: ann.length, all: data.length + ann.length }));
      } else if (f === "annotated") {
        fetch(`${API_BASE}/transactions/unknown?limit=1000&annotated=false`)
          .then(r => r.json())
          .then(unann => setCounts(c => ({ ...c, unannotated: unann.length, annotated: data.length, all: data.length + unann.length })));
      }
    });
  };

  useEffect(() => { fetchFor("unannotated"); }, []);

  const handleSaved = (id, note) => {
    const trimmed = note.trim() || null;
    if (filter === "unannotated" && trimmed) {
      setTxs(prev => prev.filter(t => t.id !== id));
      setCounts(c => ({ ...c, unannotated: c.unannotated - 1, annotated: c.annotated + 1 }));
    } else {
      setTxs(prev => prev.map(t => t.id === id ? { ...t, note: trimmed } : t));
    }
  };

  const changeFilter = (f) => { setFilter(f); fetchFor(f); };

  // Dériver les valeurs disponibles depuis les données chargées
  const availableChains = useMemo(() => {
    if (!txs) return [];
    return [...new Set(txs.map(t => t.chain).filter(Boolean))].sort();
  }, [txs]);

  const availableYears = useMemo(() => {
    if (!txs) return [];
    return [...new Set(txs.map(t => t.timestamp_utc?.slice(0, 4)).filter(Boolean))].sort().reverse();
  }, [txs]);

  const displayed = useMemo(() => {
    if (!txs) return null;
    return txs.filter(t => {
      if (chainFilter && t.chain !== chainFilter) return false;
      if (yearFilter && t.timestamp_utc?.slice(0, 4) !== yearFilter) return false;
      return true;
    });
  }, [txs, chainFilter, yearFilter]);

  const label = { unannotated: "À annoter", annotated: "Annotées", all: "Toutes" };

  return (
    <div>
      {/* Header + tabs */}
      <div style={{ display: "flex", alignItems: "center", gap: 16, marginBottom: 16 }}>
        <div>
          <h2 style={{ fontSize: 14, fontWeight: 600, color: "#94a3b8", margin: 0, letterSpacing: "0.05em", textTransform: "uppercase" }}>
            Transactions à annoter
          </h2>
          <p style={{ color: "#475569", fontSize: 11, margin: "4px 0 0" }}>
            {counts.unannotated} restantes · {counts.annotated} annotées
          </p>
        </div>
        <div style={{ display: "flex", gap: 6, marginLeft: "auto" }}>
          {["unannotated", "annotated", "all"].map(v => (
            <button key={v} onClick={() => changeFilter(v)} style={{
              padding: "4px 12px", borderRadius: 6, fontSize: 11, fontFamily: "inherit",
              border: "1px solid", cursor: "pointer",
              borderColor: filter === v ? "#4f46e5" : "#1e293b",
              background: filter === v ? "#4f46e522" : "transparent",
              color: filter === v ? "#818cf8" : "#475569",
            }}>{label[v]} {txs && filter === v ? `(${txs.length})` : ""}</button>
          ))}
        </div>
      </div>

      {/* Filtres pills */}
      {txs && (availableChains.length > 1 || availableYears.length > 1) && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 16, padding: "12px 14px", background: "#0a0f1a", borderRadius: 8, border: "1px solid #1e293b" }}>
          {availableChains.length > 1 && (
            <PillGroup label="Chain" options={availableChains} value={chainFilter} onChange={setChainFilter} />
          )}
          {availableYears.length > 1 && (
            <PillGroup label="Année" options={availableYears} value={yearFilter} onChange={setYearFilter} />
          )}
          {(chainFilter || yearFilter) && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 2 }}>
              <span style={{ color: "#475569", fontSize: 11 }}>{displayed?.length} tx affichées</span>
              <button onClick={() => { setChainFilter(null); setYearFilter(null); }} style={{
                padding: "2px 8px", borderRadius: 4, fontSize: 11, fontFamily: "inherit",
                border: "1px solid #334155", background: "transparent", color: "#64748b", cursor: "pointer",
              }}>× Réinitialiser</button>
            </div>
          )}
        </div>
      )}

      {/* Table */}
      <div style={{ overflowX: "auto", borderRadius: 10, border: "1px solid #1e293b" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #1e293b" }}>
              {["", "Date / Chain", "Type / Montant", "Hash", "Note", ""].map((h, i) => (
                <th key={i} style={{ padding: "8px 12px", textAlign: "left", color: "#475569", fontSize: 11, fontWeight: 600, letterSpacing: "0.05em" }}>{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!displayed
              ? <tr><td colSpan={6} style={{ padding: 32, textAlign: "center", color: "#475569" }}>Chargement…</td></tr>
              : displayed.length === 0
                ? <tr><td colSpan={6} style={{ padding: 32, textAlign: "center", color: "#334155" }}>Aucune transaction</td></tr>
                : displayed.map(tx => <AnnotateRow key={tx.id} tx={tx} onSaved={handleSaved} />)
            }
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── APP ──────────────────────────────────────────────────────────────────────

// ── PAGE PATRIMOINE ─────────────────────────────────────────────────────────

const PORTFOLIO_CHAINS = {
  bitcoin: "Bitcoin", ethereum: "Ethereum", gnosis: "Gnosis", polygon: "Polygon", "binance-smart-chain": "BNB Chain",
  avalanche: "Avalanche", arbitrum: "Arbitrum", optimism: "OP", "zksync-era": "zkSync Era",
  "polygon-zkevm": "Polygon zkEVM", base: "Base", linea: "Linea",
};

const POSITION_LABELS = {
  wallet: "Wallet", deposit: "Dépôt", loan: "Dette", staked: "Staké", reward: "Récompense",
  locked: "Verrouillé", investment: "Investissement",
};

const usd = (v) => `${Math.round(v).toLocaleString("fr-FR")} $`;
const num = (v) => v.toLocaleString("fr-FR", { maximumFractionDigits: Math.abs(v) < 1 ? 6 : 2 });

function HealthFactor({ value }) {
  if (value == null) return <span style={{ color: "#334155" }}>—</span>;
  // Liquidation sous 1 : orange sous 1,5, rouge sous 1,2
  const color = value < 1.2 ? "#ef4444" : value < 1.5 ? "#f59e0b" : "#22c55e";
  return <span style={{ color, fontWeight: 600 }}>{value.toFixed(2)}</span>;
}

const eur = (v, rate) => (rate ? `${Math.round(v * rate).toLocaleString("fr-FR")} €` : "— €");
const delta = (v, unit) => `${v >= 0 ? "+" : "−"}${Math.round(Math.abs(v)).toLocaleString("fr-FR")} ${unit}`;
const pocketKey = (protocol, chain) => `${protocol}|${chain}`;

const INVESTED_SOURCES = ["Monerium", "Binance", "Binance carte", "Hors base"];

// Total versé (base + data/manual_deposits.json) face à la valeur de la photo, toutes poches incluses
function InvestedBlock() {
  const [d, setD] = useState(null);
  useEffect(() => {
    fetch(`${API_BASE}/stats/invested`).then(r => r.json()).then(setD);
  }, []);
  if (!d) return null;
  const sources = INVESTED_SOURCES.filter(s => d.by_source[s])
    .map(s => `${s} ${fmtEur(d.by_source[s])}`).join(" · ");
  return (
    <div style={{ marginTop: 24 }}>
      <h3 style={{ fontSize: 12, color: "#475569", marginBottom: 12, textTransform: "uppercase", letterSpacing: "0.05em" }}>
        Versé vs valeur
      </h3>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <StatCard label="Total versé" value={fmtEur(d.total_eur)} sub={`${d.deposits.length} versements depuis ${d.deposits[0]?.date.slice(0, 4)}`} />
        {d.value_eur != null && <StatCard label="Valeur réelle" value={fmtEur(d.value_eur)} sub="toutes poches, dettes déduites" />}
        {d.pnl_eur != null && (
          <StatCard label="Plus/moins-value"
            value={<span style={{ color: signColor(d.pnl_eur) }}>{`${d.pnl_eur >= 0 ? "+" : "−"}${fmtEur(Math.abs(d.pnl_eur))}`}</span>}
            sub={pct(d.pnl_pct)} />
        )}
        {d.xirr != null && (
          <StatCard label="Rendement annualisé"
            value={<span style={{ color: signColor(d.xirr) }}>{pct(d.xirr)}</span>}
            sub={`XIRR · argent placé ${d.avg_years.toLocaleString("fr-FR", { maximumFractionDigits: 1 })} an en moyenne`} />
        )}
        {d.btc && (
          <StatCard label="BTC d'équilibre" value={fmtEur(d.btc.breakeven_eur)}
            sub={`${pct(d.btc.breakeven_eur / d.btc.price_eur - 1, 0)} vs ${fmtEur(d.btc.price_eur)} (reste fixe)`} />
        )}
      </div>
      <div style={{ color: "#475569", fontSize: 11, marginTop: 8 }}>
        {sources}. Binance : montants nets des frais de dépôt. Hors base : data/manual_deposits.json.
      </div>
      <BenchmarkTable d={d} />
      <InvestedHistory />
    </div>
  );
}

// Palette validée (dataviz validate_palette, mode sombre, fond #0f172a) ; le versé reste neutre
const HISTORY_SERIES = [
  { key: "invested", label: "Versé cumulé", short: "Versé", color: "#94a3b8", width: 1.5 },
  { key: "btc", label: "Tout en BTC", short: "BTC", color: "#d95926", width: 2 },
  { key: "sp500", label: "Tout en ETF S&P 500", short: "ETF", color: "#3987e5", width: 2 },
  { key: "real", label: "Valeur réelle (photos depuis oct. 2026)", short: "Réel", color: "#199e70", width: 2 },
];

function InvestedHistory() {
  const [h, setH] = useState(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState(null);
  const boxRef = useRef(null);
  useEffect(() => {
    fetch(`${API_BASE}/stats/invested/history`).then(r => r.json()).then(setH);
  }, []);
  useEffect(() => {
    if (!boxRef.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, [h]);
  if (!h?.points?.length) return null;

  const pts = h.points.map(p => ({ ...p, t: Date.parse(p.date) }));
  const real = h.real.map(r => ({ ...r, t: Date.parse(r.date) }));
  const realByDate = Object.fromEntries(h.real.map(r => [r.date, r.value]));
  const H = 320, M = { top: 16, right: 84, bottom: 28, left: 64 };
  const innerW = Math.max(width - M.left - M.right, 100), innerH = H - M.top - M.bottom;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const all = pts.flatMap(p => [p.invested, p.btc, p.sp500]).concat(real.map(r => r.value)).filter(v => v != null);
  const step = 10000;
  const yMax = Math.ceil(Math.max(...all) / step) * step;
  const x = t => M.left + (t - t0) / (t1 - t0) * innerW;
  const y = v => M.top + (yMax - v) / yMax * innerH;
  const pathOf = (rows, key) => rows.filter(p => p[key] != null)
    .map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
  const ticksY = []; for (let v = 0; v <= yMax; v += step) ticksY.push(v);
  const ticksX = [];
  for (let yr = new Date(t0).getUTCFullYear() + 1; Date.UTC(yr, 0, 1) <= t1; yr++) ticksX.push(Date.UTC(yr, 0, 1));
  const dateFr = t => new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const k = v => `${Math.round(v / 1000).toLocaleString("fr-FR")} k€`;
  const signed = v => `${v >= 0 ? "+" : "−"}${fmtEur(Math.abs(v))}`;

  // Meilleur et pire écart « tout en BTC » / « tout en ETF » face au versé
  const extremes = key => pts.filter(p => p[key] != null).reduce((acc, p) => {
    const gap = p[key] - p.invested;
    return {
      best: !acc.best || gap > acc.best.gap ? { gap, t: p.t } : acc.best,
      worst: !acc.worst || gap < acc.worst.gap ? { gap, t: p.t } : acc.worst,
    };
  }, {});
  const btcX = extremes("btc"), spX = extremes("sp500");

  // Étiquettes en bout de ligne, écartées d'au moins 14 px
  const last = pts[pts.length - 1];
  const ends = HISTORY_SERIES.map(s => {
    const v = s.key === "real" ? real[real.length - 1]?.value : last[s.key];
    return v == null ? null : { ...s, v, yy: y(v) };
  }).filter(Boolean).sort((a, b) => a.yy - b.yy);
  for (let i = 1; i < ends.length; i++) ends[i].yy = Math.max(ends[i].yy, ends[i - 1].yy + 14);

  const nearest = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = t0 + (e.clientX - rect.left - M.left) / innerW * (t1 - t0);
    const i = Math.round((Math.min(Math.max(t, t0), t1) - t0) / DAY_MS);
    return pts[Math.min(Math.max(i, 0), pts.length - 1)];
  };

  return (
    <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", marginTop: 16 }}>
      <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 4 }}>Versé cumulé et valeur dans le temps (€)</div>
      <div style={{ color: "#64748b", fontSize: 11, marginBottom: 8, lineHeight: 1.6 }}>
        Tout en BTC : au mieux {signed(btcX.best.gap)} ({dateFr(btcX.best.t)}), au pire {signed(btcX.worst.gap)} ({dateFr(btcX.worst.t)}) ·
        {" "}tout en ETF : au mieux {signed(spX.best.gap)} ({dateFr(spX.best.t)}), au pire {signed(spX.worst.gap)} ({dateFr(spX.worst.t)})
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 11, color: "#94a3b8", marginBottom: 6 }}>
        {HISTORY_SERIES.map(s => (
          <span key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 14, height: 0, borderTop: `${s.width}px solid ${s.color}`, display: "inline-block" }} />
            {s.label}
          </span>
        ))}
      </div>
      <div ref={boxRef} style={{ position: "relative" }}>
        <svg width={width} height={H} style={{ display: "block" }}
          onMouseMove={e => setHover(nearest(e))} onMouseLeave={() => setHover(null)}>
          {ticksY.map(v => (
            <g key={v}>
              <line x1={M.left} x2={M.left + innerW} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#475569" : "#1e293b"} />
              <text x={M.left - 8} y={y(v) + 4} textAnchor="end" fill="#64748b" fontSize={11}>{k(v)}</text>
            </g>
          ))}
          {ticksX.map(t => (
            <text key={t} x={x(t)} y={H - 8} textAnchor="middle" fill="#64748b" fontSize={11}>
              {new Date(t).getUTCFullYear()}
            </text>
          ))}
          {HISTORY_SERIES.filter(s => s.key !== "real").map(s => (
            <path key={s.key} d={pathOf(pts, s.key)} fill="none" stroke={s.color} strokeWidth={s.width} strokeLinejoin="round" />
          ))}
          <path d={pathOf(real, "value")} fill="none" stroke="#199e70" strokeWidth={2} />
          {real.map(r => (
            <circle key={r.date} cx={x(r.t)} cy={y(r.value)} r={4} fill="#199e70" stroke="#0f172a" strokeWidth={2} />
          ))}
          {ends.map(s => (
            <text key={s.key} x={M.left + innerW + 8} y={s.yy + 4} fill="#cbd5e1" fontSize={11}>
              {s.short} {k(s.v)}
            </text>
          ))}
          {hover && (
            <g pointerEvents="none">
              <line x1={x(hover.t)} x2={x(hover.t)} y1={M.top} y2={M.top + innerH} stroke="#64748b" />
              {["invested", "btc", "sp500"].filter(key => hover[key] != null).map(key => (
                <circle key={key} cx={x(hover.t)} cy={y(hover[key])} r={4}
                  fill={HISTORY_SERIES.find(s => s.key === key).color} stroke="#0f172a" strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
        {hover && (
          <div style={{
            position: "absolute", top: 8, pointerEvents: "none", left: Math.min(x(hover.t) + 12, width - 250),
            background: "#0f172a", border: "1px solid #1e293b", borderRadius: 6, padding: "6px 10px",
            fontSize: 12, color: "#e2e8f0", whiteSpace: "nowrap", lineHeight: 1.6,
          }}>
            <div style={{ color: "#94a3b8" }}>{dateFr(hover.t)}</div>
            <div>Versé {fmtEur(hover.invested)}</div>
            {hover.btc != null && <div>Tout en BTC {fmtEur(hover.btc)} <span style={{ color: signColor(hover.btc - hover.invested) }}>({signed(hover.btc - hover.invested)})</span></div>}
            {hover.sp500 != null && <div>Tout en ETF {fmtEur(hover.sp500)} <span style={{ color: signColor(hover.sp500 - hover.invested) }}>({signed(hover.sp500 - hover.invested)})</span></div>}
            {realByDate[hover.date] != null && <div>Valeur réelle {fmtEur(realByDate[hover.date])} <span style={{ color: signColor(realByDate[hover.date] - hover.invested) }}>({signed(realByDate[hover.date] - hover.invested)})</span></div>}
          </div>
        )}
      </div>
      <div style={{ color: "#475569", fontSize: 11, marginTop: 6 }}>
        Valeur réelle connue seulement aux photos du patrimoine{real.length ? ` (depuis le ${dateFr(real[0].t)})` : ""}. BTC et ETF : versements achetés au cours de clôture du jour, sans frais.
      </div>
    </div>
  );
}

const BENCHMARKS = [
  { key: "btc", label: "Tout en BTC, acheté et gardé" },
  { key: "sp500", label: "Tout en ETF S&P 500 (SXR8, dividendes réinvestis)" },
];

// Mêmes versements, mêmes dates, autre placement : mes choix ont-ils aidé ou coûté ?
function BenchmarkTable({ d }) {
  if (d.value_eur == null || !d.benchmarks) return null;
  const rows = [
    { label: "Mes choix (valeur réelle)", value_eur: d.value_eur, pnl_eur: d.pnl_eur, pnl_pct: d.pnl_pct, xirr: d.xirr, mine: true },
    ...BENCHMARKS.filter(b => d.benchmarks[b.key]).map(b => ({ label: b.label, ...d.benchmarks[b.key] })),
  ];
  const signed = v => `${v >= 0 ? "+" : "−"}${fmtEur(Math.abs(v))}`;
  return (
    <div style={{ marginTop: 16, overflowX: "auto", borderRadius: 10, border: "1px solid #1e293b" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #1e293b" }}>
            {[["Mêmes versements, mêmes dates", false], ["Valeur", true], ["Plus/moins-value", true], ["Total", true], ["Par an (XIRR)", true], ["vs mes choix", true]]
              .map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label} style={{ borderBottom: "1px solid #0f172a" }}>
              <td style={TD({ color: "#e2e8f0", fontFamily: "inherit", fontWeight: r.mine ? 600 : 400 })}>{r.label}</td>
              <td style={TD({ textAlign: "right", color: "#e2e8f0" })}>{fmtEur(r.value_eur)}</td>
              <td style={TD({ textAlign: "right", color: signColor(r.pnl_eur) })}>{signed(r.pnl_eur)}</td>
              <td style={TD({ textAlign: "right", color: signColor(r.pnl_eur) })}>{pct(r.pnl_pct)}</td>
              <td style={TD({ textAlign: "right", color: r.xirr == null ? "#475569" : signColor(r.xirr) })}>{pct(r.xirr)}</td>
              <td style={TD({ textAlign: "right", color: r.mine ? "#334155" : signColor(d.value_eur - r.value_eur) })}>
                {r.mine ? "—" : signed(d.value_eur - r.value_eur)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <div style={{ color: "#475569", fontSize: 11, padding: "8px 12px" }}>
        Achat au cours de clôture du jour de chaque versement, sans frais ni impôts. « vs mes choix » : ce que mes choix ont rapporté (+) ou coûté (−) face à ce placement.
      </div>
    </div>
  );
}

function PortfolioPage() {
  const [data, setData] = useState(null);
  const [history, setHistory] = useState([]);
  const [hidden, setHidden] = useState(new Set());
  const [showSmall, setShowSmall] = useState(false);

  useEffect(() => {
    fetch(`${API_BASE}/portfolio`).then(r => r.json()).then(d => {
      setData(d);
      setHidden(new Set(d.hidden.map(h => pocketKey(h.protocol, h.chain))));
    });
    fetch(`${API_BASE}/portfolio/history`).then(r => r.json()).then(setHistory);
  }, []);

  // Masquage enregistré côté API (pas de localStorage) : même vue sur Mac et téléphone
  const togglePocket = (p) => {
    const key = pocketKey(p.protocol, p.chain);
    const hide = !hidden.has(key);
    setHidden(prev => {
      const next = new Set(prev);
      if (hide) next.add(key); else next.delete(key);
      return next;
    });
    fetch(`${API_BASE}/portfolio/hidden`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ protocol: p.protocol, chain: p.chain, hidden: hide }),
    })
      .then(r => r.json())
      .then(list => setHidden(new Set(list.map(h => pocketKey(h.protocol, h.chain)))));
  };

  if (!data) return <div style={{ color: "#475569", fontSize: 12 }}>Chargement…</div>;
  if (!data.snapshot_at) {
    return <div style={{ color: "#475569", fontSize: 12 }}>Aucune photo : lancer sync.py (clé ZERION_API_KEY requise).</div>;
  }

  const rate = data.usd_to_eur;
  const visible = (protocol, chain) => !hidden.has(pocketKey(protocol, chain));
  const pockets = data.by_protocol;
  const shown = pockets.filter(p => visible(p.protocol, p.chain));
  const assets = shown.reduce((s, p) => s + p.assets, 0);
  const debts = shown.reduce((s, p) => s + p.debts, 0);
  const net = assets - debts;
  const hiddenCount = pockets.length - shown.length;

  const byChain = Object.entries(shown.reduce((acc, p) => ({ ...acc, [p.chain]: (acc[p.chain] || 0) + p.net }), {}))
    .map(([chain, v]) => ({ chain, net: v }))
    .sort((a, b) => b.net - a.net);
  const positions = data.positions
    .filter(p => visible(p.protocol || "Wallet", p.chain))
    .filter(p => showSmall || p.value_usd >= 1);
  const historyRows = history.map(h => {
    const v = h.pockets.filter(p => visible(p.protocol, p.chain)).reduce((s, p) => s + p.net, 0);
    return { snapshot_at: h.snapshot_at, net: v, netEur: h.usd_to_eur ? v * h.usd_to_eur : null };
  });

  const chainLabel = (c) => PORTFOLIO_CHAINS[c] || c;
  const sectionTitle = { fontSize: 12, color: "#475569", margin: "32px 0 12px", textTransform: "uppercase", letterSpacing: "0.05em" };
  const tableBox = { overflowX: "auto", borderRadius: 10, border: "1px solid #1e293b" };
  const table = { width: "100%", borderCollapse: "collapse", fontSize: 12 };
  const headRow = { background: "#0a0f1a", borderBottom: "1px solid #1e293b" };
  const row = { borderBottom: "1px solid #0f172a" };
  const heads = (cols) => (
    <thead>
      <tr style={headRow}>{cols.map(([h, r], i) => <th key={i} style={TH_STYLE(r)}>{h}</th>)}</tr>
    </thead>
  );

  return (
    <div>
      <h2 style={{ fontSize: 14, fontWeight: 600, color: "#94a3b8", marginBottom: 6, letterSpacing: "0.05em", textTransform: "uppercase" }}>
        Patrimoine
      </h2>
      <div style={{ color: "#475569", fontSize: 11, marginBottom: 20 }}>
        Photo du {new Date(data.snapshot_at).toLocaleString("fr-FR")}
        {rate && ` · 1 $ = ${rate.toFixed(4)} € (BCE du ${data.fx_date})`}
        {data.unpriced > 0 && ` · ${data.unpriced} positions sans prix`}
      </div>

      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <StatCard label="Valeur nette" value={usd(net)} sub={`${eur(net, rate)} si tout est vendu`} />
        <StatCard label="Avoirs" value={usd(assets)} sub={eur(assets, rate)} />
        <StatCard label="Dettes" value={usd(debts)} sub={eur(debts, rate)} />
        <StatCard label="Poches incluses" value={`${shown.length}/${pockets.length}`}
          sub={hiddenCount ? `${hiddenCount} masquée${hiddenCount > 1 ? "s" : ""}` : "toutes incluses"} />
      </div>
      <div style={{ color: "#475569", fontSize: 11, marginTop: 8 }}>
        En € : tout vendu, dettes remboursées, converti au cours BCE — hors frais de vente.
      </div>

      <InvestedBlock />

      <h3 style={sectionTitle}>Poches</h3>
      <div style={tableBox}>
        <table style={table}>
          {heads([["", false], ["Protocole", false], ["Chaîne", false], ["Avoirs", true], ["Dettes", true], ["Net $", true], ["Net €", true], ["Health", true]])}
          <tbody>
            {pockets.filter(p => Math.abs(p.net) >= 1).map(p => {
              const on = visible(p.protocol, p.chain);
              return (
                <tr key={pocketKey(p.protocol, p.chain)} style={{ ...row, opacity: on ? 1 : 0.4 }}>
                  <td style={{ padding: "8px 12px" }}>
                    <input type="checkbox" checked={on} onChange={() => togglePocket(p)}
                      title={on ? "Exclure des totaux" : "Inclure dans les totaux"}
                      style={{ accentColor: "#4f46e5", cursor: "pointer" }} />
                  </td>
                  <td style={TD({ color: "#e2e8f0" })}>{p.protocol}</td>
                  <td style={TD({ color: "#64748b" })}>{chainLabel(p.chain)}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{usd(p.assets)}</td>
                  <td style={TD({ textAlign: "right", color: p.debts ? "#f87171" : "#334155" })}>{p.debts ? `−${usd(p.debts)}` : "—"}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{usd(p.net)}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{eur(p.net, rate)}</td>
                  <td style={TD({ textAlign: "right" })}><HealthFactor value={p.health_factor} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <h3 style={sectionTitle}>Par chaîne</h3>
      <div style={tableBox}>
        <table style={table}>
          {heads([["Chaîne", false], ["Net $", true], ["Net €", true], ["Part", true]])}
          <tbody>
            {byChain.filter(c => Math.abs(c.net) >= 1).map(c => (
              <tr key={c.chain} style={row}>
                <td style={TD({ color: "#e2e8f0" })}>{chainLabel(c.chain)}</td>
                <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{usd(c.net)}</td>
                <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{eur(c.net, rate)}</td>
                <td style={TD({ textAlign: "right", color: "#64748b" })}>{net ? (c.net / net * 100).toFixed(1) : "—"} %</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 style={{ ...sectionTitle, display: "flex", alignItems: "center", gap: 12 }}>
        Positions
        <PaginationBtn label={showSmall ? "Masquer < 1 $" : "Afficher < 1 $"} onClick={() => setShowSmall(s => !s)} />
      </h3>
      <div style={tableBox}>
        <table style={table}>
          {heads([["Chaîne", false], ["Protocole", false], ["Type", false], ["Actif", false], ["Quantité", true], ["Prix", true], ["Valeur $", true], ["Valeur €", true]])}
          <tbody>
            {positions.map((p, i) => {
              const debt = p.position_type === "loan";
              return (
                <tr key={i} style={row}>
                  <td style={TD({ color: "#64748b" })}>{chainLabel(p.chain)}</td>
                  <td style={TD({ color: "#94a3b8" })}>{p.protocol || "—"}</td>
                  <td style={TD({ color: debt ? "#f87171" : "#64748b" })}>{POSITION_LABELS[p.position_type] || p.position_type}</td>
                  <td style={TD({ color: "#e2e8f0" })}>{p.asset}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{num(p.quantity)}</td>
                  <td style={TD({ textAlign: "right", color: "#64748b" })} title={p.price_source === "rmm_oracle" ? "Prix de l’oracle RMM (RealT)" : undefined}>
                    {p.price_usd != null ? num(p.price_usd) : "—"}{p.price_source === "rmm_oracle" && " *"}
                  </td>
                  <td style={TD({ textAlign: "right", color: debt ? "#f87171" : "#e2e8f0", fontWeight: 600 })}>
                    {debt ? `−${usd(p.value_usd)}` : usd(p.value_usd)}
                  </td>
                  <td style={TD({ textAlign: "right", color: debt ? "#f87171" : "#94a3b8" })}>
                    {debt ? `−${eur(p.value_usd, rate)}` : eur(p.value_usd, rate)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {positions.some(p => p.price_source === "rmm_oracle") && (
        <div style={{ color: "#475569", fontSize: 11, marginTop: 8 }}>* prix de l’oracle RMM (Zerion n’en a pas pour les tokens RealT)</div>
      )}

      <h3 style={sectionTitle}>Historique{hiddenCount > 0 && " (poches incluses uniquement)"}</h3>
      <div style={tableBox}>
        <table style={table}>
          {heads([["Photo", false], ["Net $", true], ["Net €", true], ["Variation $", true], ["Variation €", true]])}
          <tbody>
            {[...historyRows].reverse().map((h, i, arr) => {
              const prev = arr[i + 1];
              const dUsd = prev ? h.net - prev.net : null;
              const dEur = prev && h.netEur != null && prev.netEur != null ? h.netEur - prev.netEur : null;
              const color = (d) => (d == null ? "#334155" : d >= 0 ? "#22c55e" : "#f87171");
              return (
                <tr key={h.snapshot_at} style={row}>
                  <td style={TD({ color: "#64748b" })}>{new Date(h.snapshot_at).toLocaleString("fr-FR")}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{usd(h.net)}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>
                    {h.netEur != null ? `${Math.round(h.netEur).toLocaleString("fr-FR")} €` : "— €"}
                  </td>
                  <td style={TD({ textAlign: "right", color: color(dUsd) })}>{dUsd == null ? "—" : delta(dUsd, "$")}</td>
                  <td style={TD({ textAlign: "right", color: color(dEur) })}>{dEur == null ? "—" : delta(dEur, "€")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ── SHORT EUR (Aave Gnosis : garantie sDAI, dette EURe) ─────────────────────

const pct = (v, d = 1) => (v == null ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d })} %`);
const fx4 = v => v.toLocaleString("fr-FR", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
const signColor = v => (v >= 0 ? "#22c55e" : "#f87171");
const FLOW_LABELS = { supply: "Dépôt", withdraw: "Retrait", borrow: "Emprunt", repay: "Remboursement" };

// Taux annuel r tel que Σ montant / (1+r)^(jours/365.25) = 0 (même calcul que l'API)
function xirr(cfs) {
  const npv = r => cfs.reduce((s, [d, a]) => s + a / Math.pow(1 + r, d / 365.25), 0);
  let lo = -0.99, hi = 10;
  if (npv(lo) * npv(hi) > 0) return null;
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2;
    if (npv(mid) > 0) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

// Tout se recalcule pour un EUR/USD donné ; la garantie sDAI ne dépend pas du taux.
function eurShortAt(d, r) {
  const equityUsd = d.collateral_usd - d.net_debt_eur * r;
  const pnlUsd = equityUsd - d.capital_usd;
  const pnlEur = equityUsd / r - d.capital_eur;
  return {
    pnlUsd, pnlEur,
    pctUsd: pnlUsd / d.capital_usd,
    pctEur: pnlEur / d.capital_eur,
    xirrUsd: xirr([...d.flows.map(f => [f.day, -f.usd]), [d.days, equityUsd]]),
    xirrEur: xirr([...d.flows.map(f => [f.day, -f.eur]), [d.days, equityUsd / r]]),
    shortUsd: d.short.sdai_qty * d.sdai_price - d.net_debt_eur * r,
  };
}

function EurShortChart({ d, rate, onRate, cur, threshold }) {
  const boxRef = useRef(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState(null);
  useEffect(() => {
    if (!boxRef.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, []);

  const H = 260, M = { top: 16, right: 16, bottom: 32, left: 64 };
  const innerW = Math.max(width - M.left - M.right, 100), innerH = H - M.top - M.bottom;
  const [r0, r1] = EUR_SHORT_RANGE;
  const val = r => (cur === "usd" ? eurShortAt(d, r).pnlUsd : eurShortAt(d, r).pnlEur);
  const pts = Array.from({ length: 121 }, (_, i) => r0 + (r1 - r0) * i / 120).map(r => [r, val(r)]);
  const vMax = Math.max(...pts.map(p => p[1])), vMin = Math.min(...pts.map(p => p[1]));
  const step = 250;
  const yMax = Math.ceil(vMax / step) * step, yMin = Math.floor(vMin / step) * step;
  const x = r => M.left + (r - r0) / (r1 - r0) * innerW;
  const y = v => M.top + (yMax - v) / (yMax - yMin) * innerH;
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join("");
  const be = cur === "usd" ? d.breakeven_usd : d.breakeven_eur;
  const unit = cur === "usd" ? "$" : "€";
  const ticksY = []; for (let v = yMin; v <= yMax; v += step) ticksY.push(v);
  const ticksX = []; for (let r = Math.ceil(r0 * 20) / 20; r <= r1 + 1e-9; r += 0.05) ticksX.push(+r.toFixed(2));
  const rFromEvent = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const r = r0 + (e.clientX - rect.left - M.left) / innerW * (r1 - r0);
    return Math.min(r1, Math.max(r0, r));
  };
  const markers = [
    { r: d.eur_usd_now, label: "aujourd'hui" },
    { r: be, label: "point mort" },
    { r: threshold, label: "seuil de sortie" },
  ].filter(m => m.r >= r0 && m.r <= r1);

  return (
    <div ref={boxRef} style={{ position: "relative" }}>
      <svg width={width} height={H} style={{ display: "block", cursor: "crosshair" }}
        onMouseMove={e => setHover(rFromEvent(e))} onMouseLeave={() => setHover(null)}
        onClick={e => onRate(Math.round(rFromEvent(e) * 2000) / 2000)}>
        {ticksY.map(v => (
          <g key={v}>
            <line x1={M.left} x2={M.left + innerW} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#475569" : "#1e293b"} strokeWidth={1} />
            <text x={M.left - 8} y={y(v) + 4} textAnchor="end" fill="#64748b" fontSize={11}>
              {`${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("fr-FR")} ${unit}`}
            </text>
          </g>
        ))}
        {ticksX.map(r => (
          <text key={r} x={x(r)} y={H - 10} textAnchor="middle" fill="#64748b" fontSize={11}>{r.toFixed(2).replace(".", ",")}</text>
        ))}
        {markers.map((m, i) => (
          <g key={m.label}>
            <line x1={x(m.r)} x2={x(m.r)} y1={M.top} y2={M.top + innerH}
              stroke={m.label === "seuil de sortie" ? "#f8717188" : "#334155"} strokeDasharray="3 3" />
            {/* Étiquettes décalées en hauteur : les repères peuvent être proches */}
            <text x={x(m.r) + 4} y={M.top + 10 + i * 14} fill="#94a3b8" fontSize={11}>{m.label} {fx4(m.r)}</text>
          </g>
        ))}
        <path d={path} fill="none" stroke="#818cf8" strokeWidth={2} />
        <circle cx={x(rate)} cy={y(val(rate))} r={5} fill="#818cf8" stroke="#020817" strokeWidth={2} />
        {hover != null && (
          <g pointerEvents="none">
            <line x1={x(hover)} x2={x(hover)} y1={M.top} y2={M.top + innerH} stroke="#64748b" />
            <circle cx={x(hover)} cy={y(val(hover))} r={4} fill="#e2e8f0" />
          </g>
        )}
      </svg>
      {hover != null && (
        <div style={{
          position: "absolute", top: 8, pointerEvents: "none",
          left: Math.min(x(hover) + 12, width - 190),
          background: "#0f172a", border: "1px solid #1e293b", borderRadius: 6,
          padding: "6px 10px", fontSize: 12, color: "#e2e8f0", whiteSpace: "nowrap",
        }}>
          <div style={{ color: "#94a3b8" }}>EUR/USD {fx4(hover)}</div>
          <div style={{ fontVariantNumeric: "tabular-nums" }}>P&L {delta(val(hover), unit)}</div>
          <div style={{ color: "#64748b", fontSize: 11 }}>clic = placer le curseur ici</div>
        </div>
      )}
    </div>
  );
}

const EUR_SHORT_RANGE = [0.50, 1.30];

// Seuil de sortie par défaut (modifiable sur la page, non mémorisé : pas de localStorage)
const EXIT_THRESHOLD_DEFAULT = 1.12;

function EurShortRules({ d, threshold, onThreshold }) {
  const c = d.carry;
  const now = d.eur_usd_now;
  const margin = threshold / now - 1;
  const crossed = now >= threshold;
  const atThreshold = eurShortAt(d, threshold);
  const pts = v => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pt`;
  const rate = v => `${(v * 100).toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
  const status = ok => (
    <span style={{
      fontSize: 11, padding: "2px 8px", borderRadius: 4, marginLeft: 8,
      color: ok ? "#22c55e" : "#f87171", border: `1px solid ${ok ? "#22c55e55" : "#f8717155"}`,
    }}>{ok ? "✓ OK" : "✕ règle de sortie déclenchée"}</span>
  );
  const box = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", flex: "1 1 360px" };
  const big = color => ({ color, fontSize: 22, fontWeight: 700, fontVariantNumeric: "tabular-nums" });
  const small = { color: "#64748b", fontSize: 11, marginTop: 4, lineHeight: 1.6 };

  return (
    <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
      <div style={box}>
        <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 8 }}>
          Écart de portage ({c ? Math.round(c.days) : 30} derniers jours){c && status(c.spread >= 0)}
        </div>
        {c ? (<>
          <div style={big(signColor(c.spread))}>{pts(c.spread)}</div>
          <div style={small}>
            sDAI {rate(c.sdai_rate)} − emprunt EURe {rate(c.eure_rate)} (par an, mesurés on-chain)<br />
            Aux taux actuels, hors change : {delta(c.short_usd_per_year, "$")}/an sur le short,
            {" "}{delta(c.position_usd_per_year, "$")}/an pour toute la position<br />
            Règle : sortir si l&apos;écart devient négatif (l&apos;emprunt coûte plus que le sDAI ne rapporte).
          </div>
        </>) : (
          <div style={small}>Pas encore de mesure : cliquer sur « Rafraîchir » pour lire les indices on-chain.</div>
        )}
      </div>

      <div style={box}>
        <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 8, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          Seuil de sortie EUR/USD
          <input type="number" step={0.005} min={0.9} max={1.5} value={threshold}
            onChange={e => e.target.value && onThreshold(+e.target.value)}
            aria-label="Seuil de sortie EUR/USD"
            style={{
              width: 80, background: "#020817", color: "#e2e8f0", border: "1px solid #1e293b",
              borderRadius: 4, padding: "2px 6px", fontFamily: "inherit", fontSize: 12,
            }} />
          {status(!crossed)}
        </div>
        <div style={big(signColor(margin))}>{pct(margin, 1)}</div>
        <div style={small}>
          de marge : l&apos;euro est à {fx4(now)}, il doit {crossed ? "redescendre" : "monter"} de{" "}
          {Math.abs(Math.round((threshold - now) * 10000))} points de base pour {crossed ? "repasser sous" : "toucher"} {fx4(threshold)}<br />
          Si le seuil est atteint : P&L du système {delta(atThreshold.pnlUsd, "$")} ({delta(atThreshold.pnlEur, "€")}),
          {" "}soit {delta(atThreshold.pnlUsd - eurShortAt(d, now).pnlUsd, "$")} par rapport à aujourd&apos;hui<br />
          Point mort du système : {fx4(d.breakeven_usd)}. Le seuil doit rester en dessous pour sortir gagnant.
        </div>
      </div>
    </div>
  );
}

function EurShortRecap({ d }) {
  const rc = d.recap, s = rc.sdai, debt = rc.debt, ae = rc.aeure;
  const n0 = v => Math.round(v).toLocaleString("fr-FR");
  const n2 = v => v.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const monthFr = iso => new Date(iso).toLocaleDateString("fr-FR", { month: "short", year: "numeric" });
  const todayFr = new Date(d.snapshot_at).toLocaleDateString("fr-FR");
  const daiIn = s.usd_in, daiNow = s.qty_now * d.sdai_price;
  // Pour la dette, une hausse est une perte : la couleur suit l'effet sur toi, pas le signe
  const rows = [
    {
      label: "Garantie sDAI",
      qIn: `${n2(s.qty_in)} sDAI`, qInSub: `= ${n0(daiIn)} DAI`,
      usdIn: s.usd_in, eurIn: s.eur_in,
      qNow: `${n2(s.qty_now)} sDAI`, qNowSub: `= ${n0(daiNow)} DAI (+${n0(daiNow - daiIn)})`,
      usdNow: s.usd_now, eurNow: s.eur_now, sign: 1,
    },
    {
      label: "Dette EURe",
      qIn: `${n0(debt.eur_in)} €`, qInSub: `${n0(debt.borrowed_eur)} emprunté − ${n0(debt.repaid_eur)} remboursé`,
      usdIn: debt.usd_in, eurIn: debt.eur_in,
      qNow: `${n0(debt.eur_now)} €`, qNowSub: `+${n0(debt.eur_now - debt.eur_in)} € d'intérêts`,
      usdNow: debt.usd_now, eurNow: debt.eur_now, sign: -1,
    },
    {
      label: "EURe déposé (récompenses Aave)",
      qIn: "—", usdIn: 0, eurIn: 0,
      qNow: `${n2(ae.eur_now)} €`, usdNow: ae.usd_now, eurNow: ae.eur_now, sign: 1,
    },
  ];
  const net = {
    usdIn: s.usd_in - debt.usd_in, eurIn: s.eur_in - debt.eur_in,
    usdNow: s.usd_now + ae.usd_now - debt.usd_now, eurNow: s.eur_now + ae.eur_now - debt.eur_now,
  };
  const cell = (main, sub, extra = {}) => (
    <td style={TD({ textAlign: "right", ...extra })}>
      <div>{main}</div>
      {sub && <div style={{ color: "#475569", fontSize: 11, marginTop: 2 }}>{sub}</div>}
    </td>
  );
  const varCells = (r, sign) => {
    const du = r.usdNow - r.usdIn, de = r.eurNow - r.eurIn;
    return (<>
      {cell(delta(du, "$"), null, { color: signColor(sign * du) })}
      {cell(delta(de, "€"), null, { color: signColor(sign * de) })}
    </>);
  };
  const groupTh = { ...TH_STYLE(true), borderBottom: "1px solid #1e293b", textAlign: "center", color: "#94a3b8" };

  return (
    <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", marginBottom: 24, overflowX: "auto" }}>
      <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 8 }}>Récapitulatif de la position</div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr>
            <th />
            <th colSpan={3} style={groupTh}>Au moment des mouvements ({monthFr(rc.first_date)} → {monthFr(rc.last_date)}), au cours de chaque jour</th>
            <th colSpan={3} style={groupTh}>Aujourd&apos;hui ({todayFr}, EUR/USD {fx4(d.eur_usd_now)})</th>
            <th colSpan={2} style={groupTh}>Variation</th>
          </tr>
          <tr style={{ borderBottom: "1px solid #1e293b" }}>
            {[["Poste"], ["Quantité", 1], ["en $", 1], ["en €", 1], ["Quantité", 1], ["en $", 1], ["en €", 1], ["$", 1], ["€", 1]].map(([h, r], i) => (
              <th key={i} style={TH_STYLE(r)}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label} style={{ borderBottom: "1px solid #1e293b" }}>
              <td style={TD({ color: "#e2e8f0", fontFamily: "inherit" })}>{r.label}</td>
              {cell(r.qIn, r.qInSub)}
              {cell(r.usdIn ? `${n0(r.usdIn)} $` : "—")}
              {cell(r.eurIn ? `${n0(r.eurIn)} €` : "—")}
              {cell(r.qNow, r.qNowSub)}
              {cell(`${n0(r.usdNow)} $`)}
              {cell(`${n0(r.eurNow)} €`)}
              {varCells(r, r.sign)}
            </tr>
          ))}
          <tr>
            <td style={TD({ color: "#e2e8f0", fontWeight: 700, fontFamily: "inherit" })}>Valeur nette (dépôts − dette)</td>
            <td />
            {cell(`${n0(net.usdIn)} $`, null, { fontWeight: 700 })}
            {cell(`${n0(net.eurIn)} €`, null, { fontWeight: 700 })}
            <td />
            {cell(`${n0(net.usdNow)} $`, null, { fontWeight: 700 })}
            {cell(`${n0(net.eurNow)} €`, null, { fontWeight: 700 })}
            {varCells(net, 1)}
          </tr>
        </tbody>
      </table>
      <p style={{ color: "#475569", fontSize: 11, margin: "10px 0 0", lineHeight: 1.6 }}>
        Le nombre de sDAI ne bouge pas : c&apos;est la valeur d&apos;un sDAI qui monte (cours on-chain : {fx4(s.usd_in / s.qty_in)} $ en moyenne à
        l&apos;achat, {fx4(d.sdai_price)} $ aujourd&apos;hui). La dette, elle, se compte en EURe et grossit avec les intérêts.
        La valeur nette de départ diffère du capital apporté ({n0(d.capital_usd)} $) des récompenses Aave en EURe reconverties en sDAI.
      </p>
    </div>
  );
}

function EurShortPage() {
  const [d, setD] = useState(null);
  const [rate, setRate] = useState(null);
  const [cur, setCur] = useState("usd");
  const [threshold, setThreshold] = useState(EXIT_THRESHOLD_DEFAULT);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState(null);

  const load = data => {
    setD(data);
    if (data) setRate(Math.round(data.eur_usd_now * 10000) / 10000);
  };

  useEffect(() => {
    fetch(`${API_BASE}/stats/eur-short`).then(r => r.json()).then(load);
  }, []);

  // Nouvelle photo (Zerion, Mempool) + cours BCE et sDAI, puis recalcul côté API
  const refresh = () => {
    setRefreshing(true);
    setRefreshError(null);
    fetch(`${API_BASE}/stats/eur-short/refresh`, { method: "POST" })
      .then(async r => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.detail || `HTTP ${r.status}`);
        load(body);
      })
      .catch(e => setRefreshError(e.message))
      .finally(() => setRefreshing(false));
  };

  if (!d) return <div style={{ color: "#475569", fontSize: 12 }}>Chargement… (aucun flux Aave Gnosis ou aucune photo du patrimoine si ça reste vide)</div>;

  const at = eurShortAt(d, rate);
  const now = eurShortAt(d, d.eur_usd_now);
  const box = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px" };
  const startFr = new Date(d.start_date).toLocaleDateString("fr-FR", { day: "numeric", month: "long", year: "numeric" });
  const fmtMoney = (v, u) => `${Math.round(v).toLocaleString("fr-FR")} ${u}`;
  const ccyBtn = (id, label) => (
    <button onClick={() => setCur(id)} style={{
      padding: "3px 10px", borderRadius: 5, border: "1px solid",
      borderColor: cur === id ? "#4f46e5" : "#1e293b", background: cur === id ? "#4f46e522" : "transparent",
      color: cur === id ? "#818cf8" : "#475569", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
    }}>{label}</button>
  );

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        <button onClick={refresh} disabled={refreshing || DEMO} title={DEMO ? "Désactivé en démo : appelle des API réelles" : undefined} style={{
          padding: "6px 14px", borderRadius: 6, border: "1px solid #4f46e5",
          background: refreshing ? "transparent" : "#4f46e522", color: refreshing ? "#475569" : "#818cf8",
          cursor: refreshing ? "wait" : "pointer", fontSize: 12, fontFamily: "inherit",
        }}>{refreshing ? "Rafraîchissement… (≈ 10 s)" : "↻ Rafraîchir"}</button>
        <span style={{ color: "#64748b", fontSize: 12 }}>
          Photo du {new Date(d.snapshot_at).toLocaleString("fr-FR")} · sDAI {fx4(d.sdai_price)} $ ({d.sdai_price_source})
        </span>
        {refreshError && <span style={{ color: "#f87171", fontSize: 12 }}>{refreshError}</span>}
      </div>
      <p style={{ color: "#64748b", fontSize: 12, marginTop: 0, maxWidth: 820, lineHeight: 1.6 }}>
        Aave V3 Gnosis : garantie en sDAI (dollar qui rapporte), dette en EURe. Le système gagne quand l'euro baisse face au dollar
        et quand le rendement du sDAI dépasse le taux d'emprunt de l'EURe. En place depuis le {startFr} ({d.days} jours).
        Capital = apports nets valorisés au cours de chaque jour ; annualisé = TRI (XIRR), qui tient compte des dates d'apport.
      </p>

      <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
        <StatCard label="Capital net apporté" value={fmtMoney(d.capital_usd, "$")} sub={fmtMoney(d.capital_eur, "€")} />
        <StatCard label="P&L aujourd'hui" value={delta(now.pnlUsd, "$")} sub={delta(now.pnlEur, "€")} />
        <StatCard label="Rendement total" value={pct(now.pctUsd)} sub={`${pct(now.pctEur)} en €`} />
        <StatCard label="Annualisé (XIRR)" value={pct(now.xirrUsd)} sub={`${pct(now.xirrEur)} en €`} />
        <StatCard label="Point mort du système" value={fx4(d.breakeven_usd)} sub={`${fx4(d.breakeven_eur)} mesuré en €`} />
        <StatCard label="Point mort du short seul" value={fx4(d.short.breakeven)} sub={`entrée moyenne ${fx4(d.short.avg_entry)}`} />
      </div>

      <EurShortRecap d={d} />
      <EurShortRules d={d} threshold={threshold} onThreshold={setThreshold} />

      <div style={{ ...box, marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap", marginBottom: 12 }}>
          <span style={{ color: "#94a3b8", fontSize: 13 }}>EUR/USD simulé</span>
          <span style={{ color: "#e2e8f0", fontSize: 26, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{fx4(rate)}</span>
          <span style={{ color: "#64748b", fontSize: 12 }}>
            {pct(rate / d.eur_usd_now - 1, 2)} vs aujourd'hui ({fx4(d.eur_usd_now)})
          </span>
          <button onClick={() => setRate(Math.round(d.eur_usd_now * 10000) / 10000)} style={{
            marginLeft: "auto", padding: "3px 10px", borderRadius: 5, border: "1px solid #1e293b",
            background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
          }}>revenir à aujourd'hui</button>
        </div>
        <input type="range" min={EUR_SHORT_RANGE[0]} max={EUR_SHORT_RANGE[1]} step={0.0005} value={rate}
          onChange={e => setRate(+e.target.value)} style={{ width: "100%", accentColor: "#818cf8" }}
          aria-label="Taux EUR/USD simulé" />

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 16, margin: "16px 0" }}>
          {[
            ["P&L du système", delta(at.pnlUsd, "$"), delta(at.pnlEur, "€"), at.pnlUsd],
            ["Rendement total", pct(at.pctUsd), `${pct(at.pctEur)} en €`, at.pctUsd],
            ["Annualisé (XIRR)", pct(at.xirrUsd), `${pct(at.xirrEur)} en €`, at.xirrUsd ?? 0],
            ["Short seul", delta(at.shortUsd, "$"), "EURe emprunté → sDAI, intérêts compris", at.shortUsd],
          ].map(([label, v, sub, sign]) => (
            <div key={label}>
              <div style={{ color: "#475569", fontSize: 11, marginBottom: 4 }}>{label}</div>
              <div style={{ color: signColor(sign), fontSize: 20, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{v}</div>
              <div style={{ color: "#64748b", fontSize: 11, marginTop: 2 }}>{sub}</div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <span style={{ color: "#94a3b8", fontSize: 12 }}>P&L du système selon l'EUR/USD, mesuré en</span>
          {ccyBtn("usd", "$")}{ccyBtn("eur", "€")}
        </div>
        <EurShortChart d={d} rate={rate} onRate={setRate} cur={cur} threshold={threshold} />
        <p style={{ color: "#475569", fontSize: 11, margin: "8px 0 0" }}>
          À gauche du point mort tu es gagnant. Simulation aux soldes de la photo du {new Date(d.snapshot_at).toLocaleString("fr-FR")} :
          le rendement futur du sDAI et les intérêts futurs de l'EURe ne sont pas projetés.
        </p>
      </div>

      <EurShortHistory version={d.snapshot_at} cur={cur} />

      <details style={box}>
        <summary style={{ color: "#94a3b8", fontSize: 13, cursor: "pointer" }}>
          Mouvements Aave Gnosis ({d.flows.length}) · {Math.round(d.short.principal_eur).toLocaleString("fr-FR")} € de principal emprunté, dette actuelle {Math.round(d.debt_eur).toLocaleString("fr-FR")} €
        </summary>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, marginTop: 12 }}>
          <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
            {[["Date"], ["Mouvement"], ["Montant", 1], ["EUR/USD", 1], ["Prix sDAI", 1], ["Apport $", 1], ["Apport €", 1]].map(([h, r]) => (
              <th key={h} style={TH_STYLE(r)}>{h}</th>
            ))}
          </tr></thead>
          <tbody>
            {d.flows.map(f => (
              <tr key={f.tx_hash} style={{ borderBottom: "1px solid #0f172a" }}>
                <td style={TD({ color: "#64748b" })}><ExplorerLink hash={f.tx_hash} chain="gnosis" /> {f.date}</td>
                <td style={TD({ color: f.kind === "borrow" ? "#818cf8" : "#94a3b8" })}>{FLOW_LABELS[f.kind]} {f.asset}</td>
                <td style={TD({ textAlign: "right" })}>{num(f.amount)}</td>
                <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{fx4(f.eur_usd)}</td>
                <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{fx4(f.sdai_usd)}</td>
                <td style={TD({ textAlign: "right" })}>{delta(f.usd, "$")}</td>
                <td style={TD({ textAlign: "right" })}>{delta(f.eur, "€")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}

// ── HISTORIQUE DU SHORT EUR ────────────────────────────────────────────────

function EurShortHistory({ version, cur }) {
  const [h, setH] = useState(null);
  const [width, setWidth] = useState(800);
  const [hover, setHover] = useState(null);
  const boxRef = useRef(null);
  useEffect(() => {
    fetch(`${API_BASE}/stats/eur-short/history`).then(r => r.json()).then(setH);
  }, [version]);
  useEffect(() => {
    if (!boxRef.current) return;
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width));
    ro.observe(boxRef.current);
    return () => ro.disconnect();
  }, [h]);
  if (!h) return null;

  const key = cur === "usd" ? "pnl_usd" : "pnl_eur";
  const unit = cur === "usd" ? "$" : "€";
  const pts = h.points.map(p => ({ ...p, t: Date.parse(p.date) }));
  const H = 240, M = { top: 16, right: 16, bottom: 28, left: 64 };
  const innerW = Math.max(width - M.left - M.right, 100), innerH = H - M.top - M.bottom;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t;
  const step = 100;
  const vals = pts.map(p => p[key]);
  const yMax = Math.ceil(Math.max(...vals, 0) / step) * step, yMin = Math.floor(Math.min(...vals, 0) / step) * step;
  const x = t => M.left + (t - t0) / (t1 - t0) * innerW;
  const y = v => M.top + (yMax - v) / (yMax - yMin) * innerH;
  const path = pts.map((p, i) => `${i ? "L" : "M"}${x(p.t).toFixed(1)},${y(p[key]).toFixed(1)}`).join("");
  const worst = pts.reduce((a, b) => (b[key] < a[key] ? b : a));
  const ticksY = []; for (let v = yMin; v <= yMax; v += step) ticksY.push(v);
  const ticksX = [];
  for (let d = new Date(Date.UTC(new Date(t0).getUTCFullYear(), new Date(t0).getUTCMonth() + 1, 1)); d.getTime() <= t1; d.setUTCMonth(d.getUTCMonth() + 3)) ticksX.push(d.getTime());
  const nearest = e => {
    const rect = e.currentTarget.getBoundingClientRect();
    const t = t0 + (e.clientX - rect.left - M.left) / innerW * (t1 - t0);
    return pts.reduce((a, b) => (Math.abs(b.t - t) < Math.abs(a.t - t) ? b : a));
  };
  const dateFr = t => new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const negDays = pts.filter(p => p[key] < 0).length;

  return (
    <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", marginBottom: 24 }}>
      <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 4 }}>P&L du système depuis le début (en {unit})</div>
      <div style={{ color: "#64748b", fontSize: 11, marginBottom: 8 }}>
        Pire moment : {delta(worst[key], unit)} le {dateFr(worst.t)} (EUR/USD {fx4(worst.eur_usd)}) ·
        {" "}en perte sur {negDays} des {pts.length} relevés · un relevé par semaine + chaque mouvement, indices lus on-chain
      </div>
      <div ref={boxRef} style={{ position: "relative" }}>
        <svg width={width} height={H} style={{ display: "block" }}
          onMouseMove={e => setHover(nearest(e))} onMouseLeave={() => setHover(null)}>
          {ticksY.map(v => (
            <g key={v}>
              <line x1={M.left} x2={M.left + innerW} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#475569" : "#1e293b"} />
              <text x={M.left - 8} y={y(v) + 4} textAnchor="end" fill="#64748b" fontSize={11}>
                {`${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toLocaleString("fr-FR")} ${unit}`}
              </text>
            </g>
          ))}
          {ticksX.map(t => (
            <text key={t} x={x(t)} y={H - 8} textAnchor={x(t) > M.left + innerW - 30 ? "end" : "middle"} fill="#64748b" fontSize={11}>
              {new Date(t).toLocaleDateString("fr-FR", { month: "short", year: "2-digit", timeZone: "UTC" })}
            </text>
          ))}
          <path d={path} fill="none" stroke="#818cf8" strokeWidth={2} />
          <circle cx={x(worst.t)} cy={y(worst[key])} r={4} fill="#f87171" stroke="#0f172a" strokeWidth={2} />
          <text x={x(worst.t) + 8} y={y(worst[key]) + 4} fill="#94a3b8" fontSize={11}>pire moment</text>
          {hover && (
            <g pointerEvents="none">
              <line x1={x(hover.t)} x2={x(hover.t)} y1={M.top} y2={M.top + innerH} stroke="#64748b" />
              <circle cx={x(hover.t)} cy={y(hover[key])} r={4} fill="#e2e8f0" />
            </g>
          )}
        </svg>
        {hover && (
          <div style={{
            position: "absolute", top: 8, pointerEvents: "none", left: Math.min(x(hover.t) + 12, width - 230),
            background: "#0f172a", border: "1px solid #1e293b", borderRadius: 6, padding: "6px 10px",
            fontSize: 12, color: "#e2e8f0", whiteSpace: "nowrap", lineHeight: 1.6,
          }}>
            <div style={{ color: "#94a3b8" }}>{dateFr(hover.t)} · EUR/USD {fx4(hover.eur_usd)}</div>
            <div>Système {delta(hover.pnl_usd, "$")} · {delta(hover.pnl_eur, "€")}</div>
            <div style={{ color: "#94a3b8" }}>Short seul {delta(hover.short_usd, "$")} · dette {Math.round(hover.debt_eur).toLocaleString("fr-FR")} €</div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── RISQUE : liquidations, variation 24 h, échéances PT ────────────────────

const DRIVER_LABEL = { BTC: "BTC", ETH: "ETH", EUR: "EUR/USD", "BTC+ETH": "BTC et ETH ensemble" };

function fmtPrice(driver, v) {
  if (v == null) return "—";
  return driver === "EUR" ? fx4(v) : `${Math.round(v).toLocaleString("fr-FR")} $`;
}

// HF si les moteurs de prix bougent de m (1 = inchangé) ; seuil moyen LT supposé constant
function hfAt(market, mult) {
  const sum = side => Object.entries(market[side]).reduce((s, [d, v]) => s + v * (mult[d] ?? 1), 0);
  const debt = sum("debt");
  return debt > 0 ? market.lt * sum("collateral") / debt : null;
}

function RiskPage() {
  const [d, setD] = useState(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState(null);
  const [btcMove, setBtcMove] = useState(0);
  const [ethFollows, setEthFollows] = useState(true);

  useEffect(() => { fetch(`${API_BASE}/stats/risk`).then(r => r.json()).then(setD); }, []);

  const check = () => {
    setChecking(true);
    setError(null);
    fetch(`${API_BASE}/stats/risk/check`, { method: "POST" })
      .then(async r => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.detail || `HTTP ${r.status}`);
        setD(body);
      })
      .catch(e => setError(e.message))
      .finally(() => setChecking(false));
  };

  if (!d) return <div style={{ color: "#475569", fontSize: 12 }}>Chargement…</div>;

  const box = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", marginBottom: 24 };
  const title = { color: "#94a3b8", fontSize: 13, marginBottom: 8 };
  const small = { color: "#64748b", fontSize: 11, lineHeight: 1.6 };
  const at = iso => (iso ? new Date(iso).toLocaleString("fr-FR") : "jamais");
  const dc = d.day_change;
  const shown = dc.rows.filter(r => Math.abs(r.change_usd) >= 1);
  const others = dc.rows.filter(r => Math.abs(r.change_usd) < 1).reduce((s, r) => s + r.change_usd, 0);
  const mult = { BTC: 1 + btcMove, ETH: ethFollows ? 1 + btcMove : 1 };
  const btcNow = d.prices.BTC;

  return (
    <div>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 16, flexWrap: "wrap" }}>
        <button onClick={check} disabled={checking || DEMO} title={DEMO ? "Désactivé en démo : appelle des API réelles" : undefined} style={{
          padding: "6px 14px", borderRadius: 6, border: "1px solid #4f46e5",
          background: checking ? "transparent" : "#4f46e522", color: checking ? "#475569" : "#818cf8",
          cursor: checking ? "wait" : "pointer", fontSize: 12, fontFamily: "inherit",
        }}>{checking ? "Vérification… (≈ 5 s)" : "↻ Vérifier"}</button>
        <span style={small}>
          Dernière vérification : {at(d.health_at)} (santé des prêts on-chain, cours Binance {at(d.market_at)}) ·
          {" "}quantités : photo Zerion du {at(d.snapshot_at)} · sans Zerion, illimité
        </span>
        {error && <span style={{ color: "#f87171", fontSize: 12 }}>{error}</span>}
      </div>

      {/* Variation 24 h */}
      <div style={box}>
        <div style={title}>Variation sur 24 h (cours Binance, positions nettes : dettes en négatif)</div>
        {d.market_at ? (<>
          <div style={{ display: "flex", gap: 24, alignItems: "baseline", marginBottom: 12 }}>
            <span style={{ color: signColor(dc.total_usd), fontSize: 26, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{delta(dc.total_usd, "$")}</span>
            {dc.total_eur != null && <span style={{ color: signColor(dc.total_eur), fontSize: 18, fontVariantNumeric: "tabular-nums" }}>{delta(dc.total_eur, "€")}</span>}
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
              {[["Actif"], ["Quantité nette", 1], ["Il y a 24 h", 1], ["Maintenant", 1], ["Variation", 1], ["Effet $", 1]].map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{h}</th>)}
            </tr></thead>
            <tbody>
              {shown.map(r => (
                <tr key={r.asset} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={TD({ color: "#e2e8f0" })}>{r.asset}</td>
                  <td style={TD({ textAlign: "right" })}>{num(r.quantity)}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{num(r.open)}</td>
                  <td style={TD({ textAlign: "right" })}>{num(r.last)}</td>
                  <td style={TD({ textAlign: "right", color: signColor(r.pct) })}>{pct(r.pct, 2)}</td>
                  <td style={TD({ textAlign: "right", color: signColor(r.change_usd) })}>{delta(r.change_usd, "$")}</td>
                </tr>
              ))}
              {others !== 0 && (
                <tr><td style={TD({ color: "#64748b" })} colSpan={5}>Autres (moins de 1 $ chacun)</td>
                  <td style={TD({ textAlign: "right", color: "#64748b" })}>{delta(others, "$")}</td></tr>
              )}
            </tbody>
          </table>
          <div style={{ ...small, marginTop: 8 }}>Stablecoins, sDAI et PT exclus. Un jeton dont le prix Zerion diffère trop du cours Binance (ex. un faux jeton au même symbole) est ignoré.</div>
        </>) : <div style={small}>Pas encore de cours : cliquer sur « Vérifier ».</div>}
      </div>

      {/* Liquidations */}
      <div style={box}>
        <div style={title}>Prix de liquidation des prêts</div>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
            {[["Marché"], ["Garantie", 1], ["Dette", 1], ["Santé", 1], ["Liquidation si…"], ["Santé (scénario)", 1]].map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{h}</th>)}
          </tr></thead>
          <tbody>
            {d.markets.map(m => {
              const hfS = m.lt ? hfAt(m, mult) : null;
              return (
                <tr key={`${m.protocol}-${m.chain}-${m.wallet}`} style={{ borderBottom: "1px solid #1e293b", verticalAlign: "top" }}>
                  <td style={TD({ color: "#e2e8f0", fontFamily: "inherit" })}>
                    {m.protocol} <span style={{ color: CHAIN_COLORS[m.chain] || "#94a3b8" }}>{m.chain}</span>
                    <div style={small}>{m.assets.map(a => `${a.kind === "loan" ? "dette" : "dépôt"} ${a.asset}`).join(" · ")}</div>
                  </td>
                  <td style={TD({ textAlign: "right" })}>{usd(m.collateral_usd)}</td>
                  <td style={TD({ textAlign: "right" })}>{usd(m.debt_usd)}</td>
                  <td style={TD({ textAlign: "right" })}>{m.health_factor ? m.health_factor.toFixed(2).replace(".", ",") : "—"}</td>
                  <td style={TD({ fontFamily: "inherit" })}>
                    {m.liquidations.length === 0 && <span style={{ color: "#64748b" }}>pas de risque de marché suivi (garanties stables)</span>}
                    {m.liquidations.map(l => (
                      <div key={l.driver}>
                        {DRIVER_LABEL[l.driver]} :{" "}
                        {l.price_liq == null
                          ? <span style={{ color: "#64748b" }}>pas de liquidation possible</span>
                          : <>
                            {l.driver === "BTC+ETH" ? "BTC à " : ""}<b>{fmtPrice(l.driver.split("+")[0], l.price_liq)}</b>
                            <span style={{ color: "#64748b" }}> ({pct(l.multiplier - 1)})</span>
                          </>}
                      </div>
                    ))}
                  </td>
                  <td style={TD({ textAlign: "right", color: hfS == null ? "#64748b" : hfS < 1 ? "#f87171" : hfS < 1.2 ? "#fbbf24" : "#e2e8f0" })}>
                    {hfS == null ? "—" : `${hfS.toFixed(2).replace(".", ",")}${hfS < 1 ? " ✕ liquidé" : hfS < 1.2 ? " ⚠" : ""}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div style={{ marginTop: 16, display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
          <span style={{ color: "#94a3b8", fontSize: 13 }}>Scénario BTC</span>
          <span style={{ color: "#e2e8f0", fontSize: 22, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
            {btcNow ? `${Math.round(btcNow * (1 + btcMove)).toLocaleString("fr-FR")} $` : "—"}
          </span>
          <span style={{ color: signColor(btcMove), fontSize: 12 }}>{pct(btcMove)}</span>
          <label style={{ color: "#94a3b8", fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={ethFollows} onChange={e => setEthFollows(e.target.checked)} />
            l&apos;ETH suit (même %)
          </label>
          <button onClick={() => setBtcMove(0)} style={{
            marginLeft: "auto", padding: "3px 10px", borderRadius: 5, border: "1px solid #1e293b",
            background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
          }}>revenir au cours actuel</button>
        </div>
        <input type="range" min={-0.8} max={0.5} step={0.005} value={btcMove} onChange={e => setBtcMove(+e.target.value)}
          style={{ width: "100%", accentColor: "#818cf8" }} aria-label="Variation du BTC simulée" />
        <div style={{ ...small, marginTop: 6 }}>
          Garantie, dette et santé lues on-chain ; répartition par actif d&apos;après la photo Zerion. Le seuil de liquidation moyen
          (santé × dette ÷ garantie) est supposé constant : exact si les garanties ont le même seuil, approché sinon.
          L&apos;EUR/USD reste au cours du jour ici (voir l&apos;onglet Short EUR). ⚠ santé sous 1,2 · ✕ sous 1 = liquidation.
        </div>
      </div>

      {/* Échéances PT */}
      {d.pt.length > 0 && (
        <div style={box}>
          <div style={title}>Échéances des PT (Pendle)</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
              {[["Jeton"], ["Échéance"], ["Jours restants", 1], ["Quantité", 1], ["Prix", 1], ["Valeur", 1], ["À l'échéance*", 1], ["Rendement implicite*", 1]].map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{h}</th>)}
            </tr></thead>
            <tbody>
              {d.pt.map(p => (
                <tr key={p.asset} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={TD({ color: "#e2e8f0" })}>{p.asset}<div style={small}>{p.chain}</div></td>
                  <td style={TD()}>{new Date(p.maturity).toLocaleDateString("fr-FR")}</td>
                  <td style={TD({ textAlign: "right", color: p.days_left <= 14 ? "#fbbf24" : "#e2e8f0" })}>
                    {p.days_left <= 0 ? "échu : à récupérer" : `${p.days_left} j${p.days_left <= 14 ? " ⚠" : ""}`}
                  </td>
                  <td style={TD({ textAlign: "right" })}>{num(p.quantity)}</td>
                  <td style={TD({ textAlign: "right" })}>{p.price ? p.price.toFixed(4).replace(".", ",") : "—"}</td>
                  <td style={TD({ textAlign: "right" })}>{p.value_usd != null ? usd(p.value_usd) : "—"}</td>
                  <td style={TD({ textAlign: "right" })}>
                    {p.value_at_maturity != null ? usd(p.value_at_maturity) : "—"}
                    {p.value_at_maturity != null && p.value_usd != null && <div style={small}>{delta(p.value_at_maturity - p.value_usd, "$")}</div>}
                  </td>
                  <td style={TD({ textAlign: "right", color: p.implied_apy > 0.2 ? "#fbbf24" : "#e2e8f0" })}>
                    {p.implied_apy != null ? `${pct(p.implied_apy)}${p.implied_apy > 0.2 ? " ⚠" : ""}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ ...small, marginTop: 8 }}>
            * Hypothèse : 1 PT vaut 1 $ à l&apos;échéance (sous-jacent dollar). ⚠ au-delà de 20 % par an, le marché décote
            fortement le jeton : il price un risque sur le sous-jacent (décrochage, liquidité), pas un cadeau.
          </div>
        </div>
      )}
    </div>
  );
}

export default function App() {
  const [tab, setTab] = useState("dashboard");
  const [txs, setTxs] = useState([]);
  const [total, setTotal] = useState(0);
  const [totalAll, setTotalAll] = useState(0);    // count sans filtres (pour les stats)
  const [swapsAll, setSwapsAll] = useState(0);
  const [chainsAll, setChainsAll] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [filters, setFilters] = useState({ source: "all", type: "all", wallet: "all", search: "" });
  const [wallets, setWallets] = useState([]);
  const [page, setPage] = useState(1);
  const PER_PAGE = 50;

  // Chargement initial des stats globales + liste des wallets (une seule fois)
  useEffect(() => {
    fetch(`${API_BASE}/stats`)
      .then(r => r.json())
      .then(d => {
        setTotalAll(d.total_transactions);
        setSwapsAll(d.by_type?.swap || 0);
        setChainsAll(Object.keys(d.by_source || {}).length);
      });
    // Wallets : on charge une page large pour extraire les adresses distinctes
    fetch(`${API_BASE}/transactions?limit=500`)
      .then(r => r.json())
      .then(data => setWallets([...new Set(data.map(t => t.wallet_address).filter(Boolean))]));
  }, []);

  // Chargement paginé selon filtres + page courante
  useEffect(() => {
    setLoading(true);
    const p = new URLSearchParams({ limit: PER_PAGE, offset: (page - 1) * PER_PAGE });
    if (filters.source !== "all") p.set("source", filters.source);
    if (filters.type   !== "all") p.set("tx_type", filters.type);
    if (filters.wallet !== "all") p.set("wallet_address", filters.wallet);
    if (filters.search)           p.set("search", filters.search);

    const countP = new URLSearchParams(p);
    countP.delete("limit"); countP.delete("offset");

    Promise.all([
      fetch(`${API_BASE}/transactions?${p}`).then(r => r.json()),
      fetch(`${API_BASE}/transactions/count?${countP}`).then(r => r.json()),
    ])
      .then(([data, cnt]) => { setTxs(data); setTotal(cnt.total); setLoading(false); })
      .catch(e => { setError(e.message); setLoading(false); });
  }, [filters, page]);

  const paginated = txs;
  const totalPages = Math.ceil(total / PER_PAGE);

  const handleExpand = (id) => setExpandedId(prev => prev === id ? null : id);

  const NAV_TABS = [
    { id: "dashboard",   label: "Dashboard" },
    { id: "annotations", label: "Annotations" },
    { id: "btc",         label: "BTC" },
    { id: "patrimoine",  label: "Patrimoine" },
    { id: "eur-short",   label: "Short EUR" },
    { id: "risque",      label: "Risque" },
  ];

  return (
    <div style={{
      minHeight: "100vh",
      background: "#020817",
      color: "#e2e8f0",
      fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
      padding: "32px 40px",
    }}>
      {/* Header */}
      <div style={{ marginBottom: 24 }}>
        <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
          <span style={{ color: "#4f46e5" }}>⬡</span> crypto-tracker
          {DEMO && (
            <span style={{
              marginLeft: 12, fontSize: 11, fontWeight: 600, verticalAlign: "middle", padding: "3px 8px",
              borderRadius: 4, border: "1px solid #c98500", color: "#facc15", letterSpacing: "0.04em",
            }}>DÉMO · données fictives, cours réels</span>
          )}
        </h1>
        <p style={{ color: "#475569", fontSize: 12, marginTop: 4 }}>
          Transactions personnelles — Binance · Ethereum · Polygon · Gnosis
        </p>
      </div>

      {/* Nav tabs */}
      <div style={{ display: "flex", gap: 4, marginBottom: 32, borderBottom: "1px solid #1e293b", paddingBottom: 0 }}>
        {NAV_TABS.map(t => (
          <button key={t.id} onClick={() => setTab(t.id)} style={{
            padding: "8px 18px",
            background: "transparent",
            border: "none",
            borderBottom: `2px solid ${tab === t.id ? "#4f46e5" : "transparent"}`,
            color: tab === t.id ? "#818cf8" : "#475569",
            cursor: "pointer",
            fontSize: 13,
            fontFamily: "inherit",
            fontWeight: tab === t.id ? 600 : 400,
            marginBottom: -1,
            transition: "color 0.15s",
          }}>{t.label}</button>
        ))}
      </div>

      {tab === "annotations" && <AnnotatePage />}
      {tab === "btc" && <RecapPage />}
      {tab === "patrimoine" && <PortfolioPage />}
      {tab === "eur-short" && <EurShortPage />}
      {tab === "risque" && <RiskPage />}

      {tab === "dashboard" && (
        <>
          {/* Stats */}
          <div style={{ display: "flex", gap: 12, marginBottom: 28, flexWrap: "wrap" }}>
            <StatCard label="Transactions totales" value={totalAll.toLocaleString()} />
            <StatCard label="Swaps" value={swapsAll.toLocaleString()} />
            <StatCard label="Chains" value={chainsAll} />
            <StatCard label="Filtrées" value={total.toLocaleString()} sub={`page ${page}/${totalPages || 1}`} />
          </div>

          {/* Filtres */}
          <Filters
            filters={filters}
            onChange={f => { setFilters(f); setPage(1); }}
            wallets={wallets}
          />

          {/* Table */}
          {loading && <div style={{ color: "#475569", padding: 40, textAlign: "center" }}>Chargement…</div>}
          {error && <div style={{ color: "#ef4444", padding: 20 }}>Erreur API : {error} — démarre le backend (api/server.py)</div>}
          {!loading && !error && (
            <>
              <div style={{ overflowX: "auto", borderRadius: 10, border: "1px solid #1e293b" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #1e293b" }}>
                      {["Date", "Source", "Type", "Montant", "Fee", "Status"].map(h => (
                        <th key={h} style={{
                          padding: "10px 12px", textAlign: h === "Montant" ? "right" : "left",
                          color: "#475569", fontSize: 11, fontWeight: 600, letterSpacing: "0.05em",
                        }}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {paginated.map(tx => (
                      <TxRow
                        key={`${tx.source}-${tx.id}`}
                        tx={tx}
                        onExpand={handleExpand}
                        expanded={expandedId === tx.id}
                      />
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {totalPages > 1 && (
                <div style={{ display: "flex", gap: 6, justifyContent: "center", marginTop: 20, alignItems: "center" }}>
                  <PaginationBtn label="←" onClick={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1} active={false} />
                  {buildPageRange(page, totalPages).map((p, i) =>
                    p === "…"
                      ? <span key={`e${i}`} style={{ color: "#475569", padding: "0 4px" }}>…</span>
                      : <PaginationBtn key={p} label={p} onClick={() => setPage(p)} active={page === p} disabled={false} />
                  )}
                  <PaginationBtn label="→" onClick={() => setPage(p => Math.min(totalPages, p + 1))} disabled={page === totalPages} active={false} />
                  <span style={{ color: "#475569", fontSize: 11, marginLeft: 8 }}>{total} tx</span>
                </div>
              )}
            </>
          )}

        </>
      )}
    </div>
  );
}

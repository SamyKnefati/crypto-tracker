import { useState, useEffect, useMemo, useRef } from "react";
import { t as tr, tn, loc, dec, getLang, setLang } from "./i18n";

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
  const date = new Date(tx.timestamp_utc).toLocaleString(loc(), {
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
          <Badge label={TYPE_LABELS[tx.tx_type] ? tr(TYPE_LABELS[tx.tx_type]) : tx.tx_type} color="#475569" />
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
          <Field label={tr("Montant")}>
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
          <Field label={tr("Quantité")}>
            <span style={{ fontFamily: "monospace" }}>{Number(tx.trade.qty).toFixed(8)}</span>
          </Field>
          <Field label={tr("Prix unitaire")}>
            <span style={{ fontFamily: "monospace" }}>{Number(tx.trade.price).toFixed(2)} {tx.trade.quote_asset}</span>
          </Field>
          <Field label={tr("Total payé")}>
            <span style={{ fontFamily: "monospace" }}>{Number(tx.trade.quote_qty).toFixed(2)} {tx.trade.quote_asset}</span>
          </Field>
          {tx.trade.eur != null && (
            <Field label={tr("Valeur EUR")}>
              <span style={{ color: "#60a5fa", fontFamily: "monospace" }}>€{Number(tx.trade.eur).toFixed(2)}</span>
            </Field>
          )}
          {tx.trade.usd != null && tx.trade.quote_asset !== "EUR" && (
            <Field label={tr("Valeur USD")}>
              <span style={{ color: "#4ade80", fontFamily: "monospace" }}>${Number(tx.trade.usd).toFixed(2)}</span>
            </Field>
          )}
        </div>
      )}

      {/* Cross-chain link */}
      {crossChain && (
        <div style={{ padding: "10px 14px", background: "#0a0f1a", borderRadius: 8, border: "1px solid #4f46e544" }}>
          <div style={{ color: "#818cf8", fontSize: 10, marginBottom: 8, textTransform: "uppercase", letterSpacing: "0.05em" }}>
            Bridge cross-chain · {crossChain.bridge} · {crossChain.confidence} {tr("confiance")} · Δ{Math.round(crossChain.time_delta_s / 60)} min
          </div>
          <div style={{ display: "flex", gap: 32, flexWrap: "wrap", fontSize: 12 }}>
            <div>
              <div style={{ color: "#475569", fontSize: 10, marginBottom: 3 }}>{tr("Tx liée")} ({crossChain.source})</div>
              <ExplorerLink hash={crossChain.tx_hash} chain={crossChain.chain || crossChain.source} />
            </div>
            <div>
              <div style={{ color: "#475569", fontSize: 10, marginBottom: 3 }}>Date</div>
              <span style={{ color: "#94a3b8" }}>{new Date(crossChain.timestamp_utc).toLocaleString(loc())}</span>
            </div>
            <div>
              <div style={{ color: "#475569", fontSize: 10, marginBottom: 3 }}>{tr("Montant")}</div>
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
              {w === "all" ? tr("Tout") : shortAddr(w)}
            </button>
          ))}
        </div>
      )}
      <div style={{ marginLeft: "auto", display: "flex", gap: 8, alignItems: "center" }}>
        <input
          type="text"
          placeholder={tr("Rechercher hash, asset…")}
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
          {opt === "all" ? tr("Tout") : (labelMap[opt] ? tr(labelMap[opt]) : opt)}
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
      <div style={{ color: "#475569", fontSize: 11, marginBottom: 6 }}>{typeof label === "string" ? tr(label) : label}</div>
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
const SECTION_TITLE = { fontSize: 12, color: "#475569", margin: "0 0 12px", textTransform: "uppercase", letterSpacing: "0.05em" };
const NOTE = { color: "#475569", fontSize: 11, lineHeight: 1.6 };
const BOX = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px" };
const GHOST_BTN = {
  marginTop: 10, padding: "5px 12px", borderRadius: 6, border: "1px solid #1e293b", background: "transparent",
  color: "#818cf8", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
};

// Achats BTC, toutes sources confondues, du plus récent au plus ancien ; 10 visibles, le reste sur demande
const PURCHASES_SHOWN = 10;

function BtcPurchases({ data }) {
  const [all, setAll] = useState(false);
  if (!data) return null;
  const { binance, bridge, onchain = [], total_btc, total_eur, avg_price_eur } = data;
  const rows = [
    ...binance.map(t => ({
      date: t.timestamp_utc, qty: t.qty, eur: t.eur_value || 0, source: "binance", label: t.pair,
      fx: t.quote_asset === "EUR" ? null : `${t.quote_asset} × ${t.fx_rate?.toFixed(4)}`,
    })),
    ...bridge.map(t => ({
      date: t.timestamp_utc, qty: t.qty, eur: t.eur_value || 0, source: "bridge", label: `${t.bridge} / ${t.cost_asset}`,
      fx: ["EURE", "EUR", "XDAI"].includes(t.cost_asset?.toUpperCase()) ? null : `${t.cost_asset} × ${t.fx_rate?.toFixed(4)}`,
    })),
    ...onchain.map(t => ({
      date: t.timestamp_utc, qty: t.qty, eur: t.eur_value || 0, source: "onchain", label: `${t.cost_asset} → ${t.token_out_symbol}`,
      fx: `${t.cost_asset} × ${t.fx_rate?.toFixed(4)}`, note: t.note,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date));
  const shown = all ? rows : rows.slice(0, PURCHASES_SHOWN);
  const color = Object.fromEntries(PURCHASE_SOURCES.map(s => [s.key, s.color]));
  const bySource = PURCHASE_SOURCES.map(s => `${rows.filter(r => r.source === s.key).length} ${s.label}`).join(" · ");

  return (
    <div style={{ marginTop: 32 }}>
      <h3 style={SECTION_TITLE}>
        {all ? tr("Les {n} achats", { n: rows.length }) : tr("Derniers achats")}
        <span style={{ color: "#334155", textTransform: "none", letterSpacing: 0, marginLeft: 12 }}>{bySource}</span>
      </h3>
      <div style={{ overflowX: "auto", borderRadius: 10, border: "1px solid #1e293b" }}>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead>
            <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #1e293b" }}>
              {[["Date", false], ["Source", false], ["BTC", true], ["Prix unitaire", true], ["Coût", true], ["Change", false]].map(([h, r]) => (
                <th key={h} style={TH_STYLE(r)}>{tr(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((t, i) => (
              <tr key={i} style={{ borderBottom: "1px solid #0f172a" }}>
                <td style={TD({ color: "#64748b" })}>{t.date.slice(0, 10)}</td>
                <td style={{ padding: "8px 12px" }}>
                  <Badge label={t.label} color={color[t.source]} />
                  {t.note && <span style={{ marginLeft: 8, color: "#475569", fontSize: 11 }}>{t.note}</span>}
                </td>
                <td style={TD({ textAlign: "right", color: "#22c55e" })}>+{Number(t.qty).toFixed(6)}</td>
                <td style={TD({ textAlign: "right", color: "#e2e8f0" })}>{t.qty > 0 ? fmtEur(t.eur / t.qty) : "—"}</td>
                <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{t.eur.toLocaleString(loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</td>
                <td style={TD({ color: "#475569", fontSize: 11 })}>{t.fx || "—"}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr style={{ background: "#0a0f1a", borderTop: "2px solid #1e293b" }}>
              <td colSpan={2} style={{ padding: "8px 12px", color: "#475569", fontSize: 11 }}>{tr("TOTAL · {n} achats", { n: rows.length })}</td>
              <td style={TD({ textAlign: "right", color: "#22c55e", fontWeight: 700 })}>{total_btc.toFixed(6)}</td>
              <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{fmtEur(avg_price_eur)}</td>
              <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 700 })}>{fmtEur(total_eur)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {rows.length > PURCHASES_SHOWN && (
        <button onClick={() => setAll(a => !a)} style={GHOST_BTN}>
          {all ? tr("Ne garder que les {n} derniers", { n: PURCHASES_SHOWN }) : tr("Voir les {n} achats", { n: rows.length })}
        </button>
      )}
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
const fmtEur = v => `${Math.round(v).toLocaleString(loc())} €`;
const fmtDate = ms => new Date(ms).toLocaleDateString(loc(), { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" });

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
    return <div ref={boxRef} style={{ height: H, color: "#475569", fontSize: 12 }}>{history ? tr("Pas de données de cours") : tr("Chargement du cours…")}</div>;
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
        {tr("Cours BTC et achats")}
      </h3>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", marginBottom: 10 }}>
        <span style={legendItem}><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="#94a3b8" strokeWidth="2" /></svg>{tr("Cours BTC (€, clôture du jour)")}</span>
        <span style={legendItem}><svg width="18" height="8"><line x1="0" y1="4" x2="18" y2="4" stroke="#e2e8f0" strokeWidth="1.5" strokeDasharray="4 3" /></svg>{tr("Ton prix moyen")}</span>
        {PURCHASE_SOURCES.map(s => (
          <span key={s.key} style={legendItem}><svg width="10" height="10"><circle cx="5" cy="5" r="4.5" fill={s.color} /></svg>{s.label} ({counts[s.key]})</span>
        ))}
        <span style={{ ...legendItem, color: "#475569" }}>{tr("taille du point = montant investi")}</span>
      </div>
      <div ref={boxRef} style={{ position: "relative", background: "#0a0f1a", border: "1px solid #1e293b", borderRadius: 10 }}>
        <svg width={width} height={H} style={{ display: "block" }} onMouseMove={onMove} onMouseLeave={() => setHover(null)}
             role="img" aria-label={tr("Cours du bitcoin en euros et {n} achats", { n: purchases.length })}>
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
          <text x={M.left + 6} y={sy(avg) - 6} fill="#e2e8f0" fontSize="11">{tr("Prix moyen")} {fmtEur(avg)}</text>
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
                <div style={{ fontWeight: 600 }}>{fmtEur(hover.d.v)} <span style={{ color: "#64748b", fontWeight: 400 }}>{tr("clôture")}</span></div>
                {hover.d.high != null && <div style={{ color: "#94a3b8" }}>{tr("du jour :")} {fmtEur(hover.d.low)} – {fmtEur(hover.d.high)}</div>}
                <div style={{ color: hover.d.v >= avg ? "#94a3b8" : "#64748b" }}>
                  {hover.d.v >= avg ? "+" : ""}{((hover.d.v / avg - 1) * 100).toFixed(0)} % {tr("vs ton prix moyen")}
                </div>
              </>
            ) : (
              <>
                <div style={{ display: "flex", alignItems: "center", gap: 6, color: "#64748b", marginBottom: 4 }}>
                  <svg width="8" height="8"><circle cx="4" cy="4" r="4" fill={hover.p.color} /></svg>
                  {hover.p.label} · {fmtDate(hover.p.t)}
                </div>
                <div style={{ fontWeight: 600 }}>+{hover.p.qty.toFixed(6)} BTC</div>
                <div>{tr("à {price} · {eur} investis", { price: fmtEur(hover.p.price), eur: fmtEur(hover.p.eur) })}</div>
                {(() => {
                  const day = byDay[new Date(hover.p.t).toISOString().slice(0, 10)];
                  if (!day || day.high == null) return null;
                  const inside = hover.p.price >= day.low && hover.p.price <= day.high;
                  return (
                    <div style={{ color: "#94a3b8", marginTop: 2 }}>
                      {tr("Fourchette du jour :")} {fmtEur(day.low)} – {fmtEur(day.high)}
                      {!inside && <div style={{ color: "#e2e8f0" }}>⚠ {tr("hors fourchette (frais ou taux de change)")}</div>}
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

function BtcPage() {
  const [holdings, setHoldings] = useState(null);
  const [cost, setCost] = useState(null);
  const [inv, setInv] = useState(null);

  useEffect(() => {
    fetch(`${API_BASE}/stats/btc-holdings`).then(r => r.json()).then(setHoldings);
    fetch(`${API_BASE}/stats/btc-cost-basis`).then(r => r.json()).then(setCost);
    fetch(`${API_BASE}/stats/invested`).then(r => r.json()).then(setInv);
  }, []);

  const price = inv?.btc?.price_eur;
  const btc = v => v.toLocaleString(loc(), { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  const parts = holdings ? [
    ["on-chain", holdings.btc_onchain], ["Aave", holdings.awbtc_aave], ["wallet WBTC", holdings.wbtc_wallet],
  ].filter(([, v]) => v > 0).map(([k, v]) => `${tr(k)} ${btc(v)}`).join(" · ") : "";
  const gap = holdings && cost ? holdings.total - cost.total_btc : 0;

  return (
    <div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <StatCard label="BTC détenu" value={holdings ? `${btc(holdings.total)} ₿` : "…"} sub={parts} />
        <StatCard label="Valeur" value={holdings && price ? fmtEur(holdings.total * price) : "…"}
          sub={price ? tr("au cours de {p}", { p: fmtEur(price) }) : ""} />
        <StatCard label="Prix moyen d'achat" value={cost ? fmtEur(cost.avg_price_eur) : "…"}
          sub={cost && price ? <span style={{ color: signColor(price - cost.avg_price_eur) }}>{pct(price / cost.avg_price_eur - 1)} {tr("vs cours actuel")}</span> : ""} />
        {inv?.btc && (
          <StatCard label="Cours d'équilibre du portefeuille" value={fmtEur(inv.btc.breakeven_eur)}
            sub={`${pct(inv.btc.breakeven_eur / price - 1, 0)} : ${tr("le portefeuille revient au versé")}`} />
        )}
      </div>
      {Math.abs(gap) >= 0.0001 && (
        <div style={{ ...NOTE, marginTop: 8 }}>
          {tr(gap > 0 ? "Détenu au-dessus des achats de {q} ₿ (frais de retrait, intérêts Aave)." : "Détenu en dessous des achats de {q} ₿ (frais de retrait, intérêts Aave).", { q: btc(Math.abs(gap)) })}
        </div>
      )}

      <div style={{ marginTop: 32 }}>
        <BtcPriceChart cost={cost} />
      </div>
      <BtcPurchases data={cost} />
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
          title={tr("Voir le détail")}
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
            placeholder={tr("ex: dépôt Aave, farming, reward…")}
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
            {saving ? "…" : saved ? tr("✓ Sauvé") : tr("Sauver")}
          </button>
        </td>
      </tr>

      {expanded && (
        <tr style={{ background: "#0a0f1a", borderBottom: "1px solid #0f172a" }}>
          <td colSpan={6} style={{ padding: "12px 24px 16px 44px" }}>
            {detail
              ? <TxDetail tx={detail} />
              : <span style={{ color: "#475569", fontSize: 12 }}>{tr("Chargement du détail…")}</span>}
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
            {tr("Transactions à annoter")}
          </h2>
          <p style={{ color: "#475569", fontSize: 11, margin: "4px 0 0" }}>
            {tr("{a} restantes · {b} annotées", { a: counts.unannotated, b: counts.annotated })}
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
            }}>{tr(label[v])} {txs && filter === v ? `(${txs.length})` : ""}</button>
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
            <PillGroup label={tr("Année")} options={availableYears} value={yearFilter} onChange={setYearFilter} />
          )}
          {(chainFilter || yearFilter) && (
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginTop: 2 }}>
              <span style={{ color: "#475569", fontSize: 11 }}>{tr("{n} tx affichées", { n: displayed?.length })}</span>
              <button onClick={() => { setChainFilter(null); setYearFilter(null); }} style={{
                padding: "2px 8px", borderRadius: 4, fontSize: 11, fontFamily: "inherit",
                border: "1px solid #334155", background: "transparent", color: "#64748b", cursor: "pointer",
              }}>× {tr("Réinitialiser")}</button>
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
                <th key={i} style={{ padding: "8px 12px", textAlign: "left", color: "#475569", fontSize: 11, fontWeight: 600, letterSpacing: "0.05em" }}>{tr(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {!displayed
              ? <tr><td colSpan={6} style={{ padding: 32, textAlign: "center", color: "#475569" }}>{tr("Chargement…")}</td></tr>
              : displayed.length === 0
                ? <tr><td colSpan={6} style={{ padding: 32, textAlign: "center", color: "#334155" }}>{tr("Aucune transaction")}</td></tr>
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

const usd = (v) => `${Math.round(v).toLocaleString(loc())} $`;
const num = (v) => v.toLocaleString(loc(), { maximumFractionDigits: Math.abs(v) < 1 ? 6 : 2 });

const eur = (v, rate) => (rate ? `${Math.round(v * rate).toLocaleString(loc())} €` : "— €");
const delta = (v, unit) => `${v >= 0 ? "+" : "−"}${Math.round(Math.abs(v)).toLocaleString(loc())} ${unit}`;
const pocketKey = (protocol, chain) => `${protocol}|${chain}`;

const INVESTED_SOURCES = ["Monerium", "Binance", "Binance carte", "Hors base"];

const hfColor = v => (v == null ? "#64748b" : v < 1.2 ? "#ef4444" : v < 1.5 ? "#f59e0b" : "#22c55e");
const signedEur = v => `${v >= 0 ? "+" : "−"}${fmtEur(Math.abs(v))}`;

// Page d'accueil : « où j'en suis ? » (valeur, écart au versé, santé des prêts), puis la performance dans le temps
function OverviewPage({ onTab, toAnnotate }) {
  const [d, setD] = useState(null);
  const [pf, setPf] = useState(null);
  const [rk, setRk] = useState(null);
  useEffect(() => {
    fetch(`${API_BASE}/stats/invested`).then(r => r.json()).then(setD);
    fetch(`${API_BASE}/portfolio`).then(r => r.json()).then(setPf);
    fetch(`${API_BASE}/stats/risk`).then(r => r.json()).then(setRk);
  }, []);
  if (!d || !pf) return <div style={NOTE}>{tr("Chargement…")}</div>;
  if (d.value_eur == null) return <div style={NOTE}>{tr("Aucune photo du patrimoine : lancer une synchro (bouton « Actualiser »).")}</div>;

  const sources = INVESTED_SOURCES.filter(s => d.by_source[s]).map(s => `${tr(s)} ${fmtEur(d.by_source[s])}`).join(" · ");
  const rate = pf.usd_to_eur;
  const pockets = pf.by_protocol.filter(p => Math.abs(p.net) >= 1);
  const maxNet = Math.max(...pockets.map(p => Math.abs(p.net)), 1);
  const ptSoon = (rk?.pt || []).filter(p => p.days_left <= 14);
  const label = { color: "#64748b", fontSize: 12, marginBottom: 6 };

  return (
    <div>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(340px, 1fr))", gap: 16 }}>
        {/* Valeur et écart au versé */}
        <div style={{ ...BOX, padding: "20px 24px" }}>
          <div style={label}>{tr("Valeur du portefeuille")}</div>
          <div style={{ fontSize: 40, fontWeight: 700, color: "#f1f5f9", fontVariantNumeric: "tabular-nums", lineHeight: 1.1 }}>
            {fmtEur(d.value_eur)}
          </div>
          <div style={{ color: "#64748b", fontSize: 12, marginTop: 6 }}>
            {usd(pf.net)} · {tr("dettes déduites · photo du {d}", { d: new Date(pf.snapshot_at).toLocaleString(loc(), { dateStyle: "short", timeStyle: "short" }) })}
          </div>
          <div style={{ display: "flex", gap: 32, marginTop: 20, flexWrap: "wrap" }}>
            <div>
              <div style={label}>{tr("Face au versé")}</div>
              <div style={{ fontSize: 24, fontWeight: 700, color: signColor(d.pnl_eur), fontVariantNumeric: "tabular-nums" }}>{signedEur(d.pnl_eur)}</div>
              <div style={{ color: "#64748b", fontSize: 11, marginTop: 4 }}>{tr("{p} sur {t} versés", { p: pct(d.pnl_pct), t: fmtEur(d.total_eur) })}</div>
            </div>
            {d.xirr != null && (
              <div>
                <div style={label}>{tr("Rendement annualisé")}</div>
                <div style={{ fontSize: 24, fontWeight: 700, color: signColor(d.xirr), fontVariantNumeric: "tabular-nums" }}>{pct(d.xirr)}</div>
                <div style={{ color: "#64748b", fontSize: 11, marginTop: 4 }}>
                  {tr("XIRR · argent placé {y} an en moyenne", { y: d.avg_years.toLocaleString(loc(), { maximumFractionDigits: 1 }) })}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Santé des prêts et points d'attention */}
        <div style={{ ...BOX, padding: "20px 24px", display: "flex", flexDirection: "column" }}>
          <div style={label}>{tr("Santé des prêts")}</div>
          {!rk && <div style={NOTE}>{tr("Chargement…")}</div>}
          {rk && rk.markets.length === 0 && <div style={NOTE}>{tr("Aucun prêt ouvert.")}</div>}
          {rk?.markets.map(m => (
            <div key={`${m.protocol}-${m.chain}-${m.wallet}`} style={{ display: "flex", alignItems: "baseline", gap: 12, padding: "8px 0", borderBottom: "1px solid #1e293b" }}>
              <span style={{ fontSize: 22, fontWeight: 700, color: hfColor(m.health_factor), minWidth: 56, fontVariantNumeric: "tabular-nums" }}>
                {m.health_factor ? dec(m.health_factor, 2) : "—"}
              </span>
              <span style={{ color: "#e2e8f0", fontSize: 13 }}>
                {m.protocol} <span style={{ color: CHAIN_COLORS[m.chain] || "#94a3b8" }}>{m.chain}</span>
                <div style={{ color: "#64748b", fontSize: 11, marginTop: 2 }}>
                  {m.liquidations.filter(l => l.price_liq != null).map(l =>
                    `${tr("liquidation si")} ${tr(DRIVER_LABEL[l.driver])} ${l.multiplier < 1 ? "<" : ">"} ${fmtPrice(l.driver.split("+")[0], l.price_liq)} (${pct(l.multiplier - 1)})`
                  ).join(" · ") || tr("pas de risque de marché suivi")}
                </div>
              </span>
            </div>
          ))}
          {rk && <div style={{ ...NOTE, marginTop: 8 }}>{tr("Santé lue on-chain le {d} · liquidation sous 1", { d: rk.health_at ? new Date(rk.health_at).toLocaleString(loc(), { dateStyle: "short", timeStyle: "short" }) : "—" })}</div>}

          {(ptSoon.length > 0 || toAnnotate > 0) && (
            <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 6, fontSize: 12 }}>
              {ptSoon.map(p => (
                <span key={p.asset} style={{ color: "#fbbf24" }}>⚠ {p.asset} : {p.days_left <= 0 ? tr("échu, à récupérer") : tr("échéance dans {n} j", { n: p.days_left })}</span>
              ))}
              {toAnnotate > 0 && (
                <span style={{ color: "#94a3b8" }}>
                  {tn(toAnnotate, "{n} transaction à annoter", "{n} transactions à annoter")}{" "}
                  <button onClick={() => onTab("transactions")} style={{ ...GHOST_BTN, marginTop: 0, padding: "1px 8px", fontSize: 11 }}>{tr("ouvrir")}</button>
                </span>
              )}
            </div>
          )}
          <div style={{ marginTop: "auto", paddingTop: 14 }}>
            <button onClick={() => onTab("positions")} style={{ ...GHOST_BTN, marginTop: 0 }}>{tr("Positions et scénarios →")}</button>
          </div>
        </div>
      </div>

      <div style={{ marginTop: 32 }}>
        <InvestedHistory />
        <BenchmarkTable d={d} />
        <div style={{ ...NOTE, marginTop: 8 }}>
          {tr("Versé : {s}. Binance : montants nets des frais de dépôt. Hors base : data/manual_deposits.json.", { s: sources })}
        </div>
      </div>

      {/* Répartition : une seule teinte, la longueur porte la valeur */}
      <h3 style={{ ...SECTION_TITLE, marginTop: 32 }}>{tr("Répartition")}</h3>
      <div style={{ ...BOX, padding: "12px 20px" }}>
        {pockets.map(p => (
          <div key={pocketKey(p.protocol, p.chain)} style={{ display: "grid", gridTemplateColumns: "180px 1fr 90px 60px", alignItems: "center", gap: 12, padding: "5px 0", fontSize: 12 }}>
            <span style={{ color: "#e2e8f0" }}>{p.protocol} <span style={{ color: "#64748b" }}>{PORTFOLIO_CHAINS[p.chain] || p.chain}</span></span>
            <div style={{ height: 8, background: "#1e293b", borderRadius: 4 }}>
              <div style={{ width: `${Math.max(Math.abs(p.net) / maxNet * 100, 1)}%`, height: 8, borderRadius: 4, background: p.net >= 0 ? "#818cf8" : "#f87171" }} />
            </div>
            <span style={{ textAlign: "right", color: "#e2e8f0", fontVariantNumeric: "tabular-nums" }}>{eur(p.net, rate)}</span>
            <span style={{ textAlign: "right", color: "#64748b", fontVariantNumeric: "tabular-nums" }}>{pf.net ? (p.net / pf.net * 100).toFixed(0) : "—"} %</span>
          </div>
        ))}
      </div>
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
  const H = 320, M = { top: 16, right: 112, bottom: 28, left: 64 };  // right : « Deposited 43 k€ » en anglais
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
  const dateFr = t => new Date(t).toLocaleDateString(loc(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const k = v => `${Math.round(v / 1000).toLocaleString(loc())} k€`;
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
      <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 4 }}>{tr("Versé cumulé et valeur dans le temps (€)")}</div>
      <div style={{ color: "#64748b", fontSize: 11, marginBottom: 8, lineHeight: 1.6 }}>
        {tr("Tout en BTC : au mieux {b} ({bd}), au pire {w} ({wd})", { b: signed(btcX.best.gap), bd: dateFr(btcX.best.t), w: signed(btcX.worst.gap), wd: dateFr(btcX.worst.t) })} ·
        {" "}{tr("tout en ETF : au mieux {b} ({bd}), au pire {w} ({wd})", { b: signed(spX.best.gap), bd: dateFr(spX.best.t), w: signed(spX.worst.gap), wd: dateFr(spX.worst.t) })}
      </div>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", fontSize: 11, color: "#94a3b8", marginBottom: 6 }}>
        {HISTORY_SERIES.map(s => (
          <span key={s.key} style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
            <span style={{ width: 14, height: 0, borderTop: `${s.width}px solid ${s.color}`, display: "inline-block" }} />
            {tr(s.label)}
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
              {tr(s.short)} {k(s.v)}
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
            <div>{tr("Versé")} {fmtEur(hover.invested)}</div>
            {hover.btc != null && <div>{tr("Tout en BTC")} {fmtEur(hover.btc)} <span style={{ color: signColor(hover.btc - hover.invested) }}>({signed(hover.btc - hover.invested)})</span></div>}
            {hover.sp500 != null && <div>{tr("Tout en ETF")} {fmtEur(hover.sp500)} <span style={{ color: signColor(hover.sp500 - hover.invested) }}>({signed(hover.sp500 - hover.invested)})</span></div>}
            {realByDate[hover.date] != null && <div>{tr("Valeur réelle")} {fmtEur(realByDate[hover.date])} <span style={{ color: signColor(realByDate[hover.date] - hover.invested) }}>({signed(realByDate[hover.date] - hover.invested)})</span></div>}
          </div>
        )}
      </div>
      <div style={{ color: "#475569", fontSize: 11, marginTop: 6 }}>
        {tr("Valeur réelle connue seulement aux photos du patrimoine")}{real.length ? ` (${tr("depuis le {d}", { d: dateFr(real[0].t) })})` : ""}. {tr("BTC et ETF : versements achetés au cours de clôture du jour, sans frais.")}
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
              .map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{tr(h)}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label} style={{ borderBottom: "1px solid #0f172a" }}>
              <td style={TD({ color: "#e2e8f0", fontFamily: "inherit", fontWeight: r.mine ? 600 : 400 })}>{tr(r.label)}</td>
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
        {tr("Achat au cours de clôture du jour de chaque versement, sans frais ni impôts. « vs mes choix » : ce que mes choix ont rapporté (+) ou coûté (−) face à ce placement.")}
      </div>
    </div>
  );
}

function PositionsPage() {
  const [data, setData] = useState(null);
  const [history, setHistory] = useState([]);
  const [hidden, setHidden] = useState(new Set());
  const [showSmall, setShowSmall] = useState(false);
  const [open, setOpen] = useState({ positions: false, history: false });
  const toggle = k => setOpen(o => ({ ...o, [k]: !o[k] }));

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

  if (!data) return <div style={{ color: "#475569", fontSize: 12 }}>{tr("Chargement…")}</div>;
  if (!data.snapshot_at) {
    return <div style={{ color: "#475569", fontSize: 12 }}>{tr("Aucune photo : lancer une synchro (bouton « Actualiser », clé ZERION_API_KEY requise).")}</div>;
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
      <tr style={headRow}>{cols.map(([h, r], i) => <th key={i} style={TH_STYLE(r)}>{tr(h)}</th>)}</tr>
    </thead>
  );

  return (
    <div>
      <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
        <StatCard label="Valeur nette" value={eur(net, rate)} sub={`${usd(net)} · ${tr("tout vendu, dettes remboursées")}`} />
        <StatCard label="Avoirs" value={eur(assets, rate)} sub={usd(assets)} />
        <StatCard label="Dettes" value={eur(debts, rate)} sub={usd(debts)} />
        <StatCard label="Poches incluses" value={`${shown.length}/${pockets.length}`}
          sub={hiddenCount ? tn(hiddenCount, "{n} masquée", "{n} masquées") : tr("toutes incluses")} />
      </div>
      <div style={{ ...NOTE, marginTop: 8 }}>
        {tr("Photo du {d} · converti au cours BCE du {f}, hors frais de vente", { d: new Date(data.snapshot_at).toLocaleString(loc()), f: data.fx_date })}
        {data.unpriced > 0 && ` · ${tr("{n} positions sans prix", { n: data.unpriced })}`} · {tr("décocher une poche l’exclut des totaux de cette page.")}
      </div>

      <h3 style={sectionTitle}>{tr("Poches")}</h3>
      <div style={tableBox}>
        <table style={table}>
          {heads([["", false], ["Protocole", false], ["Chaîne", false], ["Avoirs", true], ["Dettes", true], ["Net", true], ["Net $", true]])}
          <tbody>
            {pockets.filter(p => Math.abs(p.net) >= 1).map(p => {
              const on = visible(p.protocol, p.chain);
              return (
                <tr key={pocketKey(p.protocol, p.chain)} style={{ ...row, opacity: on ? 1 : 0.4 }}>
                  <td style={{ padding: "8px 12px" }}>
                    <input type="checkbox" checked={on} onChange={() => togglePocket(p)}
                      title={on ? tr("Exclure des totaux") : tr("Inclure dans les totaux")}
                      style={{ accentColor: "#4f46e5", cursor: "pointer" }} />
                  </td>
                  <td style={TD({ color: "#e2e8f0" })}>{p.protocol}</td>
                  <td style={TD({ color: "#64748b" })}>{chainLabel(p.chain)}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{eur(p.assets, rate)}</td>
                  <td style={TD({ textAlign: "right", color: p.debts ? "#f87171" : "#334155" })}>{p.debts ? `−${eur(p.debts, rate)}` : "—"}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{eur(p.net, rate)}</td>
                  <td style={TD({ textAlign: "right", color: "#64748b" })}>{usd(p.net)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div style={{ marginTop: 32 }}><RiskPanel /></div>

      <h3 style={sectionTitle}>{tr("Par chaîne")}</h3>
      <div style={tableBox}>
        <table style={table}>
          {heads([["Chaîne", false], ["Net", true], ["Net $", true], ["Part", true]])}
          <tbody>
            {byChain.filter(c => Math.abs(c.net) >= 1).map(c => (
              <tr key={c.chain} style={row}>
                <td style={TD({ color: "#e2e8f0" })}>{chainLabel(c.chain)}</td>
                <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{eur(c.net, rate)}</td>
                <td style={TD({ textAlign: "right", color: "#64748b" })}>{usd(c.net)}</td>
                <td style={TD({ textAlign: "right", color: "#64748b" })}>{net ? (c.net / net * 100).toFixed(1) : "—"} %</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h3 style={{ ...sectionTitle, display: "flex", alignItems: "center", gap: 12 }}>
        {tr("Positions détaillées")}
        <PaginationBtn label={open.positions ? tr("Masquer") : tr("Voir les {n}", { n: positions.length })} onClick={() => toggle("positions")} />
        {open.positions && <PaginationBtn label={showSmall ? tr("Masquer < 1 $") : tr("Afficher < 1 $")} onClick={() => setShowSmall(s => !s)} />}
      </h3>
      {open.positions && <>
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
                  <td style={TD({ color: debt ? "#f87171" : "#64748b" })}>{POSITION_LABELS[p.position_type] ? tr(POSITION_LABELS[p.position_type]) : p.position_type}</td>
                  <td style={TD({ color: "#e2e8f0" })}>{p.asset}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>{num(p.quantity)}</td>
                  <td style={TD({ textAlign: "right", color: "#64748b" })} title={p.price_source === "rmm_oracle" ? tr("Prix de l’oracle RMM (RealT)") : undefined}>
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
        <div style={{ color: "#475569", fontSize: 11, marginTop: 8 }}>* {tr("prix de l’oracle RMM (Zerion n’en a pas pour les tokens RealT)")}</div>
      )}
      </>}

      <h3 style={{ ...sectionTitle, display: "flex", alignItems: "center", gap: 12 }}>
        {tr("Historique des photos")}{hiddenCount > 0 && ` ${tr("(poches incluses uniquement)")}`}
        <PaginationBtn label={open.history ? tr("Masquer") : tr("Voir les {n}", { n: historyRows.length })} onClick={() => toggle("history")} />
      </h3>
      {open.history && <div style={tableBox}>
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
                  <td style={TD({ color: "#64748b" })}>{new Date(h.snapshot_at).toLocaleString(loc())}</td>
                  <td style={TD({ textAlign: "right", color: "#e2e8f0", fontWeight: 600 })}>{usd(h.net)}</td>
                  <td style={TD({ textAlign: "right", color: "#94a3b8" })}>
                    {h.netEur != null ? `${Math.round(h.netEur).toLocaleString(loc())} €` : "— €"}
                  </td>
                  <td style={TD({ textAlign: "right", color: color(dUsd) })}>{dUsd == null ? "—" : delta(dUsd, "$")}</td>
                  <td style={TD({ textAlign: "right", color: color(dEur) })}>{dEur == null ? "—" : delta(dEur, "€")}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>}
    </div>
  );
}

// ── SHORT EUR (Aave Gnosis : garantie sDAI, dette EURe) ─────────────────────

const pct = (v, d = 1) => (v == null ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toLocaleString(loc(), { minimumFractionDigits: d, maximumFractionDigits: d })} %`);
const fx4 = v => v.toLocaleString(loc(), { minimumFractionDigits: 4, maximumFractionDigits: 4 });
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
              {`${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toLocaleString(loc())} ${unit}`}
            </text>
          </g>
        ))}
        {ticksX.map(r => (
          <text key={r} x={x(r)} y={H - 10} textAnchor="middle" fill="#64748b" fontSize={11}>{dec(r, 2)}</text>
        ))}
        {markers.map((m, i) => (
          <g key={m.label}>
            <line x1={x(m.r)} x2={x(m.r)} y1={M.top} y2={M.top + innerH}
              stroke={m.label === "seuil de sortie" ? "#f8717188" : "#334155"} strokeDasharray="3 3" />
            {/* Étiquettes décalées en hauteur : les repères peuvent être proches */}
            <text x={x(m.r) + 4} y={M.top + 10 + i * 14} fill="#94a3b8" fontSize={11}>{tr(m.label)} {fx4(m.r)}</text>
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
          <div style={{ color: "#64748b", fontSize: 11 }}>{tr("clic = placer le curseur ici")}</div>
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
  const pts = v => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toLocaleString(loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} pt`;
  const rate = v => `${(v * 100).toLocaleString(loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} %`;
  const status = ok => (
    <span style={{
      fontSize: 11, padding: "2px 8px", borderRadius: 4, marginLeft: 8,
      color: ok ? "#22c55e" : "#f87171", border: `1px solid ${ok ? "#22c55e55" : "#f8717155"}`,
    }}>{ok ? "✓ OK" : tr("✕ règle de sortie déclenchée")}</span>
  );
  const box = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", flex: "1 1 360px" };
  const big = color => ({ color, fontSize: 22, fontWeight: 700, fontVariantNumeric: "tabular-nums" });
  const small = { color: "#64748b", fontSize: 11, marginTop: 4, lineHeight: 1.6 };

  return (
    <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
      <div style={box}>
        <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 8 }}>
          {tr("Écart de portage ({n} derniers jours)", { n: c ? Math.round(c.days) : 30 })}{c && status(c.spread >= 0)}
        </div>
        {c ? (<>
          <div style={big(signColor(c.spread))}>{pts(c.spread)}</div>
          <div style={small}>
            {tr("sDAI {a} − emprunt EURe {b} (par an, mesurés on-chain)", { a: rate(c.sdai_rate), b: rate(c.eure_rate) })}<br />
            {tr("Aux taux actuels, hors change : {s}/an sur le short, {p}/an pour toute la position", { s: delta(c.short_usd_per_year, "$"), p: delta(c.position_usd_per_year, "$") })}<br />
            {tr("Règle : sortir si l'écart devient négatif (l'emprunt coûte plus que le sDAI ne rapporte).")}
          </div>
        </>) : (
          <div style={small}>{tr("Pas encore de mesure : lancer une synchro (bouton « Actualiser ») pour lire les indices on-chain.")}</div>
        )}
      </div>

      <div style={box}>
        <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 8, display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6 }}>
          {tr("Seuil de sortie EUR/USD")}
          <input type="number" step={0.005} min={0.9} max={1.5} value={threshold}
            onChange={e => e.target.value && onThreshold(+e.target.value)}
            aria-label={tr("Seuil de sortie EUR/USD")}
            style={{
              width: 80, background: "#020817", color: "#e2e8f0", border: "1px solid #1e293b",
              borderRadius: 4, padding: "2px 6px", fontFamily: "inherit", fontSize: 12,
            }} />
          {status(!crossed)}
        </div>
        <div style={big(signColor(margin))}>{pct(margin, 1)}</div>
        <div style={small}>
          {tr(crossed
            ? "de marge : l'euro est à {now}, il doit redescendre de {bp} points de base pour repasser sous {th}"
            : "de marge : l'euro est à {now}, il doit monter de {bp} points de base pour toucher {th}",
          { now: fx4(now), bp: Math.abs(Math.round((threshold - now) * 10000)), th: fx4(threshold) })}<br />
          {tr("Si le seuil est atteint : P&L du système {u} ({e}), soit {d} par rapport à aujourd'hui", { u: delta(atThreshold.pnlUsd, "$"), e: delta(atThreshold.pnlEur, "€"), d: delta(atThreshold.pnlUsd - eurShortAt(d, now).pnlUsd, "$") })}<br />
          {tr("Point mort du système : {b}. Le seuil doit rester en dessous pour sortir gagnant.", { b: fx4(d.breakeven_usd) })}
        </div>
      </div>
    </div>
  );
}

function EurShortRecap({ d }) {
  const rc = d.recap, s = rc.sdai, debt = rc.debt, ae = rc.aeure;
  const n0 = v => Math.round(v).toLocaleString(loc());
  const n2 = v => v.toLocaleString(loc(), { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const monthFr = iso => new Date(iso).toLocaleDateString(loc(), { month: "short", year: "numeric" });
  const todayFr = new Date(d.snapshot_at).toLocaleDateString(loc());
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
      qIn: `${n0(debt.eur_in)} €`, qInSub: tr("{a} emprunté − {b} remboursé", { a: n0(debt.borrowed_eur), b: n0(debt.repaid_eur) }),
      usdIn: debt.usd_in, eurIn: debt.eur_in,
      qNow: `${n0(debt.eur_now)} €`, qNowSub: tr("+{n} € d'intérêts", { n: n0(debt.eur_now - debt.eur_in) }),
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
      <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 8 }}>{tr("Récapitulatif de la position")}</div>
      <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
        <thead>
          <tr>
            <th />
            <th colSpan={3} style={groupTh}>{tr("Au moment des mouvements ({a} → {b}), au cours de chaque jour", { a: monthFr(rc.first_date), b: monthFr(rc.last_date) })}</th>
            <th colSpan={3} style={groupTh}>{tr("Aujourd'hui ({d}, EUR/USD {r})", { d: todayFr, r: fx4(d.eur_usd_now) })}</th>
            <th colSpan={2} style={groupTh}>{tr("Variation")}</th>
          </tr>
          <tr style={{ borderBottom: "1px solid #1e293b" }}>
            {[["Poste"], ["Quantité", 1], ["en $", 1], ["en €", 1], ["Quantité", 1], ["en $", 1], ["en €", 1], ["$", 1], ["€", 1]].map(([h, r], i) => (
              <th key={i} style={TH_STYLE(r)}>{tr(h)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(r => (
            <tr key={r.label} style={{ borderBottom: "1px solid #1e293b" }}>
              <td style={TD({ color: "#e2e8f0", fontFamily: "inherit" })}>{tr(r.label)}</td>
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
            <td style={TD({ color: "#e2e8f0", fontWeight: 700, fontFamily: "inherit" })}>{tr("Valeur nette (dépôts − dette)")}</td>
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
        {tr("Le nombre de sDAI ne bouge pas : c'est la valeur d'un sDAI qui monte (cours on-chain : {a} $ en moyenne à l'achat, {b} $ aujourd'hui). La dette, elle, se compte en EURe et grossit avec les intérêts. La valeur nette de départ diffère du capital apporté ({c} $) des récompenses Aave en EURe reconverties en sDAI.", { a: fx4(s.usd_in / s.qty_in), b: fx4(d.sdai_price), c: n0(d.capital_usd) })}
      </p>
    </div>
  );
}

function EurShortPage() {
  const [d, setD] = useState(null);
  const [rate, setRate] = useState(null);
  const [cur, setCur] = useState("usd");
  const [threshold, setThreshold] = useState(EXIT_THRESHOLD_DEFAULT);

  const load = data => {
    setD(data);
    if (data) setRate(Math.round(data.eur_usd_now * 10000) / 10000);
  };

  useEffect(() => {
    fetch(`${API_BASE}/stats/eur-short`).then(r => r.json()).then(load);
  }, []);

  if (!d) return <div style={{ color: "#475569", fontSize: 12 }}>{tr("Chargement… (aucun flux Aave Gnosis ou aucune photo du patrimoine si ça reste vide)")}</div>;

  const at = eurShortAt(d, rate);
  const now = eurShortAt(d, d.eur_usd_now);
  const box = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px" };
  const startFr = new Date(d.start_date).toLocaleDateString(loc(), { day: "numeric", month: "long", year: "numeric" });
  const fmtMoney = (v, u) => `${Math.round(v).toLocaleString(loc())} ${u}`;
  const ccyBtn = (id, label) => (
    <button onClick={() => setCur(id)} style={{
      padding: "3px 10px", borderRadius: 5, border: "1px solid",
      borderColor: cur === id ? "#4f46e5" : "#1e293b", background: cur === id ? "#4f46e522" : "transparent",
      color: cur === id ? "#818cf8" : "#475569", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
    }}>{label}</button>
  );

  return (
    <div>
      <div style={{ ...NOTE, marginBottom: 12 }}>
        {tr("Photo du {d} · sDAI {p} $ ({s}) · en place depuis le {start} ({n} jours)", { d: new Date(d.snapshot_at).toLocaleString(loc()), p: fx4(d.sdai_price), s: d.sdai_price_source, start: startFr, n: d.days })}
      </div>
      <details style={{ marginBottom: 16 }}>
        <summary style={{ color: "#818cf8", fontSize: 12, cursor: "pointer" }}>{tr("Comment ça marche")}</summary>
        <p style={{ color: "#64748b", fontSize: 12, maxWidth: 820, lineHeight: 1.6 }}>
          {tr("Aave V3 Gnosis : garantie en sDAI (dollar qui rapporte), dette en EURe. Le système gagne quand l'euro baisse face au dollar et quand le rendement du sDAI dépasse le taux d'emprunt de l'EURe. Capital = apports nets valorisés au cours de chaque jour ; annualisé = TRI (XIRR), qui tient compte des dates d'apport.")}
        </p>
      </details>

      <div style={{ display: "flex", gap: 12, marginBottom: 24, flexWrap: "wrap" }}>
        <StatCard label="Capital net apporté" value={fmtMoney(d.capital_usd, "$")} sub={fmtMoney(d.capital_eur, "€")} />
        <StatCard label="P&L aujourd'hui" value={delta(now.pnlUsd, "$")} sub={delta(now.pnlEur, "€")} />
        <StatCard label="Rendement total" value={pct(now.pctUsd)} sub={`${pct(now.pctEur)} ${tr("en €")}`} />
        <StatCard label="Annualisé (XIRR)" value={pct(now.xirrUsd)} sub={`${pct(now.xirrEur)} ${tr("en €")}`} />
        <StatCard label="Point mort du système" value={fx4(d.breakeven_usd)} sub={`${fx4(d.breakeven_eur)} ${tr("mesuré en €")}`} />
        <StatCard label="Point mort du short seul" value={fx4(d.short.breakeven)} sub={`${tr("entrée moyenne")} ${fx4(d.short.avg_entry)}`} />
      </div>

      <EurShortRecap d={d} />
      <EurShortRules d={d} threshold={threshold} onThreshold={setThreshold} />

      <div style={{ ...box, marginBottom: 24 }}>
        <div style={{ display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap", marginBottom: 12 }}>
          <span style={{ color: "#94a3b8", fontSize: 13 }}>{tr("EUR/USD simulé")}</span>
          <span style={{ color: "#e2e8f0", fontSize: 26, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{fx4(rate)}</span>
          <span style={{ color: "#64748b", fontSize: 12 }}>
            {pct(rate / d.eur_usd_now - 1, 2)} {tr("vs aujourd'hui")} ({fx4(d.eur_usd_now)})
          </span>
          <button onClick={() => setRate(Math.round(d.eur_usd_now * 10000) / 10000)} style={{
            marginLeft: "auto", padding: "3px 10px", borderRadius: 5, border: "1px solid #1e293b",
            background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
          }}>{tr("revenir à aujourd'hui")}</button>
        </div>
        <input type="range" min={EUR_SHORT_RANGE[0]} max={EUR_SHORT_RANGE[1]} step={0.0005} value={rate}
          onChange={e => setRate(+e.target.value)} style={{ width: "100%", accentColor: "#818cf8" }}
          aria-label={tr("Taux EUR/USD simulé")} />

        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: 16, margin: "16px 0" }}>
          {[
            ["P&L du système", delta(at.pnlUsd, "$"), delta(at.pnlEur, "€"), at.pnlUsd],
            ["Rendement total", pct(at.pctUsd), `${pct(at.pctEur)} ${tr("en €")}`, at.pctUsd],
            ["Annualisé (XIRR)", pct(at.xirrUsd), `${pct(at.xirrEur)} ${tr("en €")}`, at.xirrUsd ?? 0],
            ["Short seul", delta(at.shortUsd, "$"), tr("EURe emprunté → sDAI, intérêts compris"), at.shortUsd],
          ].map(([label, v, sub, sign]) => (
            <div key={label}>
              <div style={{ color: "#475569", fontSize: 11, marginBottom: 4 }}>{tr(label)}</div>
              <div style={{ color: signColor(sign), fontSize: 20, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{v}</div>
              <div style={{ color: "#64748b", fontSize: 11, marginTop: 2 }}>{sub}</div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 4 }}>
          <span style={{ color: "#94a3b8", fontSize: 12 }}>{tr("P&L du système selon l'EUR/USD, mesuré en")}</span>
          {ccyBtn("usd", "$")}{ccyBtn("eur", "€")}
        </div>
        <EurShortChart d={d} rate={rate} onRate={setRate} cur={cur} threshold={threshold} />
        <p style={{ color: "#475569", fontSize: 11, margin: "8px 0 0" }}>
          {tr("À gauche du point mort tu es gagnant. Simulation aux soldes de la photo du {d} : le rendement futur du sDAI et les intérêts futurs de l'EURe ne sont pas projetés.", { d: new Date(d.snapshot_at).toLocaleString(loc()) })}
        </p>
      </div>

      <EurShortHistory version={d.snapshot_at} cur={cur} />

      <details style={box}>
        <summary style={{ color: "#94a3b8", fontSize: 13, cursor: "pointer" }}>
          {tr("Mouvements Aave Gnosis ({n}) · {p} € de principal emprunté, dette actuelle {d} €", { n: d.flows.length, p: Math.round(d.short.principal_eur).toLocaleString(loc()), d: Math.round(d.debt_eur).toLocaleString(loc()) })}
        </summary>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12, marginTop: 12 }}>
          <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
            {[["Date"], ["Mouvement"], ["Montant", 1], ["EUR/USD", 1], ["Prix sDAI", 1], ["Apport $", 1], ["Apport €", 1]].map(([h, r]) => (
              <th key={h} style={TH_STYLE(r)}>{tr(h)}</th>
            ))}
          </tr></thead>
          <tbody>
            {d.flows.map(f => (
              <tr key={f.tx_hash} style={{ borderBottom: "1px solid #0f172a" }}>
                <td style={TD({ color: "#64748b" })}><ExplorerLink hash={f.tx_hash} chain="gnosis" /> {f.date}</td>
                <td style={TD({ color: f.kind === "borrow" ? "#818cf8" : "#94a3b8" })}>{tr(FLOW_LABELS[f.kind])} {f.asset}</td>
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
  const dateFr = t => new Date(t).toLocaleDateString(loc(), { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const negDays = pts.filter(p => p[key] < 0).length;

  return (
    <div style={{ background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", marginBottom: 24 }}>
      <div style={{ color: "#94a3b8", fontSize: 13, marginBottom: 4 }}>{tr("P&L du système depuis le début (en {u})", { u: unit })}</div>
      <div style={{ color: "#64748b", fontSize: 11, marginBottom: 8 }}>
        {tr("Pire moment : {v} le {d} (EUR/USD {r}) · en perte sur {neg} des {n} relevés · un relevé par semaine + chaque mouvement, indices lus on-chain", { v: delta(worst[key], unit), d: dateFr(worst.t), r: fx4(worst.eur_usd), neg: negDays, n: pts.length })}
      </div>
      <div ref={boxRef} style={{ position: "relative" }}>
        <svg width={width} height={H} style={{ display: "block" }}
          onMouseMove={e => setHover(nearest(e))} onMouseLeave={() => setHover(null)}>
          {ticksY.map(v => (
            <g key={v}>
              <line x1={M.left} x2={M.left + innerW} y1={y(v)} y2={y(v)} stroke={v === 0 ? "#475569" : "#1e293b"} />
              <text x={M.left - 8} y={y(v) + 4} textAnchor="end" fill="#64748b" fontSize={11}>
                {`${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v).toLocaleString(loc())} ${unit}`}
              </text>
            </g>
          ))}
          {ticksX.map(t => (
            <text key={t} x={x(t)} y={H - 8} textAnchor={x(t) > M.left + innerW - 30 ? "end" : "middle"} fill="#64748b" fontSize={11}>
              {new Date(t).toLocaleDateString(loc(), { month: "short", year: "2-digit", timeZone: "UTC" })}
            </text>
          ))}
          <path d={path} fill="none" stroke="#818cf8" strokeWidth={2} />
          <circle cx={x(worst.t)} cy={y(worst[key])} r={4} fill="#f87171" stroke="#0f172a" strokeWidth={2} />
          <text x={x(worst.t) + 8} y={y(worst[key]) + 4} fill="#94a3b8" fontSize={11}>{tr("pire moment")}</text>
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
            <div>{tr("Système")} {delta(hover.pnl_usd, "$")} · {delta(hover.pnl_eur, "€")}</div>
            <div style={{ color: "#94a3b8" }}>{tr("Short seul")} {delta(hover.short_usd, "$")} · {tr("dette")} {Math.round(hover.debt_eur).toLocaleString(loc())} €</div>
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
  return driver === "EUR" ? fx4(v) : `${Math.round(v).toLocaleString(loc())} $`;
}

// HF si les moteurs de prix bougent de m (1 = inchangé) ; seuil moyen LT supposé constant
function hfAt(market, mult) {
  const sum = side => Object.entries(market[side]).reduce((s, [d, v]) => s + v * (mult[d] ?? 1), 0);
  const debt = sum("debt");
  return debt > 0 ? market.lt * sum("collateral") / debt : null;
}

function RiskPanel() {
  const [d, setD] = useState(null);
  const [btcMove, setBtcMove] = useState(0);
  const [ethFollows, setEthFollows] = useState(true);

  useEffect(() => { fetch(`${API_BASE}/stats/risk`).then(r => r.json()).then(setD); }, []);

  if (!d) return <div style={{ color: "#475569", fontSize: 12 }}>{tr("Chargement…")}</div>;

  const box = { background: "#0f172a", border: "1px solid #1e293b", borderRadius: 10, padding: "16px 20px", marginBottom: 24 };
  const title = { color: "#94a3b8", fontSize: 13, marginBottom: 8 };
  const small = { color: "#64748b", fontSize: 11, lineHeight: 1.6 };
  const at = iso => (iso ? new Date(iso).toLocaleString(loc()) : tr("jamais"));
  const dc = d.day_change;
  const shown = dc.rows.filter(r => Math.abs(r.change_usd) >= 1);
  const others = dc.rows.filter(r => Math.abs(r.change_usd) < 1).reduce((s, r) => s + r.change_usd, 0);
  const mult = { BTC: 1 + btcMove, ETH: ethFollows ? 1 + btcMove : 1 };
  const btcNow = d.prices.BTC;

  return (
    <div>
      {/* Liquidations */}
      <div style={box}>
        <div style={title}>{tr("Prix de liquidation des prêts")}</div>
        <div style={{ ...small, marginBottom: 8 }}>
          {tr("Santé lue on-chain le {h} · cours Binance du {m} · quantités : photo du {s}", { h: at(d.health_at), m: at(d.market_at), s: at(d.snapshot_at) })}
        </div>
        <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
          <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
            {[["Marché"], ["Garantie", 1], ["Dette", 1], ["Santé", 1], ["Liquidation si…"], ["Santé (scénario)", 1]].map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{tr(h)}</th>)}
          </tr></thead>
          <tbody>
            {d.markets.map(m => {
              const hfS = m.lt ? hfAt(m, mult) : null;
              return (
                <tr key={`${m.protocol}-${m.chain}-${m.wallet}`} style={{ borderBottom: "1px solid #1e293b", verticalAlign: "top" }}>
                  <td style={TD({ color: "#e2e8f0", fontFamily: "inherit" })}>
                    {m.protocol} <span style={{ color: CHAIN_COLORS[m.chain] || "#94a3b8" }}>{m.chain}</span>
                    <div style={small}>{m.assets.map(a => `${tr(a.kind === "loan" ? "dette" : "dépôt")} ${a.asset}`).join(" · ")}</div>
                  </td>
                  <td style={TD({ textAlign: "right" })}>{usd(m.collateral_usd)}</td>
                  <td style={TD({ textAlign: "right" })}>{usd(m.debt_usd)}</td>
                  <td style={TD({ textAlign: "right" })}>{m.health_factor ? dec(m.health_factor, 2) : "—"}</td>
                  <td style={TD({ fontFamily: "inherit" })}>
                    {m.liquidations.length === 0 && <span style={{ color: "#64748b" }}>{tr("pas de risque de marché suivi (garanties stables)")}</span>}
                    {m.liquidations.map(l => (
                      <div key={l.driver}>
                        {DRIVER_LABEL[l.driver]} :{" "}
                        {l.price_liq == null
                          ? <span style={{ color: "#64748b" }}>{tr("pas de liquidation possible")}</span>
                          : <>
                            {l.driver === "BTC+ETH" ? `${tr("BTC à")} ` : ""}<b>{fmtPrice(l.driver.split("+")[0], l.price_liq)}</b>
                            <span style={{ color: "#64748b" }}> ({pct(l.multiplier - 1)})</span>
                          </>}
                      </div>
                    ))}
                  </td>
                  <td style={TD({ textAlign: "right", color: hfS == null ? "#64748b" : hfS < 1 ? "#f87171" : hfS < 1.2 ? "#fbbf24" : "#e2e8f0" })}>
                    {hfS == null ? "—" : `${dec(hfS, 2)}${hfS < 1 ? ` ✕ ${tr("liquidé")}` : hfS < 1.2 ? " ⚠" : ""}`}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>

        <div style={{ marginTop: 16, display: "flex", alignItems: "baseline", gap: 16, flexWrap: "wrap" }}>
          <span style={{ color: "#94a3b8", fontSize: 13 }}>{tr("Scénario BTC")}</span>
          <span style={{ color: "#e2e8f0", fontSize: 22, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>
            {btcNow ? `${Math.round(btcNow * (1 + btcMove)).toLocaleString(loc())} $` : "—"}
          </span>
          <span style={{ color: signColor(btcMove), fontSize: 12 }}>{pct(btcMove)}</span>
          <label style={{ color: "#94a3b8", fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
            <input type="checkbox" checked={ethFollows} onChange={e => setEthFollows(e.target.checked)} />
            {tr("l'ETH suit (même %)")}
          </label>
          <button onClick={() => setBtcMove(0)} style={{
            marginLeft: "auto", padding: "3px 10px", borderRadius: 5, border: "1px solid #1e293b",
            background: "transparent", color: "#94a3b8", cursor: "pointer", fontSize: 12, fontFamily: "inherit",
          }}>{tr("revenir au cours actuel")}</button>
        </div>
        <input type="range" min={-0.8} max={0.5} step={0.005} value={btcMove} onChange={e => setBtcMove(+e.target.value)}
          style={{ width: "100%", accentColor: "#818cf8" }} aria-label={tr("Variation du BTC simulée")} />
        <div style={{ ...small, marginTop: 6 }}>
          {tr("Garantie, dette et santé lues on-chain ; répartition par actif d'après la photo Zerion. Le seuil de liquidation moyen (santé × dette ÷ garantie) est supposé constant : exact si les garanties ont le même seuil, approché sinon. L'EUR/USD reste au cours du jour ici (voir l'onglet Short EUR). ⚠ santé sous 1,2 · ✕ sous 1 = liquidation.")}
        </div>
      </div>

      {/* Variation 24 h */}
      <div style={box}>
        <div style={title}>{tr("Variation sur 24 h (cours Binance, positions nettes : dettes en négatif)")}</div>
        {d.market_at ? (<>
          <div style={{ display: "flex", gap: 24, alignItems: "baseline", marginBottom: 12 }}>
            <span style={{ color: signColor(dc.total_usd), fontSize: 26, fontWeight: 700, fontVariantNumeric: "tabular-nums" }}>{delta(dc.total_usd, "$")}</span>
            {dc.total_eur != null && <span style={{ color: signColor(dc.total_eur), fontSize: 18, fontVariantNumeric: "tabular-nums" }}>{delta(dc.total_eur, "€")}</span>}
          </div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
              {[["Actif"], ["Quantité nette", 1], ["Il y a 24 h", 1], ["Maintenant", 1], ["Variation", 1], ["Effet $", 1]].map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{tr(h)}</th>)}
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
                <tr><td style={TD({ color: "#64748b" })} colSpan={5}>{tr("Autres (moins de 1 $ chacun)")}</td>
                  <td style={TD({ textAlign: "right", color: "#64748b" })}>{delta(others, "$")}</td></tr>
              )}
            </tbody>
          </table>
          <div style={{ ...small, marginTop: 8 }}>{tr("Stablecoins, sDAI et PT exclus. Un jeton dont le prix Zerion diffère trop du cours Binance (ex. un faux jeton au même symbole) est ignoré.")}</div>
        </>) : <div style={small}>{tr("Pas encore de cours : lancer une synchro (bouton « Actualiser »).")}</div>}
      </div>

      {/* Échéances PT */}
      {d.pt.length > 0 && (
        <div style={box}>
          <div style={title}>{tr("Échéances des PT (Pendle)")}</div>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
            <thead><tr style={{ borderBottom: "1px solid #1e293b" }}>
              {[["Jeton"], ["Échéance"], ["Jours restants", 1], ["Quantité", 1], ["Prix d'achat", 1], ["Prix actuel", 1], ["Latent", 1], ["Gain à l'échéance*", 1], ["Rendement implicite*", 1]].map(([h, r]) => <th key={h} style={TH_STYLE(r)}>{tr(h)}</th>)}
            </tr></thead>
            <tbody>
              {d.pt.map(p => (
                <tr key={p.asset} style={{ borderBottom: "1px solid #0f172a" }}>
                  <td style={TD({ color: "#e2e8f0" })}>{p.asset}<div style={small}>{p.chain}</div></td>
                  <td style={TD()}>{new Date(p.maturity).toLocaleDateString(loc())}</td>
                  <td style={TD({ textAlign: "right", color: p.days_left <= 14 ? "#fbbf24" : "#e2e8f0" })}>
                    {p.days_left <= 0 ? tr("échu : à récupérer") : `${tr("{n} j", { n: p.days_left })}${p.days_left <= 14 ? " ⚠" : ""}`}
                  </td>
                  <td style={TD({ textAlign: "right" })}>{num(p.quantity)}</td>
                  <td style={TD({ textAlign: "right" })}>
                    {p.cost_price ? dec(p.cost_price, 4) : "—"}
                    {p.cost_usd != null && <div style={small}>{tr("{v} payés", { v: usd(p.cost_usd) })}</div>}
                  </td>
                  <td style={TD({ textAlign: "right" })}>
                    {p.price ? dec(p.price, 4) : "—"}
                    {p.value_usd != null && <div style={small}>{usd(p.value_usd)}</div>}
                  </td>
                  <td style={TD({ textAlign: "right", color: p.gain_now == null ? "#64748b" : signColor(p.gain_now) })}>
                    {p.gain_now != null ? delta(p.gain_now, "$") : "—"}
                  </td>
                  <td style={TD({ textAlign: "right", color: p.gain_at_maturity == null ? "#64748b" : signColor(p.gain_at_maturity) })}>
                    {p.gain_at_maturity != null ? delta(p.gain_at_maturity, "$") : "—"}
                    {p.gain_at_maturity != null && p.cost_usd && <div style={small}>{tr("{p} sur le prix payé", { p: pct(p.gain_at_maturity / p.cost_usd) })}</div>}
                  </td>
                  <td style={TD({ textAlign: "right", color: p.implied_apy > 0.2 ? "#fbbf24" : "#e2e8f0" })}>
                    {p.implied_apy != null ? `${pct(p.implied_apy)}${p.implied_apy > 0.2 ? " ⚠" : ""}` : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <div style={{ ...small, marginTop: 8 }}>
            {tr("Prix d'achat : moyenne des swaps (un PT échu donné en échange compte 1 $, un roll anticipé garde son propre coût). Latent : valeur au prix actuel moins le prix payé. * Hypothèse : 1 PT vaut 1 $ à l'échéance (sous-jacent dollar) ; gain mesuré depuis le prix payé. Rendement implicite : celui du prix actuel. ⚠ au-delà de 20 % par an, le marché décote fortement le jeton : il price un risque sur le sous-jacent (décrochage, liquidité), pas un cadeau.")}
          </div>
        </div>
      )}
    </div>
  );
}

// ── TRANSACTIONS (liste filtrable + file d'annotation) ──────────────────────

function TransactionsPage({ toAnnotate }) {
  const [mode, setMode] = useState("list");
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

  // Stats globales + liste des wallets (une seule fois)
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

  const totalPages = Math.ceil(total / PER_PAGE);
  const handleExpand = (id) => setExpandedId(prev => prev === id ? null : id);
  const modeBtn = (id, label) => (
    <button onClick={() => setMode(id)} style={{
      padding: "5px 14px", borderRadius: 6, fontSize: 12, fontFamily: "inherit", border: "1px solid", cursor: "pointer",
      borderColor: mode === id ? "#4f46e5" : "#1e293b", background: mode === id ? "#4f46e522" : "transparent",
      color: mode === id ? "#818cf8" : "#64748b",
    }}>{label}</button>
  );

  return (
    <>
      <div style={{ display: "flex", gap: 8, marginBottom: 24 }}>
        {modeBtn("list", tr("Toutes les transactions"))}
        {modeBtn("annotate", `${tr("À annoter")}${toAnnotate ? ` (${toAnnotate})` : ""}`)}
      </div>

      {mode === "annotate" && <AnnotatePage />}

      {mode === "list" && <>
        <div style={{ display: "flex", gap: 12, marginBottom: 28, flexWrap: "wrap" }}>
          <StatCard label="Transactions totales" value={totalAll.toLocaleString()} />
          <StatCard label="Swaps" value={swapsAll.toLocaleString()} />
          <StatCard label="Chaînes" value={chainsAll} />
          <StatCard label="Filtrées" value={total.toLocaleString()} sub={`page ${page}/${totalPages || 1}`} />
        </div>

        <Filters filters={filters} onChange={f => { setFilters(f); setPage(1); }} wallets={wallets} />

        {loading && <div style={{ color: "#475569", padding: 40, textAlign: "center" }}>{tr("Chargement…")}</div>}
        {error && <div style={{ color: "#ef4444", padding: 20 }}>{tr("Erreur API : {e} — démarre le backend (api/server.py)", { e: error })}</div>}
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
                      }}>{tr(h)}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {txs.map(tx => (
                    <TxRow key={`${tx.source}-${tx.id}`} tx={tx} onExpand={handleExpand} expanded={expandedId === tx.id} />
                  ))}
                </tbody>
              </table>
            </div>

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
      </>}
    </>
  );
}

// ── EN-TÊTE : fraîcheur des données, taux du jour, bouton « Actualiser » ────

function ago(iso) {
  if (!iso) return tr("jamais");
  const min = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (min < 2) return tr("à l'instant");
  if (min < 60) return tr("il y a {n} min", { n: min });
  if (min < 48 * 60) return tr("il y a {n} h", { n: Math.round(min / 60) });
  return tr("il y a {n} j", { n: Math.round(min / 1440) });
}
const hoursSince = iso => (iso ? (Date.now() - new Date(iso).getTime()) / 3600000 : Infinity);

const REFRESH_SCOPES = [
  { id: "auto", label: "Actualiser", hint: "Positions et cours ; transactions aussi si la dernière synchro complète a plus de 12 h" },
  { id: "quick", label: "Positions et cours", hint: "Patrimoine, santé des prêts, short EUR, cours BTC · ≈ 15 s" },
  { id: "full", label: "Tout, transactions comprises", hint: "Toutes les chaînes, Binance, appariements · quelques minutes" },
];
const STEP_LABELS = {
  portfolio: "patrimoine", "eur-short": "short EUR", risque: "santé des prêts", "btc-prix": "cours BTC", evm: "transactions EVM",
  bitcoin: "transactions Bitcoin", binance: "Binance", "cross-chain": "appariements", fx: "taux de change", benchmarks: "ETF S&P 500",
};

function TopBar({ status, onRefresh, error, lang, onLang }) {
  const [menu, setMenu] = useState(false);
  const running = Boolean(status?.running);
  const quick = status?.last?.quick?.finished_at, full = status?.last?.full?.finished_at;
  const latest = [status?.last?.quick, status?.last?.full].filter(Boolean).sort((a, b) => b.finished_at.localeCompare(a.finished_at))[0];
  const failed = running ? [] : (latest?.failed || []);
  const stale = hoursSince(status?.snapshot_at) > 24;
  const usdPerEur = status?.usd_to_eur ? 1 / status.usd_to_eur : null;
  const go = scope => { setMenu(false); onRefresh(scope); };
  const disabled = running || DEMO;

  return (
    <div style={{ marginBottom: 20 }}>
      <div style={{ display: "flex", alignItems: "flex-start", gap: 24, flexWrap: "wrap" }}>
        <div>
          <h1 style={{ fontSize: 22, fontWeight: 700, margin: 0, letterSpacing: "-0.02em" }}>
            <span style={{ color: "#4f46e5" }}>⬡</span> crypto-tracker
            {DEMO && (
              <span style={{
                marginLeft: 12, fontSize: 11, fontWeight: 600, verticalAlign: "middle", padding: "3px 8px",
                borderRadius: 4, border: "1px solid #c98500", color: "#facc15", letterSpacing: "0.04em",
              }}>{tr("DÉMO · données fictives, cours réels")}</span>
            )}
          </h1>
          <p style={{ color: "#475569", fontSize: 12, marginTop: 4, marginBottom: 0 }}>
            Binance · Ethereum · Polygon · Gnosis · BNB Chain · Bitcoin
          </p>
        </div>

        <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 16, flexWrap: "wrap" }}>
          <div role="group" aria-label="Language" style={{ display: "flex", border: "1px solid #1e293b", borderRadius: 6, overflow: "hidden" }}>
            {["en", "fr"].map(l => (
              <button key={l} onClick={() => onLang(l)} aria-pressed={lang === l} style={{
                padding: "4px 9px", border: "none", fontSize: 11, fontFamily: "inherit", cursor: "pointer",
                background: lang === l ? "#4f46e522" : "transparent", color: lang === l ? "#818cf8" : "#475569",
                fontWeight: lang === l ? 600 : 400,
              }}>{l.toUpperCase()}</button>
            ))}
          </div>
          <div style={{ textAlign: "right", fontSize: 11, lineHeight: 1.7 }}>
            <div style={{ color: "#64748b" }}>
              {tr("Positions")} <span style={{ color: stale ? "#fbbf24" : "#94a3b8" }}>{ago(status?.snapshot_at)}</span>
              {" · "}{tr("Transactions")} <span style={{ color: hoursSince(full) > 72 ? "#fbbf24" : "#94a3b8" }}>{ago(full)}</span>
            </div>
            {usdPerEur && (
              <div style={{ color: "#64748b" }}>
                1 € = <span style={{ color: "#94a3b8" }}>{usdPerEur.toLocaleString(loc(), { minimumFractionDigits: 4, maximumFractionDigits: 4 })} $</span>
                {" "}· {tr("BCE du {d}", { d: new Date(status.fx_date).toLocaleDateString(loc()) })}
              </div>
            )}
          </div>

          <div style={{ position: "relative", display: "flex" }}>
            <button onClick={() => go("auto")} disabled={disabled}
              title={DEMO ? tr("Désactivé en démo : appelle des API réelles") : tr(REFRESH_SCOPES[0].hint)}
              style={{
                padding: "9px 18px", border: "none", borderRadius: "8px 0 0 8px", fontSize: 13, fontWeight: 600, fontFamily: "inherit",
                background: disabled ? "#1e293b" : "#4f46e5", color: disabled ? "#64748b" : "#fff", cursor: running ? "wait" : disabled ? "not-allowed" : "pointer",
              }}>
              {running
                ? `↻ ${tr(STEP_LABELS[status.step] || "synchro")}… ${Math.min(status.done.length + 1, status.total)}/${status.total}`
                : `↻ ${tr("Actualiser")}`}
            </button>
            <button onClick={() => setMenu(m => !m)} disabled={disabled} aria-label={tr("Choisir quoi actualiser")} style={{
              padding: "9px 10px", border: "none", borderLeft: "1px solid #3730a3", borderRadius: "0 8px 8px 0", fontSize: 12, fontFamily: "inherit",
              background: disabled ? "#1e293b" : "#4f46e5", color: disabled ? "#64748b" : "#fff", cursor: disabled ? "not-allowed" : "pointer",
            }}>▾</button>
            {menu && (
              <div style={{
                position: "absolute", right: 0, top: "calc(100% + 6px)", zIndex: 10, width: 320, background: "#0f172a",
                border: "1px solid #1e293b", borderRadius: 8, padding: 6, boxShadow: "0 8px 24px #0008",
              }}>
                {REFRESH_SCOPES.map(sc => (
                  <button key={sc.id} onClick={() => go(sc.id)} style={{
                    display: "block", width: "100%", textAlign: "left", padding: "8px 10px", border: "none", borderRadius: 6,
                    background: "transparent", color: "#e2e8f0", cursor: "pointer", fontFamily: "inherit", fontSize: 12,
                  }}
                    onMouseEnter={e => { e.currentTarget.style.background = "#1e293b"; }}
                    onMouseLeave={e => { e.currentTarget.style.background = "transparent"; }}>
                    {sc.id === "auto" ? tr("Automatique (recommandé)") : tr(sc.label)}
                    <div style={{ color: "#64748b", fontSize: 11, marginTop: 2 }}>{tr(sc.hint)}</div>
                  </button>
                ))}
                <div style={{ color: "#475569", fontSize: 11, padding: "6px 10px 2px" }}>
                  {tr("Dernière rapide {a} · complète {b}", { a: ago(quick), b: ago(full) })}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {(error || failed.length > 0) && (
        <div style={{ marginTop: 10, color: "#f87171", fontSize: 12, lineHeight: 1.6 }}>
          {error && <div>{tr("Actualisation impossible : {e}", { e: error })}</div>}
          {failed.map(([step, reason]) => <div key={step}>{tr("Échec « {s} » : {r}", { s: STEP_LABELS[step] ? tr(STEP_LABELS[step]) : step, r: reason })}</div>)}
        </div>
      )}
    </div>
  );
}

const NAV_TABS = [
  { id: "overview",     label: "Vue d'ensemble" },
  { id: "btc",          label: "BTC" },
  { id: "positions",    label: "Positions & risque" },
  { id: "eur-short",    label: "Short EUR" },
  { id: "transactions", label: "Transactions" },
];

export default function App() {
  const [tab, setTab] = useState("overview");
  const [status, setStatus] = useState(null);
  const [version, setVersion] = useState(0);   // +1 à chaque synchro terminée : les pages se rechargent
  const [refreshError, setRefreshError] = useState(null);
  const [toAnnotate, setToAnnotate] = useState(0);
  const [lang, setLangState] = useState(getLang());

  // Langue dans l'adresse (?lang=fr) : pas de localStorage, et un favori garde le choix
  const switchLang = l => {
    setLang(l);
    setLangState(l);
    const u = new URL(window.location.href);
    if (l === "fr") u.searchParams.set("lang", "fr"); else u.searchParams.delete("lang");
    window.history.replaceState(null, "", u);
  };
  useEffect(() => { document.documentElement.lang = lang; }, [lang]);

  useEffect(() => {
    fetch(`${API_BASE}/refresh/status`).then(r => r.json()).then(setStatus).catch(() => {});
  }, []);

  useEffect(() => {
    fetch(`${API_BASE}/transactions/unknown?limit=1000&annotated=false`)
      .then(r => r.json()).then(d => setToAnnotate(d.length)).catch(() => {});
  }, [tab, version]);

  // Suivi de la synchro en cours ; à la fin, les pages relisent leurs données
  useEffect(() => {
    if (!status?.running) return;
    const id = setInterval(() => {
      fetch(`${API_BASE}/refresh/status`).then(r => r.json()).then(s => {
        setStatus(s);
        if (!s.running) setVersion(v => v + 1);
      }).catch(() => {});
    }, 1500);
    return () => clearInterval(id);
  }, [status?.running]);

  const startRefresh = scope => {
    setRefreshError(null);
    fetch(`${API_BASE}/refresh?scope=${scope}`, { method: "POST" })
      .then(async r => {
        const body = await r.json();
        if (!r.ok) throw new Error(body.detail || `HTTP ${r.status}`);
        setStatus(body);
      })
      .catch(e => setRefreshError(e.message));
  };

  return (
    <div style={{
      minHeight: "100vh",
      background: "#020817",
      color: "#e2e8f0",
      fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
      padding: "32px 40px",
    }}>
      <TopBar status={status} onRefresh={startRefresh} error={refreshError} lang={lang} onLang={switchLang} />

      {/* Onglets */}
      <div style={{ display: "flex", gap: 4, marginBottom: 32, borderBottom: "1px solid #1e293b", paddingBottom: 0, flexWrap: "wrap" }}>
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
          }}>
            {tr(t.label)}
            {t.id === "transactions" && toAnnotate > 0 && (
              <span style={{ marginLeft: 6, padding: "1px 6px", borderRadius: 8, background: "#1e293b", color: "#94a3b8", fontSize: 10 }}>{toAnnotate}</span>
            )}
          </button>
        ))}
      </div>

      <div key={`${version}-${lang}`}>
        {tab === "overview" && <OverviewPage onTab={setTab} toAnnotate={toAnnotate} />}
        {tab === "btc" && <BtcPage />}
        {tab === "positions" && <PositionsPage />}
        {tab === "eur-short" && <EurShortPage />}
        {tab === "transactions" && <TransactionsPage toAnnotate={toAnnotate} />}
      </div>
    </div>
  );
}

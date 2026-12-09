"""
demo/make_demo_db.py

Base de démonstration : un investisseur fictif, des cours réels.

- Cours publics, figés dans demo/market/*.csv par `export-market` : BTC/EUR et ETF S&P 500
  (SXR8) copiés d'une vraie base (séries complètes, un point par jour de marché), taux BCE
  USD→EUR téléchargés directement chez Frankfurter. Pas de copie des taux de la vraie base :
  ils n'existent qu'aux dates des transactions de son propriétaire et trahiraient son activité.
- Tout le reste est inventé, de façon déterministe (graine fixe) : adresses, versements,
  achats, positions, photos du patrimoine, prix du sDAI et indice de dette EURe (courbes lisses).

Le scénario raconte une histoire et active chaque onglet :
- 2021 : premiers achats sur Binance, dont un gros au sommet de novembre ;
- 2022-2025 : achat mensuel, renforcé pendant les krachs (juin et novembre 2022) ;
- 2025-2026 : passage on-chain, virements Monerium + bridge Symbiosis (BTC natif, une fois WBTC) ;
- février 2026 : WBTC déposé sur Aave Ethereum, emprunt USDC placé en PT Pendle ; la chute du BTC
  de fin 2026 ramène la santé du prêt vers 1,3 (orange) ;
- juillet 2026 : un second PT acheté au-dessus de son cours actuel (perte latente, gain à l'échéance) ;
- short EUR sur Aave Gnosis depuis février 2025 ;
- pièges : jeton de spam, tentative d'empoisonnement d'adresse, transactions à annoter.
Notes en anglais : la démo sert la page publique.

Usage :
    .venv/bin/python demo/make_demo_db.py export-market   # une fois, depuis data/crypto.db
    .venv/bin/python demo/make_demo_db.py build           # → demo/demo.db + demo/manual_deposits.json
    CRYPTO_DB_PATH=demo/demo.db .venv/bin/uvicorn api.server:app --port 8001
"""

import csv
import json
import math
import random
import sqlite3
import sys
from bisect import bisect_right
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).parent.parent
DEMO = Path(__file__).parent
MARKET = DEMO / "market"
OUT_DB = DEMO / "demo.db"

ME = "0x" + "d3e0" * 10                 # wallet EVM fictif
ME_BTC = "bc1qdemo0000000000000000000000000000000000"
ZERO = "0x" + "0" * 40
AAVE_GNOSIS = "0xb50201558b00496a145fe76f7424749556e326d8"
AAVE_ETHEREUM = "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"
SYMBIOSIS_GATEWAY = "0xf85fc807d05d3ab2309364226970aac57b4e1ea4"
PARASWAP_V6 = "0x6a000f20005980200259b80c5102003040001068"
PENDLE_ROUTER = "0x888888888889758f76e7103c6cbf23abbf58f946"
SDAI = "0xaf204776c7245bf4147c2612bf6e5972ee483701"
EURE_V1 = "0xcb444e90d8198415266c6a2724b7900fb12fc56e"
PT2_QTY = round(700 / 0.95, 2)
POISON = "0x" + "d3e0" + "9f" * 16 + "d3e0"  # mêmes premiers et derniers caractères que ME
SELECTOR = {"supply": "617ba037", "borrow": "a415bcad"}
FRANKFURTER = "https://api.frankfurter.dev/v1/{start}..{end}?from=USD&to=EUR"
TODAY = date(2026, 12, 6)
SNAPSHOTS = [date(2026, 10, 5), date(2026, 10, 19), date(2026, 11, 2),
             date(2026, 11, 16), date(2026, 11, 30), TODAY]


# ─── Cours publics ──────────────────────────────────────────────────────────

def export_market(src: Path = ROOT / "data" / "crypto.db") -> None:
    MARKET.mkdir(exist_ok=True)
    with sqlite3.connect(src) as c:
        with open(MARKET / "btc_prices.csv", "w", newline="") as f:
            w = csv.writer(f)
            w.writerow(["date", "open", "high", "low", "close", "source"])
            w.writerows(c.execute("SELECT date, open, high, low, close, source FROM btc_prices ORDER BY date"))
        etf = c.execute("SELECT date, 'SXR8', 'EUR', rate FROM fx_rates WHERE from_asset = 'SXR8' ORDER BY date").fetchall()
    import requests  # seulement pour l'export, pas pour construire la démo
    r = requests.get(FRANKFURTER.format(start="2021-01-01", end=TODAY.isoformat()), timeout=60)
    r.raise_for_status()
    usd = [(d, "USD", "EUR", v["EUR"]) for d, v in sorted(r.json()["rates"].items())]
    with open(MARKET / "fx_rates.csv", "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["date", "from_asset", "to_asset", "rate"])
        w.writerows(sorted(usd + etf))
    print(f"cours exportés dans {MARKET}")


class Market:
    def __init__(self) -> None:
        with open(MARKET / "btc_prices.csv") as f:
            self.btc_rows = list(csv.DictReader(f))
        with open(MARKET / "fx_rates.csv") as f:
            self.fx_rows = list(csv.DictReader(f))
        self.btc = [(r["date"], float(r["close"])) for r in self.btc_rows]
        self.usd = [(r["date"], float(r["rate"])) for r in self.fx_rows if r["from_asset"] == "USD"]

    @staticmethod
    def _on(series: list[tuple[str, float]], day: date) -> float:
        i = bisect_right(series, (day.isoformat(), math.inf))
        return series[max(i - 1, 0)][1]

    def btc_eur(self, day: date) -> float:
        return self._on(self.btc, day)

    def usd_eur(self, day: date) -> float:
        return self._on(self.usd, day)


# ─── Construction ───────────────────────────────────────────────────────────

class Builder:
    def __init__(self, conn: sqlite3.Connection, market: Market) -> None:
        self.c, self.m = conn, market
        self.rng = random.Random(42)
        self.n = 0

    def _hash(self) -> str:
        self.n += 1
        return "0x" + f"{self.n:064x}"

    def tx(self, when: datetime, source: str, direction: str, asset: str, value: float, *,
           to: str = ME, frm: str = ME, tx_type: str = "transfer", note: str | None = None,
           raw: dict | None = None, tx_hash: str | None = None, order_id: str | None = None) -> int:
        h = tx_hash or (None if source == "binance" else self._hash())
        raw = {"from": frm, "to": to, "isError": "0", "blockNumber": str(30_000_000 + self.n), **(raw or {})}
        return self.c.execute(
            """INSERT INTO transactions(tx_hash, order_id, source, chain, timestamp_unix, timestamp_utc,
                   from_address, to_address, wallet_address, value_decimal, asset, tx_type, direction,
                   raw_data, note)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (h, order_id, source, None if source == "binance" else source, int(when.timestamp()),
             when.isoformat(), frm, to, ME_BTC if source == "bitcoin" else ME, value, asset, tx_type,
             direction, json.dumps(raw), note),
        ).lastrowid

    @staticmethod
    def at(day: date, hour: int = 14, minute: int = 0) -> datetime:
        return datetime(day.year, day.month, day.day, hour, minute, tzinfo=timezone.utc)

    def market_data(self) -> None:
        self.c.executemany("INSERT INTO btc_prices VALUES (?, ?, ?, ?, ?, ?)",
                           [(r["date"], r["open"], r["high"] or None, r["low"] or None, r["close"], r["source"])
                            for r in self.m.btc_rows])
        self.c.executemany("INSERT INTO fx_rates VALUES (?, ?, ?, ?)",
                           [(r["date"], r["from_asset"], r["to_asset"], r["rate"]) for r in self.m.fx_rows])

    def wallets(self) -> None:
        self.c.executemany("INSERT INTO wallets(address, chain, label) VALUES (?, ?, 'demo')",
                           [(ME, "ethereum"), (ME, "polygon"), (ME, "gnosis"), (ME_BTC, "bitcoin")])
        self.c.executemany("INSERT INTO contracts(address, chain, label, contract_type) VALUES (?, ?, ?, ?)", [
            (SYMBIOSIS_GATEWAY, "gnosis", "Symbiosis MetaRouterGateway (Gnosis)", "bridge"),
            (AAVE_GNOSIS, "gnosis", "Aave V3 Pool (Gnosis)", "dex_router"),
            (AAVE_ETHEREUM, "ethereum", "Aave V3 Pool (Ethereum)", "dex_router"),
        ])

    def binance_era(self) -> None:
        """Deux achats en 2021 (dont le sommet de novembre), puis un par mois de janvier 2022 à juin 2025,
        et deux achats renforcés pendant les krachs de 2022."""
        plan = [(date(2021, 4, 14), 1000.0), (date(2021, 11, 9), 1500.0)]
        day = date(2022, 1, 15)
        while day <= date(2025, 6, 15):
            plan.append((day, float(self.rng.choice([150, 200, 250, 300, 400]))))
            day = (day.replace(day=1) + timedelta(days=32)).replace(day=15)
        plan += [(date(2022, 6, 18), 1000.0), (date(2022, 11, 10), 800.0)]  # Celsius/3AC, FTX
        for day, amount in sorted(plan):
            net = amount - 1  # frais de dépôt
            t = self.at(day, 9)
            self.c.execute("INSERT INTO binance_ledger(timestamp_utc, timestamp_unix, account, operation, asset, amount) "
                           "VALUES (?, ?, 'Spot', 'Fiat Deposit', 'EUR', ?)", (t.isoformat(), int(t.timestamp()), net))
            price = self.m.btc_eur(day) * (1 + self.rng.uniform(-0.01, 0.01))
            qty = round(net / price, 5)
            tid = self.tx(self.at(day, 10), "binance", "in", "BTC", qty, tx_type="trade",
                          order_id=f"demo-{day.isoformat()}")
            self.c.execute("INSERT INTO binance_trades(tx_id, pair, base_asset, quote_asset, side, price, qty, quote_qty, "
                           "commission, commission_asset, is_maker) VALUES (?, 'BTCEUR', 'BTC', 'EUR', 'BUY', ?, ?, ?, ?, 'BTC', 0)",
                           (tid, price, qty, qty * price, qty * 0.001))
        # Tout le BTC acheté sur Binance est retiré vers le wallet Bitcoin
        total = sum(r[0] for r in self.c.execute("SELECT qty FROM binance_trades"))
        self.tx(self.at(date(2025, 6, 20), 12), "bitcoin", "in", "BTC", round(total - 0.00002, 8),
                frm="bc1qbinance", note="Binance withdrawal to my Bitcoin wallet")

    def monerium_mint(self, day: date, amount: float, chain: str = "gnosis", hour: int = 8) -> None:
        self.tx(self.at(day, hour), chain, "in", "EURe", amount, frm=ZERO, note="Monerium bank transfer")

    def symbiosis_era(self) -> None:
        """Virement Monerium sur Gnosis puis achat de BTC via Symbiosis, chaque mois.
        Le dernier arrive en WBTC sur Ethereum (bridge vers le BTC natif trop cher)."""
        day = date(2025, 7, 10)
        while day <= date(2026, 11, 10):
            amount = float(self.rng.choice([800, 1000, 1000, 1200, 1500]))
            self.monerium_mint(day, amount)
            out = self.tx(self.at(day, 15), "gnosis", "out", "EURe", amount, to=SYMBIOSIS_GATEWAY,
                          tx_type="contract_interaction", raw={"input": "0xa11b1198"})
            wbtc = day == date(2026, 11, 10)
            qty = round(amount * 0.996 / self.m.btc_eur(day), 8)
            src, asset = ("ethereum", "WBTC") if wbtc else ("bitcoin", "BTC")
            tin = self.tx(self.at(day, 15, 6 if wbtc else 18), src, "in", asset, qty, frm=ZERO if wbtc else "bc1qsymbiosis")
            self.c.execute("INSERT INTO cross_chain_pairs(tx_out_id, tx_in_id, bridge, confidence, time_delta_s) "
                           "VALUES (?, ?, 'symbiosis', 'high', ?)", (out, tin, 360 if wbtc else 1080))
            day = (day.replace(day=1) + timedelta(days=32)).replace(day=10)

    def aave_ethereum(self) -> dict[str, float]:
        """6 000 € → WBTC déposé sur Aave, emprunt de 2 200 USDC placé en deux PT Pendle.
        Santé ≈ 2,4 en octobre 2026, ≈ 1,3 après la chute du BTC de décembre."""
        day = date(2026, 2, 2)
        self.monerium_mint(day, 6000.0, chain="ethereum")
        awbtc = round(6000 * 0.997 / self.m.btc_eur(day), 8)
        sid = self.tx(self.at(day, 11), "ethereum", "out", "EURe", 6000.0, to=PARASWAP_V6, tx_type="swap",
                      note="WBTC bought and supplied to Aave in one go")
        self.c.execute("INSERT INTO swaps(tx_id, token_in_symbol, amount_in_decimal, token_out_symbol, amount_out_decimal, "
                       "rate, router_address, router_label) VALUES (?, 'EURe', 6000, 'aEthWBTC', ?, ?, ?, 'Paraswap Augustus V6')",
                       (sid, awbtc, awbtc / 6000, PARASWAP_V6))
        self.tx(self.at(day, 12), "ethereum", "in", "USDC", 2200.0, frm=AAVE_ETHEREUM, tx_type="contract_interaction",
                note="Aave V3 Ethereum borrow: 2,200 USDC against the WBTC")
        sid = self.tx(self.at(day + timedelta(days=1), 10), "ethereum", "out", "USDC", 1500.0, to=PENDLE_ROUTER,
                      tx_type="swap", note="Borrowed USDC into a Pendle PT")
        self.c.execute("INSERT INTO swaps(tx_id, token_in_symbol, amount_in_decimal, token_out_symbol, amount_out_decimal, "
                       "rate, router_address, router_label) VALUES (?, 'USDC', 1500, 'PT-USDe-26MAR2027', 1605, 1.07, ?, 'Pendle Router')",
                       (sid, PENDLE_ROUTER))
        # Le reste, plus tard, dans un PT acheté plus cher qu'il ne vaut aujourd'hui
        sid = self.tx(self.at(date(2026, 7, 15), 10), "ethereum", "out", "USDC", 700.0, to=PENDLE_ROUTER,
                      tx_type="swap", note="Second PT, bought at 0.95")
        self.c.execute("INSERT INTO swaps(tx_id, token_in_symbol, amount_in_decimal, token_out_symbol, amount_out_decimal, "
                       "rate, router_address, router_label) VALUES (?, 'USDC', 700, 'PT-sUSDe-27MAY2027', ?, ?, ?, 'Pendle Router')",
                       (sid, PT2_QTY, PT2_QTY / 700, PENDLE_ROUTER))
        return {"awbtc": awbtc}

    def eur_short(self) -> dict[str, float]:
        """Collatéral sDAI, dette EURe sur Aave Gnosis, depuis le 01/02/2025."""
        def call(day: date, kind: str, token: str, amount: float) -> None:
            inp = "0x" + SELECTOR[kind] + token[2:].rjust(64, "0") + f"{int(amount * 1e18):064x}" + "0" * 64
            self.tx(self.at(day, 13), "gnosis", "out", "xDAI", 0.0, to=AAVE_GNOSIS, tx_type="contract_interaction",
                    raw={"input": inp})
        self.monerium_mint(date(2025, 2, 1), 2000.0, hour=7)
        plan = [(date(2025, 2, 1), [("supply", SDAI, 1950.0), ("borrow", EURE_V1, 1200.0), ("supply", SDAI, 1220.0)]),
                (date(2025, 5, 3), [("borrow", EURE_V1, 1200.0), ("supply", SDAI, 1290.0)])]
        sdai = 0.0
        for day, calls in plan:
            for kind, token, amount in calls:
                call(day, kind, token, amount)
                sdai += amount if kind == "supply" else 0.0
        return {"sdai": sdai, "borrowed": 2400.0}

    def onchain_rates(self) -> None:
        """Prix du sDAI (≈ 5 %/an) et indice de dette EURe (≈ 4,6 %/an), courbes lisses fictives."""
        day, rows = date(2025, 1, 1), []
        while day <= TODAY:
            years = (day - date(2025, 1, 1)).days / 365.25
            rows.append((day.isoformat(), "sDAI", "USD", 1.17 * 1.05 ** years))
            rows.append((day.isoformat(), "EURe-debt-index", "EURe", 1.03 * 1.046 ** years))
            day += timedelta(days=1)
        self.c.executemany("INSERT OR IGNORE INTO fx_rates VALUES (?, ?, ?, ?)", rows)

    def to_annotate(self) -> None:
        for day, to, note in [(date(2024, 3, 2), "0x" + "7a" * 20, None), (date(2024, 3, 2), "0x" + "7a" * 20, None),
                              (date(2025, 9, 14), "0x" + "51" * 20, None), (date(2023, 6, 1), ME, "Cancelled tx (0 ETH to self)")]:
            self.tx(self.at(day, 18), "polygon", "out", "MATIC", 0.0, to=to, tx_type="contract_interaction", note=note)
        # Empoisonnement d'adresse : 0 USDC « envoyé » par un sosie de ME, pour polluer l'historique
        self.tx(self.at(date(2026, 2, 2), 12, 4), "ethereum", "in", "USDC", 0.0, frm=POISON,
                note="Address poisoning: lookalike of my own address, never send to it")
        # Jeton de spam reçu sans rien demander (le même que la position TAO sans prix)
        self.tx(self.at(date(2025, 11, 3), 4), "polygon", "in", "TAO", 315.0, frm="0x" + "5b" * 20,
                note="Spam airdrop, copies a real ticker")

    def snapshots(self, aave: dict[str, float], short: dict[str, float]) -> None:
        btc_in = self.c.execute("SELECT timestamp_unix, value_decimal FROM transactions WHERE source = 'bitcoin' AND direction = 'in'").fetchall()
        wbtc_in = self.c.execute("SELECT timestamp_unix, value_decimal FROM transactions WHERE source = 'ethereum' AND asset = 'WBTC'").fetchall()
        for i, day in enumerate(SNAPSHOTS):
            snap = self.at(day, 7, 13).isoformat()
            ts = self.at(day, 23).timestamp()
            usd = 1 / self.m.usd_eur(day)
            btc_usd = self.m.btc_eur(day) * usd
            years = (day - date(2025, 1, 1)).days / 365.25
            sdai_px, debt_idx = 1.17 * 1.05 ** years, 1.03 * 1.046 ** years
            debt_eure = short["borrowed"] * debt_idx / (1.03 * 1.046 ** (31 / 365.25))
            btc_wallet = sum(v for t, v in btc_in if t <= ts)
            wbtc = sum(v for t, v in wbtc_in if t <= ts)
            usdc_debt = 2200 * (1 + 0.055 * (day - date(2026, 2, 2)).days / 365.25)
            pos = [
                ("bitcoin", None, "wallet", "BTC", btc_wallet, btc_usd, "mempool", f"bitcoin:{ME_BTC}"),
                ("ethereum", None, "wallet", "WBTC", wbtc, btc_usd, "zerion", "eth-wbtc"),
                ("ethereum", None, "wallet", "ETH", 0.35, 3100 - 40 * i, "zerion", "eth-eth"),
                ("ethereum", "Aave V3", "deposit", "WBTC", aave["awbtc"], btc_usd, "zerion", "aave-eth-wbtc"),
                ("ethereum", "Aave V3", "loan", "USDC", usdc_debt, 1.0, "zerion", "aave-eth-usdc"),
                ("ethereum", "Pendle", "deposit", "PT-USDe-26MAR2027", 1605, 0.955 + 0.003 * i, "zerion", "pendle-pt"),
                ("ethereum", "Pendle", "deposit", "PT-sUSDe-27MAY2027", PT2_QTY, 0.93 - 0.009 * i, "zerion", "pendle-pt2"),
                ("gnosis", "Aave V3", "deposit", "sDAI", short["sdai"], sdai_px, "zerion", "aave-gno-sdai"),
                ("gnosis", "Aave V3", "loan", "EURe", debt_eure, usd, "zerion", "aave-gno-eure"),
                ("gnosis", None, "wallet", "XDAI", 3.2, 1.0, "zerion", "gno-xdai"),
                ("polygon", None, "wallet", "TAO", 315.0, None, "zerion", "poly-tao-spam"),  # jeton de spam, sans prix
            ]
            self.c.executemany(
                """INSERT INTO portfolio_positions(snapshot_at, wallet_address, chain, protocol, pool, position_type,
                       asset, quantity, price_usd, value_usd, price_source, zerion_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
                [(snap, ME_BTC if chain == "bitcoin" else ME, chain, proto, proto and f"{proto} Lending", kind, asset, qty,
                  px, qty * px if px is not None else None, src, zid) for chain, proto, kind, asset, qty, px, src, zid in pos])
            for chain, lt, coll, debt in [("ethereum", 0.78, aave["awbtc"] * btc_usd, usdc_debt),
                                          ("gnosis", 0.875, short["sdai"] * sdai_px, debt_eure * usd)]:
                self.c.execute("INSERT INTO lending_health VALUES (?, ?, 'Aave V3', ?, ?, ?, ?)",
                               (snap, ME, chain, coll, debt, lt * coll / debt))
        # Dernière synchro complète à la dernière photo : l'en-tête affiche la fraîcheur des transactions
        self.c.execute("INSERT OR IGNORE INTO sync_runs(scope, started_at, finished_at) VALUES ('full', ?, ?)",
                       (snap, self.at(SNAPSHOTS[-1], 7, 15).isoformat()))


def build() -> None:
    OUT_DB.unlink(missing_ok=True)
    market = Market()
    with sqlite3.connect(OUT_DB) as conn:
        conn.executescript((ROOT / "db" / "schema.sql").read_text())
        b = Builder(conn, market)
        b.market_data()
        b.wallets()
        b.binance_era()
        b.symbiosis_era()
        aave = b.aave_ethereum()
        short = b.eur_short()
        b.onchain_rates()
        b.to_annotate()
        b.snapshots(aave, short)
    (DEMO / "manual_deposits.json").write_text(json.dumps(
        [{"date": "2021-11-10", "amount_eur": 250, "label": "First buys on another exchange (fictional)"}],
        ensure_ascii=False, indent=1))
    print(f"base de démo : {OUT_DB}")


if __name__ == "__main__":
    {"export-market": export_market, "build": build}[sys.argv[1] if len(sys.argv) > 1 else "build"]()

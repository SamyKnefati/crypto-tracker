# crypto-tracker

A personal crypto ledger that pulls every transaction I have made across centralised and decentralised venues into one local database, then answers the questions a portfolio app usually can't: *what did I actually put in, what is it worth, what did my choices cost me, and how close am I to liquidation?*

It covers Binance, Ethereum, Polygon, Gnosis Chain, BNB Chain and Bitcoin, with DeFi positions on Aave, Pendle, RealT and others, and it reconciles to the cent with my own spreadsheet of bank transfers.

![Overview tab, demo data](docs/screenshots/overview.png)

> Screenshots use the bundled **demo database**: a fictional investor on real market prices, who bought the 2021 top, kept buying through the 2022 crashes, moved on-chain in 2025, and now watches an Aave loan at 1.3 health after the late-2026 BTC drop, with one Pendle PT bought above today's price. The UI is in English, with a French switch in the header (or `?lang=fr` in the URL).

## What it does

| Tab | What you get |
|---|---|
| **Overview** | Net worth in EUR and USD, gain or loss against the money deposited, annualised return (XIRR), loan health with liquidation prices, and a counterfactual: *same deposits, same dates, all in BTC or all in an S&P 500 ETF*, as a table and a daily chart since 2021. |
| **BTC** | Holdings (native, wrapped, lent on Aave), average cost per BTC from every purchase path (exchange trades, bridges, on-chain swaps), each purchase plotted on the daily BTC/EUR price, the last 10 purchases. |
| **Positions & risk** | Every position by protocol and chain, liquidation price of every loan with a BTC scenario slider, 24 h change by asset, Pendle PT maturities with the price paid, unrealised gain and implied yield. |
| **EUR short** | A leveraged EUR short on Aave Gnosis (yield-bearing sDAI collateral, EURe debt): P&L, breakeven EUR/USD, XIRR, carry spread and an interactive EUR/USD slider. All rates are read on-chain. |
| **Transactions** | Every transaction with filters, plus a queue of the ones the pipeline can't classify on its own, with a note per transaction. |

One **Refresh** button in the header runs the sync in the background: a quick pass (positions, prices, health) or every step, chosen automatically from the age of the last full run, with progress per step.

Screenshots: [overview](docs/screenshots/overview.png) · [BTC](docs/screenshots/btc.png) · [positions & risk](docs/screenshots/positions.png) · [EUR short](docs/screenshots/eur-short.png) · [transactions](docs/screenshots/transactions.png)

## Engineering highlights

- **Multi-source ingestion, idempotent end to end.** Etherscan v2, Blockscout, Mempool.space, the Binance API and CSV exports, Zerion, raw JSON-RPC and Yahoo Finance. One command (`sync.py`) runs every step. Every insert is `ON CONFLICT DO NOTHING`, and cursors live in `sync_state`, so a re-run only fetches what is new.
- **Reconciled to an external source of truth.** Deposits are rebuilt from Monerium EURe mints, Binance fiat deposits and card purchases, then matched line by line against a Google Sheet kept by hand since 2021. Every gap was explained: a 10 € typo, a 500 € transfer missing from the sheet, a skin sold for Litecoin in 2022, and roughly 35 € of exchange fees.
- **Cross-chain purchases paired automatically.** Euros leave Gnosis through a bridge and land as BTC on Bitcoin, or as WBTC on Ethereum. The matcher pairs them within a time window, but only for outputs sent to a known bridge router, so a WBTC withdrawal from Aave is never counted as a purchase. The router list was completed by matching function selectors on an unverified contract.
- **On-chain reads instead of stale APIs.** The aggregator's debt figures lagged by a day. The EUR short now values sDAI with `convertToAssets` (ERC-4626) and reconstructs the debt history from Aave's `getReserveNormalizedVariableDebt`.
- **Silent failures made loud.** An expired API key used to be retried three times, swallowed per wallet and reported as success, so one chain went unsynced for two months. A refused key now fails fast, names the variable and where to renew it, and marks the sync step as failed.
- **Privacy-safe demo.** `demo/make_demo_db.py` generates a deterministic fictional investor. While building it, I found that exporting my own FX table would have leaked my activity calendar (rates were only stored on the days I transacted), so the demo downloads the full ECB series instead.
- **On-chain forensics.** Clearing 581 unclassified transactions meant decoding Instadapp `cast` calls and identifying unverified contracts by their implementation or by the function selector called. It also surfaced an address-poisoning attempt that mimicked one of my own smart accounts.

## Architecture

```mermaid
flowchart LR
    subgraph Sources
        ES[Etherscan v2<br/>Ethereum, Polygon]
        BS[Blockscout PRO<br/>Gnosis]
        MP[Mempool.space<br/>Bitcoin]
        BN[Binance API<br/>+ CSV ledger]
        ZE[Zerion<br/>positions]
        RPC[JSON-RPC<br/>Aave, ERC-4626]
        MK[ECB, Binance klines,<br/>Yahoo Finance]
    end
    SYNC[sync.py<br/>idempotent steps]
    DB[(SQLite<br/>transactions, swaps,<br/>cross_chain_pairs,<br/>portfolio_positions,<br/>fx_rates, btc_prices)]
    API[FastAPI]
    UI[React + Vite<br/>inline SVG charts]
    Sources --> SYNC --> DB --> API --> UI
    RPC -. on-demand checks .-> API
```

## Run the demo (no API keys needed)

```bash
uv venv --python 3.11 && uv pip install -r requirements.txt
.venv/bin/python demo/make_demo_db.py build             # → demo/demo.db
CRYPTO_DB_PATH=demo/demo.db .venv/bin/uvicorn api.server:app --port 8001

cd frontend && npm install
VITE_API_URL=http://localhost:8001 VITE_DEMO=1 npm run dev -- --port 5174
# open http://localhost:5174/crypto-tracker/
```

In demo mode, the Refresh button is disabled: it would call live APIs.

## Run it on your own wallets

Copy `.env.example` to `.env`, then fill in your wallet addresses and API keys: Etherscan, Blockscout and Zerion have free tiers, and the Binance key is read-only. Then:

```bash
.venv/bin/python db/init_db.py      # schema + wallets
.venv/bin/python sync.py            # every source, every step
```

## Tests

```bash
.venv/bin/pytest            # 61 tests, every external API mocked
```

## Stack

Python 3.11 (requests, tenacity, web3/eth-abi), SQLite, FastAPI, React + Vite. Charts are hand-written SVG, with a colour palette checked for colour-blind readability.

## Layout

```
ingestion/   one module per source (onchain, bitcoin, binance, portfolio, fx, aave, bridge)
api/         FastAPI, read endpoints + background refresh
frontend/    React dashboard
db/          schema.sql (source of truth) + init
demo/        demo database generator + public market data (CSV)
docs/        design decisions (CONTEXT.md), roadmap (PLAN.md), screenshots
tests/       pytest
```

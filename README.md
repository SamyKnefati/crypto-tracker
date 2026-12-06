# crypto-tracker

A personal crypto ledger that pulls every transaction I have made across centralised and decentralised venues into one local database, then answers the questions a portfolio app usually can't: *what did I actually put in, what is it worth, what did my choices cost me, and how close am I to liquidation?*

It covers Binance, Ethereum, Polygon, Gnosis Chain, BNB Chain and Bitcoin, with DeFi positions on Aave, Pendle, RealT and others, and it reconciles to the cent with my own spreadsheet of bank transfers.

![Portfolio tab, demo data](docs/screenshots/patrimoine.png)

> Screenshots use the bundled **demo database**: a fictional investor on real market prices. The UI is in French (my working language for this tool).

## What it does

| Tab | What you get |
|---|---|
| **Patrimoine** (portfolio) | Net worth across every chain and protocol, in USD and EUR. Total money deposited vs. real value, annualised return (XIRR), and a counterfactual: *same deposits, same dates, all in BTC or all in an S&P 500 ETF*, as a table and a daily chart since 2021. |
| **BTC** | Holdings (native, wrapped, lent on Aave), average cost per BTC from every purchase path (exchange trades, bridges, on-chain swaps), each purchase plotted on the daily BTC/EUR price. |
| **Short EUR** | A leveraged EUR short on Aave Gnosis (yield-bearing sDAI collateral, EURe debt): P&L, breakeven EUR/USD, XIRR, carry spread and an interactive EUR/USD slider. All rates are read on-chain. |
| **Risque** (risk) | Liquidation price of every loan, with a BTC scenario slider, 24 h change by asset, Pendle PT maturities and implied yields. Checked on demand: no Zerion call, about 5 s. |
| **Annotations** | A queue of transactions that the pipeline can't classify on its own, with a note per transaction. |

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

In demo mode, the buttons that call live APIs are disabled.

## Run it on your own wallets

Copy `.env.example` to `.env`, then fill in your wallet addresses and API keys: Etherscan, Blockscout and Zerion have free tiers, and the Binance key is read-only. Then:

```bash
.venv/bin/python db/init_db.py      # schema + wallets
.venv/bin/python sync.py            # every source, every step
```

## Tests

```bash
.venv/bin/pytest            # 57 tests, every external API mocked
```

## Stack

Python 3.11 (requests, tenacity, web3/eth-abi), SQLite, FastAPI, React + Vite. Charts are hand-written SVG, with a colour palette checked for colour-blind readability.

## Layout

```
ingestion/   one module per source (onchain, bitcoin, binance, portfolio, fx, aave, bridge)
api/         FastAPI, read endpoints + on-demand refresh/check
frontend/    React dashboard
db/          schema.sql (source of truth) + init
demo/        demo database generator + public market data (CSV)
docs/        design decisions (CONTEXT.md), roadmap (PLAN.md), screenshots
tests/       pytest
```

-- crypto-tracker : schéma SQLite
-- Version : 1.1
-- Exécuter via : python db/init_db.py

PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;

-- ─────────────────────────────────────────
-- TRANSACTIONS (table centrale)
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS transactions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,

    -- Identification
    tx_hash         TEXT,           -- null pour Binance (utilise order_id)
    order_id        TEXT,           -- null pour on-chain
    source          TEXT NOT NULL,  -- 'binance' | 'ethereum' | 'polygon' | 'gnosis'
    chain           TEXT,           -- 'ethereum' | 'polygon' | 'gnosis' | null (Binance)

    -- Temporel
    timestamp_unix  INTEGER NOT NULL,
    timestamp_utc   TEXT NOT NULL,  -- ISO 8601

    -- Acteurs
    from_address    TEXT,
    to_address      TEXT,
    wallet_address  TEXT,           -- notre adresse impliquée

    -- Montants
    value           TEXT,           -- stocké en TEXT pour préserver la précision (wei ou unité native)
    value_decimal   REAL,           -- version lisible (ETH, MATIC, xDAI)
    asset           TEXT,           -- symbole : ETH, MATIC, USDC...
    token_address   TEXT,           -- null pour native asset

    -- Classification
    tx_type         TEXT NOT NULL,  -- 'transfer' | 'swap' | 'trade' | 'approval' | 'deposit' | 'withdrawal' | 'contract_interaction' | 'other'
    direction       TEXT,           -- 'in' | 'out' | 'self'
    status          TEXT DEFAULT 'success',  -- 'success' | 'failed'

    -- Frais
    fee             REAL,           -- en asset natif de la chain
    fee_asset       TEXT,
    fee_usd         REAL,           -- optionnel, enrichi après

    -- Métadonnées brutes
    raw_data        TEXT,           -- JSON complet de la réponse API

    -- Annotation manuelle
    note            TEXT,           -- commentaire libre ajouté via le dashboard

    -- Contraintes d'unicité
    UNIQUE(tx_hash, source),
    UNIQUE(order_id, source)
);

CREATE INDEX IF NOT EXISTS idx_tx_timestamp ON transactions(timestamp_unix);
CREATE INDEX IF NOT EXISTS idx_tx_source ON transactions(source);
CREATE INDEX IF NOT EXISTS idx_tx_type ON transactions(tx_type);
CREATE INDEX IF NOT EXISTS idx_tx_wallet ON transactions(wallet_address);

-- ─────────────────────────────────────────
-- SWAPS (détail DEX)
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS swaps (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    tx_id           INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,

    -- Token entrant
    token_in_address    TEXT,
    token_in_symbol     TEXT,
    amount_in           TEXT,       -- valeur brute (wei)
    amount_in_decimal   REAL,

    -- Token sortant
    token_out_address   TEXT,
    token_out_symbol    TEXT,
    amount_out          TEXT,
    amount_out_decimal  REAL,

    -- Taux
    rate                REAL,       -- amount_out_decimal / amount_in_decimal

    -- Protocole
    router_address      TEXT,
    router_label        TEXT,       -- 'Uniswap V3' | '1inch' | 'Cowswap' | ...
    pool_address        TEXT,
    fee_tier            INTEGER     -- pour Uniswap V3 : 500 | 3000 | 10000
);

-- Idempotence : un même swap ne peut être inséré deux fois (même tx, mêmes tokens, même montant)
CREATE UNIQUE INDEX IF NOT EXISTS idx_swaps_dedup
    ON swaps(tx_id, COALESCE(token_in_address,''), COALESCE(token_out_address,''), amount_in);

-- ─────────────────────────────────────────
-- TRADES BINANCE (détail CEX)
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS binance_trades (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    tx_id           INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,

    pair            TEXT NOT NULL,  -- ex: BTCUSDT
    base_asset      TEXT,
    quote_asset     TEXT,
    side            TEXT,           -- 'BUY' | 'SELL'
    price           REAL,
    qty             REAL,           -- quantité base asset
    quote_qty       REAL,           -- quantité quote asset

    commission      REAL,
    commission_asset TEXT,
    is_maker        INTEGER         -- 0 | 1
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_binance_trades_tx ON binance_trades(tx_id);

-- ─────────────────────────────────────────
-- CONTRACTS (référentiel)
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS contracts (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    address         TEXT NOT NULL,
    chain           TEXT NOT NULL,

    label           TEXT,           -- nom humain : 'Uniswap V3 Router'
    contract_type   TEXT,           -- 'dex_router' | 'token' | 'nft' | 'bridge' | 'other'
    abi_fetched     INTEGER DEFAULT 0,
    abi             TEXT,           -- JSON de l'ABI si récupéré

    first_seen_at   TEXT,
    UNIQUE(address, chain)
);

-- ─────────────────────────────────────────
-- LIENS TX ↔ CONTRACTS
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS tx_contracts (
    tx_id           INTEGER NOT NULL REFERENCES transactions(id) ON DELETE CASCADE,
    contract_id     INTEGER NOT NULL REFERENCES contracts(id),
    role            TEXT,           -- 'to' | 'router' | 'pool' | 'token'
    PRIMARY KEY (tx_id, contract_id, role)
);

-- ─────────────────────────────────────────
-- ÉTAT DE SYNC (pagination / curseurs)
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sync_state (
    source          TEXT PRIMARY KEY,   -- 'binance' | 'ethereum:0x...' | 'polygon:0x...'
    last_tx_hash    TEXT,
    last_order_id   TEXT,
    last_block      INTEGER,
    last_timestamp  INTEGER,
    updated_at      TEXT DEFAULT (datetime('now'))
);

-- ─────────────────────────────────────────
-- TAUX DE CHANGE FX
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS fx_rates (
    date        TEXT NOT NULL,  -- YYYY-MM-DD
    from_asset  TEXT NOT NULL,  -- 'USD' | 'USDT' | 'USDC'
    to_asset    TEXT NOT NULL,  -- 'EUR'
    rate        REAL NOT NULL,  -- 1 from_asset = rate to_asset
    PRIMARY KEY (date, from_asset, to_asset)
);

-- ─────────────────────────────────────────
-- COURS BTC EN € (bougie journalière UTC)
-- Binance BTCEUR (marché public) ; Mempool.space en secours, sans high/low
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS btc_prices (
    date    TEXT PRIMARY KEY,  -- YYYY-MM-DD, jour UTC
    open    REAL NOT NULL,
    high    REAL,
    low     REAL,
    close   REAL NOT NULL,
    source  TEXT NOT NULL      -- 'binance' | 'mempool'
);

-- ─────────────────────────────────────────
-- JOURNAL BINANCE (export CSV "Historique des transactions")
-- Couvre ce que l'API ne donne pas : Earn, Convert, airdrops, dust…
-- Alimenté par ingestion/binance/import_ledger_csv.py
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS binance_ledger (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    timestamp_utc  TEXT NOT NULL,      -- vrai UTC (l'export est en heure locale choisie)
    timestamp_unix INTEGER NOT NULL,
    account        TEXT,               -- 'Spot' | 'Funding' | …
    operation      TEXT NOT NULL,      -- 'Simple Earn Flexible Interest', 'Binance Convert'…
    asset          TEXT NOT NULL,
    amount         REAL NOT NULL,      -- signé : négatif = sortie
    remark         TEXT,
    UNIQUE(timestamp_unix, operation, asset, amount)
);

-- ─────────────────────────────────────────
-- PATRIMOINE (photo à chaque synchro, façon DeBank)
-- Alimenté par ingestion/portfolio/fetch_portfolio.py
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS portfolio_positions (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    snapshot_at     TEXT NOT NULL,      -- ISO UTC, commun à toutes les lignes d'une synchro
    wallet_address  TEXT NOT NULL,
    chain           TEXT NOT NULL,      -- id Zerion ('ethereum', 'binance-smart-chain'…), sauf xdai → 'gnosis' ; 'bitcoin'
    protocol        TEXT,               -- NULL = token dans le wallet
    pool            TEXT,               -- 'Aave V3 Lending', 'Pendle PT'…
    position_type   TEXT NOT NULL,      -- wallet | deposit | loan | staked | reward | locked | investment
    asset           TEXT NOT NULL,
    quantity        REAL NOT NULL,
    price_usd       REAL,
    value_usd       REAL,               -- toujours ≥ 0 ; une dette (loan) se soustrait du net. NULL = sans prix
    price_source    TEXT,               -- 'zerion' | 'rmm_oracle' | 'mempool'
    zerion_id       TEXT NOT NULL,      -- id de position Zerion, ou 'bitcoin:<adresse>' pour le BTC on-chain
    UNIQUE(snapshot_at, wallet_address, zerion_id)
);

-- Poches masquées dans l'onglet Patrimoine : exclues des totaux et de l'historique
CREATE TABLE IF NOT EXISTS portfolio_hidden_pockets (
    protocol        TEXT NOT NULL,      -- 'Wallet' pour les tokens hors protocole
    chain           TEXT NOT NULL,
    hidden_at       TEXT DEFAULT (datetime('now')),
    PRIMARY KEY (protocol, chain)
);

CREATE TABLE IF NOT EXISTS lending_health (
    snapshot_at     TEXT NOT NULL,
    wallet_address  TEXT NOT NULL,
    protocol        TEXT NOT NULL,      -- même nom que portfolio_positions.protocol ('Aave V3', 'RealT RMM')
    chain           TEXT NOT NULL,
    collateral_usd  REAL NOT NULL,
    debt_usd        REAL NOT NULL,
    health_factor   REAL,               -- NULL si aucune dette
    PRIMARY KEY (snapshot_at, wallet_address, protocol, chain)
);

-- ─────────────────────────────────────────
-- BRIDGES CROSS-CHAIN
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS cross_chain_pairs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    tx_out_id       INTEGER NOT NULL REFERENCES transactions(id),  -- tx sortante (EVM)
    tx_in_id        INTEGER NOT NULL REFERENCES transactions(id),  -- tx entrante (BTC ou autre)
    bridge          TEXT,       -- 'symbiosis' | 'unknown'
    confidence      TEXT,       -- 'high' | 'medium' | 'low'
    time_delta_s    INTEGER,    -- secondes entre tx_out et tx_in
    matched_at      TEXT DEFAULT (datetime('now')),
    UNIQUE(tx_out_id, tx_in_id)
);

-- ─────────────────────────────────────────
-- WALLETS SUIVIS
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS wallets (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    address         TEXT NOT NULL,
    chain           TEXT NOT NULL,
    label           TEXT,           -- 'main', 'hot wallet', etc.
    active          INTEGER DEFAULT 1,
    UNIQUE(address, chain)
);

-- ─────────────────────────────────────────
-- PASSAGES DE SYNCHRO (sync.py ou bouton « Actualiser »)
-- sync_state ne bouge qu'avec de nouvelles transactions : cette table dit quand on a vraiment synchronisé.
-- ─────────────────────────────────────────
CREATE TABLE IF NOT EXISTS sync_runs (
    id              INTEGER PRIMARY KEY AUTOINCREMENT,
    scope           TEXT NOT NULL,      -- 'full' (toutes les étapes) | 'quick' (positions et cours)
    started_at      TEXT NOT NULL,      -- ISO UTC
    finished_at     TEXT NOT NULL,
    failed          TEXT,               -- JSON [[étape, raison], …] ; NULL si tout est passé
    UNIQUE(scope, started_at)
);

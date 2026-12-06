"""
ingestion/onchain/fetch_transactions.py

Récupère pour une adresse wallet :
  - Transactions normales (ETH/MATIC/xDAI natif)
  - Transactions internes
  - ERC-20 token transfers
  - Détection et parsing des swaps DEX

Supporte : Ethereum, Polygon, Gnosis Chain
"""

import os
import json
import logging
import sqlite3
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterator

import requests
from dotenv import load_dotenv
from tenacity import retry, retry_if_not_exception_type, stop_after_attempt, wait_exponential

from ingestion.api_errors import ApiKeyRefused, raise_if_refused

load_dotenv()
log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"

# ─── CONFIG CHAINS ─────────────────────────────────────────────────────────

# Etherscan V2 — une seule URL, chainid pour cibler la chain
ETHERSCAN_V2_URL = "https://api.etherscan.io/v2/api"


@dataclass
class ChainConfig:
    name: str
    chain_id: int
    api_key_env: str | None  # None : API publique sans clé
    native_asset: str
    decimals: int = 18
    api_url: str = ETHERSCAN_V2_URL
    service: str = "Etherscan"
    key_hint: str = "etherscan.io/myapikey"


CHAINS: dict[str, ChainConfig] = {
    "ethereum": ChainConfig(
        name="ethereum",
        chain_id=1,
        api_key_env="ETHERSCAN_API_KEY",
        native_asset="ETH",
    ),
    "polygon": ChainConfig(
        name="polygon",
        chain_id=137,
        api_key_env="ETHERSCAN_API_KEY",
        native_asset="MATIC",
    ),
    # Le tier gratuit Etherscan ne couvre plus Gnosis (constaté en oct. 2026) :
    # API PRO Blockscout, compatible Etherscan (mêmes champs). Clé gratuite
    # obligatoire (dev.blockscout.com), sinon HTTP 402.
    "gnosis": ChainConfig(
        name="gnosis",
        chain_id=100,
        api_key_env="BLOCKSCOUT_API_KEY",
        native_asset="xDAI",
        api_url="https://api.blockscout.com/100/api",
        service="Blockscout",
        key_hint="dev.blockscout.com (connexion par code envoyé par mail)",
    ),
}

# Routers DEX connus (address → label)
DEX_ROUTERS: dict[str, str] = {
    # Uniswap
    "0x7a250d5630b4cf539739df2c5dacb4c659f2488d": "Uniswap V2 Router",
    "0xe592427a0aece92de3edee1f18e0157c05861564": "Uniswap V3 Router",
    "0x68b3465833fb72a70ecdf485e0e4c7bd8665fc45": "Uniswap V3 Router 2",
    # 1inch
    "0x1111111254eeb25477b68fb85ed929f73a960582": "1inch V5",
    "0x1111111254fb6c44bac0bed2854e76f90643097d": "1inch V4",
    "0x888888888889758f76e7103c6cbf23abbf58f946": "1inch V6",
    # Paraswap
    "0xdef171fe48cf0115b1d80b88dc8eab59176fee57": "Paraswap V5",
    "0x6a000f20005980200259b80c5102003040001068": "Paraswap Augustus V6",
    # Cowswap / CoW Protocol
    "0x9008d19f58aabd9ed0d60971565aa8510560ab41": "CoW Protocol",
    # Sushiswap
    "0xd9e1ce17f2641f24ae83637ab66a2cca9c378b9f": "Sushiswap Router",
    "0x1b02da8cb0d097eb8d57a175b88c7d8b47997506": "Sushiswap Router (Polygon)",
    # QuickSwap (Polygon)
    "0xa5e0829caced8ffdd4de3c43696c57f7d7a678ff": "QuickSwap Router",
    # Balancer
    "0xba12222222228d8ba445958a75a0704d566bf2c8": "Balancer V2 Vault",
    # Aave V3
    "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2": "Aave V3 Pool (Ethereum)",
    "0x8dff5e27ea6b7ac08ebfdf9eb090f32ee9a30fcf": "Aave V3 Pool (Polygon)",
    "0xb50201558b00496a145fe76f7424749556e326d8": "Aave V3 Pool (Gnosis)",
    "0x4da27a545c0c5b758a6ba100e3a049001de870f5": "Aave Safety Module",
    # Pendle (Ethereum uniquement — via 1inch/Paraswap côté Polygon, pas de router direct)
    # Beefy Finance
    "0xf039fe26456901f863c873556f40fb207c6c9c18": "Beefy UniV2 Zap (Polygon)",
    # Paraswap AugustusSwapper (Polygon) — identifié via PolygonScan
    "0x90249ed4d69d70e709ffcd8bee2c5a566f65dade": "Paraswap Augustus V5 (Polygon)",
    # ARM Protocol
    "0xfb9b496519fca8473fba1af0850b6b8f476bfdb3": "ARM Protocol",
    "0x10497611ee6524d75fc45e3739f472f83e282ad5": "ARM Protocol (RealT)",
    # RealT AMM (Gnosis)
    "0xc759aa7f9dd9720a1502c104dae4f9852bb17c14": "RealT AMM (Gnosis)",
}

SWAP_EVENT_TOPIC = "0xd78ad95fa46c994b6551d0da85fc275fe613ce37657fb8d5e3d130840159d822"  # Uniswap V2 Swap
SWAP_V3_TOPIC   = "0xc42079f94a6350d7e6235f29174924f928cc2ac818eb64fed8004e115fbcca67"  # Uniswap V3 Swap
TRANSFER_TOPIC  = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"


# ─── API EXPLORER ──────────────────────────────────────────────────────────

class ExplorerAPI:
    def __init__(self, chain: ChainConfig):
        self.chain = chain
        self.api_key = os.getenv(chain.api_key_env, "") if chain.api_key_env else ""
        if chain.api_key_env and not self.api_key:
            log.warning(f"API key manquante : {chain.api_key_env}")
        self.session = requests.Session()

    # Une clé refusée ne se répare pas en réessayant : pas de retry, message clair
    @retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10),
           retry=retry_if_not_exception_type(ApiKeyRefused))
    def _get(self, params: dict) -> dict:
        # La clé n'est envoyée qu'à l'explorer qui l'a émise
        if self.api_key:
            params["apikey"] = self.api_key
        params["chainid"] = self.chain.chain_id
        r = self.session.get(self.chain.api_url, params=params, timeout=30)
        env_var = self.chain.api_key_env or "clé API"
        raise_if_refused(r, self.chain.service, env_var, self.chain.key_hint)
        r.raise_for_status()
        data = r.json()
        # Etherscan répond 200 avec un result texte quand la clé est invalide
        if data.get("status") == "0" and "api key" in str(data.get("result", "")).lower():
            raise ApiKeyRefused(self.chain.service, env_var, data.get("result"), self.chain.key_hint)
        # Réponse vide = status "0" + liste vide, avec un message qui varie selon
        # l'explorer ("No token transfers found"…). Une vraie erreur a un result texte.
        if data.get("status") == "0" and data.get("result") != []:
            raise ValueError(f"API error: {data}")
        time.sleep(0.25)  # 4 req/s max (free tier)
        return data

    def get_normal_txs(self, address: str, start_block: int = 0) -> list[dict]:
        data = self._get({
            "module": "account", "action": "txlist",
            "address": address, "startblock": start_block,
            "endblock": 99999999, "sort": "asc", "offset": 10000, "page": 1,
        })
        return data.get("result") or []

    def get_internal_txs(self, address: str, start_block: int = 0) -> list[dict]:
        data = self._get({
            "module": "account", "action": "txlistinternal",
            "address": address, "startblock": start_block,
            "sort": "asc", "offset": 10000, "page": 1,
        })
        return data.get("result") or []

    def get_erc20_transfers(self, address: str, start_block: int = 0) -> list[dict]:
        data = self._get({
            "module": "account", "action": "tokentx",
            "address": address, "startblock": start_block,
            "sort": "asc", "offset": 10000, "page": 1,
        })
        return data.get("result") or []

    def get_tx_receipt_logs(self, tx_hash: str) -> list[dict]:
        data = self._get({
            "module": "logs", "action": "getLogs",
            "txhash": tx_hash,
        })
        return data.get("result") or []


# ─── DB HELPERS ────────────────────────────────────────────────────────────

def get_last_block(conn: sqlite3.Connection, source_key: str) -> int:
    row = conn.execute(
        "SELECT last_block FROM sync_state WHERE source = ?", (source_key,)
    ).fetchone()
    return int(row[0]) if row and row[0] else 0


def upsert_sync_state(conn: sqlite3.Connection, source_key: str, last_block: int) -> None:
    conn.execute(
        """INSERT INTO sync_state(source, last_block, updated_at)
           VALUES (?, ?, datetime('now'))
           ON CONFLICT(source) DO UPDATE SET
               last_block = excluded.last_block,
               updated_at = excluded.updated_at""",
        (source_key, last_block),
    )


def upsert_contract(conn: sqlite3.Connection, address: str, chain: str, label: str = None) -> int:
    if not address:
        return None
    address = address.lower()
    conn.execute(
        """INSERT OR IGNORE INTO contracts(address, chain, label, first_seen_at)
           VALUES (?, ?, ?, datetime('now'))""",
        (address, chain, label or DEX_ROUTERS.get(address)),
    )
    row = conn.execute(
        "SELECT id FROM contracts WHERE address = ? AND chain = ?", (address, chain)
    ).fetchone()
    return row[0] if row else None


def link_tx_contract(conn: sqlite3.Connection, tx_id: int, contract_id: int, role: str) -> None:
    if contract_id:
        conn.execute(
            "INSERT OR IGNORE INTO tx_contracts(tx_id, contract_id, role) VALUES (?, ?, ?)",
            (tx_id, contract_id, role),
        )


# ─── INSERTION TRANSACTIONS ────────────────────────────────────────────────

def wei_to_eth(wei: str, decimals: int = 18) -> float:
    try:
        return int(wei) / (10 ** decimals)
    except (ValueError, TypeError):
        return 0.0


def detect_tx_type(tx: dict, wallet: str) -> str:
    to_addr = (tx.get("to") or "").lower()
    if to_addr in DEX_ROUTERS:
        return "swap"
    if not tx.get("to"):
        return "contract_deploy"
    if tx.get("input", "0x") not in ("0x", ""):
        return "contract_interaction"
    return "transfer"


def insert_normal_tx(conn: sqlite3.Connection, tx: dict, chain: str, wallet: str) -> int | None:
    tx_hash = tx["hash"].lower()
    ts = int(tx["timeStamp"])
    to_addr = (tx.get("to") or "").lower()
    from_addr = tx["from"].lower()
    value_wei = tx.get("value", "0")
    gas_used = int(tx.get("gasUsed", 0))
    gas_price = int(tx.get("gasPrice", 0))
    fee_wei = gas_used * gas_price
    status = "success" if tx.get("isError", "0") == "0" else "failed"
    tx_type = detect_tx_type(tx, wallet)
    direction = "in" if to_addr == wallet.lower() else "out"
    cfg = CHAINS[chain]

    conn.execute(
        """INSERT OR IGNORE INTO transactions
           (tx_hash, source, chain, timestamp_unix, timestamp_utc,
            from_address, to_address, wallet_address,
            value, value_decimal, asset,
            tx_type, direction, status,
            fee, fee_asset, raw_data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            tx_hash, chain, chain, ts,
            datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(),
            from_addr, to_addr, wallet.lower(),
            value_wei, wei_to_eth(value_wei, cfg.decimals), cfg.native_asset,
            tx_type, direction, status,
            wei_to_eth(str(fee_wei), cfg.decimals), cfg.native_asset,
            json.dumps(tx),
        ),
    )
    row = conn.execute(
        "SELECT id FROM transactions WHERE tx_hash = ? AND source = ?", (tx_hash, chain)
    ).fetchone()
    if not row:
        return None
    tx_id = row[0]

    # Enregistrer le contrat destinataire
    if to_addr and tx.get("input", "0x") not in ("0x", ""):
        cid = upsert_contract(conn, to_addr, chain)
        link_tx_contract(conn, tx_id, cid, "to")

    return tx_id


def insert_erc20_transfer(conn: sqlite3.Connection, t: dict, chain: str, wallet: str) -> None:
    tx_hash = t["hash"].lower()
    # Si la tx normale existe déjà, on enrichit juste
    existing = conn.execute(
        "SELECT id FROM transactions WHERE tx_hash = ? AND source = ?", (tx_hash, chain)
    ).fetchone()

    decimals = int(t.get("tokenDecimal", 18))
    amount = wei_to_eth(t["value"], decimals)
    direction = "in" if t["to"].lower() == wallet.lower() else "out"
    ts = int(t["timeStamp"])

    if existing:
        # Enrichit avec l'asset ERC-20 si la tx n'a pas déjà un montant non-nul
        # (évite d'écraser les données de swap ou les transfers déjà enrichis)
        conn.execute(
            """UPDATE transactions SET
               asset = ?, token_address = ?, value_decimal = ?, direction = ?
               WHERE id = ? AND (value_decimal = 0 OR value_decimal IS NULL)""",
            (t["tokenSymbol"], t["contractAddress"].lower(), amount, direction, existing[0]),
        )
    else:
        conn.execute(
            """INSERT OR IGNORE INTO transactions
               (tx_hash, source, chain, timestamp_unix, timestamp_utc,
                from_address, to_address, wallet_address,
                value, value_decimal, asset, token_address,
                tx_type, direction, status, raw_data)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'transfer', ?, 'success', ?)""",
            (
                tx_hash, chain, chain, ts,
                datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(),
                t["from"].lower(), t["to"].lower(), wallet.lower(),
                t["value"], amount, t["tokenSymbol"], t["contractAddress"].lower(),
                direction, json.dumps(t),
            ),
        )

    # Enregistrer le token contract
    cid = upsert_contract(conn, t["contractAddress"], chain, t.get("tokenName"))
    row = conn.execute(
        "SELECT id FROM transactions WHERE tx_hash = ? AND source = ?", (tx_hash, chain)
    ).fetchone()
    if row and cid:
        link_tx_contract(conn, row[0], cid, "token")


def insert_internal_tx(conn: sqlite3.Connection, t: dict, chain: str, wallet: str) -> None:
    """
    Transfert natif émis par un contrat (sortie de bridge, unwrap, remboursement…).
    Inséré seulement si la tx n'est pas déjà en base : quand le wallet a lui-même
    émis la tx, la ligne existe (tx normale ou ERC-20) et on ne la modifie pas.
    """
    # Etherscan renvoie "hash", Blockscout "transactionHash"
    tx_hash = (t.get("hash") or t.get("transactionHash") or "").lower()
    from_addr = (t.get("from") or "").lower()
    to_addr = (t.get("to") or "").lower()
    if not tx_hash or t.get("isError", "0") != "0" or int(t.get("value") or 0) == 0:
        return

    ts = int(t["timeStamp"])
    cfg = CHAINS[chain]
    cur = conn.execute(
        """INSERT OR IGNORE INTO transactions
           (tx_hash, source, chain, timestamp_unix, timestamp_utc,
            from_address, to_address, wallet_address,
            value, value_decimal, asset,
            tx_type, direction, status, raw_data)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'transfer', ?, 'success', ?)""",
        (
            tx_hash, chain, chain, ts,
            datetime.fromtimestamp(ts, tz=timezone.utc).isoformat(),
            from_addr, to_addr, wallet.lower(),
            t["value"], wei_to_eth(t["value"], cfg.decimals), cfg.native_asset,
            "in" if to_addr == wallet.lower() else "out",
            json.dumps(t),
        ),
    )
    if cur.rowcount:
        cid = upsert_contract(conn, from_addr if to_addr == wallet.lower() else to_addr, chain)
        link_tx_contract(conn, cur.lastrowid, cid, "from" if to_addr == wallet.lower() else "to")


def try_insert_swap(conn: sqlite3.Connection, tx_id: int, tx: dict, erc20_transfers: list[dict], chain: str, wallet: str) -> None:
    """
    Tente de reconstituer un swap à partir des ERC-20 transfers de la même tx.
    Heuristique : transfer OUT depuis wallet = token_in, transfer IN vers wallet = token_out.
    """
    wallet_lower = wallet.lower()
    transfers_in  = [t for t in erc20_transfers if t["to"].lower() == wallet_lower]
    transfers_out = [t for t in erc20_transfers if t["from"].lower() == wallet_lower]

    if not (transfers_in and transfers_out):
        return

    # Le plus gros transfert, pas le premier : un aToken Aave émet d'abord les
    # intérêts courus sur le solde existant (poussière), puis le vrai montant
    t_in  = max(transfers_in, key=lambda t: int(t["value"]))
    t_out = max(transfers_out, key=lambda t: int(t["value"]))

    dec_in  = int(t_in.get("tokenDecimal", 18))
    dec_out = int(t_out.get("tokenDecimal", 18))
    amt_in  = wei_to_eth(t_out["value"], dec_out)  # ce qu'on envoie
    amt_out = wei_to_eth(t_in["value"], dec_in)    # ce qu'on reçoit

    rate = amt_out / amt_in if amt_in else 0

    to_addr = (tx.get("to") or "").lower()
    router_label = DEX_ROUTERS.get(to_addr)

    conn.execute(
        """INSERT OR IGNORE INTO swaps
           (tx_id, token_in_address, token_in_symbol, amount_in, amount_in_decimal,
            token_out_address, token_out_symbol, amount_out, amount_out_decimal,
            rate, router_address, router_label)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        (
            tx_id,
            t_out["contractAddress"].lower(), t_out["tokenSymbol"],
            t_out["value"], amt_in,
            t_in["contractAddress"].lower(), t_in["tokenSymbol"],
            t_in["value"], amt_out,
            rate,
            to_addr, router_label,
        ),
    )

    # Mettre à jour le type de la transaction
    conn.execute(
        "UPDATE transactions SET tx_type = 'swap' WHERE id = ?", (tx_id,)
    )


# ─── POINT D'ENTRÉE ────────────────────────────────────────────────────────

def fetch_wallet(conn: sqlite3.Connection, address: str, chain: str) -> None:
    assert chain in CHAINS, f"Chain inconnue : {chain}"
    cfg = CHAINS[chain]
    api = ExplorerAPI(cfg)
    source_key = f"{chain}:{address.lower()}"
    start_block = get_last_block(conn, source_key)

    log.info(f"[{chain}] {address[:10]}… depuis block {start_block}")

    # 1. Transactions normales
    normal_txs = api.get_normal_txs(address, start_block)
    log.info(f"  → {len(normal_txs)} txs normales")

    # Index ERC-20 transfers par tx_hash pour enrichissement swap
    erc20_txs = api.get_erc20_transfers(address, start_block)
    log.info(f"  → {len(erc20_txs)} ERC-20 transfers")
    erc20_by_hash: dict[str, list[dict]] = {}
    for t in erc20_txs:
        erc20_by_hash.setdefault(t["hash"].lower(), []).append(t)

    max_block = start_block
    for tx in normal_txs:
        tx_id = insert_normal_tx(conn, tx, chain, address)
        block = int(tx.get("blockNumber", 0))
        max_block = max(max_block, block)

        if tx_id and detect_tx_type(tx, address) in ("swap", "contract_interaction"):
            related = erc20_by_hash.get(tx["hash"].lower(), [])
            if related:
                try_insert_swap(conn, tx_id, tx, related, chain, address)

    # 2. ERC-20 transfers (ceux sans tx normale correspondante)
    for t in erc20_txs:
        insert_erc20_transfer(conn, t, chain, address)
        max_block = max(max_block, int(t.get("blockNumber", 0)))

    # 3. Transferts natifs internes (après les ERC-20 : n'écrasent rien).
    #    Curseur dédié : ajoutés après coup, le premier passage rattrape l'historique.
    internal_key = f"{source_key}:internal"
    internal_start = get_last_block(conn, internal_key)
    internal_txs = api.get_internal_txs(address, internal_start)
    log.info(f"  → {len(internal_txs)} txs internes (depuis block {internal_start})")
    internal_max = internal_start
    for t in internal_txs:
        insert_internal_tx(conn, t, chain, address)
        internal_max = max(internal_max, int(t.get("blockNumber", 0)))

    conn.commit()

    if max_block > start_block:
        upsert_sync_state(conn, source_key, max_block)
    # Tout l'interne jusqu'à la tête de chaîne a été lu : on peut avancer au-delà
    if max(max_block, internal_max) > internal_start:
        upsert_sync_state(conn, internal_key, max(max_block, internal_max))
    conn.commit()

    log.info(f"  → Sync OK jusqu'au block {max_block}")


def run_all(conn: sqlite3.Connection) -> None:
    """Lance la récupération pour tous les wallets EVM enregistrés en DB."""
    wallets = conn.execute(
        "SELECT address, chain FROM wallets WHERE active = 1 AND chain IN ('ethereum', 'polygon', 'gnosis')"
    ).fetchall()

    if not wallets:
        log.warning("Aucun wallet actif en DB. Lance db/init_db.py d'abord.")
        return

    # Un wallet en échec n'empêche pas les autres, mais fait échouer l'étape à la fin :
    # sinon sync.py conclut à un succès alors qu'une chaîne n'est plus synchronisée.
    failures: list[str] = []
    for address, chain in wallets:
        try:
            fetch_wallet(conn, address, chain)
        except Exception as e:
            log.error(f"[{chain}:{address[:10]}…] {e}")
            failures.append(f"{chain}:{address[:6]}…{address[-4:]} → {e}")
    if failures:
        raise RuntimeError(" ; ".join(failures))


if __name__ == "__main__":
    import argparse
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")

    parser = argparse.ArgumentParser()
    parser.add_argument("--address", help="Adresse wallet (optionnel, sinon tous les wallets DB)")
    parser.add_argument("--chain", choices=list(CHAINS.keys()), help="Chain")
    args = parser.parse_args()

    with sqlite3.connect(DB_PATH) as conn:
        if args.address and args.chain:
            fetch_wallet(conn, args.address, args.chain)
        else:
            run_all(conn)

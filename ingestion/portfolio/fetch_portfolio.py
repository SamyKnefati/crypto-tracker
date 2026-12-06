"""
ingestion/portfolio/fetch_portfolio.py

Photo du patrimoine EVM, façon DeBank, à chaque synchro :
  - positions wallet + protocoles (Aave, Pendle, staking…) sur toutes les
    chaînes EVM via Zerion : la même adresse sert sur toutes les chaînes
  - health factors des marchés de prêt, lus dans les contrats

  - BTC on-chain : solde et cours via Mempool.space (sans clé)
  - taux USD→EUR (BCE) du jour de chaque photo, dans fx_rates

Zerion n'a pas de prix pour les tokens RealT déposés sur RMM (RTW-USD-01…) :
on prend celui de l'oracle RMM, qui sert aussi au calcul de liquidation.

Stocke dans portfolio_positions + lending_health. Une photo = un snapshot_at.
Idempotent : UNIQUE(snapshot_at, …) + INSERT OR IGNORE.

Usage : python ingestion/portfolio/fetch_portfolio.py
"""

import logging
import os
import sqlite3
import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path

import requests
from dotenv import load_dotenv
from tenacity import retry, retry_if_not_exception_type, stop_after_attempt, wait_exponential

from ingestion.api_errors import ApiKeyRefused, raise_if_refused

from ingestion.fx.fetch_rates import FrankfurterAPI, insert_rates

load_dotenv()
log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"

ZERION_POSITIONS_URL = "https://api.zerion.io/v1/wallets/{address}/positions/"
ZERION_PAUSE_S = 1.1  # offre demo : 1 requête/s

MEMPOOL_API = "https://mempool.space/api"
SATS_PER_BTC = 100_000_000

# RPC publics, sans clé : lecture des contrats de prêt
RPC_URLS = {
    "ethereum": "https://eth.drpc.org",
    "gnosis": "https://rpc.gnosischain.com",
}

# (protocole tel que nommé par Zerion, chaîne, Pool Aave v3 ou fork)
LENDING_POOLS: list[tuple[str, str, str]] = [
    ("Aave V3", "ethereum", "0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2"),
    ("Aave V3", "gnosis", "0xb50201558b00496a145fe76f7424749556e326d8"),
    ("RealT RMM", "gnosis", "0xfb9b496519fca8473fba1af0850b6b8f476bfdb3"),
]
RMM_POOL = "0xfb9b496519fca8473fba1af0850b6b8f476bfdb3"

# Sélecteurs Aave v3
GET_USER_ACCOUNT_DATA = "0xbf92857c"
ADDRESSES_PROVIDER = "0x0542975c"
GET_PRICE_ORACLE = "0xfca513a8"
GET_ASSET_PRICE = "0xb3596f07"
BASE_CURRENCY_UNIT = 1e8  # montants USD des pools Aave v3 : 8 décimales


@dataclass
class Position:
    wallet_address: str
    chain: str
    protocol: str | None
    pool: str | None
    position_type: str
    asset: str
    asset_address: str | None  # sert au prix oracle, pas stocké
    quantity: float
    price_usd: float | None
    value_usd: float | None
    price_source: str | None
    zerion_id: str


@dataclass
class LendingHealth:
    wallet_address: str
    protocol: str
    chain: str
    collateral_usd: float
    debt_usd: float
    health_factor: float | None


def short(address: str) -> str:
    return f"{address[:6]}…{address[-4:]}"


def zerion_chain(chain_id: str) -> str:
    # Zerion appelle Gnosis "xdai" ; le reste du projet dit "gnosis"
    return "gnosis" if chain_id == "xdai" else chain_id


# ─── ZERION ─────────────────────────────────────────────────────────────────

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10),
       retry=retry_if_not_exception_type(ApiKeyRefused))
def _zerion_get(session: requests.Session, url: str, params: dict | None) -> dict:
    r = session.get(url, params=params, timeout=60)
    time.sleep(ZERION_PAUSE_S)
    raise_if_refused(r, "Zerion", "ZERION_API_KEY", "dashboard.zerion.io")
    r.raise_for_status()
    return r.json()


def fetch_positions(session: requests.Session, address: str) -> list[dict]:
    url: str | None = ZERION_POSITIONS_URL.format(address=address)
    params: dict | None = {
        "filter[positions]": "no_filter",  # wallet + protocoles
        "filter[trash]": "only_non_trash",
        "currency": "usd",
    }
    raw: list[dict] = []
    while url:
        data = _zerion_get(session, url, params)
        raw.extend(data.get("data", []))
        url, params = data.get("links", {}).get("next"), None  # next contient déjà les paramètres
    return raw


def normalize(raw: list[dict], address: str) -> list[Position]:
    out: list[Position] = []
    for p in raw:
        a = p["attributes"]
        flags = a.get("flags") or {}
        # displayable=False : jeton reçu en échange d'un dépôt (aEthWBTC…), déjà
        # compté dans la position du protocole — le garder doublerait la valeur
        if not flags.get("displayable", True) or flags.get("is_trash"):
            continue
        chain = zerion_chain(p["relationships"]["chain"]["data"]["id"])
        impl = next(
            (i for i in a["fungible_info"].get("implementations") or []
             if zerion_chain(i.get("chain_id", "")) == chain),
            {},
        )
        value = a.get("value")
        out.append(Position(
            wallet_address=address,
            chain=chain,
            protocol=a.get("protocol"),
            pool=a.get("name") if a.get("protocol") else None,
            position_type=a["position_type"],
            asset=a["fungible_info"].get("symbol") or "?",
            asset_address=(impl.get("address") or "").lower() or None,
            quantity=float(a["quantity"]["float"]),
            price_usd=a.get("price"),
            value_usd=value,
            price_source="zerion" if value is not None else None,
            zerion_id=p["id"],
        ))
    return out


# ─── CONTRATS (RPC) ─────────────────────────────────────────────────────────

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def rpc_call(chain: str, to: str, data: str) -> str:
    r = requests.post(RPC_URLS[chain], json={
        "jsonrpc": "2.0", "id": 1, "method": "eth_call",
        "params": [{"to": to, "data": data}, "latest"],
    }, timeout=30)
    r.raise_for_status()
    body = r.json()
    if "result" not in body:
        raise ValueError(f"RPC {chain} : {body.get('error')}")
    return body["result"]


def _address_arg(address: str) -> str:
    return address.lower().removeprefix("0x").rjust(64, "0")


def _word(hex_result: str, i: int) -> int:
    return int(hex_result[2 + 64 * i: 2 + 64 * (i + 1)], 16)


def price_from_rmm_oracle(positions: list[Position]) -> None:
    """Complète en place le prix des positions RMM que Zerion ne sait pas évaluer."""
    todo = [p for p in positions if p.protocol == "RealT RMM" and p.value_usd is None
            and p.quantity > 0 and p.asset_address]
    if not todo:
        return
    provider = "0x" + rpc_call("gnosis", RMM_POOL, ADDRESSES_PROVIDER)[-40:]
    oracle = "0x" + rpc_call("gnosis", provider, GET_PRICE_ORACLE)[-40:]
    for p in todo:
        price = int(rpc_call("gnosis", oracle, GET_ASSET_PRICE + _address_arg(p.asset_address)), 16) / BASE_CURRENCY_UNIT
        p.price_usd, p.value_usd, p.price_source = price, p.quantity * price, "rmm_oracle"


def fetch_health(address: str) -> list[LendingHealth]:
    out: list[LendingHealth] = []
    for protocol, chain, pool in LENDING_POOLS:
        res = rpc_call(chain, pool, GET_USER_ACCOUNT_DATA + _address_arg(address))
        collateral, debt = _word(res, 0) / BASE_CURRENCY_UNIT, _word(res, 1) / BASE_CURRENCY_UNIT
        if collateral == 0 and debt == 0:
            continue
        out.append(LendingHealth(
            wallet_address=address, protocol=protocol, chain=chain,
            collateral_usd=collateral, debt_usd=debt,
            # Sans dette, le contrat renvoie uint256 max : on stocke NULL
            health_factor=_word(res, 5) / 1e18 if debt > 0 else None,
        ))
    return out


# ─── BITCOIN (Mempool.space) ────────────────────────────────────────────────

@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_btc_balance_sats(session: requests.Session, address: str) -> int:
    r = session.get(f"{MEMPOOL_API}/address/{address}", timeout=30)
    r.raise_for_status()
    # Confirmé uniquement, comme ingestion/bitcoin
    stats = r.json()["chain_stats"]
    return stats["funded_txo_sum"] - stats["spent_txo_sum"]


@retry(stop=stop_after_attempt(3), wait=wait_exponential(multiplier=1, min=2, max=10))
def fetch_btc_price_usd(session: requests.Session) -> float:
    r = session.get(f"{MEMPOOL_API}/v1/prices", timeout=30)
    r.raise_for_status()
    return float(r.json()["USD"])


def btc_positions(session: requests.Session, addresses: list[str]) -> list[Position]:
    if not addresses:
        return []
    price = fetch_btc_price_usd(session)
    out: list[Position] = []
    for address in addresses:
        sats = fetch_btc_balance_sats(session, address)
        if sats <= 0:
            continue
        quantity = sats / SATS_PER_BTC
        out.append(Position(
            wallet_address=address, chain="bitcoin", protocol=None, pool=None,
            position_type="wallet", asset="BTC", asset_address=None,
            quantity=quantity, price_usd=price, value_usd=quantity * price,
            price_source="mempool", zerion_id=f"bitcoin:{address}",
        ))
    return out


# ─── EUROS ──────────────────────────────────────────────────────────────────

def ensure_usd_eur(conn: sqlite3.Connection) -> None:
    """Taux USD→EUR (BCE, via Frankfurter) pour chaque jour de photo, y compris
    les photos passées qui n'en ont pas encore."""
    missing = [r[0] for r in conn.execute(
        """SELECT DISTINCT substr(snapshot_at, 1, 10) FROM portfolio_positions
           WHERE substr(snapshot_at, 1, 10) NOT IN (
               SELECT date FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR')"""
    )]
    if not missing:
        return
    api = FrankfurterAPI()
    rates: dict[str, float] = {}
    for day in missing:
        # Week-end / jour férié : Frankfurter renvoie le dernier taux publié
        rate = api.get_rate(day)
        if rate:
            rates[day] = rate
        else:
            log.warning(f"[portfolio] taux USD→EUR introuvable pour le {day}")
    insert_rates(conn, rates)
    conn.commit()


# ─── DB ─────────────────────────────────────────────────────────────────────

def insert_positions(conn: sqlite3.Connection, snapshot_at: str, positions: list[Position]) -> int:
    before = conn.total_changes
    conn.executemany(
        """INSERT OR IGNORE INTO portfolio_positions
           (snapshot_at, wallet_address, chain, protocol, pool, position_type, asset,
            quantity, price_usd, value_usd, price_source, zerion_id)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
        [(snapshot_at, p.wallet_address, p.chain, p.protocol, p.pool, p.position_type, p.asset,
          p.quantity, p.price_usd, p.value_usd, p.price_source, p.zerion_id) for p in positions],
    )
    return conn.total_changes - before


def insert_health(conn: sqlite3.Connection, snapshot_at: str, health: list[LendingHealth]) -> int:
    before = conn.total_changes
    conn.executemany(
        """INSERT OR IGNORE INTO lending_health
           (snapshot_at, wallet_address, protocol, chain, collateral_usd, debt_usd, health_factor)
           VALUES (?, ?, ?, ?, ?, ?, ?)""",
        [(snapshot_at, h.wallet_address, h.protocol, h.chain, h.collateral_usd, h.debt_usd, h.health_factor)
         for h in health],
    )
    return conn.total_changes - before


def net_value(positions: list[Position]) -> float:
    return sum(-(p.value_usd or 0) if p.position_type == "loan" else (p.value_usd or 0) for p in positions)


# ─── POINT D'ENTRÉE ─────────────────────────────────────────────────────────

def run(conn: sqlite3.Connection) -> None:
    snapshot_at = datetime.now(timezone.utc).replace(microsecond=0).isoformat()

    api_key = os.getenv("ZERION_API_KEY")
    refused: ApiKeyRefused | None = None
    if api_key:
        # Clé refusée : on fait quand même la photo BTC et le taux €, puis l'étape échoue
        try:
            run_evm(conn, snapshot_at, api_key)
        except ApiKeyRefused as e:
            log.error(f"[portfolio] {e}")
            refused = e
    else:
        log.warning("API key manquante : ZERION_API_KEY — positions EVM ignorées")

    # Session sans auth : la clé Zerion ne doit pas partir chez Mempool.space
    btc_addresses = [r[0] for r in conn.execute(
        "SELECT address FROM wallets WHERE active = 1 AND chain = 'bitcoin'"
    )]
    btc = btc_positions(requests.Session(), btc_addresses)
    insert_positions(conn, snapshot_at, btc)
    conn.commit()
    log.info(f"[portfolio] bitcoin : {sum(p.quantity for p in btc):.8f} BTC, "
             f"{sum(p.value_usd or 0 for p in btc):,.0f} $")

    ensure_usd_eur(conn)
    if refused:
        raise refused


def run_evm(conn: sqlite3.Connection, snapshot_at: str, api_key: str) -> None:
    # Même adresse sur toutes les chaînes EVM : une requête Zerion par adresse
    addresses = [r[0] for r in conn.execute(
        "SELECT DISTINCT lower(address) FROM wallets "
        "WHERE active = 1 AND chain IN ('ethereum', 'polygon', 'gnosis')"
    )]
    session = requests.Session()
    session.auth = (api_key, "")

    for address in addresses:
        positions = normalize(fetch_positions(session, address), address)
        price_from_rmm_oracle(positions)
        health = fetch_health(address)
        n = insert_positions(conn, snapshot_at, positions)
        insert_health(conn, snapshot_at, health)
        conn.commit()
        unpriced = sum(1 for p in positions if p.value_usd is None)
        log.info(f"[portfolio] {short(address)} : {n} positions, net {net_value(positions):,.0f} $"
                 f" ({unpriced} sans prix), {len(health)} marché(s) de prêt")


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")
    with sqlite3.connect(DB_PATH) as conn:
        run(conn)

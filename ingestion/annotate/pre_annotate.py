"""
ingestion/annotate/pre_annotate.py

Pré-annotation automatique des transactions inconnues (2025-2026).
Applique des règles déterministes sur les tx sans note.

Usage :
    python ingestion/annotate/pre_annotate.py            # dry-run
    python ingestion/annotate/pre_annotate.py --write    # écrit en DB
"""

import argparse
import json
import logging
import re
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv

load_dotenv()

log = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format="%(levelname)s %(message)s")

DB_PATH = Path("data/crypto.db")

YEARS = ("2025", "2026")

# ─── Constantes ────────────────────────────────────────────────────────────────

WETH_ADDRESS = "0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2"
AID_STAKING_ADDRESS = "0xb3b3c527ba57cd61648e29dabb9a04a41d67e7e0"
CLAIM_NATIVE_ADDRESS = "0x2cf552a87adae03b1f53543f4d6c5d0eb34f7b78"
SABLIER_ADDRESS = "0x7c01aa3783577e15fd7e77aa0cfb16df2e02b40b"

SPAM_ASSET_PATTERNS = [
    r"https?://", r"\.com\b", r"\.xyz\b", r"\.top\b", r"\.vip\b",
    r"\.live\b", r"\.cfd\b", r"\.net\b", r"\.io\b", r"t\.ly/",
    r"[✅🎁⭐🔥💎]",
    r"\bairdrop\b", r"\bvoucher\b", r"\breward\b", r"\bclaim\b",
    r"read more:", r"visit ", r"redeem within",
]
SPAM_ASSET_RE = re.compile("|".join(SPAM_ASSET_PATTERNS), re.IGNORECASE)

SPAM_KNOWN_NAMES = {
    "ChinaHorse", "Elon Air", "MetaAI", "AI Chain Coin", "AI Dollar",
    "DIXT", "DIXT.FINANCE", "FlatEarthCoin", "ETHWON.COM", "Barclays",
    "Snow Leopard", "P3", "wTAO", "YES", "LGNC", "Web3", "XRP",
    "Helium", "PHA", "ADA",
}

ARM_YIELD_ASSETS = {"armmv3USDC"}
ARM_DEBT_ASSETS  = {"variableDebtrmmv3USDC"}

ARM_ROUTERS = {"ARM Protocol (RealT)", "ARM Protocol", "RealT AMM (Gnosis)", "RealT RMM V3"}

# ─── Types ─────────────────────────────────────────────────────────────────────

@dataclass
class TxRecord:
    id: int
    chain: str
    timestamp_utc: str
    tx_type: str
    direction: Optional[str]
    asset: Optional[str]
    value_decimal: Optional[float]
    to_address: Optional[str]
    from_address: Optional[str]
    raw_data: Optional[str]
    token_in_symbol: Optional[str]
    token_out_symbol: Optional[str]
    router_label: Optional[str]
    contracts: Optional[str]  # pipe-joined list of contract labels

    @property
    def function_name(self) -> str:
        if not self.raw_data:
            return ""
        try:
            d = json.loads(self.raw_data)
            return (d.get("functionName") or d.get("function_name") or "").lower()
        except Exception:
            return ""

    @property
    def method_id(self) -> str:
        if not self.raw_data:
            return ""
        try:
            d = json.loads(self.raw_data)
            inp = d.get("input") or ""
            return inp[:10].lower() if inp else ""
        except Exception:
            return ""


# ─── Règles ────────────────────────────────────────────────────────────────────

def rule_spam(tx: TxRecord) -> Optional[str]:
    """Tokens de spam/scam reçus."""
    if tx.tx_type != "transfer" or tx.direction != "in":
        return None
    asset = tx.asset or ""
    if SPAM_ASSET_RE.search(asset):
        return f"Spam — token frauduleux : {asset}"
    # Noms de contrats suspects dans contracts
    if tx.contracts:
        for c in tx.contracts.split(" | "):
            if SPAM_ASSET_RE.search(c) or c.strip() in SPAM_KNOWN_NAMES:
                return f"Spam — token frauduleux : {c.strip()}"
    if asset in SPAM_KNOWN_NAMES:
        return f"Spam — token frauduleux : {asset}"
    return None


def rule_aave_swap(tx: TxRecord) -> Optional[str]:
    """Opérations Aave détectées via token_in/out."""
    if tx.tx_type != "swap" or not tx.router_label:
        return None
    if "Aave" not in tx.router_label:
        return None

    tin  = tx.token_in_symbol  or ""
    tout = tx.token_out_symbol or ""
    amt_in  = tx.value_decimal  # souvent 0 sur la tx principale
    # Montant dans le swap est porté par token_in/out, pas value_decimal

    def is_atoken(s: str) -> bool:
        return s.startswith(("aGno", "aEth", "aPolUSDC", "aWa", "aRai")) or s.startswith("a") and len(s) > 4 and s[1].isupper()

    def is_debt(s: str) -> bool:
        return "variableDebt" in s or "stableDebt" in s

    if is_atoken(tin) and not is_atoken(tout) and not is_debt(tout):
        underlying = tin[4:] if tin.startswith("aGno") else tin[4:]
        return f"Aave — retrait : {tin} → {tout}"
    if is_atoken(tout) and not is_atoken(tin) and not is_debt(tin):
        return f"Aave — dépôt : {tin} → {tout}"
    if is_debt(tout):
        return f"Aave — emprunt : {tout}"
    if is_debt(tin):
        return f"Aave — remboursement emprunt : {tin}"
    # Cas rebalancement atoken→atoken
    if is_atoken(tin) and is_atoken(tout):
        return f"Aave — rebalancement : {tin} → {tout}"

    return f"Aave — opération : {tin} → {tout} via {tx.router_label}"


def rule_arm_yield(tx: TxRecord) -> Optional[str]:
    """Revenus hebdomadaires ARM Protocol (armmv3USDC entrant)."""
    if tx.tx_type == "transfer" and tx.direction == "in" and tx.asset in ARM_YIELD_ASSETS:
        return f"ARM Protocol — revenu ({tx.value_decimal:.5f} armmv3USDC)"
    return None


def rule_arm_debt(tx: TxRecord) -> Optional[str]:
    """Remboursements / emprunts dette ARM Protocol."""
    if tx.asset not in ARM_DEBT_ASSETS:
        return None
    if tx.tx_type in ("transfer", "contract_interaction") and tx.direction == "out":
        return f"ARM Protocol — remboursement dette ({tx.value_decimal:.5f} variableDebtrmmv3USDC)"
    if tx.tx_type in ("transfer", "contract_interaction") and tx.direction == "in":
        return f"ARM Protocol — emprunt dette ({tx.value_decimal:.5f} variableDebtrmmv3USDC)"
    return None


def rule_arm_swap(tx: TxRecord) -> Optional[str]:
    """Swaps via ARM / RealT AMM."""
    if tx.tx_type != "swap" or not tx.router_label:
        return None
    for r in ARM_ROUTERS:
        if r in (tx.router_label or ""):
            tin  = tx.token_in_symbol  or "?"
            tout = tx.token_out_symbol or "?"
            return f"ARM / RealT — swap : {tin} → {tout}"
    return None


def rule_weth_wrap(tx: TxRecord) -> Optional[str]:
    """Wrapping ETH → WETH (deposit sur contrat WETH)."""
    if (tx.tx_type == "contract_interaction"
            and (tx.to_address or "").lower().startswith(WETH_ADDRESS[:18])
            and "deposit" in tx.function_name):
        return f"Wrapping ETH → WETH ({tx.value_decimal:.6f} ETH)"
    return None


def rule_claim_native(tx: TxRecord) -> Optional[str]:
    """Claim récompenses ETH (claimNative via Merkle/Protocol)."""
    if tx.tx_type == "contract_interaction" and "claimnative" in tx.function_name:
        return "Claim — récompenses ETH natives"
    return None


def rule_aid_staking(tx: TxRecord) -> Optional[str]:
    """Opérations sur le contrat de staking AID (GAIB)."""
    if not (tx.to_address or "").lower().startswith(AID_STAKING_ADDRESS[:18]):
        return None
    fn = tx.function_name
    mid = tx.method_id
    if "unstake" in fn:
        return "GAIB AID — unstake"
    if mid == "0x677b0cd2":
        return "GAIB AID — retrait / claim staking"
    return "GAIB AID — opération staking"


def rule_sablier(tx: TxRecord) -> Optional[str]:
    """Retrait depuis un stream Sablier (vesting) — détecte via signature withdraw(streamId)."""
    fn = tx.function_name
    if (tx.tx_type == "contract_interaction"
            and "withdraw" in fn and "streamid" in fn):
        amt = f"{tx.value_decimal:.6f} {tx.asset}" if tx.value_decimal else tx.asset or ""
        return f"Sablier — retrait stream vesting ({amt})"
    return None


def rule_aave_repay_with_atokens(tx: TxRecord) -> Optional[str]:
    """Remboursement Aave avec aTokens (repayWithATokens)."""
    if tx.tx_type == "contract_interaction" and "repaywithatokens" in tx.function_name:
        return f"Aave — remboursement avec aTokens ({tx.asset or '?'})"
    return None


def rule_aave_borrow_fn(tx: TxRecord) -> Optional[str]:
    """Emprunt Aave (borrow)."""
    if tx.tx_type == "contract_interaction" and tx.function_name.startswith("borrow("):
        return f"Aave — emprunt ({tx.asset or '?'} {tx.value_decimal or ''})"
    return None


def rule_realt_buy(tx: TxRecord) -> Optional[str]:
    """Achat de RealToken sur le marché secondaire."""
    if tx.tx_type == "contract_interaction" and tx.function_name.startswith("buy("):
        return "RealT — achat RealToken sur marché secondaire"
    return None


def rule_balancer_joinpool(tx: TxRecord) -> Optional[str]:
    """Dépôt de liquidité dans un pool Balancer (joinPool)."""
    if tx.tx_type == "contract_interaction" and "joinpool" in tx.function_name:
        return "Balancer — dépôt liquidité pool"
    return None


def rule_spark_swap(tx: TxRecord) -> Optional[str]:
    """Dépôts / retraits Spark Finance (spEURe, spDAI)."""
    if tx.tx_type != "swap":
        return None
    tin  = tx.token_in_symbol  or ""
    tout = tx.token_out_symbol or ""
    fn   = tx.function_name
    if tout.startswith("sp") and not tin.startswith("sp"):
        return f"Spark — dépôt : {tin} → {tout}"
    if tin.startswith("sp") and not tout.startswith("sp"):
        return f"Spark — retrait : {tin} → {tout}"
    if "supply" in fn and not tx.router_label:
        return f"Spark — dépôt : {tin} → {tout}"
    if "withdraw" in fn and not tx.router_label and tin.startswith(("sp","aGno","aEth")):
        return f"Spark — retrait : {tin} → {tout}"
    return None


def rule_aave_emode(tx: TxRecord) -> Optional[str]:
    """Changement de mode e-mode Aave."""
    if tx.tx_type == "contract_interaction" and "emode" in tx.function_name:
        return "Aave — changement e-mode"
    return None


def rule_governance_vote(tx: TxRecord) -> Optional[str]:
    """Vote de gouvernance on-chain."""
    if tx.tx_type == "contract_interaction" and tx.function_name.startswith("vote("):
        return "Gouvernance — vote"
    return None


def rule_claim_rewards(tx: TxRecord) -> Optional[str]:
    """Claim récompenses multi-token (claim(address[], address[]))."""
    fn = tx.function_name
    if tx.tx_type == "contract_interaction" and fn.startswith("claim(") and "address[]" in fn:
        return "Claim — récompenses multi-token"
    if tx.tx_type == "contract_interaction" and fn.startswith("claim(uint256"):
        return "Claim — récompenses (index Merkle)"
    return None


def rule_ccip_bridge(tx: TxRecord) -> Optional[str]:
    """Bridge cross-chain via Chainlink CCIP."""
    if tx.tx_type == "contract_interaction" and "ccipsend" in tx.function_name:
        return f"CCIP Bridge — envoi cross-chain ({tx.asset} {tx.value_decimal or ''})"
    return None


def rule_paraswap_swap(tx: TxRecord) -> Optional[str]:
    """Swaps Paraswap sans swap record ou non couverts."""
    if tx.tx_type in ("swap", "contract_interaction") and "Paraswap" in (tx.router_label or ""):
        tin  = tx.token_in_symbol  or "?"
        tout = tx.token_out_symbol or "?"
        return f"Paraswap — swap : {tin} → {tout}"
    if tx.tx_type == "contract_interaction" and "swapexactamountin" in tx.function_name:
        return "Paraswap — swap (voir tx_hash pour détails)"
    return None


def rule_1inch_swap(tx: TxRecord) -> Optional[str]:
    """Swaps 1inch sans swap record associé (contract_interaction résiduel)."""
    if (tx.tx_type == "contract_interaction"
            and "111111125421" in (tx.to_address or "")
            and "swap" in tx.function_name):
        return "1inch — swap (voir tx_hash pour détails)"
    return None


def rule_balancer_swap(tx: TxRecord) -> Optional[str]:
    """Swaps via Balancer V2 Vault."""
    if tx.tx_type == "swap" and "Balancer" in (tx.router_label or ""):
        tin  = tx.token_in_symbol  or "?"
        tout = tx.token_out_symbol or "?"
        return f"Balancer — swap : {tin} → {tout}"
    return None


def rule_airdrop_function(tx: TxRecord) -> Optional[str]:
    """Tokens reçus via une fonction airdrop() — généralement du spam."""
    if tx.direction == "in" and "airdrop" in tx.function_name:
        return f"Spam — airdrop token : {tx.asset or '?'}"
    return None


def rule_aave_withdraw_fn(tx: TxRecord) -> Optional[str]:
    """Retraits Aave détectés via functionName withdrawv2/withdraw."""
    if tx.tx_type != "transfer" or tx.direction != "in":
        return None
    fn = tx.function_name
    if "withdrawv2" in fn or ("withdraw" in fn and "Aave" in (tx.contracts or "")):
        return f"Aave — retrait : +{tx.value_decimal:.4f} {tx.asset}"
    return None


RULES = [
    rule_spam,
    rule_aave_swap,
    rule_arm_yield,
    rule_arm_debt,
    rule_arm_swap,
    rule_weth_wrap,
    rule_claim_native,
    rule_aid_staking,
    rule_sablier,
    rule_1inch_swap,
    rule_balancer_swap,
    rule_airdrop_function,
    rule_aave_withdraw_fn,
    rule_aave_repay_with_atokens,
    rule_aave_borrow_fn,
    rule_realt_buy,
    rule_balancer_joinpool,
    rule_spark_swap,
    rule_aave_emode,
    rule_governance_vote,
    rule_claim_rewards,
    rule_ccip_bridge,
    rule_paraswap_swap,
]


# ─── Chargement ────────────────────────────────────────────────────────────────

def load_unannotated(conn: sqlite3.Connection) -> list[TxRecord]:
    conn.row_factory = sqlite3.Row
    year_placeholders = ",".join("?" * len(YEARS))
    rows = conn.execute(
        f"""SELECT t.id, t.chain, t.timestamp_utc, t.tx_type, t.direction,
                   t.asset, t.value_decimal, t.to_address, t.from_address, t.raw_data,
                   s.token_in_symbol, s.token_out_symbol, s.router_label,
                   GROUP_CONCAT(c.label, ' | ') as contracts
            FROM transactions t
            LEFT JOIN swaps s ON s.tx_id = t.id
            LEFT JOIN tx_contracts tc ON tc.tx_id = t.id
            LEFT JOIN contracts c ON c.id = tc.contract_id
            WHERE t.note IS NULL
              AND strftime('%Y', datetime(t.timestamp_unix, 'unixepoch')) IN ({year_placeholders})
              AND t.id NOT IN (SELECT tx_out_id FROM cross_chain_pairs)
              AND t.id NOT IN (SELECT tx_in_id  FROM cross_chain_pairs)
              AND t.id NOT IN (SELECT tx_id     FROM binance_trades)
            GROUP BY t.id
            ORDER BY t.timestamp_unix DESC""",
        YEARS,
    ).fetchall()
    return [TxRecord(**dict(r)) for r in rows]


# ─── Main ──────────────────────────────────────────────────────────────────────

def run(write: bool) -> None:
    conn = sqlite3.connect(DB_PATH)
    txs = load_unannotated(conn)
    log.info(f"{len(txs)} tx sans note en {'/'.join(YEARS)}")

    results: list[tuple[int, str, str]] = []  # (id, rule_name, note)
    skipped = 0

    for tx in txs:
        for rule in RULES:
            note = rule(tx)
            if note:
                rule_name = rule.__name__
                results.append((tx.id, rule_name, note))
                break
        else:
            skipped += 1

    # Stats par règle
    from collections import Counter
    by_rule = Counter(r[1] for r in results)
    log.info(f"\nRésultats : {len(results)} annotations, {skipped} tx non couvertes")
    for rule_name, count in by_rule.most_common():
        log.info(f"  {rule_name:30s} : {count}")

    if not write:
        log.info("\n--- DRY RUN (pas d'écriture) --- relancer avec --write pour appliquer")
        log.info("\nExemples :")
        shown: Counter = Counter()
        for tx_id, rule_name, note in results:
            if shown[rule_name] < 2:
                log.info(f"  [{rule_name}] id={tx_id:4d} → {note}")
                shown[rule_name] += 1
        return

    # Écriture
    written = 0
    for tx_id, rule_name, note in results:
        conn.execute("UPDATE transactions SET note = ? WHERE id = ? AND note IS NULL", (note, tx_id))
        written += 1
    conn.commit()
    log.info(f"\n{written} annotations écrites en DB")
    conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--write", action="store_true", help="Écrire les annotations en DB")
    args = parser.parse_args()
    run(write=args.write)

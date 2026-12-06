"""
ingestion/bridge/match_cross_chain.py

Lie les transactions sortantes EVM (Gnosis/Ethereum) aux transactions
entrantes BTC correspondantes, en se basant sur la proximité temporelle.

Heuristique BTC natif :
  - Pour chaque tx BTC entrante non encore matchée
  - Cherche les tx EVM sortantes dans les 2h précédentes (fenêtre bridge)
  - Score par proximité temporelle
  - Confidence : high (1 candidat) | medium (candidat le + proche) | low (delta > 1h)

WBTC sur Ethereum (find_wbtc_pairs) : même fenêtre, mais seulement les sorties d'une autre
chaîne vers un routeur Symbiosis connu.

Symbiosis connu sur Gnosis :
  https://docs.symbiosis.finance/developer-tools/contract-addresses
"""

import logging
import sqlite3
from dataclasses import dataclass
from pathlib import Path
from typing import Optional

log = logging.getLogger(__name__)

DB_PATH = Path(__file__).parent.parent.parent / "data" / "crypto.db"

BRIDGE_WINDOW_S = 7_200   # 2h max entre tx EVM out et BTC in
LOW_CONFIDENCE_S = 3_600  # > 1h = low confidence

# Adresses Symbiosis connues (toutes chains)
SYMBIOSIS_ROUTERS = {
    # Gnosis (observé en production)
    "0xce8f24a58d85ed5c5a6824f7be1f8d4711a0eb4c",
    # Polygon (observé en production)
    "0x3335733c454805df6a77f825f266e136fb4a3333",
    # Ethereum
    "0x5aa5f7f84ed0e5db0a4a85c3947ea16b53352fd4",
    # Gnosis : MetaRouterGateway, l'adresse appelée par l'app depuis 2026 (nom du contrat
    # vérifié sur Blockscout). Des achats passaient par elle mais restaient « unknown ».
    "0xf85fc807d05d3ab2309364226970aac57b4e1ea4",
    # BSC : contrat non vérifié, mais appelé avec la même fonction (0xa11b1198) que la
    # Gateway Gnosis
    "0x851b43189de721dd94aba767aad9e6f6d6a95cca",
}


@dataclass
class PairCandidate:
    tx_out_id: int
    tx_in_id: int
    bridge: str
    confidence: str
    time_delta_s: int


def detect_bridge(to_address: Optional[str]) -> Optional[str]:
    if not to_address:
        return None
    if to_address.lower() in SYMBIOSIS_ROUTERS:
        return "symbiosis"
    return None


def find_pairs(conn: sqlite3.Connection, dry_run: bool = False) -> list[PairCandidate]:
    # Tx BTC entrantes pas encore matchées
    btc_ins = conn.execute(
        """SELECT t.id, t.timestamp_unix, t.value_decimal
           FROM transactions t
           WHERE t.source = 'bitcoin' AND t.direction = 'in'
             AND t.id NOT IN (SELECT tx_in_id FROM cross_chain_pairs)
           ORDER BY t.timestamp_unix""",
    ).fetchall()

    if not btc_ins:
        log.info("Aucune tx BTC entrante non matchée.")
        return []

    log.info(f"{len(btc_ins)} tx BTC entrantes à matcher")
    pairs: list[PairCandidate] = []

    for btc_id, btc_ts, btc_value in btc_ins:
        # Tx EVM sortantes dans la fenêtre précédant la réception BTC
        window_start = btc_ts - BRIDGE_WINDOW_S
        candidates = conn.execute(
            """SELECT t.id, t.timestamp_unix, t.to_address, t.source
               FROM transactions t
               WHERE t.direction = 'out'
                 AND t.source IN ('ethereum', 'polygon', 'gnosis')
                 AND t.timestamp_unix BETWEEN ? AND ?
                 AND t.id NOT IN (SELECT tx_out_id FROM cross_chain_pairs)
               ORDER BY ABS(t.timestamp_unix - ?) ASC""",
            (window_start, btc_ts, btc_ts),
        ).fetchall()

        if not candidates:
            log.debug(f"  BTC tx {btc_id} : aucun candidat EVM dans la fenêtre")
            continue

        # Meilleur candidat = le plus proche dans le temps
        best_id, best_ts, best_to, best_source = candidates[0]
        delta = btc_ts - best_ts
        bridge = detect_bridge(best_to) or "unknown"

        if len(candidates) == 1:
            confidence = "high"
        elif delta > LOW_CONFIDENCE_S:
            confidence = "low"
        else:
            confidence = "medium"

        pair = PairCandidate(
            tx_out_id=best_id,
            tx_in_id=btc_id,
            bridge=bridge,
            confidence=confidence,
            time_delta_s=delta,
        )
        pairs.append(pair)
        log.info(
            f"  Match [{confidence}] EVM {best_source}:{best_id} → BTC:{btc_id} "
            f"(delta={delta}s, bridge={bridge})"
        )

    return pairs


def find_wbtc_pairs(conn: sqlite3.Connection, exclude: set[int] | None = None) -> list[PairCandidate]:
    """WBTC reçu sur Ethereum après un envoi vers Symbiosis depuis une autre chaîne.

    Sert quand le bridge vers du BTC natif coûte trop cher (EURe sur Gnosis → WBTC sur Ethereum). La condition sur le routeur Symbiosis est obligatoire :
    sans elle, un retrait de WBTC depuis Aave serait apparié à n'importe quelle sortie
    proche et compté comme un achat.
    """
    routers = sorted(SYMBIOSIS_ROUTERS)
    marks = ",".join("?" * len(routers))
    ins = conn.execute(
        """SELECT id, timestamp_unix FROM transactions
           WHERE source = 'ethereum' AND asset = 'WBTC' AND direction = 'in'
             AND id NOT IN (SELECT tx_in_id FROM cross_chain_pairs)
           ORDER BY timestamp_unix""",
    ).fetchall()

    pairs: list[PairCandidate] = []
    taken: set[int] = set(exclude or ())  # sorties déjà prises par find_pairs dans ce passage
    for in_id, in_ts in ins:
        # value_decimal > 0 : la ligne qui porte le montant envoyé, pas un appel à 0
        candidates = [c for c in conn.execute(
            f"""SELECT id, timestamp_unix FROM transactions
                WHERE direction = 'out' AND source != 'ethereum'
                  AND lower(to_address) IN ({marks})
                  AND value_decimal > 0
                  AND timestamp_unix BETWEEN ? AND ?
                  AND id NOT IN (SELECT tx_out_id FROM cross_chain_pairs)
                ORDER BY ? - timestamp_unix""",
            (*routers, in_ts - BRIDGE_WINDOW_S, in_ts, in_ts),
        ) if c[0] not in taken]
        if not candidates:
            continue
        out_id, out_ts = candidates[0]
        delta = in_ts - out_ts
        confidence = ("high" if len(candidates) == 1 else
                      "low" if delta > LOW_CONFIDENCE_S else "medium")
        taken.add(out_id)
        pairs.append(PairCandidate(out_id, in_id, "symbiosis", confidence, delta))
        log.info(f"  Match [{confidence}] Symbiosis {out_id} → WBTC:{in_id} (delta={delta}s)")
    return pairs


def relabel_symbiosis(conn: sqlite3.Connection) -> int:
    """Paires « unknown » dont la sortie va vers un routeur Symbiosis connu : requalifiées.
    Idempotent, rattrape les paires créées avant qu'un routeur soit ajouté à la liste."""
    routers = sorted(SYMBIOSIS_ROUTERS)
    n = conn.execute(
        f"""UPDATE cross_chain_pairs SET bridge = 'symbiosis'
            WHERE bridge = 'unknown' AND tx_out_id IN (
              SELECT id FROM transactions WHERE lower(to_address) IN ({",".join("?" * len(routers))}))""",
        routers,
    ).rowcount
    conn.commit()
    return n


def insert_pairs(conn: sqlite3.Connection, pairs: list[PairCandidate]) -> int:
    inserted = 0
    for p in pairs:
        cur = conn.execute(
            """INSERT OR IGNORE INTO cross_chain_pairs
               (tx_out_id, tx_in_id, bridge, confidence, time_delta_s)
               VALUES (?, ?, ?, ?, ?)""",
            (p.tx_out_id, p.tx_in_id, p.bridge, p.confidence, p.time_delta_s),
        )
        inserted += cur.rowcount
    conn.commit()
    return inserted


def run(conn: sqlite3.Connection, dry_run: bool = False) -> None:
    btc_pairs = find_pairs(conn, dry_run)
    pairs = btc_pairs + find_wbtc_pairs(conn, {p.tx_out_id for p in btc_pairs})
    if dry_run:
        log.info(f"[dry-run] {len(pairs)} paires trouvées, rien inséré.")
        return

    if pairs:
        log.info(f"{insert_pairs(conn, pairs)} paires insérées en DB.")
    else:
        log.info("Aucun match trouvé.")
    relabeled = relabel_symbiosis(conn)
    if relabeled:
        log.info(f"{relabeled} paires requalifiées en symbiosis.")


if __name__ == "__main__":
    import argparse
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s %(message)s")

    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="Affiche les matches sans insérer")
    args = parser.parse_args()

    with sqlite3.connect(DB_PATH) as conn:
        run(conn, dry_run=args.dry_run)

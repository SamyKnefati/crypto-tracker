import re
import sqlite3

import pytest
import responses

import ingestion.portfolio.fetch_portfolio as fp

WALLET = "0x" + "a" * 40
RTW = "0x" + "c" * 40


def zerion(symbol: str, position_type: str, value: float | None, chain: str = "ethereum",
           protocol: str | None = None, displayable: bool = True, trash: bool = False,
           quantity: float = 1.0, address: str = "0x" + "d" * 40) -> dict:
    return {
        "id": f"{symbol}-{chain}-{position_type}",
        "attributes": {
            "flags": {"displayable": displayable, "is_trash": trash},
            "position_type": position_type,
            "protocol": protocol,
            "name": f"{protocol} Lending" if protocol else "Asset",
            "fungible_info": {"symbol": symbol, "implementations": [{"chain_id": chain, "address": address}]},
            "quantity": {"float": quantity},
            "price": (value / quantity) if value is not None else None,
            "value": value,
        },
        "relationships": {"chain": {"data": {"id": chain}}},
    }


def test_normalize_drops_receipt_tokens_and_trash():
    raw = [
        zerion("WBTC", "deposit", 8500, protocol="Aave V3"),
        zerion("aEthWBTC", "wallet", 8500, displayable=False),  # doublon du dépôt
        zerion("SCAM", "wallet", 1e9, trash=True),
    ]
    assert [p.asset for p in fp.normalize(raw, WALLET)] == ["WBTC"]


def test_normalize_maps_xdai_to_gnosis():
    [p] = fp.normalize([zerion("sDAI", "deposit", 5000, chain="xdai", protocol="Aave V3")], WALLET)
    assert p.chain == "gnosis"


def test_net_value_subtracts_loans():
    positions = fp.normalize([
        zerion("WBTC", "deposit", 8500, protocol="Aave V3"),
        zerion("USDC", "loan", 4700, protocol="Aave V3"),
        zerion("ETH", "wallet", 300),
    ], WALLET)
    assert fp.net_value(positions) == pytest.approx(4100)


def test_rmm_positions_without_price_use_rmm_oracle(monkeypatch):
    calls = []

    def fake_rpc(chain: str, to: str, data: str) -> str:
        calls.append(data[:10])
        if data == fp.ADDRESSES_PROVIDER:
            return "0x" + "1" * 64
        if data == fp.GET_PRICE_ORACLE:
            return "0x" + "2" * 64
        return hex(100_000_000)  # 1,00 $ en base 8 décimales

    monkeypatch.setattr(fp, "rpc_call", fake_rpc)
    positions = fp.normalize([
        zerion("RTW-USD-01", "deposit", None, chain="xdai", protocol="RealT RMM", quantity=999.0, address=RTW),
        zerion("armmv3RTW-USD-01", "wallet", None, chain="xdai", quantity=999.0),  # reçu : reste sans prix
    ], WALLET)

    fp.price_from_rmm_oracle(positions)

    assert positions[0].value_usd == pytest.approx(999.0)
    assert positions[0].price_source == "rmm_oracle"
    assert positions[1].value_usd is None
    assert calls[-1] == fp.GET_ASSET_PRICE


def test_health_factor_is_null_without_debt(monkeypatch):
    def account_data(collateral: int, debt: int, hf: int) -> str:
        return "0x" + "".join(hex(v)[2:].rjust(64, "0") for v in (collateral, debt, 0, 0, 0, hf))

    answers = iter([
        account_data(100_000_000_000, 0, 2**256 - 1),           # Aave Ethereum : dépôt sans dette
        account_data(0, 0, 2**256 - 1),                         # Aave Gnosis : rien → ignoré
        account_data(100_000_000_000, 40_000_000_000, 175 * 10**16),  # RMM : HF 1,75
    ])
    monkeypatch.setattr(fp, "rpc_call", lambda chain, to, data: next(answers))

    health = fp.fetch_health(WALLET)

    assert [(h.protocol, h.chain, h.health_factor) for h in health] == [
        ("Aave V3", "ethereum", None),
        ("RealT RMM", "gnosis", pytest.approx(1.75)),
    ]
    assert health[1].debt_usd == pytest.approx(400)


@responses.activate
def test_btc_snapshot_without_zerion_key(conn, monkeypatch):
    monkeypatch.delenv("ZERION_API_KEY", raising=False)
    conn.execute("INSERT INTO wallets(address, chain, label) VALUES ('bc1qtest', 'bitcoin', 'main')")
    responses.get(f"{fp.MEMPOOL_API}/v1/prices", json={"USD": 100_000, "EUR": 90_000})
    responses.get(f"{fp.MEMPOOL_API}/address/bc1qtest",
                  json={"chain_stats": {"funded_txo_sum": 30_000_000, "spent_txo_sum": 5_000_000}})
    responses.get(re.compile(r"https://api\.frankfurter\.app/.*"), json={"rates": {"EUR": 0.9}})

    fp.run(conn)

    row = conn.execute("SELECT chain, asset, quantity, value_usd, price_source FROM portfolio_positions").fetchone()
    assert row == ("bitcoin", "BTC", pytest.approx(0.25), pytest.approx(25_000), "mempool")
    # La clé Zerion (auth de session) ne doit jamais partir chez Mempool.space
    assert all("Authorization" not in c.request.headers for c in responses.calls)
    # Taux € du jour de la photo enregistré pour l'affichage en euros
    assert conn.execute("SELECT rate FROM fx_rates WHERE from_asset = 'USD' AND to_asset = 'EUR'").fetchone() == (0.9,)


def test_insert_is_idempotent(conn):
    positions = fp.normalize([zerion("WBTC", "deposit", 8500, protocol="Aave V3")], WALLET)

    assert fp.insert_positions(conn, "2026-10-05T12:00:00+00:00", positions) == 1
    assert fp.insert_positions(conn, "2026-10-05T12:00:00+00:00", positions) == 0


def test_api_portfolio_nets_debts_per_protocol(conn, tmp_path, monkeypatch):
    import api.server as server

    db = tmp_path / "crypto.db"
    disk = sqlite3.connect(db)
    conn.backup(disk)  # schéma vide
    positions = fp.normalize([
        zerion("WBTC", "deposit", 8500, protocol="Aave V3"),
        zerion("USDC", "loan", 4700, protocol="Aave V3"),
        zerion("CAKE", "wallet", 166, chain="binance-smart-chain"),
        zerion("RTW-USD-01", "deposit", None, chain="xdai", protocol="RealT RMM"),
    ], WALLET)
    fp.insert_positions(disk, "2026-10-05T12:00:00+00:00", positions)
    fp.insert_health(disk, "2026-10-05T12:00:00+00:00",
                     [fp.LendingHealth(WALLET, "Aave V3", "ethereum", 8500, 4700, 1.85)])
    disk.execute("INSERT INTO fx_rates(date, from_asset, to_asset, rate) VALUES ('2026-10-03', 'USD', 'EUR', 0.9)")
    disk.commit()
    disk.close()
    monkeypatch.setattr(server, "DB_PATH", db)

    p = server.get_portfolio()

    assert p["net"] == pytest.approx(8500 - 4700 + 166)
    assert p["unpriced"] == 1
    aave = next(x for x in p["by_protocol"] if x["protocol"] == "Aave V3")
    assert (aave["net"], aave["health_factor"]) == (pytest.approx(3800), 1.85)
    # Photo d'un lundi : dernier taux BCE publié avant (vendredi)
    assert (p["usd_to_eur"], p["fx_date"]) == (0.9, "2026-10-03")

    [snap] = server.get_portfolio_history()
    assert snap["usd_to_eur"] == 0.9
    assert {(x["protocol"], x["chain"]): x["net"] for x in snap["pockets"]} == {
        ("Aave V3", "ethereum"): pytest.approx(3800),
        ("Wallet", "binance-smart-chain"): pytest.approx(166),
    }

    # Masquer puis réafficher une poche : idempotent, reflété dans /portfolio
    hide = server.PocketPayload(protocol="Wallet", chain="binance-smart-chain", hidden=True)
    assert server.set_pocket_hidden(hide) == server.set_pocket_hidden(hide) == [
        {"protocol": "Wallet", "chain": "binance-smart-chain"}]
    bsc = next(x for x in server.get_portfolio()["by_protocol"] if x["chain"] == "binance-smart-chain")
    assert bsc["hidden"] is True
    assert server.set_pocket_hidden(server.PocketPayload(protocol="Wallet", chain="binance-smart-chain", hidden=False)) == []

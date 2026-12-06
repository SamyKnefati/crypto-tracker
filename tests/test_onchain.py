import pytest
import responses
from tenacity import wait_none

from ingestion.onchain.fetch_transactions import (
    CHAINS, ETHERSCAN_V2_URL, ExplorerAPI, insert_internal_tx, try_insert_swap,
)

BLOCKSCOUT = CHAINS["gnosis"].api_url
WALLET = "0x" + "a" * 40
CONTRACT = "0x" + "b" * 40


@pytest.fixture(autouse=True)
def no_retry_wait(monkeypatch):
    monkeypatch.setattr(ExplorerAPI._get.retry, "wait", wait_none())


@responses.activate
def test_gnosis_uses_blockscout_and_never_gets_etherscan_key(monkeypatch):
    monkeypatch.setenv("ETHERSCAN_API_KEY", "secret")
    monkeypatch.delenv("BLOCKSCOUT_API_KEY", raising=False)
    responses.get(BLOCKSCOUT, json={"status": "1", "message": "OK", "result": [{"hash": "0x1"}]})

    assert ExplorerAPI(CHAINS["gnosis"]).get_normal_txs(WALLET) == [{"hash": "0x1"}]
    assert "apikey" not in responses.calls[0].request.url


@responses.activate
def test_gnosis_sends_blockscout_key_when_set(monkeypatch):
    monkeypatch.setenv("BLOCKSCOUT_API_KEY", "bs-key")
    responses.get(BLOCKSCOUT, json={"status": "1", "message": "OK", "result": []})

    ExplorerAPI(CHAINS["gnosis"]).get_normal_txs(WALLET)
    assert "apikey=bs-key" in responses.calls[0].request.url


@responses.activate
def test_etherscan_chains_send_api_key(monkeypatch):
    monkeypatch.setenv("ETHERSCAN_API_KEY", "secret")
    responses.get(ETHERSCAN_V2_URL, json={"status": "1", "message": "OK", "result": []})

    ExplorerAPI(CHAINS["polygon"]).get_normal_txs(WALLET)
    assert "apikey=secret" in responses.calls[0].request.url
    assert "chainid=137" in responses.calls[0].request.url


@responses.activate
def test_empty_result_with_explorer_specific_message():
    responses.get(BLOCKSCOUT, json={"status": "0", "message": "No token transfers found", "result": []})

    assert ExplorerAPI(CHAINS["gnosis"]).get_erc20_transfers(WALLET) == []


@responses.activate
def test_api_error_raises():
    responses.get(BLOCKSCOUT, json={"status": "0", "message": "NOTOK", "result": "Free API access is not supported"})

    with pytest.raises(Exception):
        ExplorerAPI(CHAINS["gnosis"]).get_normal_txs(WALLET)


def internal(**kw) -> dict:
    # Format Blockscout : transactionHash au lieu de hash
    return {"transactionHash": "0xABC", "from": CONTRACT, "to": WALLET, "value": "2000000000000000000",
            "timeStamp": "1780000000", "blockNumber": "100", "isError": "0", **kw}


def test_internal_tx_inserted_as_incoming_native_transfer(conn):
    insert_internal_tx(conn, internal(), "gnosis", WALLET)

    row = conn.execute("SELECT tx_hash, asset, value_decimal, direction, tx_type FROM transactions").fetchone()
    assert row == ("0xabc", "xDAI", 2.0, "in", "transfer")


def test_internal_tx_never_overwrites_existing_row(conn):
    conn.execute("""INSERT INTO transactions (tx_hash, source, chain, timestamp_unix, timestamp_utc,
                    asset, value_decimal, tx_type) VALUES ('0xabc', 'gnosis', 'gnosis', 1, 'x', 'EURe', 5, 'swap')""")

    insert_internal_tx(conn, internal(), "gnosis", WALLET)

    assert conn.execute("SELECT asset, value_decimal, tx_type FROM transactions").fetchall() == [("EURe", 5, "swap")]


def test_internal_tx_skips_zero_value_and_errors(conn):
    insert_internal_tx(conn, internal(value="0"), "gnosis", WALLET)
    insert_internal_tx(conn, internal(transactionHash="0xdef", isError="1"), "gnosis", WALLET)

    assert conn.execute("SELECT COUNT(*) FROM transactions").fetchone()[0] == 0


def erc20(symbol: str, value: str, decimals: str, frm: str, to: str) -> dict:
    return {"tokenSymbol": symbol, "value": value, "tokenDecimal": decimals,
            "contractAddress": CONTRACT, "from": frm, "to": to}


def test_swap_into_atoken_ignores_interest_mint(conn):
    # USDC → aEthWBTC : Aave émet d'abord les intérêts courus (420 sats)
    conn.execute("""INSERT INTO transactions (id, tx_hash, source, chain, timestamp_unix, timestamp_utc, tx_type)
                    VALUES (1, '0xabc', 'ethereum', 'ethereum', 1, 'x', 'contract_interaction')""")
    transfers = [
        erc20("USDC", "2000000000", "6", WALLET, CONTRACT),
        erc20("aEthWBTC", "420", "8", "0x" + "0" * 40, WALLET),
        erc20("aEthWBTC", "3100000", "8", CONTRACT, WALLET),
    ]

    try_insert_swap(conn, 1, {"to": CONTRACT}, transfers, "ethereum", WALLET)

    row = conn.execute("SELECT token_out_symbol, amount_out_decimal, amount_in_decimal FROM swaps").fetchone()
    assert row == ("aEthWBTC", 0.031, 2000.0)

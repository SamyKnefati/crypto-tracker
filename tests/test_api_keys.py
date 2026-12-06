import sqlite3

import pytest
import requests
import responses
from tenacity import wait_none

from ingestion.api_errors import ApiKeyRefused
from ingestion.onchain import fetch_transactions as onchain
from ingestion.onchain.fetch_transactions import CHAINS, ETHERSCAN_V2_URL, ExplorerAPI
from ingestion.portfolio import fetch_portfolio

BLOCKSCOUT = CHAINS["gnosis"].api_url
WALLET = "0x" + "a" * 40


@pytest.fixture(autouse=True)
def no_retry_wait(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(ExplorerAPI._get.retry, "wait", wait_none())
    monkeypatch.setattr(fetch_portfolio._zerion_get.retry, "wait", wait_none())
    monkeypatch.setattr(fetch_portfolio, "ZERION_PAUSE_S", 0)


@responses.activate
def test_blockscout_401_raises_once_without_retry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BLOCKSCOUT_API_KEY", "expired")
    responses.get(BLOCKSCOUT, status=401, json={"error": "Unauthorized"})

    with pytest.raises(ApiKeyRefused, match="BLOCKSCOUT_API_KEY refusée par Blockscout \\(401\\)"):
        ExplorerAPI(CHAINS["gnosis"]).get_normal_txs(WALLET)
    assert len(responses.calls) == 1


@responses.activate
def test_blockscout_message_never_contains_the_key(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("BLOCKSCOUT_API_KEY", "proapi_fake-key-123")
    responses.get(BLOCKSCOUT, status=402, json={"error": "Proceed with API key"})

    with pytest.raises(ApiKeyRefused) as e:
        ExplorerAPI(CHAINS["gnosis"]).get_normal_txs(WALLET)
    assert "proapi_fake-key-123" not in str(e.value)


@responses.activate
def test_etherscan_invalid_key_in_200_body(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ETHERSCAN_API_KEY", "bad")
    responses.get(ETHERSCAN_V2_URL, json={"status": "0", "message": "NOTOK", "result": "Invalid API Key (#err2)|1"})

    with pytest.raises(ApiKeyRefused, match="ETHERSCAN_API_KEY"):
        ExplorerAPI(CHAINS["polygon"]).get_normal_txs(WALLET)
    assert len(responses.calls) == 1


@responses.activate
def test_server_error_is_still_retried() -> None:
    responses.get(BLOCKSCOUT, status=500)

    with pytest.raises(Exception):
        ExplorerAPI(CHAINS["gnosis"]).get_normal_txs(WALLET)
    assert len(responses.calls) == 3


@responses.activate
def test_zerion_401_raises_once_without_retry() -> None:
    url = "https://api.zerion.io/v1/test"
    responses.get(url, status=401)

    with pytest.raises(ApiKeyRefused, match="ZERION_API_KEY"):
        fetch_portfolio._zerion_get(requests.Session(), url, None)
    assert len(responses.calls) == 1


def test_run_all_continues_then_fails_the_step(monkeypatch: pytest.MonkeyPatch) -> None:
    conn = sqlite3.connect(":memory:")
    conn.execute("CREATE TABLE wallets(address TEXT, chain TEXT, active INTEGER)")
    conn.executemany("INSERT INTO wallets VALUES (?, ?, 1)", [(WALLET, "gnosis"), (WALLET, "ethereum")])
    done: list[str] = []

    def fake_fetch(_conn: sqlite3.Connection, _address: str, chain: str) -> None:
        if chain == "gnosis":
            raise ApiKeyRefused("Blockscout", "BLOCKSCOUT_API_KEY", 401)
        done.append(chain)

    monkeypatch.setattr(onchain, "fetch_wallet", fake_fetch)
    with pytest.raises(RuntimeError, match="gnosis:0xaaaa…aaaa → BLOCKSCOUT_API_KEY refusée"):
        onchain.run_all(conn)
    assert done == ["ethereum"]  # l'échec Gnosis n'a pas bloqué Ethereum

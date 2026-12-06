"""
ingestion/api_errors.py

Clé API refusée : une erreur à part, jamais retentée, avec un message qui dit quoi faire.

Contexte : le 05/12/2026, la clé Blockscout renvoyait 401. Les 3 essais tenacity
n'y changeaient rien, l'erreur finissait en « RetryError[HTTPError] » et Gnosis n'était
plus synchronisé depuis deux mois sans que le résumé de sync.py le signale.
"""

import requests

REFUSED_STATUSES = {401, 402, 403}


class ApiKeyRefused(Exception):
    def __init__(self, service: str, env_var: str, status: int | str, hint: str = "") -> None:
        self.service, self.env_var, self.status = service, env_var, status
        msg = f"{env_var} refusée par {service} ({status})"
        super().__init__(f"{msg} : à renouveler sur {hint}" if hint else msg)


def raise_if_refused(r: requests.Response, service: str, env_var: str, hint: str = "") -> None:
    """À appeler avant raise_for_status : 401/402/403 = clé expirée, révoquée ou absente."""
    if r.status_code in REFUSED_STATUSES:
        raise ApiKeyRefused(service, env_var, r.status_code, hint)

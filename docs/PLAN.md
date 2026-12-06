# Plan : prochaines phases

Plan posé le 06/12/2026, après les onglets Short EUR, Risque et « Versé vs valeur ».
Ordre conseillé : phase 1, puis le XIRR global de la phase 2.

## Phase 1 : fiabiliser la synchro (court, environ une session)

### 1.1 Une clé refusée fait échouer l'étape, en clair

Constat (05/12/2026) : la clé Blockscout renvoyait 401. `ExplorerAPI._get` a retenté 3 fois
pour rien, `run_all` a avalé l'erreur wallet par wallet (`log.error`), et `sync.py` a fini
sans « Étapes en échec ». Gnosis n'était plus synchronisé depuis le 05/10/2026 sans que rien
ne le signale.

- [x] `fetch_transactions.py` : une exception `ApiKeyRefused` levée sur 401, 402 ou 403,
      **sans retry** (`retry_if_not_exception_type`), avec le nom de la variable d'env et le
      service (« BLOCKSCOUT_API_KEY refusée par Blockscout (401) : à renouveler sur
      dev.blockscout.com »).
- [x] `run_all` (EVM et Bitcoin) : continue les autres wallets, mais relève à la fin une
      erreur qui liste les wallets en échec. `sync.py` marque alors l'étape en échec.
- [x] Même chose pour Zerion dans `fetch_portfolio.py` : la photo BTC et le taux € sont faits quand même, puis l'étape échoue.
- [x] Tests : 401 → `ApiKeyRefused` sans retry ; un wallet en échec fait échouer `run_all`
      sans bloquer les autres.

Fait le 06/12/2026 : `ingestion/api_errors.py`, `tests/test_api_keys.py`. Essai réel avec une fausse
clé Blockscout : message clair en 0,7 s, au lieu d'environ 15 s de nouveaux essais.

### 1.2 Appariement automatique des achats Symbiosis

Constat : `0xf85fc807…` sur Gnosis est le **MetaRouterGateway de Symbiosis** (nom du contrat
vérifié sur Blockscout). Des achats de BTC passaient par elle, mais ce contrat n'était pas dans
`SYMBIOSIS_ROUTERS` : leurs paires restaient `unknown`. Et le matcher ne cherchait que du BTC
natif reçu : un achat arrivé en WBTC sur Ethereum avait dû être apparié à la main.

- [x] Ajouter la Gateway à `SYMBIOSIS_ROUTERS` et la nommer dans la table `contracts`
      (« Symbiosis MetaRouterGateway (Gnosis) »). **Pas** dans `DEX_ROUTERS` : cette liste fait
      typer `swap` toute tx vers ces adresses, ce qui fausserait les envois vers le bridge.
      Anciennes paires requalifiées en `symbiosis` par `relabel_symbiosis` (idempotent, à
      chaque passage du matcher).
- [x] Nouvelle règle `find_wbtc_pairs` : un WBTC reçu sur Ethereum est apparié à une sortie
      EVM d'une **autre chaîne vers un routeur Symbiosis connu**, dans les 2 h qui précèdent.
      La condition sur le routeur est obligatoire : sans elle, un retrait de WBTC depuis Aave
      serait pris pour un achat.
- [x] Tests : achat via Symbiosis apparié ; retrait Aave non apparié ; rejouer
      l'achat apparié à la main retrouve la même paire.

Fait le 06/12/2026 : `tests/test_bridge.py`. Rejeu sur une copie de la base, sans la paire
faite à la main : le matcher la retrouve (symbiosis, high). L'achat via BSC est aussi Symbiosis :
même fonction 0xa11b1198, contrat ajouté. Toutes les paires sont Symbiosis.

### 1.3 Un reliquat d'EURe à convertir

Rien de visible on-chain au 06/12/2026. Si le reliquat est encore chez Monerium (pas encore créé
en EURe), il sera capté tout seul quand ils arriveront : comme versement par `/stats/invested`, puis
comme achat par 1.2 (Symbiosis) ou par la détection de swaps (échange direct sur Ethereum).
Rien à coder : vérifier le jour où la conversion est faite.

### 1.4 Doc à jour

- [x] `docs/CONTEXT.md` : roadmap avec les onglets Short EUR, Risque et « Versé vs valeur »,
      `/stats/invested` et `data/manual_deposits.json`.
- [x] Consignes du projet : « Ce projet stocke. Il ne calcule pas » n'est plus vrai.
      Corriger la phrase seulement.

Fait le 06/12/2026, avec aussi : clés Blockscout et Zerion dans la liste des clés (Etherscan ne couvre
pas Gnosis), sections Short EUR, Risque, « Versé vs valeur » et Annotations, correction Binance +2 h
marquée abandonnée, `api/server.py` n'est plus « lecture seule » (les POST appellent des API).

## Phase 2 : performance dans le temps (moyen)

- [x] **XIRR global.** Rendement annualisé sur les versements de `/stats/invested` face à la
      valeur actuelle : la comparaison honnête avec un livret.
      Fait le 06/12/2026 : `/stats/invested` (`xirr`, `avg_years`), carte « Rendement annualisé ».
- [x] **Courbe « versé cumulé vs valeur ».** Les photos du patrimoine ne remontent qu'à
      octobre 2026. Avant cette date, il faudrait reconstruire la valeur depuis les
      transactions, ce qui est beaucoup plus lourd. Commencer avec ce qui existe.
      Fait le 06/12/2026 : `/stats/invested/history`, jour par jour depuis le 1er versement pour le versé, BTC
      et ETF ; valeur réelle aux photos seulement (depuis la 1re photo). Pas de reconstruction avant.
- [x] **Benchmarks.** Mêmes versements, mêmes dates, placés « tout en BTC » ou « tout en ETF
      S&P 500 ».
      Fait le 06/12/2026 : tableau sous « Versé vs valeur ».

## Phase 3 : plus-values et fiscalité (abandonnée)

- [~] Fiscalité : **abandonnée le 06/12/2026** : pas d'outil fiscal dans ce projet.
- [ ] Coût de revient par actif, plus-values réalisées et latentes : seulement si l'utilisateur le demande.

## Hors phases

- Suivi manuel des versements (tableur) : mis à jour à la main. Le dashboard n'y écrit pas : il
  faudrait un compte de service, ce qui n'en vaut pas la peine.
- Hérité de la roadmap : labels de contrats (DeBank/Etherscan), multi-adresses propre
  (`WALLET_ETH_SECOND` en dur dans `init_db`), modèles dbt.

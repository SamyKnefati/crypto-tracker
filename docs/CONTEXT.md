# CONTEXT.md — crypto-tracker

> Document vivant. Mettre à jour à chaque décision structurante.

## Objectif

Récupérer toutes les transactions personnelles crypto (Binance + on-chain) dans une base locale,
avec suffisamment de détail pour calculer PnL, coût d'acquisition, taxes, etc.
Le projet stocke d'abord. Il calcule seulement quelques indicateurs personnels, lus à la demande
par l'API : prix moyen BTC, short EUR, risque de liquidation, total versé face à la valeur.
Plus-values réalisées et fiscalité : pas encore (phase 3 de `docs/PLAN.md`).

---

## Périmètre confirmé

### Sources

| Source | Scope | API |
|---|---|---|
| Binance | Trades spot, dépôts, retraits, conversions, dust | Binance REST API v3 |
| Ethereum | Txs normales + ERC-20 transfers + swaps | Etherscan API V2 (chainid=1) |
| Polygon | Idem | Etherscan API V2 (chainid=137) |
| Gnosis Chain | Idem | API PRO Blockscout (`api.blockscout.com/100/api`, compatible Etherscan) |
| Bitcoin | Txs normales (vin/vout, satoshis) | Mempool.space REST API (pas de clé) |
| Binance (journal) | Earn, Convert, airdrops, dust… | Export CSV manuel → `binance_ledger` |

> **Etherscan V2** : une seule clé `ETHERSCAN_API_KEY` couvre Ethereum et Polygon via `https://api.etherscan.io/v2/api` + paramètre `chainid`.
>
> **Gnosis → Blockscout (oct. 2026)** : le tier gratuit Etherscan renvoie « Free API access is not supported for this chain » pour Gnosis. Blockscout expose la même API (mêmes champs, sauf `transactionHash` au lieu de `hash` pour les txs internes et des messages « vide » propres à chaque action). On utilise l'API PRO `api.blockscout.com/{chainid}/api` avec `BLOCKSCOUT_API_KEY` (gratuite, dev.blockscout.com, 5 req/s) : sans clé elle répond 402. L'ancienne URL `gnosis.blockscout.com/api` redirige vers gnosisscan.io et plafonne à ~10 requêtes sans clé. La clé Etherscan n'est jamais envoyée à Blockscout.

### Ce qu'on récupère pour chaque transaction

**Minimum commun :**
- `tx_hash` (ou `order_id` pour Binance)
- `timestamp` (UTC, unix + ISO)
- `chain` / `source`
- `from_address` / `to_address`
- `value` (montant brut)
- `asset` / `token_symbol` / `token_address`
- `tx_type` : trade, transfer, swap, approval, deposit, withdrawal, contract_interaction
- `status` : success / failed / pending
- `fee` (gas en ETH ou commission Binance en USDT/BNB)
- `fee_asset`

**Pour les swaps (DEX) :**
- `token_in_address`, `token_in_symbol`, `amount_in`
- `token_out_address`, `token_out_symbol`, `amount_out`
- `rate` (amount_out / amount_in)
- `router_address` (Uniswap, 1inch, Cowswap…)
- `pool_address`

**Pour les trades Binance :**
- `pair` (ex: BTCUSDT)
- `side` (BUY/SELL)
- `price`, `qty`, `quote_qty`
- `commission`, `commission_asset`
- `is_maker`

**Contracts interagis :**
- Table séparée `contracts` : address + chain + label + abi_fetched (bool)
- Chaque tx référence ses contracts via `tx_contracts`

---

## Décisions techniques

### DB : SQLite → DuckDB si besoin

- SQLite suffisant pour usage personnel (< 1M lignes)
- Migration DuckDB si on veut faire du SQL analytique lourd directement
- Pas de ORM : SQL pur via `sqlite3` / `duckdb` Python natif
- Fichier DB : `data/crypto.db`

### Infra : Mac (depuis sept. 2026, avant : Raspberry Pi)

- SQLite sur disque local (pas de réseau DB)
- API + frontend derrière Traefik (`perso/dash_traefik`, Docker) sous `/crypto-tracker` et `/crypto-tracker-api`

### Orchestration : `sync.py` à la main

- Airflow supprimé (oct. 2026) : il ne tournait que sur le Pi, ne couvrait ni Bitcoin, ni les bridges, ni les taux FX, et demandait Docker + une base dédiée pour une synchro perso
- `sync.py` enchaîne toutes les étapes ; si une synchro automatique redevient utile, un job launchd quotidien qui lance `sync.py` suffit
- Pas de dbt pour l'instant — phase 2 si besoin de modélisation

### Clés API

- Stockées dans `.env` (jamais commitées)
- Chargées via `python-dotenv`
- `ETHERSCAN_API_KEY` : clé gratuite Etherscan V2, couvre Ethereum + Polygon (5 req/s). Ni Gnosis ni BSC
- `BLOCKSCOUT_API_KEY` : Gnosis (API PRO, préfixe `proapi_`). Connexion à dev.blockscout.com par code envoyé par mail
- `ZERION_API_KEY` : photo du patrimoine
- **Clé refusée** (401/402/403, ou « Invalid API Key » chez Etherscan) : `ApiKeyRefused`
  (`ingestion/api_errors.py`), levée sans nouvel essai, avec le nom de la variable et où la renouveler.
  Les autres wallets continuent, mais l'étape échoue et `sync.py` affiche la raison à la fin.
  Origine : le 05/12/2026, la clé Blockscout renvoyait 401 depuis le 05/10 sans que la synchro le signale
- `BINANCE_API_KEY` / `BINANCE_API_SECRET` : read-only, pas de withdrawal permission
- Bitcoin : aucune clé — Mempool.space est public

### Bitcoin (Mempool.space)

- API : `https://mempool.space/api/address/{address}/txs`
- Pagination newest→oldest via `after_txid`
- `sync_state` stocke le `last_tx_hash` (pas un block number)
- Direction calculée depuis vin/vout : wallet dans vin = out, dans vout = in, les deux = change déduit (net envoyé)
- Montants stockés en satoshis (TEXT) + BTC (REAL)
- Les txs non confirmées (pas de `block_time`) sont ignorées

### Bridges cross-chain

- Table `cross_chain_pairs(tx_out_id, tx_in_id, bridge, confidence, time_delta_s)`
- Script : `ingestion/bridge/match_cross_chain.py`
- Heuristique BTC natif : pour chaque tx BTC entrante, cherche la tx EVM sortante la plus proche dans les 2h précédentes
- Confidence : `high` (1 seul candidat) / `medium` (plusieurs, on prend le plus proche) / `low` (delta > 1h)
- **WBTC sur Ethereum** (déc. 2026, quand le bridge vers du BTC natif coûte trop cher) : un WBTC reçu est
  apparié à une sortie **d'une autre chaîne vers un routeur Symbiosis connu**, même fenêtre. Sans la
  condition sur le routeur, un retrait de WBTC depuis Aave serait compté comme un achat
- Routers Symbiosis connus (`SYMBIOSIS_ROUTERS`) : `0xce8f24…` MetaRouter (Gnosis), `0xf85fc8…`
  MetaRouterGateway (Gnosis, celle qu'appelle l'app depuis 2026), `0x333573…` (Polygon), `0x851b43…` (BSC,
  non vérifié mais même fonction `0xa11b1198`). Les paires `unknown` vers un routeur connu sont requalifiées
  à chaque passage. Ne pas les mettre dans `DEX_ROUTERS` : toute tx vers ces adresses serait typée `swap`
- Le coût d'achat (`/stats/btc-cost-basis`) accepte un côté entrant en `BTC` ou `WBTC`
- Étape `cross-chain` de `sync.py`

### ERC-20 enrichissement (correction)

Pour les `contract_interaction` (bridges, staking…), la tx normale a `value_decimal = 0` (asset natif).
L'ERC-20 transfer associé enrichit la tx via UPDATE uniquement si `value_decimal = 0 OR NULL`.
Cela évite d'écraser les données de swap tout en capturant les montants EURe/USDC envoyés aux bridges.

### Patrimoine façon DeBank (oct. 2026)

- Une photo à chaque `sync.py` : `portfolio_positions` (positions) + `lending_health` (health factors), même `snapshot_at`
- **Zerion** (`/v1/wallets/{adresse}/positions`, `filter[positions]=no_filter`) : wallet + positions de protocoles sur toutes les chaînes EVM en un appel par adresse. Offre demo : 300 requêtes/jour, 1/s
- On exclut les positions `displayable=false` : ce sont les jetons de reçu (aEthWBTC…) déjà comptés dans la position du protocole — sinon double comptage
- Zerion n'a pas de prix pour les tokens RealT sur RMM (RTW-USD-01) : prix lu dans l'oracle RMM (`Pool.ADDRESSES_PROVIDER → getPriceOracle → getAssetPrice`)
- Health factors : `getUserAccountData` sur les pools Aave V3 Ethereum, Aave V3 Gnosis et RMM, via RPC publics
- BTC on-chain : solde confirmé (`/address/{adresse}`) et cours (`/v1/prices`) via Mempool.space, une ligne `wallet` sur la chaîne `bitcoin` (id `bitcoin:<adresse>`). Photographié même sans clé Zerion. La 1re photo est sans BTC : le saut dans l'historique n'est pas un gain
- Validé contre DeBank à la mise en place : valeur nette à 0,1 % près, health factors identiques
- **Poches** = (protocole, chaîne), `Wallet` pour les tokens hors protocole. Une poche masquée (`portfolio_hidden_pockets`, via `PATCH /portfolio/hidden`) sort des totaux, du tableau par chaîne, des positions et de l'historique — sur toutes les photos, pour comparer les variations à périmètre égal. Stocké en base et pas en localStorage : même vue sur Mac et téléphone
- **Euros** : taux USD→EUR BCE (Frankfurter) du jour de chaque photo, rangé dans `fx_rates` ; le week-end on prend le dernier taux publié. Valeur nette € = tout vendu, dettes remboursées, converti au cours BCE, hors frais. La variation € de l'historique inclut l'effet de change
- Ne pas reconstruire les soldes Aave depuis Blockscout : ses soldes de aTokens / debt tokens sont figés (les intérêts n'émettent pas de Transfer)

### Cours BTC en € (nov. 2026)

- Table `btc_prices` (bougie journalière UTC : open/high/low/close), remplie par `ingestion/fx/fetch_btc_prices.py`, étape `btc-prix` de `sync.py`, depuis le 01/01/2022
- Source : bougies `BTCEUR` de Binance (`/api/v3/klines`, marché public, ni clé ni compte). Seules les bougies clôturées sont stockées
- Mempool.space (`/v1/historical-price`) seulement en secours pour les jours manquants, sans high/low ; une ligne Mempool est remplacée dès que Binance rend le jour. Pas en source principale : avant 2023 ses points sont hebdomadaires avec des valeurs aberrantes (39 500 € le 24/02/2022, fourchette réelle 30 600-35 500 €)
- Graphique « Cours BTC et achats » de l'onglet BTC (`/stats/btc-price-history`) : l'infobulle d'un achat signale s'il sort de la fourchette du jour
- Vérifié en nov. 2026 : tous les achats sauf un dans la fourchette du jour (un petit bridge, frais fixes)
- Corrigé en nov. 2026 : 2 trades Binance importés du CSV dans la même seconde avaient leurs `quote_qty` croisés, et 2 taux saisis à la main étaient faux (un taux USDC→EUR, et un taux CRV→EUR remplacé par le taux implicite du swap)

### BSC : achat unique saisi à la main

- BSC n'est pas suivi : Etherscan V2 gratuit refuse la chaîne (comme Gnosis). Un swap BNB→BTC a été lu via Zerion (`/transactions`, `filter[chain_ids]=binance-smart-chain`) et inséré à la main : tx `bsc` sortante + tx BTC entrante + paire `cross_chain_pairs` + taux `BNB→EUR` dans `fx_rates` (cours Zerion au swap × BCE de la veille)
- Le contrat appelé est un routeur Symbiosis (même fonction que sur Gnosis). Son adresse, tronquée à la saisie, a été rétablie
- La tx BTC a été insérée non confirmée, avec l'heure du swap BSC : quand elle sera confirmée, le fetcher Bitcoin l'ignorera (`ON CONFLICT`). Si les achats BSC se répètent, écrire un vrai fetcher

### Transactions internes (EVM)

- `txlistinternal` : transferts natifs émis par un contrat (sortie de bridge, unwrap, remboursement)
- Insérés en `transfer` uniquement si aucune ligne n'existe pour ce `tx_hash` : on n'écrase jamais une tx émise par le wallet
- Curseur dédié `{chain}:{address}:internal` : le premier passage a rattrapé l'historique (oct. 2026)

### Binance : dépôts / retraits

- L'API ne renvoie que 90 jours sans `startTime`/`endTime` et refuse une fenêtre > 90 j : découpage en fenêtres de 89 j depuis le curseur `binance:deposits_withdrawals` (`sync_state.last_timestamp`, secondes), avec 1 jour de recouvrement
- `applyTime` des retraits est en UTC sans fuseau : converti explicitement (sinon lu en heure locale de la machine)
- L'API ne couvre que trades spot + dépôts/retraits. Le reste (Earn, Convert, airdrops…) vient de l'export CSV « Historique des transactions », importé dans `binance_ledger`

### Binance : journal CSV (`binance_ledger`)

- L'export est horodaté dans le fuseau choisi sur Binance, indiqué dans le nom du fichier (`…(UTC+2).csv`) ; `import_ledger_csv.py` convertit en vrai UTC
- ⚠️ Les 8 272 lignes importées avant oct. 2026 (export du 07/06/2026) sont en **UTC+2 étiqueté UTC** (+2 h, vérifié contre un trade API). Correction abandonnée (Binance n'est plus utilisé) : ne pas réimporter un CSV qui recouvre ces dates (doublons décalés de 2 h)

### Short EUR (Aave V3 Gnosis, déc. 2026)

- Onglet « Short EUR » : collatéral sDAI, dette EURe. `ingestion/aave/eur_short.py`,
  étape `eur-short` de `sync.py`, `/stats/eur-short` (+ `/history`)
- Flux décodés depuis les appels directs au pool (supply, withdraw, borrow, repay)
- Taux **lus on-chain** : prix du sDAI (`convertToAssets`) et indice de dette EURe
  (`getReserveNormalizedVariableDebt`), rangés dans `fx_rates` (`sDAI→USD`, `EURe-debt-index`). Les quantités
  Zerion peuvent avoir un jour de retard (écart constaté de 0,15 % sur la dette)
- Le sDAI de Gnosis (Savings xDAI) n'est pas le sDAI d'Ethereum (1,25 % dans l'app Spark) : ne pas confondre

### Onglet Risque (déc. 2026)

- `ingestion/portfolio/risk.py`, `/stats/risk`, rafraîchi par le bouton « Actualiser » (étape `risque`) :
  facteurs de santé on-chain, cours 24 h Binance (marché public, cache `data/market_cache.json`), indices du
  short EUR. Pas d'appel Zerion. **Aucune vérification programmée** : choix de l'utilisateur, bouton seulement
- PT Pendle : gain mesuré depuis le **prix payé** (`pt_cost_basis`, reconstruit depuis `swaps` : stable donné = 1 $, PT échu donné = 1 $ au pair, roll anticipé = son propre coût moyen), pas depuis le cours du jour
- Prix de liquidation : seuil moyen LT = HF × dette / garantie, supposé constant quand un seul actif bouge
- Un jeton de spam qui reprend un symbole (« TAO » sur Polygon, 0 $) n'hérite pas du cours Binance du vrai :
  ticker ignoré si son prix s'écarte de plus de ×2 de celui de Zerion

### Bouton « Actualiser » unique (déc. 2026)

- Un seul bouton dans l'en-tête remplace les boutons par onglet : `POST /refresh?scope=auto|quick|full`,
  `GET /refresh/status` (`api/refresh.py`). Synchro dans un thread, une seule à la fois (409 sinon), 403 sur la base démo
- `quick` = photo du patrimoine, short EUR, risque, cours BTC ; `full` = toutes les étapes de `sync.py` + risque ;
  `auto` = `full` si la dernière synchro complète a plus de 12 h
- Table `sync_runs` (portée, début, fin, échecs) : `sync_state.updated_at` ne bouge que s'il y a de nouvelles
  transactions, il ne disait donc pas quand la dernière synchro avait tourné
- Interface en anglais par défaut, français via `?lang=fr` (pas de localStorage) ; textes dans `frontend/src/i18n.js`,
  clé = texte français

### Total versé face à la valeur (déc. 2026)

- `ingestion/portfolio/invested.py`, `/stats/invested`, bloc « Versé vs valeur » de l'onglet Patrimoine
- Versé = EURe créés par Monerium (mints depuis 0x0, moins les burns) + dépôts EUR et achats par carte du
  journal Binance + `data/manual_deposits.json` (gitignoré : versements antérieurs à l'export Binance,
  crypto reçue d'ailleurs puis vendue)
- Rapproché ligne à ligne d'un suivi manuel tenu à part : l'écart résiduel correspond aux frais de dépôt
  Binance (montants nets en base)

### Comparaison « mêmes versements, autre placement » (déc. 2026)

- `invested.benchmark` : chaque versement achète des parts au cours de clôture de son jour (ou du dernier
  jour coté avant), gardées jusqu'à la photo. Sans frais ni impôts. Même XIRR que pour le réel
- BTC : `btc_prices`, complété depuis le 01/01/2021 (`START` de `fetch_btc_prices`, premiers versements
  en janv. 2021). Le graphique des achats démarre toujours 30 jours avant le premier achat
- ETF : iShares Core S&P 500 UCITS (Acc), coté en EUR sur Xetra (SXR8.DE), dividendes réinvestis dans le
  cours. Source Yahoo Finance (endpoint chart public, non officiel), étape `benchmarks` de `sync.py`, rangé
  dans `fx_rates` (`SXR8→EUR`) : pas de table en plus
- Courbe `/stats/invested/history` : versé cumulé, « tout en BTC », « tout en ETF » jour par jour depuis le
  1er versement ; valeur réelle seulement aux photos du patrimoine (depuis le 05/10/2026). Reconstruire la
  valeur réelle avant cette date (soldes de chaque token, positions Aave et Pendle à chaque date) : écarté,
  trop lourd pour l'intérêt

### Annotations

- File « À annoter » vidée le 06/12/2026 (581 → 0). Les notes ne vivent que dans `data/crypto.db` (non
  versionné). Transferts avec Binance reconnus par le hash (`txId` de l'historique dépôts/retraits Binance)
- Contrats non vérifiés identifiés par leur implémentation (proxy → contrat vérifié) ou par le sélecteur de
  fonction appelé
- Adresses de personnes : libellées dans `contracts` (ex. « Wallet ami »), pas dans le code

### Idempotence

- Chaque fetcher vérifie si le `tx_hash` / `order_id` existe déjà avant INSERT
- `ON CONFLICT(tx_hash) DO NOTHING`
- Binance : pagination par `fromId` stocké dans une table `sync_state`

---

## Adresses wallet à surveiller

> À compléter dans `.env` — ne jamais committer les adresses ici si sensible

```
WALLET_ETH_MAIN=0x...       # enregistré sur ethereum + polygon + gnosis
WALLET_POLYGON_MAIN=0x...   # si adresse différente sur Polygon
WALLET_GNOSIS_MAIN=0x...    # si adresse différente sur Gnosis
WALLET_ETH_SECOND=0x...     # adresse EVM secondaire — enregistrée sur les 3 chains EVM
WALLET_BTC_MAIN=bc1q...     # adresse Bitcoin (bech32)
```

`init_db.py` lit ces variables et insère les wallets dans la table `wallets`. Pour ajouter une nouvelle adresse secondaire EVM, suivre le pattern `WALLET_ETH_SECOND` dans `init_db.py`.

---

## Roadmap

- [x] Structure projet
- [x] Schéma DB
- [x] Fetcher Binance (trades + dépôts/retraits)
- [x] Fetcher on-chain EVM générique (normal txs + ERC-20 + swaps)
- [x] Fetcher Bitcoin via Mempool.space
- [x] Décodage swaps basique + labels DEX (Aave, 1inch, Pendle, Paraswap, ARM, RealT…)
- [x] DAG Airflow quotidien
- [x] Frontend React (liste txs + filtres source/type/wallet, paires swap, détail expanded)
- [x] Bridges cross-chain : matching temporel EVM↔BTC + table `cross_chain_pairs`
- [x] Gnosis via Blockscout, txs internes EVM, dépôts/retraits Binance complets, import CSV versionné, `sync.py` (oct. 2026)
- [~] Décalage +2 h de `binance_ledger` : abandonné, Binance n'est plus utilisé (oct. 2026). Priorité : Gnosis + Bitcoin
- [x] Airflow supprimé, remplacé par `sync.py`
- [x] Onglet Patrimoine façon DeBank (Zerion + oracle RMM + health factors), historique à chaque synchro
- [x] Cours BTC en € et graphique des achats (nov. 2026)
- [x] Onglets Short EUR et Risque, bloc « Versé vs valeur » (déc. 2026)
- [x] Clé API refusée visible, appariement Symbiosis → WBTC (déc. 2026)
- [x] File d'annotation vidée (déc. 2026)
- [ ] Suite : voir `docs/PLAN.md` (performance dans le temps, puis plus-values et fiscalité)
- [ ] Enrichissement contracts (labels via DeBank/Etherscan)
- [ ] Support multi-adresses propre (aujourd'hui : WALLET_ETH_SECOND en dur dans init_db)
- [ ] dbt models

---

## Bonnes pratiques du projet

1. **Un fichier = une responsabilité** : fetcher Binance ne touche pas à la DB directement, il retourne des dicts
2. **Logs structurés** : `logging` Python standard, niveau INFO en prod, DEBUG en dev
3. **Retry automatique** : `tenacity` sur tous les appels API externes (3 retries, backoff exponentiel), sauf clé refusée (`ApiKeyRefused`, jamais retentée)
4. **Pas de secrets dans le code** : tout passe par `.env`
5. **Tests** : au minimum un test d'intégration par fetcher avec des fixtures JSON
6. **Types** : dataclasses ou TypedDict pour les modèles de données entre couches

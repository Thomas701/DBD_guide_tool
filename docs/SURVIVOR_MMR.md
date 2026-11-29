# Estimation du MMR survivant — survivor-performance-v1

Ce document conserve l’analyse de la v1. Le fonctionnement actuel est décrit dans [SURVIVOR_MMR_V2.md](SURVIVOR_MMR_V2.md).

## Architecture et données vérifiées

L’application React/Vite est publiée sur GitHub Pages. Supabase conserve les profils, statistiques et parties en JSONB ; la collecte Behaviour est assurée par la fonction `sync-statistics`. Les parties sont uniques par `(user_id, match_id)`, les suppressions sont des marqueurs et les corrections sont conservées par le collecteur. L’application recalcule ses courbes depuis ces archives ; PostgreSQL calcule le classement public avec ses droits propres. Aucun score envoyé par le navigateur ne peut modifier le classement.

L’analyse du 29 novembre 2026 utilise une sauvegarde de production, et non l’archive locale de développement : **14 profils, 936 parties, dont 855 parties survivant de 8 joueurs**. Ces joueurs ont 12 couples joueur/mode. Il ne s’agit pas de 855 matchs physiques distincts : plusieurs joueurs enregistrés peuvent avoir participé à la même partie.

Les archives fournissent les scores `leaderboardScore`, statuts, personnages, coéquipiers et niveaux d’emblèmes. Les emblèmes correspondent à Lightbringer (objectifs), Benevolent (altruisme), Evader (poursuite) et Unbroken (survie). Elles ne fournissent ni progression exacte des emblèmes, ni MMR historique comparable du tueur, ni marqueur fiable de sacrifice volontaire ou d’AFK. Ces informations ne sont pas inventées. Les statistiques de séries d’évasions/morts existantes sont conservées indépendamment du MMR.

## Ancienne et nouvelle méthode

L’ancien calcul donnait +9 si le score dépassait celui de strictement plus de la moitié des autres survivants, −9 dans le cas inverse et zéro sinon. Le nouveau calcul ne compare plus les scores entre survivants et ne limite pas le nombre de gagnants ou perdants.

La configuration et les formules sont définies dans `src/services/survivor-mmr.ts`. Les expressions arithmétiques sont évaluées par TypeScript et traduites en PostgreSQL par `scripts/build-survivor-mmr.mjs`. La migration est générée ; `npm test` vérifie qu’elle correspond aux sources, y compris entre les fins de ligne Windows et Linux.

| Critère | Poids |
|---|---:|
| Évasion individuelle E | 25 % |
| Évasion des autres survivants T | 15 % |
| Objectifs G | 20 % |
| Altruisme A | 20 % |
| Poursuite P | 15 % |
| Survie V | 5 % |

Avec toutes les données : `S = 25E + 15T + 20G + 20A + 15P + 5V`. Les emblèmes Aucun/Bronze/Argent/Or/Iridescent valent 0/0,25/0,50/0,75/1. Un niveau Aucun explicitement enregistré vaut zéro ; un emblème absent reste inconnu. Une contradiction entre icône et libellé rend le critère indisponible.

`T` exclut le joueur évalué. Il nécessite exactement 3 coéquipiers en 1v4/Lights Out, 7 en 2v8, avec des résultats connus. Une liste plus courte n’est pas considérée comme une preuve de partie réellement plus petite.

`Sf = 0,95S + 5 × clamp(BP / 40000, 0, 1)`. Le score de classement est le meilleur indicateur brut archivé ; les récompenses totales de compte ne sont pas utilisées. Deux scores historiques dépassent 40 000 : leurs BP sont ignorés, car aucun champ ne permet de séparer d’éventuels bonus. Les BP absents, négatifs ou non finis sont également ignorés ; dans ces cas `Sf = S`. Le plafond et l’influence sont configurables.

`R = 1 / (1 + 10^((MMR_tueur − MMR_survivant) / 400))` et `Δ = 32 × (Sf/100 − R) × multiplicateur`. Le service sait traiter un MMR historique comparable explicitement fourni. **Les archives actuelles n’en contiennent pas : tous les recalculs réels utilisent R = 0,5**, sans lecture du MMR actuel d’un tueur et sans supposer que les anciennes échelles soient comparables.

Le départ reste **600 par mode**, K = **32**, échelle Elo = **400**. Le résultat est arrondi au point le plus proche, les demi-points s’éloignant de zéro. Le MMR est borné entre 0 et 100 000 ; la variation est plafonnée à ±37, ce qui couvre le maximum théorique avec un adversaire historique et la série maximale. Avec l’attente neutre actuelle, une partie ne peut varier de plus de ±18.

## Données manquantes et séries

Il faut **60 % des pondérations disponibles** et **2 emblèmes parmi objectifs, altruisme et poursuite**. Sinon la partie produit un événement de variation nulle, marqué `insufficient` et accompagné d’anomalies. Elle interrompt la série de MMR.

Lorsque le seuil est atteint, les poids disponibles sont redistribués proportionnellement. Pour limiter les estimations artificiellement fortes sur un dossier incomplet : `S = 50 + couverture × (score redistribué − 50)`. Le modèle marque cette partie `degraded`. La couverture complète donne le score demandé sans modification. Les BP sont appliqués ensuite.

| Série antérieure du même signe | Multiplicateur |
|---|---:|
| 0–2 | 1,00 |
| 3 | 1,05 |
| 4 | 1,08 |
| 5 | 1,10 |
| 6 | 1,12 |
| 7+ | 1,15 |

Seules les parties précédentes comptent. Le multiplicateur s’applique uniquement si le signe de la nouvelle variation prolonge la série. Une variation nulle interrompt la série ; une inversion en démarre une nouvelle. L’hypothèse expérimentale peut être désactivée avec `streaksEnabled`.

Les déconnexions/abandons identifiables valent une absence d’évasion ; leurs autres contributions restent évaluées. Une trappe explicitement identifiable vaut une évasion. Un statut absent reste inconnu, une annulation identifiable suspend le calcul. L’algorithme ne tente pas de déduire un AFK ou un sacrifice volontaire d’un score faible ou d’une mort.

## Recalcul et intégrité

Chaque historique repart virtuellement de 600 et de séries vides, puis trie les parties par date et identifiant, avec un ordre stable. Les doublons d’identifiant et les doublons d’empreinte commune d’un même joueur ne sont comptés qu’une fois. Des joueurs différents d’une même partie gardent chacun leur évaluation. Aucun ajustement survivant obtenu sous l’ancien modèle ne sert de point de départ.

Les événements sont reconstruits à la lecture, sans attribution incrémentale persistée : `survivor_mmr_history` fournit avant/après, variation, performance, contributions, fiabilité et anomalies pour chaque partie. Un ajout rétroactif, une correction ou une suppression reconstruit automatiquement les événements suivants. Un instantané MVCC cohérent est utilisé pour chaque requête SQL. Il n’existe donc pas de traitement d’attribution pouvant créditer deux fois une partie.

Le classement appelle ce même historique SQL ; les profils et graphiques utilisent la version TypeScript vérifiée contre PostgreSQL. Les paramètres de calcul de tous les joueurs restent indépendants de leur ordre dans la partie. L’absence de MMR adverse comparable évite également toute dépendance à des états futurs d’autres joueurs.

La migration `202611290001_survivor_performance_mmr.sql` :

1. Verrouille brièvement les écritures de parties pendant la migration et prend une empreinte des archives.
2. Crée une sauvegarde privée `mmr_migration_backups`, protégée par RLS, sans privilèges pour les utilisateurs.
3. Sauvegarde parties, anciens réglages, fonctions et classements survivants/tueurs existants.
4. Installe le nouvel historique et le classement ; retire uniquement les anciens réglages survivants.
5. Vérifie que toutes les archives brutes et tous les classements tueurs sont inchangés avant validation de la transaction.

Le réglage manuel du MMR survivant est désactivé dans l’interface et côté serveur, pour conserver le recalcul depuis la valeur initiale. Les réglages et le modèle des tueurs restent disponibles et inchangés.

Une sauvegarde externe a également été exportée dans un fichier `.tmp-survivor-production-backup*.json`, ignoré par Git, avec les données nécessaires à la simulation. Ces fichiers privés ne doivent pas être publiés. Ils ne constituent pas une sauvegarde des secrets Auth/Vault ni des espaces de builds sans rapport avec cette migration.

La restauration s’effectue avec `supabase/rollback-survivor-mmr.sql`, en tant que propriétaire de la base, puis en republiant la révision précédente du frontend. Elle rétablit les anciennes fonctions et les réglages survivants sauvegardés ; elle conserve les parties et les modifications de tueurs apparues depuis la publication. La procédure a été exécutée dans une transaction annulée sur la base de test.

## Comparaison sur la production sauvegardée

Les pondérations demandées sont conservées. L’échantillon de 8 joueurs est insuffisant pour prétendre calibrer une population entière ou retrouver le MMR officiel. Aucun objectif artificiel de 50 % de gains n’est appliqué.

| Mesure sur les 12 couples joueur/mode | Ancien | Nouveau |
|---|---:|---:|
| MMR moyen | 723,75 | 715,33 |
| Médiane | 640,50 | 661,50 |
| Écart-type de population | 270,38 | 141,78 |
| Minimum | 411 | 589 |
| Maximum | 1 455 | 1 090 |
| MMR 400–599 | 6 | 1 |
| MMR 600–799 | 2 | 8 |
| MMR 800–999 | 3 | 2 |
| MMR ≥ 1 000 | 1 | 1 |

La corrélation de Pearson entre les anciennes et nouvelles valeurs est **0,7635**. La moyenne baisse de **8,42 points** par couple joueur/mode par rapport à l’ancien modèle. Par rapport au départ à 600, le nouveau modèle présente encore une dérive positive sur cet échantillon ; avec une attente neutre constante, ce n’est pas un système à somme nulle et une inflation future reste possible.

Sur 855 événements : **529 complets, 48 dégradés, 278 insuffisants** ; **315 gains** moyens de **+7,38**, **223 pertes** moyennes de **−4,22** et **317 variations nulles**. Les variations observées vont de −15 à +15. Les données insuffisantes représentent 32,51 % des archives. Les 72 parties 2v8 sont toutes insuffisantes et ce classement repart donc à 600, au lieu de conserver son ancienne progression fondée sur les scores.

**19,62 %** des survivants morts gagnent du MMR et **0,28 %** des échappés en perdent, sur l’ensemble des statuts connus, y compris les archives insuffisantes. Le rapport JSON produit par le script donne également ces taux limités aux données exploitables, et les comptes par mode.

En 1v4, **5 joueurs sur 8 changent de position**, avec un déplacement maximal de 4 places. Les MMR classés passent de `[1455, 852, 834, 771, 573, 501, 501, 411]` à `[1090, 856, 815, 756, 724, 640, 625, 605]`. Ces listes sont des distributions ordonnées et ne correspondent pas joueur par joueur.

| Variante (évasion / équipe / actions) | Moyenne | Médiane | Minimum | Maximum |
|---|---:|---:|---:|---:|
| Évasion prioritaire 50 / 15 / 35 | 596,00 | 597,50 | 478 | 794 |
| Équilibrée 40 / 15 / 45 | 641,83 | 605,50 | 547 | 905 |
| Performance prioritaire 25 / 15 / 60 | 715,33 | 661,50 | 589 | 1 090 |
| Performance dominante 15 / 10 / 75 | 788,58 | 715,50 | 596 | 1 291 |

Les poids relatifs des quatre emblèmes sont conservés entre variantes. Une analyse de retrait des critères donne : sans BP, moyenne 713,67 (116 variations différentes) ; sans séries, 713,08 (30 différentes) ; sans altruisme, 641,42 (504 différentes) ; sans résultat collectif, 764,67 (469 différentes) ; sans emblèmes, 439,00 (559 différentes). Ces retraits redistribuent les pondérations restantes et ne sont pas des contributions additives indépendantes. Ils confirment l’influence limitée des BP et séries, et l’influence significative des actions et du collectif.

## Validation et reproduction

Fichiers principaux :

| Domaine | Fichiers |
|---|---|
| Algorithme et modèle | `src/services/survivor-mmr.ts`, `statistics-mmr.ts`, `statistics.ts` |
| Classement et cache | `src/services/leaderboard.ts` |
| Interface | `src/features/statistics/SurvivorMmrDetails.tsx`, `StatisticsView.tsx`, `LeaderboardView.tsx`, `src/styles.css` |
| SQL | `supabase/templates/survivor-mmr.sql`, migration `202611290001_survivor_performance_mmr.sql`, `supabase/rollback-survivor-mmr.sql` |
| Génération et comparaison | `scripts/build-survivor-mmr.mjs`, `analyze-survivor-mmr.mjs` |
| Vérification | `scripts/verify-survivor-mmr-database.mjs`, `verify-survivor-mmr-ui.mjs`, `verify-cloud-workspace.mjs` |
| Tests | `tests/survivor-performance.test.ts`, `tests/fixtures/survivor-mmr.ts`, `tests/statistics-mmr.test.ts`, `tests/community.test.ts`, `tests/database/survivor-mmr.sql`, `community.sql`, `leaderboard-streaks.sql` |
| Configuration et documentation | `package.json`, `.github/workflows/database.yml`, `docs/HOSTING.md`, ce document |

- `npm test` : 216 tests, dont les scénarios de mort récompensée, évasion pénalisée, quatre gains/pertes, adversaire historique plus fort/faible, altruisme, séries, données manquantes et recalcul déterministe.
- Workflow PostgreSQL : toutes les migrations et tous les tests SQL, dont corrections, suppressions, absence de double attribution et permissions.
- `npm run test:mmr-db -- .tmp-survivor-production-backup.json` : 873 événements comparés (855 réels et 18 synthétiques), avec parité des variations, avant/après, scores, critères, séries et classements.
- `npm run test:mmr-ui` : affichage exact des résultats du service, graphique, explication et dialogue à 1500, 1000 et 390 px.
- `npm run test:cloud` : comptes, profils publics, classement, réglages tueurs, pagination, isolation et erreurs réseau.
- `npm run test:mobile` : parcours existants entre 320 et 900 px.
- `npm run check` : tests, validation des données, audit d’analyse, compilation du collecteur et compilation du site. Le dépôt ne définit pas de commande de lint indépendante ; le typage strict et `git diff --check` complètent les contrôles.

Pour la base isolée, le script utilise par défaut `127.0.0.1:55448`, utilisateur `dbd_test`, base `dbd_survivor_mmr_test` et vérifie ce nom avant de charger des données. `PGPORT` et `PSQL` permettent d’adapter l’outil local. Les données de comparaison sont insérées dans une transaction annulée.

`node scripts/analyze-survivor-mmr.mjs export.json rapport.json` produit la comparaison complète, les historiques individuels, les anciens/nouveaux classements et les anomalies. Le rapport contient des identifiants privés et doit rester hors du dépôt. Après `build:app`, relancer `build:data` avant un script utilisant `dist/src` : Vite remplace le dossier de sortie.

## Évolutions et limites

L’historique SQL est rejoué à chaque demande de classement : coût proportionnel au nombre d’archives sélectionnées, sans écrire de MMR intermédiaire ni nécessiter de tâche de synchronisation. Le cache de classement est invalidé par un nouveau numéro de version. Pour un volume nettement supérieur aux centaines de parties actuelles, envisager un cache serveur versionné avec invalidation des corrections historiques, après mesure.

Une version future doit modifier la version de configuration, créer une nouvelle migration plutôt que réécrire une migration déjà déployée, produire une nouvelle sauvegarde et refaire simulation/parité. Un MMR adverse historique ne devra être activé qu’avec une source comparable, un identifiant fiable et une valeur antérieure au match. Le seuil de qualité limite volontairement la couverture des anciennes archives ; leur enrichissement devra préserver corrections et suppressions existantes.

Le build Vite signale la taille importante du bundle principal, déjà présente dans le projet. Cette refonte n’ajoute aucune dépendance.

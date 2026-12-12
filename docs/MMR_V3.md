# MMR v3 du site : survivant `survivor-performance-v3`, tueur `killer-performance-v1`

Mise en service le 1ᵉʳ décembre 2026. Ce MMR reste une **estimation indépendante** : le rating de Behaviour Interactive est calculé sur ses serveurs et n'est pas public (voir [game-data/MMR_RESEARCH_10.3.0.md](game-data/MMR_RESEARCH_10.3.0.md)).

## Principe commun

Chaque partie produit une performance **P** (0–100). Le MMR varie de `Δ = 32 × (P/100 − R)`, avec un seuil personnel `R = 1 / (1 + 10^((600 − MMR)/1200))` calculé sur le MMR avant la partie.

Conventions inchangées :
- départ à 600 par mode (et par tueur) ;
- bornes 0–3 000 et ±32 par partie ;
- arrondi au point le plus proche ;
- séries suivies, mais sans multiplicateur ;
- historique rejoué par date puis identifiant.

Le code commun est dans `src/services/performance-mmr.ts`. Les mêmes expressions sont converties en SQL par `npm run build:mmr` : le site et le classement font exactement le même calcul.

### Signal d'emblèmes

Dans les fichiers du jeu (barème MMRScore), chaque emblème est converti par paliers. Le site applique ces paliers aux qualités visibles :

| Qualité | Aucune | Bronze | Argent | Or | Irisé |
|---|---:|---:|---:|---:|---:|
| Barème standard | −2 | −1 | 0 | +1 | +2 |
| Barème renforcé : Inébranlable (survivant), Dévot (tueur) | −2 | −1 | 0 | +1 | **+4** |

La somme des emblèmes enregistrés est ramenée sur 0–1 entre le pire et le meilleur total possibles. Un emblème absent réduit seulement le poids du critère (3 emblèmes sur 4 = 3/4 du poids). La correspondance entre qualité visible et points du jeu est une approximation du site.

### Données partielles

Les poids disponibles sont redistribués, puis le score est rapproché de 50 selon la couverture : `P = 50 + couverture × (score redistribué − 50)`. En dessous du seuil de couverture, ou pour une partie annulée, le MMR ne change pas.

## Survivant (`survivor-performance-v3`)

| Critère | Poids |
|---|---:|
| Emblèmes (Porteur de lumière, Bienveillant, Évasif, Inébranlable) | 65 % |
| Évasion individuelle (déconnexion et abandon = non échappé) | 20 % |
| Part des coéquipiers échappés | 15 % |

- Les **points de sang ne comptent plus**.
- Il faut au moins 60 % des pondérations et 2 emblèmes parmi objectifs, altruisme et poursuite.
- Les historiques ne distinguent pas la trappe de la porte : une évasion reste une évasion.

## Tueur (`killer-performance-v1`)

| Critère | Poids |
|---|---:|
| Part des survivants éliminés (sacrifiés, tués, **déconnectés ou ayant abandonné**) | 50 % |
| Emblèmes (Gardien, Dévot, Malveillant, Chasseur) | 50 % |

- **Un résultat par survivant**, comme le décrit Behaviour pour son propre rating. Les déconnexions et abandons comptent comme éliminations, par choix du site : un joueur quitte généralement une partie qu'il juge perdue.
- Tant qu'un résultat de survivant manque, ou que l'effectif est incomplet, le MMR ne change pas. Il est recalculé quand l'historique est complété.
- Sans emblèmes (anciennes parties), la couverture est de 50 % et le score est rapproché de 50. Exemples à 600 MMR :

  | Éliminations | 4 | 3 | 2 | 1 | 0 |
  |---|---:|---:|---:|---:|---:|
  | Variation | +8 | +4 | 0 | −4 | −8 |

  Avec 4 éliminations et 4 emblèmes Irisés : +16.
- Le seuil personnel s'applique aussi aux tueurs. Un 3K, qui vaut +4 à 600 MMR, ne rapporte plus que +1 à 800 MMR et devient une perte au-delà d’environ 870 MMR : le MMR se stabilise au lieu de monter indéfiniment.
- Les **victoires et défaites** affichées ne changent pas : 3 éliminations ou plus pour une victoire, 0 ou 1 pour une défaite.
- **Réglage administrateur** (inchangé) : la valeur choisie s'applique après la dernière partie. Les parties suivantes partent de cette valeur et leur seuil en tient compte. Les parties antérieures sont décalées pour l'affichage de la courbe.

## Recalcul

Les MMR ne sont pas stockés : ils sont rejoués depuis les parties archivées, par le site (`calculateMmrHistory`) et par le classement (`survivor_mmr_history`, `killer_mmr_history`). Remplacer les fonctions **recalcule donc toutes les parties de tous les joueurs**, sans modifier les données brutes. La migration le vérifie par une empreinte des parties avant et après.

## Simulation sur l'export de production du 29 novembre 2026

936 parties et 14 profils. Valeurs v3, avec la valeur précédente entre parenthèses :

- **1v4 survivant** : 744 (825), 690 (747), 637 (715), 628 (675), 614 (623), 612 (676), 589 (632), 588 (607). La moyenne passe de 687,5 à 637,8 : sans les points de sang, et avec un Argent neutre, les performances moyennes sont plus basses. Les seuils de rang gardent la même signification en performance.
- **Lights Out survivant** : 653 (674), 599 (601), 585 (589).
- **Tueurs (12 séries 1v4)** :
  - la moyenne passe de 618 à 616 ;
  - les écarts vont de −5 à +15, sauf la série la plus haute (780 → 726), désormais freinée par le seuil personnel ;
  - 79 des 80 parties tueur sont évaluées (23 complètes, 56 sans emblèmes).
- **Parité TypeScript/PostgreSQL** : 959 événements identiques (873 survivant, 86 tueur), classement compris (`scripts/verify-survivor-mmr-database.mjs`).

## Fichiers

| Fichier | Rôle |
|---|---|
| `src/services/performance-mmr.ts` | Moteur commun, paliers d'emblèmes, formules |
| `src/services/survivor-mmr.ts`, `src/services/killer-mmr.ts` | Critères de chaque camp |
| `src/services/statistics-mmr.ts` | Rejeu des historiques et réglages administrateur |
| `supabase/templates/performance-mmr.sql` | Gabarit SQL ; `npm run build:mmr` génère `supabase/migrations/202612010001_performance_mmr_v3.sql` |
| `supabase/rollback-performance-mmr-v3.sql` | Retour aux fonctions v2, sauvegardées par la migration dans `mmr_migration_backups` |
| `scripts/analyze-survivor-mmr.mjs` | Simulation sur un export de production |
| `scripts/verify-survivor-mmr-database.mjs` | Parité TypeScript/PostgreSQL |

## Survivant déconnecté (12 décembre 2026 : `survivor-performance-v7`, `killer-performance-v2`)

- Behaviour marque une perte de connexion avec le statut `VE_Disconnected`. L'import ne lisait que `VE_ManuallyLeftMatch` : le survivant arrivait sans résultat, avec 0 point. Le statut est désormais importé comme `Disconnected`.
- Les parties déjà archivées ne sont pas réimportées. Au calcul, un survivant sans résultat et avec 0 point compte donc comme déconnecté (`survivorResultLabel`, `public.mmr_survivor_result`), sauf dans une partie de 0:00 : quand le tueur part au chargement, tous les survivants y sont à 0 point.
- **Tueur** : un survivant déconnecté compte comme éliminé, et une partie où un survivant s'est déconnecté ne peut plus faire perdre de MMR. Avec un survivant de moins à accrocher, poursuivre et sacrifier, les emblèmes baissent sans faute du tueur : une perte est ramenée à 0, un gain est conservé. Un abandon n'annule pas la perte.
- **Survivant** : un coéquipier dans ce cas compte comme non échappé, au lieu d'un résultat collectif inconnu.
- Migration `202612120001_performance_mmr_v7.sql`, retour arrière `supabase/rollback-performance-mmr-v7.sql`.

# MMR survivant stabilisé et rangs du site

Version : `survivor-performance-v2`. Cette version remplace le seuil constant de la v1 par une courbe interne continue. Le MMR du tueur est considéré comme définitivement indisponible et n’intervient jamais dans le calcul. Les extrema du classement ne sont pas utilisés non plus.

## Calcul

Les critères de contribution restent inchangés : évasion individuelle 25 %, évasion des autres survivants 15 %, objectifs 20 %, altruisme 20 %, poursuite 15 % et survie 5 %. Les Bloodpoints complètent ce score à hauteur de 5 %, avec un plafond brut configurable de 40 000. Les scores hors plafond sont ignorés lorsque les bonus ne peuvent pas être séparés.

Le seuil personnel dépend du MMR du survivant **avant la partie** :

```text
R = 1 / (1 + 10^((600 − MMR) / 1200))
Delta = 32 × (performance / 100 − R)
```

La variation est arrondie au point le plus proche, les demi-points s’éloignant de zéro. Le départ reste à 600 par mode ; le MMR survivant est borné entre 0 et 3 000. La variation maximale est de ±32. Le service et la migration SQL utilisent les mêmes arbres d’expressions, générés à partir de `src/services/survivor-mmr.ts`.

| MMR avant la partie | Seuil personnel approximatif |
|---|---:|
| 600 | 50,0/100 |
| 1 000 | 68,3/100 |
| 1 400 | 82,3/100 |
| 1 800 | 90,9/100 |

La courbe donne un seuil pour chaque valeur de MMR, sans palier. Elle est une calibration du site, pas un adversaire fictif ni une mesure de la difficulté du match. Une performance constante finit par stabiliser le MMR ; l’arrondi crée une petite zone de stabilité autour du seuil.

Les multiplicateurs de séries sont supprimés. Les séries de gains/pertes restent suivies, ainsi que les séries distinctes d’évasions et de morts, sans modifier les points attribués. Les performances au-dessus de 50 peuvent donc faire perdre du MMR à un joueur dont le seuil personnel est plus élevé.

La qualité minimale reste de 60 % des pondérations et deux emblèmes parmi objectifs, altruisme et poursuite. Une partie insuffisante ne fait pas varier le MMR. Les poids disponibles sont redistribués, puis le score est réduit vers 50 selon la couverture : `S = 50 + couverture × (score redistribué − 50)`. Aucun emblème absent n’est converti en niveau Aucun.

## Rangs et icônes

Les rangs représentent des intervalles fixes, indépendants du nombre de joueurs, des meilleurs résultats et des plus mauvais résultats du site. Ils restent propres au mode sélectionné. Le calcul MMR des tueurs reste inchangé ; ses valeurs reçoivent les mêmes repères numériques d’affichage, sans permettre une comparaison de niveau entre les camps.

| Rang | Intervalle MMR | Sous-rangs III / II / I | Symbole |
|---|---|---|---|
| Cendre | 0–499 | 0–169 / 170–339 / 340–499 | Flamme de cendre dans un écusson gris |
| Bronze | 500–699 | 500–569 / 570–629 / 630–699 | Médaillon hexagonal et chevron cuivré |
| Argent | 700–899 | 700–769 / 770–829 / 830–899 | Bouclier et doubles chevrons argentés |
| Or | 900–1 199 | 900–999 / 1 000–1 099 / 1 100–1 199 | Écusson ailé et étoile dorée |
| Irisé | 1 200–1 599 | 1 200–1 329 / 1 330–1 469 / 1 470–1 599 | Cristal à facettes violettes |
| Demon | 1 600+ | rang unique | Masque cornu rouge |

Depuis le 4 décembre 2026, chaque rang sauf Demon se divise en trois sous-rangs, comme les grades du jeu : III à l’entrée du rang, puis II et I, le plus haut. Les bornes découpent l’intervalle du rang en tiers arrondis à 10 MMR. Le logo évolue avec le sous-rang : III montre l’emblème seul, atténué ; II l’entoure de branches de laurier et d’une gemme ; I ajoute une couronne complète de laurier, une couronne royale, un halo de rayons et une lueur plus forte. Demon reçoit l’emblème le plus grand et son propre halo. Les sous-rangs sont uniquement un affichage : le calcul du MMR ne change pas.

Les entrées en Or, Irisé et Demon correspondent à des seuils personnels d’environ 64,0, 76,0 et 87,2/100. Ce sont des repères de calibration : l’arrondi et l’historique empêchent de convertir exactement une moyenne de performance en rang.

Chaque emblème est un SVG original, accompagné du nom du rang ; la couleur n’est jamais le seul indicateur. L’aide MMR affiche les six rangs, leurs sous-rangs et leurs intervalles. Dans le classement, un panneau repliable à droite liste tous les sous-rangs verticalement (Demon en haut, Cendre III en bas) avec de grandes icônes, et centre automatiquement le rang du joueur connecté dans la sélection affichée. Les valeurs viennent de `src/services/mmr-ranks.ts`, également utilisé par les profils et le classement.

Sans partie exploitable, le compte est **Non évalué** : il est placé après les joueurs évalués et n’a pas de position affichée. Son éventuel 600 indique uniquement la valeur de départ. De une à neuf parties évaluées, le rang est affiché avec la mention **Provisoire** ; dix parties constituent un seuil d’affichage, pas une garantie statistique d’exactitude.

## Simulation sur la production sauvegardée

Sauvegarde : 29 novembre 2026, 936 parties, 14 profils, 855 événements survivant concernant huit joueurs. Couverture inchangée : 529 parties complètes, 48 dégradées et 278 insuffisantes. Aucune donnée brute n’est supprimée.

La migration complète a été répétée sur cette sauvegarde dans une transaction locale annulée, avec restauration de la v1. Les classements tueurs et les archives brutes sont vérifiés avant et après migration.

| Mode | MMR v1, dans l’ordre du classement | MMR v2, dans l’ordre du classement |
|---|---|---|
| 1v4 | 1090, 856, 815, 756, 724, 640, 625, 605 | 825, 747, 715, 676, 675, 632, 623, 607 |
| Lights Out | 683, 601, 589 | 674, 601, 589 |
| 2v8 | 600 | Non évalué, valeur initiale 600 |

Ces distributions ordonnées ne correspondent pas joueur par joueur. La moyenne 1v4 passe de 763,875 à 687,5. Les huit joueurs 1v4 se répartissent en trois Argent et cinq Bronze, dont un Bronze provisoire avec six parties évaluées. Aucun quota de rangs n’est imposé et aucun joueur n’est artificiellement placé en Demon pour remplir le rang supérieur.

Un test rejoue mille parties à performance constante de 70/100. Le MMR finit autour de 1 009, puis reste stable ; le modèle précédent atteignait 7 597 dans la simulation équivalente. Ce test illustre la stabilisation, pas une prévision sur mille parties réelles.

L’échantillon de huit joueurs est trop petit pour valider ces rangs à l’échelle de toute la communauté. Les seuils sont justifiés par la courbe de performance et devront être réévalués sur davantage d’historiques, avec un nouveau versionnement si nécessaire.

## Migration, sauvegarde et restauration

`202611290002_survivor_stability_and_ranks.sql` est une nouvelle migration. La migration v1 déjà déployée n’est pas réécrite. La nouvelle migration sauvegarde l’état précédent dans la table privée `mmr_migration_backups`, sous la clé `survivor-performance-v2` : parties, réglages, fonctions et classements précédents. Les permissions et les protections RLS de la sauvegarde restent réservées au propriétaire de la base.

Les historiques repartent virtuellement de 600 et sont rejoués par date puis identifiant stable. Le classement SQL utilise cet historique ; les corrections, suppressions et ajouts rétroactifs reconstruisent automatiquement les événements suivants. Le nombre de parties réellement évaluées est renvoyé dans `rated_matches`. Le cache de classement passe à une nouvelle version pour écarter les anciens résultats.

La transaction verrouille brièvement les écritures de parties et vérifie une empreinte des archives. Elle vérifie aussi que les MMR, positions et statistiques tueurs restent identiques ; seul le nouveau champ de nombre de parties évaluées est ignoré dans cette comparaison de compatibilité.

Pour restaurer la v1, exécuter `supabase/rollback-survivor-mmr-v2.sql` avec le compte propriétaire de la base et republier la révision frontend précédente. La restauration ne retire aucune partie enregistrée depuis la publication.

## Vérifications

- Tests unitaires : seuil continu, dépendance au seul MMR du survivant, stabilisation sur mille parties, absence d’amplification par les séries, tous les seuils de rang et les cas limites existants.
- Tests SQL : migrations, permissions, ajout/correction/suppression historiques, qualité des données et placement des comptes non évalués après les joueurs évalués.
- Parité de 873 événements entre TypeScript et PostgreSQL : 855 réels et 18 synthétiques, y compris le seuil personnel et le nombre de parties évaluées.
- Chromium : six icônes, légende, statuts provisoires/non évalués, pagination, profils, détails du calcul et cohérence des valeurs affichées.
- Parcours mobile de 320 à 900 px et dialogue de calcul à 390, 1 000 et 1 500 px.
- `npm run check` : tests, validation des données, audit du calculateur existant et compilation du collecteur et du site.

Le contrôle d’installation de l’extension avait déjà un échec de temporisation dans la version précédente ; aucune logique d’extension n’est modifiée par cette évolution.

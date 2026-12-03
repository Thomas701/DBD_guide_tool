# Analyse stratégique des maps (bouton « Analyse » du visualiseur)

Outils d'étude des maps fondés sur un moteur de navigation commun calculé à partir des **collisions réelles du jeu**.
Toutes les analyses tournent dans un Web Worker et partagent le même scénario. Aucune ne s'appuie sur une partie en
cours : pas de lecture du processus du jeu, pas de détection de graine, pas de position de joueur en temps réel.

Suivi détaillé des phases, décisions et problèmes : [STRATEGY_PROGRESS.md](STRATEGY_PROGRESS.md).

## Architecture

```
Fichiers du jeu (lecture seule)
  │ dbd-extractor export-collision   même disposition que export-map (DeadByDaylightMapDto, même graine)
  │   formes de collision (BodySetup, composants boîte/sphère/capsule, corps physiques des maillages squelettiques),
  │   profils de collision par composant, visibilité
  │ dbd-extractor export (DefaultEngine.ini, BaseEngine.ini) : profils et canaux de collision
  ▼
.data/maps/collision/<Map>.seed-<n>.json
  │ scripts/maps/build-nav.mjs  (moteur TypeScript compilé : src/services/map-analysis)
  ▼
.data/maps/web/<Map>/seed-<n>/nav.bin   couches survivant + tueur (gzip, ~0,1 Mo)
                              vis.bin   occultants opaques + végétation (gzip, ~0,5 Mo)
                              nav.json  objets dynamiques, passages, ancres, statistiques, alertes
                              analysis.json  statistiques stratégiques (npm run maps:analysis)
  │ navigateur : src/app/map-analysis/analysis.worker.ts (chargement à la demande)
  ▼
src/services/map-analysis/*   moteur commun (mêmes fichiers dans le pipeline, les tests et le worker)
src/features/maps/analysis/*  panneau, outils, surcouches (src/app/map-viewer/analysis-overlay.ts)
```

Commandes : `npm run maps:build` (inclut collisions et navigation, `--skip-nav` pour s'en passer),
`npm run maps:analysis` (statistiques pour la comparaison des maps), `node scripts/maps/layout-stats.mjs --map <id>
--seeds 1-30` (configurations légères), `npm run test:maps`, `npm run test:map-viewer`.

Attention : `npm run build:app` (Vite) vide `dist/`, où `npm run build:data` place le moteur compilé utilisé par le
pipeline. Relancer `npm run build:data` avant `maps:build` / `maps:analysis`.

## Choix techniques

| Sujet | Choix | Justification |
| --- | --- | --- |
| Obstacles | Collisions du jeu, pas la géométrie visuelle | Le décor sans collision ne bloque rien ; les murs invisibles et bloqueurs (boîtes) sont inclus |
| Qui bloque qui | Profils de `DefaultEngine.ini` : réponse du composant au canal du rôle (`Pawn` / `Slasher`) et réponse de la capsule au type d'objet | `SlasherBlocker` ne bloque que le tueur, la végétation (`BlockAllDynamicFoliage`) ne bloque personne |
| Sol | Pente ≤ 44,765° et canal personnalisé `Walkable` bloqué | Profils `Ground`/`BlockAll`/`WalkableStructure` praticables, `Structure` non (« non walkable structure ») — déduction documentée |
| Représentation | Grille de hauteur multi-niveaux de 20 cm (algorithme de Recast : rasterisation en intervalles, hauteur libre, marches), érosion euclidienne par le rayon de capsule de chaque rôle | Champs denses nécessaires aux cartes thermiques et aux portées ; Detour (polygones) donnerait des distances grossières |
| Chemins | Dijkstra / A* 16 directions (erreur ≤ 2,7 %), multi-sources, sens inverse, liens d'interaction, obstacles dynamiques, chemins lissés (ligne droite praticable) | Un seul moteur pour tous les outils |
| Chutes | Lien à sens unique vers le premier nœud praticable au pied du rebord | Atterrissage hors du rayon de la paroi |
| Lignes de vue | Parcours de colonnes (Amanatides–Woo) contre les intervalles opaques ; végétation comptée à part | Visibilité géométrique, pas éclairage ni aura |
| Calcul | Web Worker, « le plus récent gagne » par canal, résultats transférés (Float32Array) | Le rendu 3D garde sa fluidité |

## Données de jeu utilisées (registre « Constantes »)

Toutes les valeurs viennent de `gameConstant()` ou des effets structurés des compétences :

- capsules (survivant 45 cm × 160 cm, tueur 50 cm × 206 cm), marche 45 cm, pente 44,765°, gravité (`navigation.*`) ;
- vitesses (survivant, tueurs, transport), sauts (fenêtres 0,5 / 0,9 / 1,5 s, tueur 1,7 s ; palettes 1,1 / 2 s),
  destructions (2,34 s), blocage des fenêtres (3 sauts en 30 s, 30 s), étourdissement, récupération du tueur, sprint
  après coup, Soif de sang, gigotement (16 s), titubement de chute (courbes `DropStaggerDuration` et
  `OnDropStaggerMaxSpeed`) ;
- pouvoirs : L'Infirmière (portée 1,5–20 m, 2 charges, recharge 3 s, fatigue 2 s), La Chasseuse (hachettes 25–40 m/s,
  préparation 0,9 s), Le Montagnard (sprint 10 m/s), Le Fléau (ruée 9,2 m/s, 5 jetons) (`power.*`) ;
- compétences : effets vérifiés de la base (Agitation ×1,18 en portant, Poigne de fer ×1,12 sur le gigotement,
  Force brute, Effusion appliquée chute par chute…), conditions respectées et listées quand non appliquées.

Fiabilité affichée par le registre (1 = fichiers du jeu … 5 = communauté). La portée de fente (6 m) est une valeur
communautaire de fiabilité 5 : elle conditionne les durées de poursuite, toujours données en intervalles.

## Outils

| Catégorie | Outil | Méthode |
| --- | --- | --- |
| Mesures | Règle | Points successifs déplaçables ; horizontal, 3D, hauteur, parcourable survivant / tueur / transport (chemin tracé) ; périmètre, superficie, longueur de boucle ; temps pour les trois profils |
| Mesures | Portées | Géométrique (sphère ou cylindre, obstacles ignorés), parcourable (distance ou temps), avec ligne de vue |
| Survivant | Lignes de vue | Zones visibles / derrière la végétation / masquées, comparaison de deux observateurs, ligne entre deux points |
| Survivant | Routes de chase | Champs de temps du survivant et du tueur → avance en chaque point, interceptions, raccourcis ; destination évaluée par la simulation de loops ; 12 stratégies |
| Survivant | Loops | Circuits réels autour des fenêtres / palettes, gain par passage, perte par tour, simulation tour par tour (blocage par l'Entité, palettes cassées, Soif de sang), classes argumentées, bibliothèque des types |
| Survivant | Zones mortes | Marge = course possible avant d'être rattrapé − temps réel jusqu'à la ressource exploitable la plus proche |
| Survivant | Anti-crochet | Transport réel jusqu'au crochet le plus rapide et au deuxième ; clic : crochet optimal, trajet, alternatives, marge |
| Survivant | Anti 3-gen | Matrice des temps du tueur, patrouille de chaque trio, lignes de vue, priorités |
| Tueur | Patrouille | Circuit optimal exact (Held-Karp ≤ 12 objectifs, sinon plus proche voisin + 2-opt), couverture, priorités, visibilité |
| Tueur | Transport vers la cave | Anti-crochet limité aux crochets de la cave, avec / sans compétences |
| Tueur | Pouvoirs | Infirmière, Chasseuse, Montagnard, Fléau, Dredge, Piégeur, Sorcière : statut « partiel » affiché, aucun modèle générique pour les autres |
| Scénario | Édition de scénario | États (palettes, générateurs, crochets, fenêtres, murs, portes), emplacements potentiels, personnages, compétences, mode favorable / prudent / personnalisé, configurations hypothétiques, partage par lien |
| Statistiques | Analyse de la map | Mesures objectives séparées des indicateurs estimés |
| Statistiques | Comparaison | Variantes analysées (`maps:analysis`) côte à côte ; configurations légères multi-graines |

### Classes de loops

Premier coup (avance de 8 m) : très favorable ≥ 40 s, favorable ≥ 20 s, situationnel ≥ 10 s, dangereux en dessous.
Ce sont des repères de lecture, affichés avec leur calcul ; jamais des notes officielles. « Dépend d'une palette » :
favorable avec la palette, situationnel ou dangereux sans.

La simulation de chase pas à pas a été retirée (décembre 2026), en attendant des agents entraînés. Les simulations
par tours des loops (`simulateLaps`) restent utilisées par les loops et les routes.

## Fiabilité et limites

1. Pouvoirs, feintes et décisions humaines ne sont pas simulés ; les durées sont des ordres de grandeur comparatifs.
2. Les maillages squelettiques (générateurs, casiers, coffres, crochets, totems, vantaux) ont un profil natif illisible :
   ils sont considérés solides (règle de jeu).
3. Palette debout : son volume `BlockAll` (dans l'ouverture) n'est pas appliqué, il fermerait le passage, ce que le jeu
   ne fait pas.
4. Grille de 20 cm : les ouvertures de largeur proche de deux rayons de capsule sont tranchées à ±10 cm.
5. Volumes `BlinkBlocker` (Infirmière) non exclus ; chute des hachettes non modélisée ; rebonds du Fléau non simulés.
6. Configurations légères : distances à vol d'oiseau ; fréquences du générateur de CUE4Parse, pas des probabilités
   officielles (fidélité non démontrée : générateurs manquants sur certaines maps).
7. La zone jouable exclut les couloirs au-delà des portes (fermées) et l'extérieur de l'enceinte.

## Tests

- `tests/map-navigation.test.ts` : scènes à résultat connu (terrain ouvert, mur, zone inaccessible, passage étroit,
  plafond bas, escalier et chute, coût d'atterrissage, surface non praticable, fenêtre, palette, crochet à l'étage et
  désactivé, chemins de longueurs différentes, format binaire, lignes de vue).
- `tests/map-analysis.test.ts` : profils de collision, compétences, scénario (obstacles, liens, modes, partage,
  hypothèses), simulation par tours, poursuite en terrain dégagé, circuit exact.
- `tests/map-analysis-real.test.ts` : Coal Tower graine 1 (si les données locales existent) : règle, loops,
  anti-crochet, cave, zones mortes, 3-gen, patrouille, pouvoirs, routes, mode marche (sol, fenêtres, palette tombée).
- `tests/map-walk.test.ts` : mode marche du visualiseur (terrain ouvert, mur et glissement, embrasure traversée dans
  les deux sens, marche, chute et titubement, obstacle dynamique, saut de fenêtre) et version jouable.
- `npm run test:map-viewer` : navigateur réel (règle, loops, anti-crochet, éditeur de scénario).

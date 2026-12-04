# Explorateur de maps (onglet « Map »)

Visualiseur 3D et vue tactique 2D des maps procédurales de Dead by Daylight, avec les objets interactifs mis en
évidence et des statistiques mesurées pour chaque variante générée.

- Données : version **10.3.0** du jeu, lues en lecture seule (CUE4Parse). Aucun fichier du jeu n'est modifié et
  aucun processus du jeu, serveur privé ou Easy Anti-Cheat n'est sollicité.
- Les modèles, textures et illustrations sont **propriétaires** : ils restent dans `.data/maps/web` (ignoré par
  Git), sont servis uniquement par le serveur de développement et ne sont jamais copiés dans la version publiée.
  Voir [HOSTING.md](HOSTING.md).
- Le site publié liste les maps et leurs statistiques (métadonnées du manifeste) et propose le **plan 2D** de
  chaque map (dessiné par l'outil, 1 000 graines pré-générées) avec l'icône de la map, sans 3D. Voir « Plan 2D »
  ci-dessous.

## Chaîne de traitement

```
Fichiers du jeu (.pak/.utoc, lecture seule)
  │  tools/dbd-extractor export-map  (CUE4Parse, DeadByDaylightMapExporter, une graine)
  ▼
.data/maps/raw/<royaume>/            monde USD (<Map>.seed-<n>.usda), maillages, matériaux, textures PNG
  │  scripts/maps/build-map.mjs
  ▼
.data/maps/web/<Map>/seed-<n>/       geometry.glb · instances.bin · scene.json
.data/maps/web/_textures/            textures WebP 512/1024 partagées (nom = empreinte SHA-1 du contenu)
  │  scripts/maps/build-manifest.mjs
  ▼
src/data/generated/maps-manifest.json   métadonnées et statistiques (versionné, sans fichier propriétaire)
```

Commandes :

| Commande | Rôle |
| --- | --- |
| `npm run maps:build` | Export + conversion de toutes les maps (graine 1), puis manifeste et rapport de différences |
| `npm run maps:build -- --maps Ind_CoalTower,Frm_Barn --seeds 1,2` | Sélection de maps et de graines |
| `npm run maps:build -- --skip-export` | Reconversion seule (après une modification du convertisseur) |
| `npm run maps:manifest` | Régénère le manifeste depuis les variantes converties |
| `node scripts/maps/build-map.mjs --map <id> --seed <n> --world <fichier.usda>` | Conversion d'une variante |
| `node scripts/maps/fetch-cue4parse.mjs` | (optionnel) CUE4Parse en sources au commit validé |
| `npm run maps:build -- --skip-nav` | Conversion sans collisions ni navigation |
| `node scripts/maps/build-nav.mjs --map <id> --seed <n>` | Navigation d'une variante (après `npm run build:data`) |
| `npm run maps:analysis` | Statistiques stratégiques de chaque variante (comparaison des maps) |
| `node scripts/maps/layout-stats.mjs --map <id> --seeds 1-30` | Configurations légères multi-graines (statistiques de génération) |

Prérequis : extracteur compilé (`npm run game-data:update -- --build-extractor`), données FModel (`maps/.data`,
clé AES lue dans les réglages FModel ou `DBD_AES_KEY`, jamais versionnée) et mappings `DBD-10.3.0_PTB.usmap`.

### Mise à jour automatique

`build-all.mjs` ne refait que ce qui a changé :

- export ignoré si le rapport `_export-map.<Map>.seed-<n>.json` existe déjà pour ce paquet (`--force` pour refaire) ;
- conversion ignorée si la **clé de construction** est identique : empreinte du monde USD + empreinte des sources
  du convertisseur (`build-map.mjs` et `lib/*.mjs`) ;
- rapport `.data/maps/reports/build-<date>.md|json` : état de chaque variante, durée, différences avec la conversion
  précédente (comptes d'objets, périmètre, surface, distance entre générateurs, niveaux, instances) et changements
  du manifeste (nouvelles maps, maps retirées, variantes ajoutées).

Après une mise à jour du jeu : nouvelle extraction (`game-data:update`), puis `maps:build -- --force`.

### Conversion web (`build-map.mjs`)

- **Géométrie** : chaque maillage unique une seule fois (soudure des sommets, réordonnancement), compression
  `EXT_meshopt_compression` + `KHR_mesh_quantization`. Les maillages de plus de 1 000 triangles ont un niveau de
  détail simplifié (≈ 25 % des triangles, meshoptimizer).
- **Instances** : `instances.bin` = pour chaque instance, index de « rendable » (maillage + matériaux + couche), index
  d'objet interactif (ou −1) et matrice 4×4 (Float32, 18 valeurs). Les objets restent identifiables.
- **Matériaux** : surface PBR simplifiée (couleur, normales, ORM = occlusion / rugosité / métal, émissif, masque
  alpha). Textures redimensionnées en WebP 512 et 1024 px, dédupliquées entre toutes les maps.
- **Couches** : terrain, structure, décor, interactif, végétation (culling et options d'affichage).

## Génération procédurale et variantes

Chaque map est une grille de tuiles (cases de 16 m) assemblée à partir d'une **graine** : tuiles, objets
`GEN_VARIABLE` et `ActorSpawner` changent d'une graine à l'autre. L'export est fait par l'implémentation de
CUE4Parse (`DeadByDaylightMapExporter`), avec `PropertyUtil.SearchPropertyInTemplate = true` comme dans FModel
(sans ce réglage, les points d'apparition définis dans le gabarit des tuiles sont ignorés et aucun générateur
n'est placé).

- Les variantes proposées (graines 1 et 2 par défaut) sont des **configurations pré-générées** : l'interface
  indique toujours qu'elles ne représentent pas toutes les dispositions possibles.
- Une graine de l'outil **ne correspond pas** à une partie réelle : la graine d'une partie n'est ni détectée ni
  recherchée.
- Les objets **présents** (placés par la graine) et les emplacements **potentiels** (déclarés par les tuiles de la
  disposition) sont distingués partout : disques pleins / cercles vides dans la vue, « présents sur possibles » dans
  la légende et les statistiques, statut explicite dans la fiche d'objet.

### Emplacements potentiels (`scripts/maps/lib/spawn-points.mjs`)

Lus dans les Blueprints des tuiles exportés en JSON (`scripts/maps/export-tile-blueprints.mjs` : 1 072 tuiles et
≈ 1 750 acteurs imbriqués, en lecture seule) :

- `ActorSpawner` : acteurs candidats (casier, palette, fenêtre, crochet, coffre, trappe, totem, mur destructible,
  sous-sol…) ; `TileSpawnPoint` de type `InteractableObject` : emplacements de générateurs ; types `Survivor` et
  `Killer` : points de départ possibles des survivants et du tueur (catégories `survivorSpawn` / `killerSpawn`,
  losanges dans le visualiseur ; le jeu choisit les points réels au début de la partie, ils ne dépendent pas de la
  graine) ;
- arbre de construction (`SCS_Node`), attaches aux composants hérités de `TileBase01`, surcharges des composants
  hérités (`InheritableComponentHandler`) et propriétés manquantes lues dans le gabarit (`Template`) ;
- acteurs imbriqués : `ChildActorComponent` et candidats des `ActorSpawner` qui ne sont pas eux-mêmes des objets
  de jeu (arrangements de murs, sous-scènes, sous-sol). Leurs emplacements portent la **condition** correspondante
  (« ActorSpawner_36 choisit BP_Ind_WallArrangement02_In ») ;
- résolution par chemin de jeu : 27 noms de Blueprints existent dans plusieurs royaumes, le dossier du royaume de la
  map départage les références sans chemin ;
- lien présent ↔ potentiel par le chemin USD de l'objet (le nom du composant générateur y figure), à défaut par la
  distance (< 60 cm).

Validation sur Coal Tower, graine 1 : 97 des 99 objets présents sont reliés à un emplacement (les deux autres sont
des doublons fusionnés) ; 63 positions coïncident à moins de 2 cm, les autres diffèrent de l'écart constant entre la
racine de l'acteur et son premier maillage (palettes 90 cm, fenêtres 65 cm). Emplacements : 19 générateurs, 48 casiers,
22 palettes, 19 fenêtres, 24 crochets, 25 coffres, 22 totems, 20 trappes, 2 sous-sols. Ces emplacements sont ceux
de **cette disposition de tuiles** ; une autre graine peut choisir d'autres tuiles et donc d'autres emplacements.

`node scripts/maps/update-spawn-points.mjs [--maps …]` ajoute les points de départ aux scènes déjà converties sans
les reconvertir (seuls `potential`, `categories` et `stats.potential` changent) et met à jour les clés de cache
(`buildKey`, `navKey`) pour que `maps:build` et `maps:analysis` ne refassent pas ces variantes. Coal Tower : 81 points
de départ survivants et 19 tueur (chaque tuile en déclare).

## Plan 2D (site publié)

Vue de dessus schématique, publiée avec le site (`public/map-plans/<map>/`), qui change de graine quasi instantanément
(≈ 80 ms mesurés dans le navigateur, voisins préparés en tâche de fond) sans aucun modèle 3D.

### Principe

Une graine ne change que des **choix** : quelle tuile sur quelle case, quels emplacements (`ActorSpawner`) sont
actifs, quels objets sont posés. Chaque Blueprint que ces choix peuvent placer est décrit **une seule fois** :

- un **sprite** de vue de dessus (12,5 cm/pixel) rastérisé depuis ses collisions de déplacement (profil
  `SurvivorPawn`) : R = hauteur du sol, G = hauteur d'obstacle (coupée à 2 m), B = étage au-dessus / arbre /
  feuillage, A = couverture. Les sols surélevés de plus de 12 m² (planchers, porches) restent du sol, les petits
  volumes surélevés (caisses, rochers) sont des obstacles ;
- une **image de couleurs** de même taille (`colors.png`) : la couleur de la surface visible la plus haute sous la
  coupe de 2 m (sol, dessus des murs et des objets ; toits et feuillages hauts retirés). Chaque matériau est une
  couleur unie, moyenne de sa texture de couleur (extracteur, `PlanColors.cs`, maillages de rendu simplifiés à
  ≤ 3 000 triangles) ;
- ses emplacements (enfants placés, apparitions de tuile, variations de composants) et les emplacements possibles
  qu'il déclare (`UTileSpawnPoint`, `UActorSpawner`).

Le navigateur parcourt tuile → emplacements → acteurs enfants (`expandSeed`, `src/services/map-plan/plan.ts`, même
logique que `DeadByDaylightMapDto` de CUE4Parse : validée objet par objet sur 100 graines de Garden of Joy), compose
les sprites par maximum de chaque canal (`composeData`) puis les colore (`colorizePlan`). Les couleurs sont composées
par hauteur (la surface la plus haute l'emporte) ; les murs sont éclaircis et soulignés d'une ombre pour rester
lisibles. L'interrupteur « Couleurs de la map » de la légende revient à la palette schématique. Les boutons ⟲ 90° /
90° ⟳ (touches `[` `]`) font pivoter le plan ; l'orientation est mémorisée par map.

Fréquences (`src/services/map-plan/search.ts`, calculées dans le navigateur à partir de `summary.potential`) :

- emplacements possibles d'une catégorie : clic droit sur son entrée de légende (un second clic droit les masque) ;
  forme de leur catégorie en pointillés (apparitions : croix, toujours affichées), part des graines occupées au survol ;
- carte de chaleur d'une catégorie : icône flamme à droite de son compteur (une seule active à la fois) ; chaque
  emplacement diffuse sa fréquence (gaussienne de 3,5 m, cellules de 1 m), échelle relative au maximum de la map
  (gamma 0,7) ; les pourcentages des emplacements sont écrits sans se chevaucher, les plus fréquents d'abord ;
- « Meilleurs endroits où tomber (loin des crochets) » : distance moyenne, à vol d'oiseau, au crochet le plus proche
  sur 400 à 500 graines échantillonnées (cellules de 2 m, calcul par lots dans le navigateur), affichée seulement sur
  la zone jouable de la graine affichée (cellules avec sol atteignables depuis les apparitions des survivants) ;
  repère : vitesse de transport du tueur × durée de lutte (constantes `killer.carry_speed`, `hook.wiggle_time`) ;
- parcours de recherche de la trappe : étapes sur ses emplacements possibles, choisies pour couvrir 95 % de sa
  probabilité dans un rayon de repérage réglable (8, 16 ou 24 m, valeur non officielle), puis réordonnées (2-opt) pour
  réduire la distance moyenne avant de la trouver. L'ordre vaut pour toutes les graines ; le tracé entre deux étapes
  contourne les obstacles ≥ 90 cm de la graine affichée (A* sur des cellules de 50 cm). La distance est mesurée à
  plat : sur les maps à étages, une étape peut se trouver à un autre niveau.

### Chaîne

```bash
npm run build:data                                    # compile le moteur partagé (dist/)
node scripts/maps/build-plan.mjs --all --jobs 4       # export-plan (lecture seule, ~5 min/map) + plan.json + atlas.png + colors.png
node scripts/maps/build-plan.mjs --all --skip-export  # reconstruit les plans depuis les exports (~10 s/map)
node scripts/maps/publish-plans.mjs                   # copie vers public/map-plans
node scripts/maps/build-manifest.mjs                  # résumé + version de chaque plan dans le manifeste
node scripts/maps/plan-preview.mjs <map> <graine> <sortie.png> [--schematic]   # aperçu PNG identique au visualiseur
```

`dbd-extractor export-plan` régénère les graines avec `FProceduralLevelLayout.Regenerate(seed)` sur une définition de
map chargée une fois, avec un cache de paquets (`CachingFileProvider`) : ≈ 0,3 s par graine au lieu de 11 s avec
l'export complet.

### Graines jouables

Règles d'une partie standard (`defaultRules`) : 7 générateurs, 2 portes de sortie, 1 trappe, 5 totems, 1 sous-sol,
crochets dans les limites de la map (`ProceduralMaps`, sans les crochets fixes du sous-sol). La génération reproduite
par CUE4Parse place souvent moins de 7 générateurs (sélection avec minimum 0 et distance minimale stricte) : l'outil
**complète** alors avec les emplacements libres de la graine, le plus éloigné des générateurs déjà placés d'abord
(même principe que le repli du jeu pour les autres populations). Les générateurs ajoutés sont dessinés en pointillé et
le plan 2D montre toujours cette version complétée. Les règles non tenues après complétion sont affichées.

### Emplacements possibles

Union des emplacements déclarés par les tuiles de **toutes** les graines, avec la part des graines où un objet de la
catégorie l'occupe (`summary.potential`). `summary.coverage` mesure le nombre d'emplacements distincts trouvés après N
graines : sur Garden of Joy, il n'augmente plus après 200 graines (1 493 emplacements), 1 000 graines laissent une
large marge.

### Résultats (10.3.0, 57 maps × 1 000 graines)

- 57 plans publiés, 54 Mo au total (≈ 1 Mo par map, servi compressé).
- Graines jouables : 27 213 / 57 000 telles que générées, puis **51 maps à 100 %** après complétion des générateurs.
  Exceptions : Refuge perdu (`Apl_Shack`, 0 %, une seule porte de sortie placée par l'export sur toutes les graines)
  et les cinq versions de Badham (`eng_street_01` à `05`, 95,7 à 98,6 % : crochets hors des limites de la map sur
  quelques graines). Ces graines restent consultables, avec la règle non tenue affichée.
- Reconnaissance des objets : la porte de sortie est l'acteur `BP_<royaume>_Escape…` (`Escape_01`, `Escape01`,
  ou sans préfixe), le sous-sol `BP_ST_Basement_C` ou `BP_ST_<royaume>_Basement_0x_C` (Ecl).
- Les triangles de plus de 200 m (volumes autour de la map, 18 sur les maps Ecl) sont ignorés.

### Limites

- Ce n'est **pas** une partie réelle : les graines sont celles de l'outil, et la génération du jeu peut différer
  (collines, portes). Aucune graine de partie n'est détectée ni recherchée.
- Schéma issu des collisions : les éléments sans collision (herbes, décor non bloquant) n'apparaissent pas ; les toits
  seuls sont ignorés ; les tuiles sans sol propre reçoivent un sol plat de repli (`GROUND_FALLBACK`).
- Étages : un seul plan, les étages supérieurs sont hachurés et les objets en hauteur signalés dans l'info-bulle.
- Le décor hors de la grille de tuiles est assombri ; sur les maps Ecl, des tuiles de façade font partie de la grille et
  restent chargées visuellement.

## Analyse stratégique

Le bouton « Analyse » du visualiseur ouvre les outils d'étude (règle, portées, lignes de vue, scénario, loops, routes de
chase, cartes anti-crochet / cave / zones mortes, 3-gen, patrouille, pouvoirs, statistiques et comparaison).
Ils reposent sur un moteur de navigation calculé à partir des collisions réelles du jeu (`npm run maps:build` génère
`nav.bin`, `vis.bin`, `nav.json` à côté de chaque variante). Détails, méthodes, hypothèses et limites :
[ANALYSIS.md](ANALYSIS.md) ; suivi de la mission : [STRATEGY_PROGRESS.md](STRATEGY_PROGRESS.md).

## Statistiques (par variante)

Calculées par `scripts/maps/lib/stats.mjs` à partir des positions exportées ; une valeur non calculable vaut « — ».

| Statistique | Définition |
| --- | --- |
| Comptes | Objets présents par catégorie (générateurs, casiers, palettes, fenêtres, crochets, coffres, totems, trappe, portes, murs destructibles, sous-sol) |
| Grille | Colonnes × rangées de cases, taille de case (plus petite taille de tuile déclarée), nombre de tuiles |
| Surface | Cases occupées par au moins une tuile × surface d'une case |
| Périmètre de la map | Arêtes extérieures des cases occupées × taille de case |
| Distance moyenne entre générateurs | Moyenne des distances horizontales de toutes les paires |
| Générateur le plus proche | Moyenne, pour chaque générateur, de la distance au plus proche |
| Min / max | Paire la plus proche et la plus éloignée |
| Générateur → centre | Distance moyenne au centre de la grille |
| Portes de sortie | Distance entre les deux portes |
| Trappe / sous-sol → générateur | Distance au générateur le plus proche |
| Palettes | Distance moyenne entre palettes et au plus proche voisin |
| Niveaux | Nombre d'objets par niveau détecté |
| Couverture | Part des objets ayant une structure au-dessus d'eux (2 à 12 m) : classe Intérieur (≥ 60 %), Mixte (≥ 30 %), Extérieur |

**Niveaux** : sans seuil de hauteur universel. Le sous-sol est délimité par l'acteur `BP_ST_Basement` ; les autres
niveaux sont des groupes de hauteurs d'objets interactifs séparés de plus de 2,2 m (un groupe de moins de trois
objets rejoint son voisin). Une map est « multi-étages » si au moins deux niveaux hors sous-sol ont trois objets ou plus.

## Visualiseur

Code : `src/app/map-viewer/engine.ts` (three.js), `src/features/maps/*` (interface), réglages et touches dans
`src/services/map-viewer-settings.ts`, catalogue dans `src/services/map-catalog.ts`.

- **Rendu** : un `BatchedMesh` par matériau (multi-draw, culling par instance, couleur par instance), niveau de détail
  selon la distance, végétation éclaircie et limitée en distance, plans de coupe pour les niveaux et les toits.
- **Chargement progressif** : description, géométrie et placements (progression en octets), décompression meshopt
  dans des workers, première image, puis textures en flux (6 en parallèle). Libération GPU complète à la fermeture.
- **Changement de graine** (`src/app/map-viewer/variant-cache.ts`) : un seul moteur pour toute la visite ; les autres
  graines de la map sont téléchargées, décodées et préparées (géométrie « cuite » par tranches de 8 ms) en arrière-plan
  après l'affichage de la première. Le changement remplace la scène en une image (≈ 90 ms de construction sur Coal
  Tower) et garde la caméra et les textures déjà chargées. Deux variantes au plus restent en mémoire ; tout est libéré
  en quittant le visualiseur.
- **Caméras** : une visite commence toujours en **Vol** (caméra libre) ; **Marche** (première personne), vue aérienne,
  recentrage / retour au départ, collisions optionnelles en vol (rayons testés sur les deux faces : un panneau à une
  seule face ne bloque plus dans un seul sens).
- **Mode Marche** (`src/services/map-analysis/walker.ts`, `src/features/maps/walk.ts`) : déplacement sur la grille de
  navigation du rôle, donc avec les collisions réelles du jeu (une embrasure sans collision se traverse dans les deux
  sens, le décor sans collision ne bloque pas), marches de 45 cm, chutes sous la gravité du registre, titubement du
  survivant à la réception (courbes `DropStaggerDuration` / `OnDropStaggerMaxSpeed` : immobile pendant 25 %, puis
  ralenti pour perdre 62,5 % du temps). Profils : survivant qui court / marche / accroupi, tueur choisi, tueur portant
  un survivant, vitesse libre ; vitesses et capsules du registre « Constantes ». Espace devant une fenêtre ou une
  palette : saut (rapide en course, moyen en marche, lent accroupi), palette debout que l'on fait tomber (survivant),
  palette ou mur détruits (tueur, 2,34 s) ; ces actions changent l'état de l'objet dans le scénario. Hauteur des yeux :
  haut de la capsule − 12 cm (55 % accroupi, estimation). Sans données de navigation, la marche suit la géométrie visible.
- **Souris** : un clic sélectionne ; la touche **E** (modifiable) capture / libère la souris (curseur masqué), Échap
  la libère aussi.
- **Fiche d'objet** : en plus de « Centrer la vue », palettes (debout, tombée, cassée, désactivée, inconnue), crochets,
  fenêtres (bloquée par l'Entité), murs destructibles, portes ; générateurs : activer / désactiver, pourcentage de
  réparation, réparer, endommager (−5 % puis régression, registre), remettre à zéro, état d'origine. Les états sont
  ceux du scénario : vue (objet retiré → anneau vide, couleur d'état), mode Marche et outils d'analyse.
- **Version jouable** : quand une graine a moins de 7 générateurs, la légende propose de compléter avec les
  emplacements de générateurs des tuiles, chacun le plus éloigné des générateurs déjà présents (objets hypothétiques :
  disque à centre blanc ; « Revenir à la graine » les retire). Ce n'est pas un tirage du jeu.
- **Légende** : tiroir à gauche, masqué / affiché par une languette au bord de l'écran ; liste des catégories repliable.
- **Commandes** (AZERTY par défaut, QWERTY en option, toutes modifiables) : Z/Q/S/D, Espace monter, Ctrl gauche
  descendre, Maj gauche accélérer, Alt ralentir, molette = vitesse (affichée à l'écran), E capture / libère la souris,
  Échap la libère,
  V bascule 2D/3D, R recentre, H surbrillance, P paramètres. Les touches sont enregistrées par position physique
  (`KeyboardEvent.code`) ; elles ne sont actives que lorsque la vue a le focus. En QWERTY, « Descendre » est sur C
  car Ctrl + W ferme l'onglet (avertissement affiché si l'utilisateur choisit cette combinaison).
- **Paramètres** : sensibilité, inversion verticale, champ de vision, vitesses (min / max / courante), accélération,
  lissage, couleurs de surbrillance, diagnostics ; conflits de touches signalés ; sauvegarde dans `localStorage` ;
  réinitialisation.
- **Surbrillance** : couleurs par catégorie (générateurs jaunes, casiers bleus, coffres orange, trappe violette,
  palettes rouges, fenêtres cyan, sous-sol magenta…), repères visibles à travers les murs, teinte des maillages,
  comptes, tout afficher / tout masquer / isoler, fiche d'objet. Le sous-sol est teinté dans son ensemble.
- **Surbrillance améliorée** (option de la légende et des paramètres, mémorisée) : les points sont remplacés par la
  forme réelle de chaque objet (ses maillages, niveau de détail simplifié), dessinée par-dessus la scène sans test de
  profondeur, remplie de la couleur de sa catégorie avec un contour lumineux, comme une aura visible à travers la map.
  Intensité réglable ; filtres de catégories, isolation, niveaux et sélection s'appliquent. Les fenêtres et passages,
  qui n'ont pas de maillage propre (le cadre fait partie du mur), gardent leur point.
- **2D** : caméra orthographique vue de dessus, toits / végétation / décor masquables, niveau choisi, zoom et
  déplacement (souris, molette, tactile), échelle métrique, sélection d'objet ; l'état (sélection, filtres, niveau,
  caméra 3D) est conservé entre 2D et 3D.
- **Qualité** : Faible, Moyen, Élevé, Ultra, Auto (descend sous 45 FPS, monte au-dessus de 58 FPS pendant les
  20 premières secondes). Éclairage : Ambiance (approximation sombre et brumeuse), Lumineux, Neutre, Sans textures.

## Mesures de performance

Coal Tower, graine 1 (14 385 instances, 179 maillages, 150 matériaux, 26,6 Mo de géométrie), serveur local,
Chromium sans interface avec GPU (RTX 3090 Ti, Direct3D 11), 1920 × 1080, FPS plafonnés par la synchronisation verticale :

| Qualité | Première image | Prête (textures) | FPS départ / aérien / déplacement | Triangles dessinés (départ) | Appels de rendu |
| --- | --- | --- | --- | --- | --- |
| Faible | 1,2 s | 2,0 s | 60 / 60 / 60 | 2,9 M | 162 |
| Moyen | 1,0 s | 3,3 s | 60 / 60 / 60 | 3,9 M | 164 |
| Élevé | 1,0 s | 3,4 s | 60 / 60 / 60 | 6,6 M | 165 |
| Ultra | 1,0 s | 3,5 s | 60 / 60 / 60 | 15,7 M | 165 |

Mémoire JavaScript ≈ 130 à 150 Mo. Sans GPU (rendu logiciel SwiftShader, pire cas), qualité Faible : 10 à 32 FPS.
Les 19,7 M triangles de la scène complète (herbe comprise) ne sont jamais dessinés en même temps grâce au culling
par distance et aux niveaux de détail. Une mesure sur une configuration modeste reste à faire.

Pipeline : export d'une graine ≈ 40 s, conversion ≈ 8 à 40 s par variante.

## Tests

- `npm run test:maps` : lecture USDA (transformations, PointInstancer, triangulation, UV), classification,
  regroupement d'objets, grille / périmètre / surface, distances, niveaux, statistiques, rapport de différences,
  filtres du catalogue, paramètres (valeurs par défaut, lecture tolérante, conflits, dispositions, libellés,
  vitesse, lissage indépendant des FPS, qualité automatique).
- `npm run test:map-viewer` : navigateur réel (catalogue, recherche, filtres, aperçu, chargement, comptes affichés,
  molette sans défilement de la page, déplacement clavier, diagnostics, isolation, 2D et échelle, niveaux, conflit
  de touches et sauvegarde, affichage mobile, retour à la liste, absence d'erreur JavaScript). La partie 3D est
  ignorée si aucune map n'est convertie localement.

- `npm run test:map-plan` : navigateur réel sur le plan 2D publié (chargement, pixels dessinés, 7 générateurs,
  graine suivante au clavier en moins de 1,5 s, saisie, au hasard, génération brute, emplacements possibles,
  catégories, zoom molette sans défilement, mesure, affichage mobile, retour à l'aperçu, absence d'erreur).
- `tests/map-plan.test.ts` (dans `npm test`) : expansion d'une graine, complétion, règles, sprites, composition,
  couleurs, géométrie de la vue, et cohérence de chaque plan publié avec le code du navigateur.

## Problèmes connus et limites

1. **Mappings** : aucun mapping public pour la 10.3.0 en ligne ; celui de la PTB 10.3.0 est utilisé (exports validés
   contre FModel pour Coal Tower).
2. **Emplacements potentiels** : limités aux catégories suivies ; les points des survivants, du tueur et des objets
   du tueur (`Survivor`, `Killer`, `KillerItem`) sont lus mais pas affichés. Les poids (`Weight`) des candidats sont
   conservés mais aucune probabilité n'est calculée.
3. **Générateurs manquants** (le plus important) : sur 31 des 57 maps, l'export de CUE4Parse place moins de 7
   générateurs (0 ou 1 sur Midwich, Badham, le laboratoire d'Hawkins et Léry ; 3 à 6 ailleurs) alors que les
   emplacements possibles sont bien trouvés (49 sur Midwich). Ces variantes sont signalées (⚠️ dans
   [MAPS.md](MAPS.md), alerte dans l'aperçu et le visualiseur) : leurs distances entre générateurs ne sont pas
   représentatives. Sur Hawkins et Léry, moins de 90 % des objets présents sont reliés à un emplacement (◐).
4. **Résolution de la génération** : les objets `GEN_VARIABLE` / `ActorSpawner` sont résolus par CUE4Parse ;
   le résultat peut différer de la génération du jeu pour une même graine (par exemple 5 générateurs au lieu de 7
   sur `Wrm_Level_01`, graine 1). Les comptes affichés sont ceux de l'export, jamais corrigés. Les casiers incluent les casiers
   d'éditeur (`BP_Editor_Locker`) placés par les tuiles (42 sur Coal Tower et Frm_Barn, positions distinctes).
5. **Éclairage** : les lumières du jeu ne sont pas converties (seul leur nombre est relevé) ; le mode « Ambiance »
   est une approximation, pas l'éclairage original.
6. **Matériaux** : graphes de matériaux Unreal réduits à un modèle PBR ; mélanges par couleur de sommet, décalques
   et opacité stockée dans une texture séparée non reproduits.
7. **Intérieur / extérieur** : heuristique de couverture par la géométrie ; à vérifier map par map.
8. **Limites « BookShelves »** de la table ProceduralMaps : signification non documentée, conservées telles quelles.
9. **Maps sans niveau procédural** dans `TiledMaps/Completed` (Lampkin Lane, `Swp_Mound`) : listées sans variante.
10. **Navigateur** : Échap libère toujours la souris (comportement imposé par le navigateur) ; Ctrl + W ne peut être
   intercepté qu'en plein écran avec verrouillage du clavier (Chromium).
11. **Compression meshopt** : sur certaines maps (`Wrm_Level_01`), l'encodeur meshoptimizer rejette un attribut ;
    la géométrie est alors écrite quantifiée mais non compressée (91 Mo au lieu de ≈ 25 Mo), incident noté dans
    `scene.json` (`failures`).
12. **Mémoire des textures** : en 1024 px, les textures de couleur d'une map dépassent plusieurs centaines de Mo de
    mémoire GPU ; les qualités Faible / Moyen restent en 512 px. Une compression KTX2 (Basis) réduirait ce coût.

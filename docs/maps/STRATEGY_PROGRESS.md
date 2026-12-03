# Suivi — outil d'analyse stratégique des maps

Fichier de reprise : état des phases, décisions, tests, problèmes et prochaines étapes. À mettre à jour à chaque
étape validée.

## Audit initial (2026-12-01)

Existant réutilisé :

- Pipeline : `tools/dbd-extractor` (CUE4Parse, lecture seule) → `.data/maps/raw` (monde USD par graine) →
  `scripts/maps/build-map.mjs` → `.data/maps/web/<Map>/seed-<n>/` (`geometry.glb`, `instances.bin`, `scene.json`).
  57 maps × graines 1 et 2 = 114 variantes. Manifeste versionné `src/data/generated/maps-manifest.json`.
- `scene.json` : objets interactifs (catégorie, position en cm dans le repère USD = Unreal avec Y inversé, lacet,
  niveau, chemin de prim), emplacements potentiels (Blueprints des tuiles), niveaux, grille de tuiles, stats.
- Visualiseur : `src/app/map-viewer/engine.ts` (three.js, BatchedMesh, 2D orthographique, sélection, surbrillance,
  aura), interface `src/features/maps/*`, réglages `src/services/map-viewer-settings.ts`.
- Constantes : `src/data/generated/game-constants.json` + `game-constant-values.ts` (`gameConstant(id)`), version
  10.3.0, fiabilité 1 à 6. Vitesses (survivant 4 m/s, transport 3,68 m/s, tueurs par personnage), franchissements,
  palettes, lutte (16 s), soif de sang, etc.

Manques constatés :

- **Aucune donnée de collision** dans l'export visuel : le monde USD ne contient que les maillages de rendu ; les
  composants de forme (boîtes, capsules, sphères : murs invisibles, bloqueurs) sont ignorés par CUE4Parse
  (`ComponentDto.Create`) ; les profils de collision ne sont pas exportés.
- Dimensions des personnages, hauteur de marche, angle de sol praticable : absents du menu « Constantes ».

## Décisions techniques

| Sujet | Décision | Raison |
| --- | --- | --- |
| Source des obstacles | Nouvelle commande `dbd-extractor export-collision` : même disposition que l'export visuel (`DeadByDaylightMapDto`, même graine), formes de collision du jeu (`BodySetup` : boîtes, sphères, capsules, enveloppes convexes, drapeau « complexe comme simple »), composants de forme, profils de collision par composant (composant → archétypes → défaut de classe C++) | Priorité aux vraies collisions ; murs invisibles inclus ; décor sans collision exclu |
| Qui bloque qui | Profils et canaux lus dans `DefaultEngine.ini` / `BaseEngine.ini` du jeu : un composant bloque un rôle si sa réponse au canal du rôle (`Pawn` pour `SurvivorPawn`, `Slasher` pour `KillerPawn`) est `Block` et si la capsule du rôle bloque son type d'objet | Données réelles : `SlasherBlocker` ne bloque que le tueur, `BlockAllDynamicFoliage` ne bloque personne, `CameraBlocker` n'est pas un obstacle |
| Surfaces praticables | Pente ≤ angle de sol praticable ET réponse `Block` au canal personnalisé `Walkable` (profils `Ground`, `BlockAll`, `WalkableStructure` ; `Structure` = « non walkable structure ») | Déduit des profils et de leurs descriptions dans le .ini (à signaler comme inférence) |
| Représentation | Grille de hauteur multi-niveaux de type Recast (colonnes de 20 cm, intervalles solides, surfaces ouvertes avec hauteur libre, connexions avec marche ≤ hauteur de marche), érosion par le rayon de la capsule de chaque rôle | Les analyses (cartes de chaleur, portées, Dijkstra multi-sources) demandent un champ dense ; un maillage de polygones Detour donnerait des distances grossières entre centres de polygones |
| Recast/Detour (WASM) | Non retenu au runtime | Pas de champ dense, dépendance WASM, requêtes de chemin seulement ; le rasteriseur reprend l'algorithme de Recast (rasterisation de triangles en intervalles, filtrage hauteur libre / marche, érosion) |
| Distances | Graphe 16 directions (cases voisines + sauts de cavalier) : erreur d'anisotropie ≤ 2,7 % ; chemins lissés par visibilité sur la grille (any-angle) | Compromis précision / coût documenté et testé sur scènes connues |
| Code partagé | Moteur en TypeScript pur `src/services/map-analysis/` : compilé par `tsc` pour les tests et le pipeline (`dist/`), importé par Vite dans un Web Worker | Un seul algorithme pour le pipeline, les tests et le navigateur |
| SDK .NET 10 | Installé localement dans `.data/dotnet` (ignoré par Git) | Le système n'a que .NET 8/9 |

## Phases

| Phase | État |
| --- | --- |
| 1. Navigation (collisions, NavMesh, profils, chemins) | **terminée** : scènes de test, Coal Tower validé visuellement et numériquement |
| 2. Outils fondamentaux (règle, portées, lignes de vue, scénario) | **terminée** : vérifiée dans le navigateur |
| 3. Analyses prioritaires (loops, routes de chase, anti-hook, cave, zones mortes) | **terminée** : tests sur données réelles + navigateur |
| 4. Analyses complémentaires (3-gen, patrouille, stats, comparateur, configurations) | **terminée** ; comparateur alimenté par `npm run maps:analysis`, configurations légères démontrées sur Coal Tower (12 graines) |
| 5. Simulation | **terminée** (poursuite standard, 7 plans × 4 comportements, lecture, comparaison) ; pouvoirs non simulés |
| 6. Généralisation, optimisation, production | **terminée** pour les 114 variantes (navigation + analyse), build de production vérifié (worker empaqueté) ; reste : mesures sur configuration modeste |

### État d'avancement détaillé (fin de session du 2026-12-01)

Fichiers ajoutés :

- Extracteur : `tools/dbd-extractor/CollisionCommands.cs` (`export-collision`), `LayoutCommands.cs` (`export-layout`),
  enregistrés dans `Program.cs`.
- Moteur (`src/services/map-analysis/`) : `collision-profiles`, `collision-geometry`, `heightfield`, `nav-graph`,
  `navmesh`, `nav-format`, `pathfinding`, `profiles`, `perk-modifiers`, `scenario`, `visibility`, `session`,
  `operations`, `loops`, `heatmaps`, `chase`, `generators` (3-gen + patrouille), `killer-modules`, `map-stats`,
  `simulation`.
- Navigateur : `src/app/map-analysis/{analysis.worker,client,protocol}.ts`, `src/app/map-viewer/analysis-overlay.ts`,
  `src/features/maps/analysis/{AnalysisPanel,MeasureTool,RangeTool,SightTool,ScenarioEditor,StrategyTools,AdvancedTools}.tsx`,
  `{colors,context,tools}.ts`.
- Pipeline : `scripts/maps/build-nav.mjs`, `build-analysis.mjs`, `analysis-session.mjs`, `layout-stats.mjs`.
- Tests : `tests/map-navigation.test.ts`, `tests/map-analysis.test.ts`, `tests/map-analysis-real.test.ts` ;
  `scripts/verify-map-viewer.mjs` étendu.
- Documentation : `docs/maps/ANALYSIS.md`, ce fichier ; README et HOSTING mis à jour.

Fichiers modifiés : `scripts/maps/build-all.mjs` (collisions + navigation, clés de cache), `build-manifest.mjs`
(`navigation`, `strategy`), `scripts/game-data/constants-catalog.mjs` et `sources.mjs` (constantes de navigation, de
chute et de pouvoirs), `update-game-data.mjs` (SDK local), `src/data/generated/game-constants*` (régénérés),
`src/app/map-viewer/engine.ts` (surcouche, outil actif, point de surface, projection), `src/features/maps/MapViewer.tsx`
(bouton « Analyse »), `maps.css`, `vite.config.ts` (vraie 404), `package.json` (`maps:analysis`, tests),
`tsconfig.json` (exclut `src/features/**/*.ts` de la compilation Node).

Performances mesurées (Coal Tower graine 1, Node, un cœur, machine chargée par le lot en parallèle) :

| Opération | Temps |
| --- | --- |
| Export des collisions | ≈ 50 s |
| Navigation + occultants (`build-nav`) | 3 à 6 s |
| Chargement navigateur (nav.bin + graphes) | < 2 s ; vis.bin ensuite en tâche de fond |
| Règle (3 profils) | ≈ 1 s · loops 1,5 s · anti-crochet 1,5 s · cave 0,15 s · zones mortes 0,8 s |
| Routes de chase | 2,5 s · 3-gen 1,8 s · patrouille 1,4 s · simulation 5 à 6 s |
| Pouvoirs | Infirmière 0,7 s · Chasseuse 0,2 s · Dredge 0,4 s · Montagnard / Fléau ≈ 5 s · Piégeur ≈ 5 s |
| Statistiques complètes | ≈ 14 s (une fois, dans le worker ou par `maps:analysis`) |
| Rendu 3D | 45 FPS mesurés pendant le lot (54 à 60 sans charge) |
| Mémoire du worker | ≈ 50 à 60 Mo (deux graphes de ≈ 300 000 nœuds) |
| Volumes | nav.bin 0,12 Mo, vis.bin 0,45 Mo, nav.json 0,07 Mo par variante |

Objectifs fixés : calculs interactifs < 3 s dans le worker (atteint sauf statistiques, Montagnard, Piégeur et
simulation), rendu ≥ 45 FPS avec surcouche, < 1 Mo de données d'analyse par variante (atteint).

### Fin de session (2026-12-01, soir)

- Lot complet : 114/114 variantes avec collisions, navigation et `analysis.json` (manifeste : `navigation` et
  `strategy` sur les 114). Volumes totaux : nav.bin 24 Mo, vis.bin 61 Mo.
- Échec corrigé : Midwich (`eng_street_*`) — maillage de collision complexe trop gros pour `push(...section.indices)`
  (pile dépassée) → concaténation dans un `Uint32Array`.
- Extracteur avec `export-layout` déployé dans `.data/dbd-extractor-bin`.
- `npm test` : 290 tests, 0 échec. `npm run test:map-viewer` : passe (46 FPS) ; délais de l'analyse portés à 120 s
  (le premier calcul attend vis.bin et peut redémarrer à l'arrivée de la base des compétences).
- Compétences du scénario : résolues dans le panneau (perks.json + survivor-perks.json) et transmises au worker
  (poursuite, transport, survivant), rapport appliqué / non appliqué / introuvable dans l'éditeur.

### Correctifs demandés (2026-12-01, nuit)

- Onglet renommé « Maps » ; page du catalogue défilable (elle défile elle-même, l'application ayant une hauteur fixe
  sur ordinateur) ; tri « Ordre du jeu / Nom / Taille croissante / décroissante » (périmètre moyen des variantes,
  aussi affiché sur chaque carte) ; aperçu réorganisé (chiffres clés + trois tableaux Objets / Dimensions / Distances
  sur toute la largeur), notes `map-stats-note` et `map-procedural-note` supprimées.
- Visualiseur : un seul moteur par visite et cache des variantes (`variant-cache.ts`, préchargement des autres
  graines, géométrie préparée par tranches) → changement de graine ≈ 90 ms de construction ; visite toujours démarrée
  en « Vol » ; `map-warning` et `map-legend-note` retirés de la visite ; légende en tiroir avec languette au bord de
  l'écran et catégories repliables ; touche E (action `captureMouse`) pour capturer la souris, le clic ne la capture
  plus.
- Points de départ survivants / tueur : `TileSpawnPoint` de types `Survivor` / `Killer` (catégories `survivorSpawn`,
  `killerSpawn`, losanges) ; ajoutés aux 114 scènes par `scripts/maps/update-spawn-points.mjs` (clés de cache mises à
  jour, aucune reconversion).
- Mode Marche sur la grille de navigation (`walker.ts`) : collisions du jeu (corrige les portes « à sens unique » dues
  aux rayons sur des faces simples ; le vol avec collisions teste désormais les deux faces), sauts de fenêtres et de
  palettes, palette que l'on fait tomber, destruction par le tueur, chutes et titubement, profils de vitesse du
  registre. Opération `walkData` du worker.
- Fiche d'objet : actions d'état (palettes, générateurs avec pourcentage, crochets, fenêtres, murs, portes) écrites
  dans le scénario, désormais partagé par la vue, le mode Marche et l'analyse (`useMapSession.ts`) ; affichage des
  états (objet retiré, teinte d'état, objets hypothétiques). Version jouable : `playableGeneratorAdditions`.
- Simulation de chase retirée (module, opérations, outil, test). Panneau Analyse : catégorie « Scénario », description
  de l'outil actif, chargement explicite, résumé du scénario avec lien « Modifier », dernier outil mémorisé.
- Classement : fenêtre d'explication du MMR agrandie (portail, ~920 px), explication réécrite et conseils « Quelles
  actions prioriser » (`src/features/statistics/MmrHelp.tsx`).
- Tests : `npm test` 298/298 (nouveau `tests/map-walk.test.ts`, test réel du mode marche sur Coal Tower) ;
  `npm run test:map-viewer` passe (49–55 FPS, mode marche, changement de graine, languette, apparitions).

### Prochaines étapes

1. `layout-stats.mjs` sur d'autres maps (Coal Tower seul calculé, 12 graines).
1. Mode Marche : pas d'animation de chute de la palette (teinte orange à la place) ; hauteur des yeux estimée.
2. Rien n'est commité : à valider par l'utilisateur (ne pas inclure les fichiers de travail listés dans les contraintes).
3. Mesurer sur une configuration modeste ; réduire les calculs > 3 s (Montagnard / Piégeur : sous-échantillonnage,
   statistiques : précalcul servi depuis `analysis.json`).
4. Exclure les volumes `BlinkBlocker` pour l'Infirmière ; trajectoire balistique des hachettes si la gravité est
   trouvée dans les données.

## Journal

- 2026-12-01 — `export-collision` validé sur Coal Tower graine 1 : 3 777 composants (2 138 maillages, 583
  instanciés, 847 boîtes, 126 capsules, 22 sphères, 61 squelettiques), 197 maillages ; 52 s. Profils rencontrés :
  BlockAll, BlockAllDynamicFoliage, NoCollision, Interactable, Custom, CameraBlocker, Structure, BlinkBlocker,
  CharacterBlocker, SlasherBlocker, Ground, WalkableStructure…
- Capsules (Blueprints des personnages, fichiers du jeu) : survivant rayon 45 cm, demi-hauteur 80 cm (profil
  `SurvivorPawn`, accroupi : demi-hauteur 80) ; tueur (base) rayon 50 cm, demi-hauteur 103 cm (profil `KillerPawn`,
  type d'objet `Slasher`). Hauteur de marche et angle de sol non surchargés → valeurs par défaut du moteur (45 cm,
  44,765°).

- Moteur (`src/services/map-analysis/`) : `collision-profiles` (profils .ini), `collision-geometry` (formes → triangles),
  `heightfield` (rasterisation type Recast, drapeau « praticable » suivant l'intervalle qui fournit le sommet),
  `nav-graph` (connexions, chutes à atterrissage hors du rayon, distance aux murs par propagation vectorielle),
  `pathfinding` (Dijkstra / A* 16 directions, multi-sources, sens inverse, liens, obstacles dynamiques, lissage),
  `profiles` (survivant, tueur, transport depuis le registre), `scenario`, `visibility` (lignes de vue),
  `session` + `operations` (API du worker), `nav-format` (nav.bin).
- Pipeline : `scripts/maps/build-nav.mjs` (nav.bin, vis.bin, nav.json : objets dynamiques, liens, ancres, stats) ;
  intégré à `build-all.mjs` (export-collision + navigation, clés de cache `navKey`, option `--skip-nav`).
- Navigateur : worker `src/app/map-analysis/analysis.worker.ts` + `client.ts` (le plus récent gagne par canal),
  surcouche `src/app/map-viewer/analysis-overlay.ts`, panneau `src/features/maps/analysis/*` (bouton « Analyse »).
- Constantes ajoutées au registre : capsules, marche, pente, gravité, courbe de titubement (`navigation.*`,
  `survivor.fall_stagger_*`).

### Problèmes rencontrés

- Boucle des fenêtres : sans la règle de l'Entité (3 sauts en 30 s), toutes les fenêtres semblaient tenables → règle
  ajoutée ; palettes : le tueur contournait indéfiniment → deux politiques simulées, la plus défavorable retenue.
- Palette debout : son volume `BlockAll` fermait l'ouverture une fois élargi du rayon de capsule → non appliqué.
- Emprise des objets dynamiques : une enveloppe convexe par composant (mur de l'Entité aux portes) débordait sur la map
  → une enveloppe par forme de collision.
- Zone hors jeu : la grille élargie autour des portes contient l'extérieur de l'enceinte → masque « zone jouable »
  (portes fermées) utilisé pour rattacher les points et calculer les cartes.
- Lissage des chemins quadratique (simulation 80 s) → lissage glouton linéaire ; simulation 5 à 6 s.
- `vite build` vide `dist/` (moteur compilé du pipeline) → documenté ; relancer `npm run build:data`.
- Observateur placé dans un objet solide (centre d'un générateur) → rattaché au sol praticable le plus proche.

- Boucle infinie : distances Float32 comparées en double (arrondi) → calcul en Float64.
- Chute jamais utilisée : la cellule d'atterrissage contre la paroi était érodée → atterrissage au premier nœud praticable.
- Portes de sortie : la classe « ExitGate » est le bâtiment ; la porte réelle est `BP_*Escape*_C` (levier, vantaux,
  `BP_EscapeBlocker_C`) et la zone de sortie dépasse la grille des tuiles → grille étendue de 8 m autour des objets.
- Composants squelettiques DBD (`DBDSkeletalMeshComponentBudgeted`) : profil natif non lisible → générateurs, casiers,
  coffres, crochets, totems et portes considérés solides (règle de jeu documentée).
- Worker : URL relatives résolues contre le script du worker → URL absolues ; fichiers absents servis comme la page HTML
  → vraie 404 dans le serveur de développement + détection du type de contenu.
- Volume : Coal Tower nav.bin 121 Ko, vis.bin 451 Ko (gzip) ; génération 3 à 6 s par variante + export des collisions
  ≈ 50 s.

## Prochaines étapes

1. Phase 3 : détection et classement des loops, routes de chase, cartes anti-crochet / cave / zones mortes.
2. Phase 4 : 3-gen, patrouille, statistiques avancées, comparateur, configurations légères.
3. Phase 5 : simulateur. Phase 6 : tests navigateur, performances, documentation, production.

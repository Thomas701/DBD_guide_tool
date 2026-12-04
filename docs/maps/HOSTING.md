# Hébergement des fichiers de maps

## Ce qui est publié aujourd'hui

| Élément | Où | Publié avec le site |
| --- | --- | --- |
| Manifeste (`src/data/generated/maps-manifest.json`) : noms, royaumes, statistiques mesurées | dépôt Git | oui (métadonnées) |
| Géométrie, placements, textures (`.data/maps/web`) | disque local | **non** |
| Icônes des maps (`public/map-thumbnails/<map>.webp`, 384 px) | dépôt Git | **oui** (comme les icônes de perks et de killers, validé le 2026-12-04) |
| Exports bruts (`.data/maps/raw`, `maps/`) et archives du jeu | disque local | **non** |
| Navigation et occultants (`nav.bin`, `vis.bin`, `nav.json`) dérivés des collisions du jeu | `.data/maps/web` | **non** (même règle que la géométrie) |
| Collisions brutes (`.data/maps/collision`) et configurations légères (`.data/maps/layouts`) | disque local | **non** |
| Statistiques stratégiques (`analysis.json`) : nombres uniquement, recopiés dans le manifeste (`strategy`) | manifeste | oui (métadonnées) |
| **Plan 2D** (`public/map-plans/<map>/plan.json` + `atlas.png` + `colors.png`) : sprites schématiques dessinés par l'outil, une couleur moyenne par matériau, placements de 1 000 graines pré-générées | dépôt Git | **oui** (validé par le propriétaire du projet le 2026-12-03) |

Sans hôte de fichiers configuré, le site publié affiche la liste des maps, leurs statistiques et le **plan 2D** ; le
visualiseur 3D n'est disponible qu'en développement local (`npm run dev` sert `.data/maps/web` sous `/map-assets/`,
voir `vite.config.ts`).

## Plan 2D publié (ressource de remplacement)

Le plan 2D est la ressource de remplacement prévue ci-dessous, validée pour la publication par le propriétaire du
projet. Il ne contient **aucun modèle, aucune texture, aucune illustration** du jeu :

- `atlas.png` : pour chaque Blueprint, une vue de dessus **dessinée par l'outil** à partir des collisions de
  déplacement (12,5 cm par pixel). Les canaux sont des données (hauteur du sol, hauteur d'obstacle, classe), pas
  des couleurs : le navigateur les colore lui-même (`colorizePlan`). Aucun maillage de rendu n'est publié ;
- `colors.png` (même disposition) : pour chaque pixel de sprite, une **couleur unie** : la teinte moyenne du
  matériau de la surface vue de dessus sous 2 m (moyenne de la plus petite mip de sa texture de couleur, calculée
  localement par l'extracteur, `tools/dbd-extractor/PlanColors.cs`). Aucune texture, aucun motif, aucune
  coordonnée de texture n'est publié : une seule couleur par matériau, demandée par le propriétaire du projet le
  2026-12-04 pour que le plan ressemble à la map et aide à s'y repérer ;
- `plan.json` : identifiants de classes, matrices de placement et choix de chaque graine (tuiles, emplacements
  actifs, objets), plus les emplacements possibles et leur fréquence.

Les icônes des maps (illustrations du jeu, 384 px, ≈ 16 Ko chacune) sont publiées dans `public/map-thumbnails/`, au
même titre que les icônes de perks et de killers du site (validé par le propriétaire du projet le 2026-12-04).
Publication :

```bash
node scripts/maps/build-plan.mjs --all --jobs 4      # export (lecture seule) + plans dans .data/maps/web/<map>/plan
node scripts/maps/publish-plans.mjs                 # copie vers public/map-plans
node scripts/maps/build-manifest.mjs                # résumé + version (hash) de chaque plan dans le manifeste
```

Les URL portent la version (`?v=<hash>`) : le service worker, qui garde les `.png` en cache, ne mélange jamais deux
générations. Volume : ≈ 1 Mo de JSON (≈ 0,25 Mo compressé, GitHub Pages sert le JSON en gzip) + ≈ 0,15 Mo d'atlas par
map, soit ≈ 23 Mo compressés dans Git pour 57 maps.

## Droits : décision préalable

Les modèles, textures et illustrations appartiennent à Behaviour Interactive (et aux ayants droit des chapitres
sous licence). **Aucun de ces fichiers ne doit être déployé publiquement tant que leurs droits de réutilisation
n'ont pas été validés** (accord écrit ou politique de contenu de fans applicable à ce cas précis). Points à faire
valider : diffusion des modèles 3D et textures, des illustrations de maps, et des maps sous licence (Silent Hill,
Resident Evil, Stranger Things, Five Nights at Freddy's…), qui peuvent relever d'autres ayants droit.

En attendant : mode local uniquement, ou ressources de remplacement autorisées (le plan 2D schématique ci-dessus,
dont la diffusion a été validée).

## Activer un hébergement (après validation)

1. Copier `.data/maps/web` (sans `raw`) vers le stockage choisi, en conservant l'arborescence.
2. Servir les fichiers avec CORS autorisant l'origine du site et des en-têtes de cache longs pour `_textures/`
   (noms immuables) et courts pour `scene.json`.
3. Construire le site avec `VITE_MAP_ASSETS_URL=https://…/` (variable GitHub). Sans cette variable, rien n'est chargé.

## Volumes

Mesuré après conversion complète (57 maps, graines 1 et 2, soit 114 variantes) :

| Élément | Taille |
| --- | --- |
| Géométrie + placements d'une variante | 15 à 93 Mo (médiane 28 Mo) |
| Géométrie + placements, toutes variantes | 3,6 Go |
| Textures partagées (512 + 1024 px, 14 988 fichiers) | 1,1 Go |
| **Total à héberger** | **≈ 4,7 Go** |
| Téléchargement d'une visite (qualité Moyen) | ≈ 35 à 110 Mo selon la map |

Navigation (mesurée sur Coal Tower, graine 1) : `nav.bin` 0,12 Mo + `vis.bin` 0,45 Mo + `nav.json` 0,07 Mo (gzip pour les
deux premiers, décompressés dans le navigateur par `DecompressionStream`). Ils ne sont téléchargés qu'à l'ouverture du
panneau « Analyse » (`nav.*`), puis en tâche de fond (`vis.bin`). Les en-têtes de cache peuvent être longs (fichiers
régénérés seulement quand les collisions, la scène ou le moteur changent).

## Estimation des coûts

Tarifs publics de référence (à vérifier au moment du choix), pour ≈ 5 Go stockés :

| Service | Stockage | Sortie (bande passante) | 1 000 visites / mois (≈ 50 Go) | 20 000 visites / mois (≈ 1 To) |
| --- | --- | --- | --- | --- |
| Cloudflare R2 (+ CDN Cloudflare) | 0,015 $/Go/mois (10 Go gratuits) | gratuite | ≈ 0 $ | ≈ 0 $ (+ requêtes : 0,36 $/million de lectures, 10 M gratuites) |
| AWS S3 seul | 0,023 $/Go/mois | 0,09 $/Go au-delà de 100 Go gratuits | ≈ 0,12 $ | ≈ 80 $ |
| AWS S3 + CloudFront | 0,023 $/Go/mois | 1 To/mois gratuit puis ≈ 0,085 $/Go | ≈ 0,12 $ | ≈ 0 à 5 $ |
| Bunny CDN + Storage | 0,01 $/Go/mois | ≈ 0,01 $/Go (Europe / Amérique du Nord) | ≈ 0,55 $ | ≈ 10 $ |
| GitHub Pages | limite de 1 Go par site, 100 Go/mois indicatifs | — | inadapté | inadapté |

Recommandation : **Cloudflare R2** derrière le CDN Cloudflare (pas de frais de sortie, coût quasi nul pour ce volume),
une fois les droits validés. Réduire encore le volume : textures KTX2 (Basis Universal) et chargement des textures
1024 px uniquement en qualité Élevé / Ultra (déjà le cas).

# Données du jeu : extraction, constantes et mises à jour

Ce dossier documente le pipeline qui alimente le menu **Constantes**, le calculateur de builds et l'assistant à partir des fichiers de Dead by Daylight.

- [MMR_RESEARCH_10.3.0.md](MMR_RESEARCH_10.3.0.md) : recherche sur le MMR officiel et comparaison avec le MMR du site.
- [CONSTANTS_AUDIT_10.3.0.md](CONSTANTS_AUDIT_10.3.0.md) : audit du menu, corrections, ajouts, anciennes et nouvelles valeurs.

## Principes

- **Lecture seule.** Les archives du jeu (`.pak`, `.utoc`, `.ucas`) sont seulement lues. Rien n'est écrit dans le dossier du jeu. Aucune interaction avec le processus, Easy Anti-Cheat, les serveurs ou les comptes ; l'exécutable n'est pas analysé.
- **Aucune redistribution.** Les exports JSON bruts, les snapshots et les mappings restent dans `.data/` (ignoré par git). Seules des valeurs numériques normalisées et leur provenance (chemin de ressource, nom de ligne) sont publiées dans `src/data/generated/`.
- **Aucune clé dans le dépôt.** La clé AES est lue dans les réglages de FModel (`%APPDATA%\FModel\AppSettings.json`) ou dans la variable `DBD_AES_KEY`.
- **Le site ne dépend pas de FModel.** Le pipeline tourne sur un poste de développement ; la production ne sert que les fichiers générés.
- **Validation humaine.** Une valeur modifiée par une mise à jour du jeu n'est publiée qu'après lecture du rapport de revue et l'option `--approve`.

## Outils évalués

| Outil | État (30/11/2026) | Verdict |
|---|---|---|
| [FModel](https://github.com/4sval/FModel) 4.4.4 (GPL-3.0) | Maintenu (commit du jour) | Interface graphique, sans ligne de commande. Utile pour explorer, inadapté à l'automatisation. Ses réglages (clé AES, mappings, bibliothèques natives) sont réutilisés |
| [CUE4Parse](https://github.com/FabianFG/CUE4Parse) (Apache-2.0) | Maintenu ; paquet NuGet mensuel `1.2.2.202611` | **Retenu** : la bibliothèque qu'utilise FModel, pilotable en script. Nécessite .NET 10 |
| [FModel-DbdMappings](https://github.com/Masusder/FModel-DbdMappings) (MIT) | Maintenu ; dernier mapping : `10.3.0_ptb` | **Retenu** pour les `.usmap`. Pas encore de mapping 10.3.0 live (voir les limites) |
| [UEParser](https://github.com/Masusder/UEParser) | **Archivé** depuis février 2025 | Écarté : non maintenu |
| [fmodel-mcp](https://github.com/plu1337/fmodel-mcp) (GPL-3.0) | Projet personnel, 13 étoiles, dernier commit en septembre 2026 | Écarté : serveur MCP orienté exploration interactive. Il ajoute une dépendance GPL sans bénéfice pour un pipeline reproductible |

## Composants

| Fichier | Rôle |
|---|---|
| `tools/dbd-extractor/` | CLI .NET 10 sur CUE4Parse : `info` (version installée), `list`, `export` (JSON par package et `.ini` bruts), `types` (types réfléchis des mappings) |
| `scripts/game-data/sources.mjs` | Liste explicite des ressources lues (filtre d'export, assets dont les propriétés sont aplaties) |
| `scripts/game-data/collect-game-data.mjs` | Normalise un export en `snapshot.json` : tunables, propriétés de Blueprints, surcharges de mode, personnages, barème MMRScore |
| `scripts/game-data/constants-catalog.mjs` | Catalogue des constantes : liaison à la source, unité, description, conditions, fiabilité, ancienne valeur |
| `scripts/game-data/generated-catalogs.mjs` | Entrées générées : tueurs (vitesse, %, rayon de terreur) et barème des emblèmes |
| `scripts/game-data/build-constants.mjs` | Résolution, rapport de revue, publication (`--apply --approve`) |
| `scripts/game-data/diff-snapshots.mjs` | Différences de tunables entre deux versions |
| `scripts/game-data/update-game-data.mjs` | Orchestrateur des étapes 1 à 7 |
| `scripts/game-data/render-audit.mjs` | Régénère les annexes de l'audit |
| `src/data/game-constants.ts` | Types, recherche, regroupement et `gameConstant(id)` typé |

## Prérequis

1. FModel configuré une fois pour le dossier du jeu (clé AES et mappings Masusder), comme c'est déjà le cas.
2. SDK .NET 10 (installation locale possible sans droits administrateur) :

   ```powershell
   Invoke-WebRequest https://dot.net/v1/dotnet-install.ps1 -OutFile $env:TEMP\dotnet-install.ps1
   & $env:TEMP\dotnet-install.ps1 -Channel 10.0 -InstallDir $env:LOCALAPPDATA\Microsoft\dotnet10 -NoPath
   ```

3. Compilation de l'extracteur (sortie dans `.data/dbd-extractor-bin`) :

   ```bash
   DOTNET="$LOCALAPPDATA/Microsoft/dotnet10/dotnet.exe" npm run game-data:update -- --build-extractor
   ```

Variables reconnues :
- `DBD_GAME_DIR` (par défaut `T:\Programme_File\DeadByDaylight`) ;
- `FMODEL_DATA_DIR` (par défaut `maps/.data`, où FModel a téléchargé Oodle et les mappings) ;
- `DBD_MAPPINGS` ;
- `DBD_AES_KEY` ;
- `DOTNET`.

## Procédure après une mise à jour du jeu

```bash
npm run game-data:update                    # 1 à 6 : aucune modification du site
# lire .data/game-extract/<version>/constants-review.md
#      .data/game-extract/<version>/diff-from-<précédente>.md
npm run game-data:update -- --skip-export --apply --approve   # 7 : publication après validation
node scripts/game-data/render-audit.mjs     # met à jour les annexes de l'audit
npm test
```

Étapes :

1. **Version installée** : lue dans le manifeste Epic (`AppVersionString`, ex. `DBD_Waffle_REL_EGS_Shipping_7_3993125_10.3.0.5`).
2. **Mappings** : sélection dans l'index Masusder de la version exacte (live ou PTB), téléchargement dans `.data/mappings/`. S'il n'existe que le PTB, un avertissement est affiché.
3. **Export** des packages listés dans `sources.mjs` (environ 6 400, en 15 s), plus les types réfléchis. Les échecs de lecture sont comptés dans `_export-report.json`.
4. **Snapshot** : environ 9 400 valeurs normalisées, avec signalement des identifiants ambigus et des DataTables vides.
5. **Comparaison** avec la version précédente présente dans `.data/game-extract/` : valeurs ajoutées, supprimées et modifiées.
6. **Revue** : chaque constante est résolue. Une liaison cassée (ligne renommée ou supprimée) arrête le processus avec la liste des erreurs. Le rapport liste les valeurs modifiées par rapport au registre publié, les corrections, les conflits et les ajouts.
7. **Publication** (`--apply`, plus `--approve` si des valeurs changent) : `game-constants.json`, `game-constant-values.ts` et `game-constants.md`.

### Ajouter ou modifier une constante

1. Trouver la ligne dans `.data/game-extract/<version>/snapshot.json` (champ `tunables` : `table`, `row`, `value`, `description`). Si la valeur est dans un Blueprint, ajouter son chemin à `PROPERTY_ASSETS` dans `sources.mjs`.
2. Ajouter l'entrée au catalogue avec `game("Table::Ligne", { transform: "cmToM" | "ratioToPercent" | ... })`. Ajouter `confirmedBy` si une note de patch officielle la confirme, `status: "conflict"` et `crossCheck` si des sources divergent.
3. Lancer `npm run game-data:build -- --snapshot .data/game-extract/<version>/snapshot.json --apply --approve`, puis `npm test`.

Une valeur communautaire ou une estimation du site doit utiliser `community(...)` ou `site(...)`, jamais `game(...)`.

## Tests

`npm run test:game-data` (également inclus dans `npm test`) couvre :
- l'extraction ;
- l'aplatissement des modificateurs ;
- le décodage MMRScore ;
- les conversions d'unités ;
- les valeurs dérivées ;
- la détection des liaisons cassées ;
- le choix des mappings ;
- la revue et la comparaison ;
- la cohérence du registre publié (identifiants uniques, unités, conflits documentés, modules générés identiques au JSON) ;
- la recherche du menu ;
- le branchement de `GLOBAL_MECHANICS` sur le registre.

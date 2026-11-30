# dbd-extractor

CLI en lecture seule au-dessus de [CUE4Parse](https://github.com/FabianFG/CUE4Parse) pour lire les ressources de Dead by Daylight (Epic Games Store). Utilisée par `scripts/game-data/update-game-data.mjs` ; voir `docs/game-data/README.md`.

```bash
dotnet build tools/dbd-extractor/DbdExtractor.csproj -c Release -o .data/dbd-extractor-bin   # SDK .NET 10
.data/dbd-extractor-bin/dbd-extractor info   --fmodel-data maps/.data
.data/dbd-extractor-bin/dbd-extractor list   --fmodel-data maps/.data --out files.txt [--filter <regex>]
.data/dbd-extractor-bin/dbd-extractor export --fmodel-data maps/.data --out <dossier> --filter <regex> | --paths-file <fichier>
.data/dbd-extractor-bin/dbd-extractor types  --fmodel-data maps/.data --out types.json
```

Options communes :
- `--game <dossier>` (ou `DBD_GAME_DIR`) ;
- `--mappings <fichier.usmap>` (ou `DBD_MAPPINGS`, sinon le plus récent de `<fmodel-data>/mappings`) ;
- `--aes <0x…>` (ou `DBD_AES_KEY`, sinon lue dans les réglages de FModel) ;
- `--fmodel-data <dossier>` (bibliothèques Oodle et zlib-ng téléchargées par FModel).

L'outil n'écrit jamais dans le dossier du jeu. La version de CUE4Parse est épinglée : en cas d'échec de lecture après une mise à jour, mettre à jour CUE4Parse et les mappings ensemble.

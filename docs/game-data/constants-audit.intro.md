# Audit du menu « Constantes » — Dead by Daylight 10.3.0

Audit du 30 novembre 2026. Client analysé : `DBD_Waffle_REL_EGS_Shipping_7_3993125_10.3.0.5` (Epic Games Store, PC). Les annexes sont générées par `node scripts/game-data/render-audit.mjs` à partir de `src/data/generated/game-constants.json`.

## 1. État avant l'audit

| Élément | Constat |
|---|---|
| Source affichée | `statistiques_fixe.txt` : document Markdown de 481 lignes, 16 sections, environ 110 valeurs, analysé à l'exécution par `App.tsx` |
| Sources citées | Uniquement le wiki communautaire ; les notes `[1]`…`[19]` étaient orphelines (aucun lien) |
| Version de référence | Aucune |
| Doublons | Les mêmes valeurs étaient **codées en dur une seconde fois** dans `src/data/global-mechanics.ts` (calculateur de builds, effets de perks, sélecteur de tueur) |
| Données personnalisées | Estimations du site (poursuites abandonnées, aveuglements, Réparateur) mêlées aux constantes du jeu |
| Contenu non destiné aux joueurs | Sections « Les stats qu'il ne faut PAS mettre en global » et « Structure que je te conseillerais » (conseils de conception de base de données) |
| Fiabilité | Ni niveau de confiance, ni distinction entre valeur mesurée, valeur dérivée et estimation |

## 2. Nouvelle architecture

- **Catalogue** `scripts/game-data/constants-catalog.mjs` : chaque constante déclare sa source :
  - `game("Table::Ligne")` : fichiers du jeu, avec conversion d'unité ;
  - `official` : valeur officielle ;
  - `community` : wiki ;
  - `site` : estimation du site ;
  - `derived` : formule.
  Les vitesses et rayons de terreur des tueurs, ainsi que le barème des emblèmes, sont générés automatiquement (`generated-catalogs.mjs`).
- **Registre généré** `src/data/generated/game-constants.json` : 465 constantes, chargé à la demande par le menu (30 ko gzip).
- **Module de valeurs** `src/data/generated/game-constant-values.ts` : `GLOBAL_MECHANICS` lit désormais toutes ses valeurs dans ce module, et un identifiant renommé provoque une erreur de compilation.
- **Texte de l'assistant** `src/data/generated/game-constants.md` : remplace `statistiques_fixe.txt` comme contexte de l'assistant de builds.
- **Menu** `src/features/constants/ConstantsView.tsx` :
  - filtres par catégorie ;
  - recherche insensible aux accents (valeurs « 4,6 », noms anglais, chemins de fichiers) ;
  - filtre « données incertaines » ;
  - détail dépliable (description, conditions, exceptions, fichier, valeur brute, description développeur, formule, confirmation officielle, ancienne valeur) ;
  - version du jeu affichée ;
  - guide de lecture conservé.

## 3. Résultats

### 3.1. Valeurs corrigées

| Constante | Avant | Après | Justification |
|---|---:|---:|---|
| Vitesse de la Nurse | 3,8 m/s | **3,85 m/s** (96,25 %) | `K04/Data/Game/NurseTunableDB::MaxWalkSpeed` = 385 cm/s. Corrigé aussi dans `source.txt`, puis `killers.json` (calculateur) |
| Portée sonore d'un coffre | 20 m | 20 m **+ 48 m** | Les 20 m ne figurent pas dans les fichiers. `LoudNoiseRange_Chest` = 48 m décrit probablement une autre notification. Les deux valeurs sont affichées, en désaccord documenté |
| Ramassage d'un survivant (calculateur) | 3 s (estimé) | **2,7 s** | `Characters/Campers/Blueprints/Interactions/Pickup::InteractionTime` |
| Épuisement « 40 s » (calculateur) | 40 s | non applicable | Aucune durée par défaut n'existe ; chaque perk fixe la sienne. Le calculateur garde 40 s, marquée comme référence approximative |
| Chance d'auto-décrochage | « 4 % » | 4 %, **sous conditions** | Prévention « Going Next » (9.0.0) : seulement s'il reste 2 survivants, ou avec un effet de chance |
| Protections après décrochage | « 10 s » | Endurance 10 s, Hâte 10 % pendant 10 s, **Insaisissable 10 s** | Confirmé par la 10.1.0. L'Insaisissable ne s'applique plus une fois les générateurs alimentés. La variante de 20 s des fichiers n'a jamais été publiée |

### 3.2. Valeurs confirmées par les fichiers

Toutes les autres valeurs numériques de l'ancien menu ont été retrouvées identiques dans les fichiers ou déduites exactement :
- course, marche, accroupi, rampement, accélération, durée du sprint après coup et intensité (+65 % → 6,6 m/s) ;
- chutes (courbe `DropStaggerDuration`) ;
- transport ; récupérations après attaque ; paliers et bonus de Soif de sang (`BloodlustSpeedCurve`) ;
- générateurs : charges, pénalités coopératives, coup de pied = 1,2 s de charge + 0,6 s de sortie, 5 %, régression, limite de 8, tests d'habileté ;
- soins : tests, récupération au sol (16 × 95 % / 0,5 = 30,4 s), saignement, raccommodage, Blessure profonde ;
- crochets ; palettes et murs (2,34 s), fenêtre du tueur (1,7 s), étourdissement (2 s) ; casiers (2,333 s) ;
- totems, lampes, trousses (24 charges, +35/40/45/50 %), boîtes à outils, porte (20 s), trappe (2,5 s), effondrement.

Les détails figurent dans l'annexe A.

### 3.3. Valeurs restées communautaires (non trouvées dans les fichiers)

- Sauts des survivants (0,5 / 0,9 / 1,5 s ; palette 1,1 / 2 s) : les définitions d'interaction des fichiers (1,0 s, 0,7 s, 1,05 s) ne découpent pas le saut comme les mesures communautaires.
- Marques de griffures et flaques de sang.
- Portée de la fente.
- Extinction d'un Boon ; ramasser et poser un objet.
- Nombres de coffres et de totems : la génération de carte n'est pas sérialisée côté client.
- Coût en charges d'un sabotage.

### 3.4. Désaccords documentés (aucune valeur choisie arbitrairement)

| Constante | Valeurs | Origine du désaccord |
|---|---|---|
| Rampement, vitesse finale | 1,05 m/s (wiki) / aucune accélération (fichiers, notes 9.3.0) | Fonction testée en PTB puis retirée |
| Échec d'auto-décrochage | 23,4 s (fichiers) / 20 s (wiki) | Aucune source officielle |
| Portée sonore du coffre | 20 m (wiki) / 48 m (bruit fort, fichiers) | Mesures probablement différentes |
| Charges des clés | Tables 6 / 5 / 6 contre Blueprints 10 / 5 / 30 | Refonte des clés en 9.1.0, non documentée |
| Plafond par catégorie de points de sang | 10 000 (`ScoreCategoriesDB`, officiel 6.1.0) / 8 000 (`ScoreCategoryMax`) | Ancienne valeur restée dans les tunables (affichée comme inactive) |

### 3.5. Fonctions présentes dans les fichiers mais inactives en ligne

Mécaniques anti-tunnel (crochets uniques, statut masqué, pénalité de sacrifice précoce), anti-slug (se relever seul après 120 s) et protection étendue après décrochage (20 s). Elles sont désactivées par des `KillSwitch_* = 1`, testées en PTB 9.2.0 / 9.3.0 et retirées en 9.3.0 live. Elles sont affichées avec le badge « Inactif en ligne » pour éviter toute confusion.

### 3.6. Ajouts

219 constantes ajoutées (annexe C), notamment :
- vitesse, pourcentage et rayon de terreur des **45 tueurs**, y compris The Shape et The Cenobite, absents du catalogue du site ;
- règles de poursuite (distances, angle, perte de vue) ;
- blocage des fenêtres par l'Entité (3 sauts, 30 s) ;
- phase de lutte, anti-camp et Going Next ;
- trousses, boîtes à outils, lampes, cartes et clés, valeur par valeur ;
- perception (champs de vision, corbeaux d'inactivité) ;
- plafonds de points de sang ;
- paramètres client de matchmaking et de déconnexion ;
- le barème complet du **MMRScore** des emblèmes.

### 3.7. Éléments retirés

`statistiques_fixe.txt` a été supprimé : tout son contenu destiné aux joueurs est repris dans le registre (valeurs, estimations du site, guide de lecture). Seules les deux sections de conseils de conception (§ 1) n'ont pas été reprises.

## 4. Utilisation des constantes dans le site

| Fonction | Usage |
|---|---|
| Calculateur de builds (`build-calculator.ts`, `ANALYZABLE_STATS`) | Via `GLOBAL_MECHANICS`, entièrement alimenté par le registre |
| Effets des perks (`perk-effect-overrides.ts`, `survivor-perk-effects.ts`) | Via `GLOBAL_MECHANICS` |
| Sélecteur de tueur | Vitesses des survivants via `GLOBAL_MECHANICS` |
| Assistant de builds | `game-constants.md` (valeurs, fiabilité, guide) |
| Catalogue des tueurs (`killers.json`) | Toujours importé depuis `source.txt`. Le registre signale les écarts (`previous`) ; seule la Nurse différait |

## 5. Limites connues

- **Mappings PTB** : aucun mapping 10.3.0 « live » n'était publié. Les 6 411 packages ont été lus sans erreur, mais une structure modifiée entre PTB et live peut mal se lire. Le pipeline le signale et choisira automatiquement les mappings live dès leur publication.
- **Tables chargées à l'exécution** : 2 258 DataTables, dont `ItemDB`, `ItemAddonDB` et `CustomizationItemDB`, n'ont aucune ligne dans le client. Leur contenu est chargé à l'exécution par le plugin BhvrData (`BhvrDataDynamicRuntimeDataRegistrySource`). Les noms d'objets ne peuvent donc pas être lus dans les fichiers : la correspondance `BP_Medkit_00x` → nom repose sur les bonus officiels de la 6.7.0.
- **Génération de carte** : `ProceduralMaps` fournit par carte une distance minimale et un nombre min/max de crochets et de palettes. Ces données ne sont pas encore intégrées au menu, car les identifiants de cartes n'ont pas été rapprochés des noms affichés. Le nombre de générateurs (`GeneratorCount = -1`), de coffres et de totems, ainsi que la règle d'apparition de la trappe, ne sont pas sérialisés.
- **Valeurs côté serveur** : toute valeur des fichiers peut être remplacée à distance. La mention « + officiel » indique une confirmation par les notes de patch.

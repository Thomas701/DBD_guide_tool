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

## Annexe A — Anciennes et nouvelles valeurs (constantes déjà présentes)

| Catégorie | Constante | Ancienne | Nouvelle | Source | Fiab. | Remarque |
|---|---|---:|---:|---|:-:|---|
| Déplacements | Course | 4 | 4 m/s | Fichiers | 1 |  |
| Déplacements | Marche | 2,26 | 2,26 m/s | Fichiers | 1 |  |
| Déplacements | Accroupi | 1,13 | 1,13 m/s | Fichiers | 1 |  |
| Déplacements | Rampement au sol | 0,7 | 0,7 m/s | Fichiers | 1 |  |
| Déplacements | Rampement au sol, vitesse finale | 1,05 | 1,05 m/s | Wiki | 5 | désaccord |
| Déplacements | Sprint après avoir été touché | 6,6 | 6,6 m/s | Dérivée | 4 |  |
| Déplacements | Durée du sprint après coup | 1,8 | 1,8 s | Fichiers + officiel | 1 |  |
| Déplacements | Accélération | 10 | 10 m/s² | Fichiers | 1 |  |
| Déplacements | Titubement minimal après une chute | 0,5 | 0,5 s | Fichiers | 1 |  |
| Déplacements | Titubement maximal après une chute | 2 | 2 s | Fichiers | 1 |  |
| Déplacements | Hauteur donnant le titubement maximal | 5 | 5 m | Fichiers | 1 |  |
| Déplacements | Vitesse en transportant un survivant | 3,68 | 3,68 m/s | Fichiers | 1 |  |
| Tueurs | Récupération après coup réussi | 2,7 | 2,7 s | Fichiers | 1 |  |
| Tueurs | Récupération après coup raté | 1,5 | 1,5 s | Fichiers | 1 |  |
| Tueurs | Récupération après coup contre un obstacle | 1,5 | 1,5 s | Fichiers | 1 |  |
| Tueurs | Portée approximative d'une fente complète | 6 | 6 m | Wiki | 5 | à vérifier |
| Tueurs | Soif de sang I : temps de poursuite | 15 | 15 s | Fichiers + officiel | 1 |  |
| Tueurs | Soif de sang II : temps de poursuite | 25 | 25 s | Fichiers + officiel | 1 |  |
| Tueurs | Soif de sang III : temps de poursuite | 35 | 35 s | Fichiers + officiel | 1 |  |
| Tueurs | Bonus de vitesse, palier I | 0,2 | 0,2 m/s | Fichiers | 1 |  |
| Tueurs | Bonus de vitesse, palier II | 0,4 | 0,4 m/s | Fichiers | 1 |  |
| Tueurs | Bonus de vitesse, palier III | 0,6 | 0,6 m/s | Fichiers | 1 |  |
| Générateurs | Générateurs présents (1v4) | 7 | 7 générateurs | Officiel | 3 |  |
| Générateurs | Générateurs à réparer (1v4) | 5 | 5 générateurs | Officiel | 3 |  |
| Générateurs | Charges nécessaires | 90 | 90 charges | Fichiers | 1 |  |
| Générateurs | Vitesse de réparation d'un survivant | 1 | 1 charges/s | Site | 4 |  |
| Générateurs | Pénalité d'efficacité à 2 réparateurs | -15 | -15 % | Fichiers | 1 |  |
| Générateurs | Pénalité d'efficacité à 3 réparateurs | -30 | -30 % | Fichiers | 1 |  |
| Générateurs | Pénalité d'efficacité à 4 réparateurs | -45 | -45 % | Fichiers | 1 |  |
| Générateurs | Temps à 1 survivant | 90 | 90 s | Dérivée | 4 |  |
| Générateurs | Temps à 2 survivants | 52,94 | 52,941 s | Dérivée | 4 |  |
| Générateurs | Temps à 3 survivants | 42,86 | 42,857 s | Dérivée | 4 |  |
| Générateurs | Temps à 4 survivants | 40,91 | 40,909 s | Dérivée | 4 |  |
| Générateurs | Durée d'un coup de pied (endommager) | 1,8 | 1,8 s | Dérivée + officiel | 4 |  |
| Générateurs | Régression immédiate après un coup de pied | 5 | 5 % de progression | Fichiers + officiel | 1 |  |
| Générateurs | Régression passive | 0,25 | 0,25 charges/s | Fichiers | 1 |  |
| Générateurs | Limite d'événements de régression | 8 | 8 événements | Fichiers + officiel | 1 |  |
| Générateurs | Probabilité sans boîte à outils | 8 | 8 %/s | Fichiers | 1 |  |
| Générateurs | Probabilité avec boîte à outils | 40 | 40 %/s | Fichiers | 1 |  |
| Générateurs | Zone Excellent | 3 | 3 % du cadran | Fichiers | 1 |  |
| Générateurs | Zone Bon | 13 | 13 % du cadran | Fichiers | 1 |  |
| Générateurs | Durée du test | 1,1 | 1,1 s | Fichiers | 1 |  |
| Générateurs | Bonus d'un Excellent | 1 | 1 % de progression | Fichiers | 1 |  |
| Générateurs | Échec : progression retirée | 10 | 10 % de progression | Fichiers | 1 |  |
| Générateurs | Échec : blocage de la réparation | 3 | 3 s | Fichiers | 1 |  |
| Soins et blessures | Charges pour un état de santé | 16 | 16 charges | Fichiers | 1 |  |
| Soins et blessures | Vitesse de soin normale | 1 | 1 charges/s | Site | 4 |  |
| Soins et blessures | Soigner un survivant blessé | 16 | 16 s | Dérivée | 4 |  |
| Soins et blessures | Limite de récupération autonome | 95 | 95 % de la jauge | Fichiers | 1 |  |
| Soins et blessures | Récupération au sol jusqu'à la limite | 30,4 | 30,4 s | Dérivée | 4 |  |
| Soins et blessures | Temps avant de mourir au sol | 240 | 240 s | Fichiers | 1 |  |
| Soins et blessures | Raccommodage seul | 10 | 10 s | Fichiers | 1 |  |
| Soins et blessures | Raccommodage par un allié | 6 | 6 s | Fichiers | 1 |  |
| Soins et blessures | Blessure profonde : durée de base | 20 | 20 s | Fichiers | 1 |  |
| Soins et blessures | Probabilité, soin d'un allié | 15 | 15 %/s | Fichiers | 1 |  |
| Soins et blessures | Probabilité, auto-soin avec trousse | 12,5 | 12,5 %/s | Fichiers | 1 |  |
| Soins et blessures | Probabilité, auto-soin via perk | 10,5 | 10,5 %/s | Fichiers | 1 |  |
| Soins et blessures | Zone Excellent | 3 | 3 % du cadran | Fichiers | 1 |  |
| Soins et blessures | Zone Bon | 15 | 15 % du cadran | Fichiers | 1 |  |
| Soins et blessures | Bonus d'un Excellent | 3 | 3 % de progression | Fichiers | 1 |  |
| Soins et blessures | Échec : progression retirée | 10 | 10 % de progression | Fichiers | 1 |  |
| Soins et blessures | Échec : blocage du soin | 3 | 3 s | Fichiers | 1 |  |
| Effets de statut | Mutilé : vitesse de soin | -20 | -20 % | Fichiers | 1 |  |
| Effets de statut | Mutilé : allongement du soin | 25 | 25 % | Dérivée | 4 |  |
| Effets de statut | Hémorragie : régression en % d'un état de santé | 7 | 7 %/s | Dérivée | 4 |  |
| Effets de statut | Entravé (Hindered) : malus par défaut | -3 | -3 % | Fichiers | 1 |  |
| Effets de statut | Exposition continue nécessaire pour aveugler | 1 | 1 s | Fichiers | 1 |  |
| Crochets et sacrifices | Temps pour se libérer en gigotant | 16 | 16 s | Fichiers | 1 |  |
| Crochets et sacrifices | Progression de gigotement conservée si le tueur lâche | 25 | 25 % | Fichiers | 2 |  |
| Crochets et sacrifices | Accrocher un survivant | 1,5 | 1,5 s | Fichiers | 1 |  |
| Crochets et sacrifices | Décrocher un allié | 1 | 1 s | Fichiers | 1 |  |
| Crochets et sacrifices | Tentative d'auto-décrochage | 1,5 | 1,5 s | Fichiers | 1 |  |
| Crochets et sacrifices | Chance d'auto-décrochage | 4 | 4 % | Fichiers | 1 |  |
| Crochets et sacrifices | Temps total avant sacrifice | 140 | 140 s | Fichiers + officiel | 1 |  |
| Crochets et sacrifices | Durée d'une phase de crochet | 70 | 70 s | Dérivée | 4 |  |
| Crochets et sacrifices | Saboter un crochet | 3 | 3 s | Fichiers | 1 |  |
| Crochets et sacrifices | Réparation d'un crochet saboté | 30 | 30 s | Fichiers | 1 |  |
| Crochets et sacrifices | Réapparition d'un crochet après sacrifice | 60 | 60 s | Fichiers | 1 |  |
| Crochets et sacrifices | Charges de boîte consommées | 6 | 6 charges | Wiki | 5 | à vérifier |
| Crochets et sacrifices | Fenêtre d'un décrochage « sûr » | 15 | 15 s | Fichiers | 1 |  |
| Crochets et sacrifices | Endurance après décrochage | 10 | 10 s | Fichiers + officiel | 1 |  |
| Crochets et sacrifices | Hâte après décrochage | 10 | 10 % | Fichiers + officiel | 1 |  |
| Crochets et sacrifices | Durée de la Hâte après décrochage | 10 | 10 s | Fichiers + officiel | 1 |  |
| Crochets et sacrifices | Insaisissable (Elusive) après décrochage | 10 | 10 s | Fichiers + officiel | 1 |  |
| Poursuites et interactions | Saut rapide (survivant) | 0,5 | 0,5 s | Wiki | 5 |  |
| Poursuites et interactions | Saut moyen (survivant) | 0,9 | 0,9 s | Wiki | 5 |  |
| Poursuites et interactions | Saut lent (survivant) | 1,5 | 1,5 s | Wiki | 5 |  |
| Poursuites et interactions | Franchissement par le tueur | 1,7 | 1,7 s | Fichiers | 1 |  |
| Poursuites et interactions | Saut rapide d'une palette | 1,1 | 1,1 s | Wiki | 5 |  |
| Poursuites et interactions | Saut lent d'une palette | 2 | 2 s | Wiki | 5 |  |
| Poursuites et interactions | Destruction d'une palette | 2,34 | 2,34 s | Fichiers + officiel | 1 |  |
| Poursuites et interactions | Destruction d'un mur cassable | 2,34 | 2,34 s | Fichiers + officiel | 1 |  |
| Poursuites et interactions | Étourdissement par palette | 2 | 2 s | Fichiers | 1 |  |
| Poursuites et interactions | Fouille d'un casier vide (tueur) | 2,333 | 2,333 s | Fichiers | 1 |  |
| Objets et coffres | Ouvrir un coffre | 8 | 8 s | Fichiers + officiel | 1 |  |
| Objets et coffres | Coffres présents par défaut | 3 | 3 coffres | Wiki | 5 | à vérifier |
| Objets et coffres | Portée sonore de l'ouverture | 20 | 20 m | Wiki | 5 | désaccord |
| Objets et coffres | Ramasser un objet au sol | 1 | 1 s | Wiki | 5 |  |
| Objets et coffres | Poser un objet | 1 | 1 s | Wiki | 5 |  |
| Objets et coffres | Portée du faisceau | 10 | 10 m | Fichiers | 1 |  |
| Objets et coffres | Angle du faisceau | 20 | 20 ° | Fichiers | 1 |  |
| Objets et coffres | Exposition nécessaire pour aveugler | 1 | 1 s | Fichiers | 1 |  |
| Objets et coffres | Durée d'aveuglement | 2 | 2 s | Fichiers | 1 |  |
| Portes, trappe et fin de partie | Ouvrir la trappe avec une clé | 2,5 | 2,5 s | Fichiers | 1 |  |
| Totems | Purifier un totem (passif ou ensorcelé) | 14 | 14 s | Fichiers | 1 |  |
| Totems | Bénir un totem passif | 14 | 14 s | Fichiers | 1 |  |
| Totems | Bénir un totem ensorcelé | 28 | 28 s | Dérivée | 4 |  |
| Totems | Tueur : éteindre un Boon | 1 | 1 s | Wiki | 5 |  |
| Totems | Totems par partie | 5 | 5 totems | Wiki | 5 | à vérifier |
| Portes, trappe et fin de partie | Survivant : ouvrir une porte | 20 | 20 s | Fichiers | 1 |  |
| Portes, trappe et fin de partie | Tueur : ouvrir une porte | 0,75 | 0,75 s | Fichiers | 1 |  |
| Portes, trappe et fin de partie | Durée de l'effondrement | 120 | 120 s | Fichiers | 1 |  |
| Portes, trappe et fin de partie | Durée maximale si le chronomètre reste ralenti | 240 | 240 s | Dérivée | 4 |  |
| Traque et perception | Durée des marques de griffures | 10 | 10 s | Wiki | 5 |  |
| Traque et perception | Temps pour atteindre la luminosité maximale | 1 | 1 s | Wiki | 5 |  |
| Traque et perception | Pleine luminosité | 8 | 8 s | Wiki | 5 |  |
| Traque et perception | Disparition progressive | 1 | 1 s | Wiki | 5 |  |
| Traque et perception | Durée d'une flaque de sang | 4 | 4 s | Wiki | 5 | à vérifier |
| Traque et perception | Retour d'un corbeau effrayé | 15 | 15 s | Fichiers | 1 |  |
| Objets et coffres | Charges de toutes les trousses | 24 | 24 charges | Fichiers + officiel | 1 |  |
| Objets et coffres | Auto-soin avec une trousse : vitesse | -33,33 | -33,33 % | Fichiers + officiel | 1 |  |
| Objets et coffres | Auto-soin complet avec une trousse | 24 | 23,999 s | Dérivée | 4 |  |
| Objets et coffres | Camping Aid Kit : vitesse de soin d'un allié | 35 | 35 % | Fichiers + officiel | 1 |  |
| Objets et coffres | Camping Aid Kit : temps pour soigner un allié | 11,85 | 11,852 s | Dérivée | 4 |  |
| Objets et coffres | First Aid Kit : vitesse de soin d'un allié | 40 | 40 % | Fichiers + officiel | 1 |  |
| Objets et coffres | First Aid Kit : temps pour soigner un allié | 11,43 | 11,429 s | Dérivée | 4 |  |
| Objets et coffres | Emergency Med-Kit : vitesse de soin d'un allié | 45 | 45 % | Fichiers + officiel | 1 |  |
| Objets et coffres | Emergency Med-Kit : temps pour soigner un allié | 11,03 | 11,035 s | Dérivée | 4 |  |
| Objets et coffres | Ranger Med-Kit : vitesse de soin d'un allié | 50 | 50 % | Fichiers + officiel | 1 |  |
| Objets et coffres | Ranger Med-Kit : temps pour soigner un allié | 10,67 | 10,667 s | Dérivée | 4 |  |
| Objets et coffres | Worn-Out Tools : charges | 16 | 16 charges | Fichiers | 1 |  |
| Objets et coffres | Worn-Out Tools : vitesse de réparation | 50 | 50 % | Fichiers | 1 |  |
| Objets et coffres | Toolbox : charges | 20 | 20 charges | Fichiers | 1 |  |
| Objets et coffres | Toolbox : vitesse de réparation | 50 | 50 % | Fichiers | 1 |  |
| Objets et coffres | Toolbox : vitesse de sabotage | 15 | 15 % | Fichiers | 1 |  |
| Objets et coffres | Mechanic's Toolbox : charges | 16 | 16 charges | Fichiers | 1 |  |
| Objets et coffres | Mechanic's Toolbox : vitesse de réparation | 75 | 75 % | Fichiers | 1 |  |
| Objets et coffres | Mechanic's Toolbox : vitesse de sabotage | 25 | 25 % | Fichiers | 1 |  |
| Objets et coffres | Commodious Toolbox : charges | 32 | 32 charges | Fichiers | 1 |  |
| Objets et coffres | Commodious Toolbox : vitesse de réparation | 50 | 50 % | Fichiers | 1 |  |
| Objets et coffres | Commodious Toolbox : vitesse de sabotage | 50 | 50 % | Fichiers | 1 |  |
| Objets et coffres | Engineer's Toolbox : charges | 16 | 16 charges | Fichiers | 1 |  |
| Objets et coffres | Engineer's Toolbox : vitesse de réparation | 100 | 100 % | Fichiers | 1 |  |
| Objets et coffres | Engineer's Toolbox : vitesse de sabotage | 10 | 10 % | Fichiers | 1 |  |
| Objets et coffres | Alex's Toolbox : charges | 18 | 18 charges | Fichiers | 1 |  |
| Objets et coffres | Alex's Toolbox : vitesse de réparation | 10 | 10 % | Fichiers | 1 |  |
| Objets et coffres | Alex's Toolbox : vitesse de sabotage | 100 | 100 % | Fichiers | 1 |  |
| Objets et coffres | Flashlight : charges (secondes d'éclairage) | 8 | 8 charges | Fichiers | 1 |  |
| Objets et coffres | Sport Flashlight : charges (secondes d'éclairage) | 8 | 8 charges | Fichiers | 1 |  |
| Objets et coffres | Utility Flashlight : charges (secondes d'éclairage) | 12 | 12 charges | Fichiers | 1 |  |
| Estimations du site | Poursuites par partie | 11 | 11 poursuites | Site | 5 |  |
| Estimations du site | Part de poursuites abandonnées (valeur centrale) | 27 | 27 % | Site | 5 |  |
| Estimations du site | Poursuites abandonnées par partie | 3 | 3 poursuites | Site | 5 |  |
| Estimations du site | Aura totale après abandons (3 × 90 % × 4 s) | 10,8 | 10,8 s | Site | 5 |  |
| Estimations du site | Tentatives d'aveuglement | 0,8 | 0,8 / partie | Site | 5 |  |
| Estimations du site | Aura moyenne obtenue | 8 | 8 s / partie | Site | 5 |  |
| Estimations du site | Aura si une source d'aveuglement est présente | 17 | 17 s / partie | Site | 5 |  |
| Estimations du site | Générateurs atteignant 70 % | 4 | 4 / partie | Site | 5 |  |
| Estimations du site | Durée par activation (rang III) | 16 | 16 s | Site | 5 |  |
| Estimations du site | Durée effective estimée | 61 | 61 s / partie | Site | 5 |  |

## Annexe B — Tueurs : vitesse et rayon de terreur (fichiers du jeu)

| Code | Tueur | Vitesse | % survivant | Rayon de terreur | Fichier |
|---|---|---:|---:|---:|---|
| K01 | Le piégeur | 4,6 m/s | 115 % | 32 m | `TrapperTunableDB` |
| K02 | Le spectre | 4,6 m/s | 115 % | 32 m | `K02/Data/Game/WraithTunableDB` |
| K03 | Le montagnard | 4,6 m/s | 115 % | 40 m | `K03/Data/Game/HillBillyTunableDB` |
| K04 | L'infirmière | 3,85 m/s | 96,25 % | 32 m | `K04/Data/Game/NurseTunableDB` |
| K05 | La harpie | 4,4 m/s | 110 % | 24 m | `WitchTunableDB` |
| K06 | The Shape | 4,6 m/s | 115 % | 0 m | `K06/Data/Game/ShapeTunableDB` |
| K07 | Le docteur | 4,6 m/s | 115 % | 32 m | `K07/Data/Game/DoctorTunableDB` |
| K08 | La chasseuse | 4,4 m/s | 110 % | 20 m | `K08/Data/Game/BearTunableDB` |
| K09 | Le cannibale | 4,6 m/s | 115 % | 32 m | `K09/Data/Game/LFTunableDB` |
| K10 | Le cauchemar | 4,6 m/s | 115 % | 32 m | `K10/Data/Game/SandmanTunableDB` |
| K11 | Le cochon | 4,6 m/s | 115 % | 24 m | `K11/Data/Game/FinlandKillerTunableDB` |
| K12 | Le clown | 4,6 m/s | 115 % | 32 m | `K12/Data/Game/ClownTunableDB` |
| K13 | L'esprit | 4,4 m/s | 110 % | 24 m | `K13/Data/Game/SpiritTunableDB` |
| K14 | La légion | 4,6 m/s | 115 % | 32 m | `K14/Data/Game/LegionTunableDB` |
| K15 | L'épidémie | 4,6 m/s | 115 % | 32 m | `K15/Data/Game/PlagueTunableDB` |
| K16 | Ghost face | 4,6 m/s | 115 % | 24 m | `K16/Data/Game/GhostTunableDB` |
| K17 | Le démogorgon | 4,6 m/s | 115 % | 32 m | `K17/Data/Game/QatarKillerTunableDB` |
| K18 | L'oni | 4,6 m/s | 115 % | 32 m | `K18/Data/Game/OniTunableDB` |
| K19 | Le lance-mort | 4,4 m/s | 110 % | 32 m | `K19/Data/Game/UkraineKillerTunableDB` |
| K20 | Le bourreau | 4,6 m/s | 115 % | 32 m | `K20/Data/Game/K20_TunableDB` |
| K21 | Le fléau | 4,4 m/s | 110 % | 40 m | `K21/Data/Game/K21_TunableDB` |
| K22 | Les jumeaux | 4,6 m/s | 115 % | 32 m | `K22/Data/Game/K22_TunableDB` |
| K23 | Le farceur | 4,4 m/s | 110 % | 24 m | `K23/Data/Game/K23_TunableDB` |
| K24 | Le nemesis | 4,6 m/s | 115 % | 32 m | `K24/Data/Game/K24_TunableDB` |
| K25 | The Cenobite | 4,6 m/s | 115 % | 32 m | `K25/Data/Game/K25_TunableValue` |
| K26 | L'artiste | 4,6 m/s | 115 % | 32 m | `K26/Data/Game/K26_TunableValue` |
| K27 | L'onryo | 4,6 m/s | 115 % | 24 m | `K27/Data/Game/K27_TunableValue` |
| K28 | Le dragage | 4,6 m/s | 115 % | 32 m | `K28/Data/Game/K28_TunableValue` |
| K29 | Le mastermind | 4,6 m/s | 115 % | 40 m | `K29/Data/Game/K29_TunableValue` |
| K30 | Le chevalier | 4,6 m/s | 115 % | 32 m | `K30/Data/Game/K30_TunableValue` |
| K31 | La marchande de crânes | 4,6 m/s | 115 % | 24 m | `K31/Data/Game/K31_TunableValue` |
| K32 | La singularité | 4,6 m/s | 115 % | 32 m | `K32/Data/Game/K32_TunableValue` |
| K33 | Le xénomorphe | 4,6 m/s | 115 % | 32 m | `K33/Data/Game/K33_TunableValue` |
| K34 | Le brave gars | 4,4 m/s | 110 % | 32 m | `K34/Data/Game/K34_TunableValue` |
| K35 | L'inconnu | 4,6 m/s | 115 % | 32 m | `K35/Data/Game/K35_TunableValue` |
| K36 | La liche | 4,6 m/s | 115 % | 32 m | `K36/Data/Game/K36_TunableValue` |
| K37 | Le seigneur des ténèbres | 4,6 m/s | 115 % | 32 m | `K37/Data/Game/K37_TunableValue` |
| K38 | La maîtresse des molosses | 4,6 m/s | 115 % | 32 m | `K38/Data/Game/K38_TunableValue` |
| K39 | La goule | 4,6 m/s | 115 % | 40 m | `K39/Data/Game/K39_TunableValue` |
| K40 | L'animatronique | 4,4 m/s | 110 % | 24 m | `K40/Data/Game/K40_TunableValue` |
| K41 | Le krasue | 4,6 m/s | 115 % | 32 m | `K41/Data/Game/K41_TunableValue` |
| K42 | Le premier | 4,4 m/s | 110 % | 32 m | `K42/Data/Game/K42_TunableValue` |
| K43 | Le slasher | 4,4 m/s | 110 % | 32 m | `K43/Data/Game/K43_TunableValue` |
| K44 | Le jugement | 4,4 m/s | 110 % | 32 m | `K44/Data/Game/K044_TunableValue` |
| K45 | Le terrifier | 4,6 m/s | 115 % | 32 m | `K45/Data/Game/K45_TunableValue` |

## Annexe C — Constantes ajoutées

| Catégorie | Sous-catégorie | Constante | Valeur | Source | Fiab. | Remarque |
|---|---|---|---:|---|:-:|---|
| Déplacements | Survivants | Bonus de vitesse après avoir été touché | 65 % | Fichiers | 1 |  |
| Déplacements | Survivants | Course « épuisée » (ancienne endurance) | 3,5 m/s | Fichiers | 2 |  |
| Déplacements | Chutes | Hauteur considérée comme un étage | 4 m | Fichiers | 2 |  |
| Crochets et sacrifices | Transport | Ramasser un survivant au sol | 2,7 s | Fichiers | 1 |  |
| Tueurs | Attaque de base | Durée avant qu'un coup devienne une fente | 0,2 s | Fichiers | 1 |  |
| Tueurs | Attaque de base | Distance maximale pour compter une esquive | 5 m | Fichiers | 2 |  |
| Tueurs | Attaques spéciales | Tronçonneuse : récupération après échec | 2,7 s | Fichiers | 1 |  |
| Tueurs | Attaques spéciales | Tronçonneuse : récupération contre un obstacle | 3 s | Fichiers | 1 |  |
| Tueurs | Attaques spéciales | Bond (pounce) : récupération après coup réussi | 2,7 s | Fichiers | 1 |  |
| Tueurs | Soif de sang | Accumulation maximale | 50 s | Fichiers | 1 |  |
| Tueurs | Soif de sang | Délai avant la baisse | 1 s | Fichiers | 1 |  |
| Tueurs | Soif de sang | Vitesse minimale pour accumuler | 1 m/s | Fichiers | 1 |  |
| Tueurs | Rayon de terreur | Vitesse de variation du rayon de terreur | 32 m/s | Fichiers | 2 |  |
| Générateurs | Régression | Coup de pied : partie chargée | 1,2 s | Fichiers | 1 |  |
| Générateurs | Régression | Coup de pied : sortie d'interaction | 0,6 s | Fichiers | 1 |  |
| Générateurs | Régression | Réparation nécessaire pour stopper la régression | 5 % de progression | Fichiers + officiel | 1 |  |
| Générateurs | Régression (valeurs dérivées) | Régression complète d'un générateur | 360 s | Dérivée | 4 |  |
| Générateurs | Tests d'habileté | Position minimale de la zone de réussite | 33 % du cadran | Fichiers | 1 |  |
| Générateurs | Tests d'habileté | Fenêtre pour relâcher sans pénalité | 0,25 s | Fichiers | 1 |  |
| Soins et blessures | Soins | Charges pour relever un survivant au sol | 16 charges | Fichiers | 1 |  |
| Soins et blessures | État critique | Vitesse de récupération au sol | 0,5 × vitesse de soin | Fichiers | 1 |  |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Temps au sol avant de pouvoir se relever seul | 120 s | Fichiers + officiel | 2 | inactif en ligne |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Accélération du déblocage par autre survivant au sol | 33 % | Fichiers | 2 | inactif en ligne |
| Soins et blessures | Tests d'habileté | Durée du test | 1,2 s | Fichiers | 1 |  |
| Effets de statut | Valeurs par défaut | Hémorragie : régression du soin incomplet | 1,12 charges/s | Fichiers | 1 |  |
| Effets de statut | Valeurs par défaut | Hémorragie : fréquence de saignement | 0,75 × intervalle | Fichiers | 2 |  |
| Effets de statut | Valeurs par défaut | Épuisé (Exhausted) : durée par défaut | —  | — | 7 |  |
| Crochets et sacrifices | Transport | Délai avant de pouvoir lâcher après ramassage | 0,8 s | Fichiers | 1 |  |
| Crochets et sacrifices | Transport | Tests de gigotement : enchaînement maximal | 8 tests | Fichiers | 2 |  |
| Crochets et sacrifices | Crochets | Échec d'auto-décrochage : temps de crochet retiré | 23,4 s | Fichiers | 1 | désaccord |
| Crochets et sacrifices | Crochets | Décrochages annulables par allié | 3 tentatives | Fichiers | 1 |  |
| Crochets et sacrifices | Phase de lutte | Tests d'habileté de la phase de lutte | 12 tests | Fichiers | 1 |  |
| Crochets et sacrifices | Phase de lutte | Intervalle de base entre tests | 5 s | Fichiers | 1 |  |
| Crochets et sacrifices | Phase de lutte | Échec : temps retiré | 5 s | Fichiers | 2 |  |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Endurance après décrochage, protection étendue | 20 s | Fichiers | 2 | inactif en ligne |
| Crochets et sacrifices | Protections après décrochage | Aura du tueur révélée après décrochage | 10 s | Fichiers | 2 |  |
| Anti-camp, anti-tunnel et anti-slug | Anti-camp | Jauge d'auto-décrochage anti-camp | 100 s | Fichiers | 1 |  |
| Anti-camp, anti-tunnel et anti-slug | Anti-camp | Distance de détection du camping | 24 m | Fichiers | 1 |  |
| Anti-camp, anti-tunnel et anti-slug | Anti-camp | Endurance après auto-décrochage anti-camp | 15 s | Fichiers | 1 |  |
| Anti-camp, anti-tunnel et anti-slug | « Going Next » | Délai de grâce (mort trop rapide) | 60 s | Fichiers + officiel | 2 |  |
| Anti-camp, anti-tunnel et anti-slug | « Going Next » | Survivants restants pour autoriser l'auto-décrochage | 2 survivants | Fichiers + officiel | 2 |  |
| Anti-camp, anti-tunnel et anti-slug | « Going Next » | Points d'emblème minimaux pour éviter la pénalité | 2 points | Fichiers + officiel | 2 |  |
| Anti-camp, anti-tunnel et anti-slug | « Going Next » | Temps de crochet au-delà duquel la pénalité ne s'applique pas | 70 s | Fichiers + officiel | 2 |  |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Hâte du tueur sur crochet unique | 10 % | Fichiers + officiel | 2 | inactif en ligne |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Durée de cette Hâte | 15 s | Fichiers + officiel | 2 | inactif en ligne |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Bonus de points de sang par crochet unique | 10 % | Fichiers + officiel | 2 | inactif en ligne |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Crochets avant sacrifice sans pénalité | 6 crochets | Fichiers + officiel | 2 | inactif en ligne |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Bonus de réparation de cette pénalité | 25 % | Fichiers + officiel | 2 | inactif en ligne |
| Anti-camp, anti-tunnel et anti-slug | Fonctions inactives en ligne | Statut du survivant masqué après décrochage | 10 s | Fichiers + officiel | 2 | inactif en ligne |
| Poursuites et interactions | Poursuites | Distance maximale pour démarrer une poursuite | 12 m | Fichiers | 1 |  |
| Poursuites et interactions | Poursuites | Distance de rupture d'une poursuite | 18 m | Fichiers | 1 |  |
| Poursuites et interactions | Poursuites | Perte de vue tolérée avant fin de poursuite | 8 s | Fichiers | 1 |  |
| Poursuites et interactions | Poursuites | Angle de vue du tueur pour la poursuite | 35 ° | Fichiers | 1 |  |
| Poursuites et interactions | Poursuites | Casier : délai avant de compter comme « caché » | 5 s | Fichiers | 1 |  |
| Poursuites et interactions | Fenêtres | Sauts avant blocage d'une fenêtre par l'Entité | 3 sauts | Fichiers | 1 |  |
| Poursuites et interactions | Fenêtres | Durée du blocage par l'Entité | 30 s | Fichiers | 1 |  |
| Poursuites et interactions | Fenêtres | Remise à zéro du compteur de sauts | 30 s | Fichiers | 1 |  |
| Poursuites et interactions | Palettes et murs | Distance « à côté d'une palette » | 8 m | Fichiers | 2 |  |
| Poursuites et interactions | Casiers | Sortir un survivant d'un casier | 5 s | Fichiers | 1 |  |
| Poursuites et interactions | Pièges | Chance de s'échapper d'un piège à ours | 25 % | Fichiers | 2 |  |
| Poursuites et interactions | Pièges | Saboter un piège à ours | 16 s | Fichiers | 1 |  |
| Poursuites et interactions | Pièges | Réarmement d'un piège saboté | 180 s | Fichiers | 1 |  |
| Objets et coffres | Coffres | Portée du bruit fort de coffre (LoudNoiseRange_Chest) | 48 m | Fichiers | 2 |  |
| Objets et coffres | Pétards | Rayon d'effet d'un pétard | 7,5 m | Fichiers | 1 |  |
| Objets et coffres | Pétards | Délai avant explosion | 1 s | Fichiers | 1 |  |
| Objets et coffres | Cartes et clés | Rayon de détection d'une carte | 8 m | Fichiers | 1 |  |
| Totems | Totems | Malus de vitesse pour bénir un totem ensorcelé | -50 % | Fichiers | 1 |  |
| Totems | Boons | Rayon d'effet d'un Boon | 24 m | Fichiers | 1 |  |
| Totems | Totems | Portée du bruit de purification d'un Hex | 100 m | Fichiers | 1 |  |
| Portes, trappe et fin de partie | Effondrement | Vitesse du chronomètre ralenti | 50 % | Fichiers | 1 |  |
| Portes, trappe et fin de partie | Règles | Offrandes remboursées si la partie dure moins de | 60 s | Fichiers | 2 |  |
| Traque et perception | Marques de griffures | Vitesse minimale pour laisser des marques | 60 % de la vitesse max | Fichiers | 1 |  |
| Traque et perception | Sang | Intervalle minimal entre deux flaques | 0,5 s | Fichiers | 1 |  |
| Traque et perception | Sang | Intervalle maximal entre deux flaques | 1,5 s | Fichiers | 1 |  |
| Traque et perception | Corbeaux | Rayon d'envol possible | 4 m | Fichiers | 1 |  |
| Traque et perception | Corbeaux | Immobilité : apparition du 1er corbeau | 60 s | Fichiers | 1 |  |
| Traque et perception | Corbeaux | Immobilité : apparition du 3e corbeau | 90 s | Fichiers | 1 |  |
| Traque et perception | Bruits forts | Portée des bruits forts (fenêtre/casier précipités, palette) | 48 m | Fichiers | 1 |  |
| Traque et perception | Bruits forts | Échec d'un test de soin | 64 m | Fichiers | 1 |  |
| Traque et perception | Perception | Distance « proche » d'un survivant | 10 m | Fichiers | 2 |  |
| Traque et perception | Perception | Champ de vision survivant | 90 ° | Fichiers | 1 |  |
| Traque et perception | Perception | Champ de vision tueur | 87 ° | Fichiers | 1 |  |
| Traque et perception | Perception | Rayon de terreur de référence (battements) | 32 m | Fichiers | 2 |  |
| Points de sang | Plafonds | Plafond par catégorie de score | 10000 points de sang | Fichiers + officiel | 1 |  |
| Points de sang | Plafonds | Ancien plafond par catégorie (ScoreCategoryMax) | 8000 points de sang | Fichiers | 2 | inactif en ligne |
| Points de sang | Plafonds | Plafond de score de base (4 catégories) | 40000 points de sang | Dérivée | 4 |  |
| Matchmaking et pénalités | Pénalité de déconnexion | Temps ajouté au compteur de déconnexion | 120 min | Fichiers | 2 |  |
| Matchmaking et pénalités | Pénalité de déconnexion | Réduction après une partie terminée | 40 min | Fichiers | 2 |  |
| Matchmaking et pénalités | Pénalité de déconnexion | Plafond du compteur | 4320 min | Fichiers | 2 |  |
| Matchmaking et pénalités | Paramètres client hérités | Expansion de la recherche toutes les | 90 s | Fichiers | 2 |  |
| Matchmaking et pénalités | Paramètres client hérités | Plage de rang initiale de l'hôte | 2 rangs | Fichiers | 2 |  |
| Matchmaking et pénalités | Paramètres client hérités | Fenêtre d'âge des sessions traitée comme identique | 15 s | Fichiers | 2 |  |
| Matchmaking et pénalités | Séries | Seuil de petite série de victoires | 2 victoires | Fichiers | 2 |  |
| Matchmaking et pénalités | Séries | Seuil de grande série de victoires | 3 victoires | Fichiers | 2 |  |
| Matchmaking et pénalités | MMR officiel | Formule du MMR officiel | —  | — | 6 |  |
| Objets et coffres | Boîtes à outils | Sabotage : efficacité des charges | -50 % | Fichiers | 2 |  |
| Objets et coffres | Boîtes à outils | Worn-Out Tools : difficulté des tests | 10 % | Fichiers | 2 |  |
| Objets et coffres | Lampes de poche | Sport Flashlight : efficacité | 12 % | Fichiers | 2 |  |
| Objets et coffres | Lampes de poche | Utility Flashlight : durée d'aveuglement | 15 % | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte délavée (Faded) : charges | 4 charges | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte délavée (Faded) : portée de l'aura | 24 m | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte griffonnée (Scribbled) : charges | 5 charges | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte griffonnée (Scribbled) : portée de l'aura | 32 m | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte annotée (Annotated) : charges | 6 charges | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte annotée (Annotated) : portée de l'aura | 40 m | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte Blood Sense : charges | 8 charges | Fichiers | 2 |  |
| Objets et coffres | Cartes | Carte Blood Sense : portée de l'aura | 48 m | Fichiers | 2 |  |
| Objets et coffres | Clés | Clé cassée (Broken) : charges | 6 charges | Fichiers | 2 | désaccord |
| Objets et coffres | Clés | Clé cassée (Broken) : portée de l'aura | 48 m | Fichiers | 2 |  |
| Objets et coffres | Clés | Clé émoussée (Dull) : charges | 5 charges | Fichiers | 2 | désaccord |
| Objets et coffres | Clés | Clé émoussée (Dull) : portée de l'aura | 56 m | Fichiers | 2 |  |
| Objets et coffres | Clés | Passe-partout (Skeleton) : charges | 6 charges | Fichiers | 2 | désaccord |
| Objets et coffres | Clés | Passe-partout (Skeleton) : portée de l'aura | 64 m | Fichiers | 2 |  |
| Objets et coffres | Clés | Canalisation d'une clé | 1,5 s | Fichiers | 2 |  |
| Emblèmes et score MMR | Survivant : Bienveillant (Benevolent) | Heal Charges Done : points par occurrence | 32 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Bienveillant (Benevolent) | Protection Hit : points par occurrence | 30 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Bienveillant (Benevolent) | Protection Hit End Game : points par occurrence | 30 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Bienveillant (Benevolent) | Save From Killer : points par occurrence | 40 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Bienveillant (Benevolent) | Unhook Safe : points par occurrence | 15 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Bienveillant (Benevolent) | Unhook Safe End Game : points par occurrence | 30 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Killer Average : durée maximale (s) | 45 s | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Killer Average : points par occurrence | 2,25 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Killer Long : points par occurrence | 2 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Killer Short : durée maximale (s) | 15 s | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Killer Short : points par occurrence | 2,75 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Survivor Downed : points par occurrence | 10 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Chasseur (Chaser) | Chase Survivor Escape : points par occurrence | -2,75 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Dévot (Devout) | All Survivors Hooked : points par occurrence | 40 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Dévot (Devout) | Survivor Gain Hook State : points par occurrence | 5 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Dévot (Devout) | Survivor Mori : points par occurrence | 15 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Dévot (Devout) | Survivor Sacrificed : points par occurrence | 15 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Chase Survivor Downed : points par occurrence | 6 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Chase Survivor Escape : points par occurrence | 8 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Chase Time Survivor : points par occurrence | 0,4 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Killer Stun : points par occurrence | 25 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Time Stealthed : plafond de points | 20 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Time Stealthed : points par occurrence | 0,12 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Évasif (Evader) | Time Stealthed : portée (m) | 32 m | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Gens Remaining End Game : points par occurrence | 20 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Kicks Done : points par occurrence | 4,5 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Time Between Chases Average : durée maximale (s) | 30 s | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Time Between Chases Average : points par occurrence | 4 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Time Between Chases Quick : durée maximale (s) | 5 s | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Time Between Chases Quick : points par occurrence | 0 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Gardien (Gatekeeper) | Time Between Chases Slow : points par occurrence | 3 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Porteur de lumière (Lightbringer) | Dull Cleansed : plafond de points | 10 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Porteur de lumière (Lightbringer) | Dull Cleansed : points par occurrence | 0 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Porteur de lumière (Lightbringer) | Gate Open : points par occurrence | 20 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Porteur de lumière (Lightbringer) | Gen Charges Done : points par occurrence | 0,4 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Porteur de lumière (Lightbringer) | Hex Cleansed : plafond de points | 75 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Porteur de lumière (Lightbringer) | Hex Cleansed : points par occurrence | 15 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Malveillant (Malicious) | First Time Hook : points par occurrence | 5,5 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Malveillant (Malicious) | Hook : points par occurrence | 3,5 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Tueur : Malveillant (Malicious) | Survivor Health Lost : points par occurrence | 2,5 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Inébranlable (Unbroken) | Survivor Downed : points par occurrence | -25 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Inébranlable (Unbroken) | Survivor Escape : points par occurrence | 125 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Inébranlable (Unbroken) | Survivor Escape Hatch : points par occurrence | 75 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Inébranlable (Unbroken) | Survivor Hooked : points par occurrence | -25 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Inébranlable (Unbroken) | Survivor Injured : points par occurrence | -19 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Survivant : Inébranlable (Unbroken) | Trial Start : points par occurrence | 95 points | Fichiers | 1 |  |
| Emblèmes et score MMR | Barème « WinValue » Default | 100 points | 2 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » Default | 51 à 99 points | 1 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » Default | 50 points | 0 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » Default | 1 à 49 points | -1 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » Default | 0 points | -2 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » HighWinsScore | 100 points | 4 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » HighWinsScore | 51 à 99 points | 1 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » HighWinsScore | 50 points | 0 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » HighWinsScore | 1 à 49 points | -1 WinValue | Fichiers | 2 |  |
| Emblèmes et score MMR | Barème « WinValue » HighWinsScore | 0 points | -2 WinValue | Fichiers | 2 |  |

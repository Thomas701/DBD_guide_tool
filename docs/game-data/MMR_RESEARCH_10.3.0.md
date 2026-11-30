# Recherche sur le MMR de Dead by Daylight — version 10.3.0

Analyse réalisée le 30 novembre 2026 sur le client Epic Games Store `DBD_Waffle_REL_EGS_Shipping_7_3993125_10.3.0.5` (CL 3993125), en lecture seule, avec CUE4Parse 1.2.2.202611 et les mappings `DBD-10.3.0_PTB.usmap` (Masusder/FModel-DbdMappings ; aucun mapping « live » 10.3.0 n'était publié).

> **Conclusion courte.** Le client ne contient **ni formule de MMR, ni valeur de rating, ni MMR initial, ni plafond**. Le calcul est exécuté par les serveurs de Behaviour. En revanche, le client contient le **barème complet du « MMRScore »** : le score par emblème (Lightbringer, Benevolent, Evader, Unbroken / Gatekeeper, Devout, Malicious, Chaser) et sa conversion en « WinValue », ainsi qu'une télémétrie (`RatingEmblemPoints`, `RatingSignalPoints`) qui transmet ces valeurs. Depuis la **10.1.0 (août 2026)**, Behaviour annonce un « internal rating » fondé sur des indicateurs « basés sur les emblèmes » : le lien entre ces fichiers et le MMR officiel est donc **très probable, mais son utilisation exacte côté serveur n'est pas confirmée**.

## Échelle de fiabilité

1. Confirmé directement dans les fichiers du jeu · 2. Présent dans les fichiers, fonctionnement exact non confirmé · 3. Confirmé par une communication officielle · 4. Déduction fondée sur plusieurs éléments · 5. Hypothèse non vérifiée · 6. Géré exclusivement côté serveur · 7. Introuvable.

## 1. Inventaire des ressources analysées

| Ressource | Contenu | Méthode |
|---|---|---|
| Liste complète des 279 892 fichiers (190 972 packages) | Recherche par nom : MMR, Matchmaking, Rating, Rank, Placement, Streak… | `dbd-extractor list` |
| 6 411 packages exportés en JSON | `Content/Data/**`, `Config/**`, `Content/Blueprints/{Tunables,GameplayElements,Perks,…}`, `Characters/{Campers,Slashers}/Blueprints`, `Plugins/**/Data`, tous les assets « Tunable » | `dbd-extractor export` |
| 20 243 types réfléchis et 2 875 énumérations | Noms de classes, structures, propriétés et valeurs d'énumération issus des mappings publics | `dbd-extractor types` |
| 9 392 valeurs numériques normalisées | 6 900 tunables (≈400 tables) + propriétés de Blueprints/courbes ciblés | `collect-game-data.mjs` |
| Fichiers `.ini` du jeu (`DeadByDaylight/Config/**`) | Recherche plein texte des termes MMR/matchmaking | export brut |

Termes recherchés (noms de fichiers, contenu JSON/INI et types) : MMR, Matchmaking, SkillBasedMatchmaking, SBMM, SkillRating, PlayerRating, MatchRating, RatingDelta/Change/Adjustment, Elo, Glicko, KillerRating, SurvivorRating, MatchOutcome/Result, WinStreak, LoseStreak, Escape, Sacrifice, RatingCap/Floor, SoftCap, HardCap, MatchmakingConfig/Settings, PlacementMatches, RatingDecay.

**Non analysé volontairement** : l'exécutable `DeadByDaylight-EGS-Shipping.exe` (protégé par Easy Anti-Cheat), la mémoire du processus, le trafic réseau et les serveurs de Behaviour.

## 2. Découvertes dans les fichiers

### 2.1. Le système « MMRScore » (barème des emblèmes)

`DeadByDaylight/Content/Data/MMRScore/` — **fiabilité 1** pour les valeurs, **2** pour leur usage dans le matchmaking.

- 8 catégories (`BP_MMRScoreCategory_<Camp>_<Nom>`), chacune composée d'actions (`MMRScoreAction`) avec un « tracker » d'événements de jeu et un nombre de points par occurrence lu dans `MMRScoreTunableDB` (46 lignes). Les 46 valeurs sont publiées dans le menu **Constantes › Emblèmes et score MMR**.
- Exemples survivant (Unbroken) : départ du procès **+95**, évasion par la porte **+125**, par la trappe **+75**, blessure **−19**, mise au sol **−25**, accroché **−25**.
- Exemples tueur : Devout **+5** par état de crochet gagné, **+15** par sacrifice ou mori, **+40** si les 4 survivants ont été accrochés ; Malicious **+5,5** au premier crochet de chaque survivant, **+3,5** par crochet, **+2,5** par état de santé retiré ; Chaser **+2,75 / +2,25 / +2** selon la durée de poursuite (≤ 15 s, ≤ 45 s, au-delà), **−2,75** si le survivant s'échappe, **+10** s'il est mis au sol ; Gatekeeper **+4,5** par coup de pied, **+20** par générateur restant en fin de partie.
- Conversion des points en **WinValue** (`MMRScoreWinThresholdData`, champs `_winThresholds`, `_pointsMinClampValue`, `_pointsMaxClampValue`) :

| Points de la catégorie | WinValue (barème « Default ») | WinValue (barème « HighWinsScore ») |
|---:|---:|---:|
| 100 | +2 | **+4** |
| 51 à 99 | +1 | +1 |
| 50 | 0 | 0 |
| 1 à 49 | −1 | −1 |
| 0 | −2 | −2 |

  `HighWinsScore` est utilisé par **Unbroken** (survivant) et **Devout** (tueur) : survivre / sacrifier pèse donc deux fois plus que les autres catégories lorsqu'il est maximal.
- `EGameTypeModifierName::TrackMMRScore` vaut `true` uniquement pour le type de partie **Normal** (`GameTypeSettingsDB`), `false` par défaut (`GameTypeModifierDefaults`). Les parties personnalisées, tutoriels et parties « NormalButBots » ne suivent pas ce score (fiabilité 1).

### 2.2. Télémétrie du rating (types réfléchis)

Fiabilité **2** (les noms existent ; le contenu exact envoyé n'est pas observé) :

- `MMREmblemPointsDetailAnalytics { MatchID, PlayerMirrorsId, RatingSignalValue, RatingSignalPoints, RatingEmblemPoints, RatingMMRScore }`
- `RatingEmblemPoints { EmblemCategory, TotalPoints, MMRScore }`, `RatingSignalPoints { EmblemCategory, Actions }`, `RatingSignalValue { EmblemCategory, Actions }`
- `MMRScoreComponent { _mmrScoreCategoriesClasses, _mmrScoreCategories }`

Ces noms montrent que le client calcule, **par emblème**, des points et un « MMRScore » (la WinValue) et les transmet au backend sous le nom de « rating signal ».

### 2.3. Autres éléments présents

| Élément | Ressource / propriété | Valeur | Fiabilité | Interprétation |
|---|---|---|:-:|---|
| Paramètres de matchmaking client | `Content/Data/TunableValuesDB` : `MatchmakingClientExpansionTime` 90 s, `MatchmakingHostExpansionStart` 2 « rangs », `MatchmakingTimeBucketSize` 15 s, `MatchmakingMaxIterations` 3… | voir menu | 2 | Vocabulaire « host / rank » de l'ancien matchmaking pair-à-pair par rang ; rien ne prouve qu'ils servent encore |
| Pénalité de déconnexion | `DisconnectLeftGamePenalty` 120 min, `DisconnectFinishedGameReduction` 40 min, `DisconnectMaxPenaltyTime` 4 320 min, `DisconnectPipPenalty` −1 | | 2 | Paramètres client ; l'application réelle est serveur |
| Séries de victoires | `Content/Blueprints/Tunables/DA_DesignTunables` : `WinStreakThresholdSmall` 2, `WinStreakThresholdLarge` 3 ; `SaveDataV8.ConsecutiveMatchStreak` | | 2 | Seuils d'affichage / d'incitation ; aucun lien démontré avec le rating |
| Grades (rangs visibles) | `Content/Data/Rank/RankNameData` (Ash → Iridescent, 4 sous-rangs), `RankGlobalData { NoPipLossRankThreshold, BaseTrialPips, MaxPips }` | | 1 | Système de grades distinct (pips) |
| Résultats de fin de partie | `EEscapeType { ExitGate, Hatch, KillerDisconnect, KillerSurrender }`, `EKillerMatchResult { EntityDispleased, BrutalKiller, RuthlessKiller, MercilessKiller }`, `EEndGameReason` | | 1 | Le client distingue l'évasion par la trappe et par la porte |
| Analytics de matchmaking | `MatchmakingQueueAnalytics { PartySize, CrossPlayEnabled… }`, `MatchmakingAnalytics.Rank`, `PostGameAnalyticsBase { PipsGainedOrLost, MatchmakingIncentive* }` | | 2 | Données envoyées au backend |
| Configuration distante | `S3GameConfigsData { MatchmakingCrossplayPlatforms… }`, identifiants `KrakenMatchId` | | 1 | Le backend « Kraken » pilote une partie de la configuration |

### 2.4. Introuvable dans les fichiers (fiabilité 6/7)

Formule du rating ; MMR initial ; coefficient K ou équivalent ; poids des emblèmes entre eux ; influence du rating des adversaires ou des coéquipiers ; plafonds (soft/hard cap) ; décroissance ; matchs de placement ; traitement des déconnexions et des bots ; MMR par tueur ou global ; rôle du SWF. Aucun terme Elo, Glicko ou TrueSkill n'existe dans les noms de types ni dans les données.

## 3. Communications officielles de Behaviour (fiabilité 3)

Les forums officiels ayant fermé le 1ᵉʳ novembre 2026, plusieurs citations proviennent de miroirs (devtrackers.gg, traductions du compte X japonais officiel) ou d'extraits de moteurs de recherche : elles sont signalées.

| Sujet | Information | Source |
|---|---|---|
| Survivants | Un rating commun à tous les survivants | Dev Update « Internal Rating Update », 21/08/2026 (via traduction) ; SBMM Recap 14/06/2021 (extrait) |
| Tueurs | Un rating **par tueur** ; résultat évalué « quatre fois par partie pour le tueur » (une fois par survivant) | Developer Update septembre 2021 (devtrackers) ; post du 21/08/2026 |
| Avant 10.1.0 | Évasion par la porte = victoire, mort = défaite, **trappe = match nul** | post du 21/08/2026 |
| 6.4.0 (nov. 2022) | Le rating survivant tient compte de la performance de l'équipe ; reprise de confiance après une longue pause | dance_BHVR, via devtrackers |
| **10.1.0 (25–26/08/2026)** | Nouvel « internal rating » fondé sur les **actions en partie**, mesurées par des indicateurs basés sur **les emblèmes utilisés pour les grades**, comparées aux quatre autres joueurs ; **réinitialisation globale** des ratings | post du 21/08/2026 ; annonce Discord 29/09/2026 |
| Fin sept. 2026 | Poids des séries de victoires/défaites réduit (elles élargissaient la plage de recherche) | Discord 29/09/2026 |
| Oct. 2026 | Altruisme revalorisé dans le rating | Récapitulatif du stream d'octobre 2026 (extrait) |
| Algorithme | Prédiction du résultat selon l'écart de rating avec l'adversaire (type Elo) ; famille non nommée | Peanits, 2020 (devtrackers) |
| Soft cap | Existait (2021), levé en novembre 2023 | Harris 2021 (paraphrase EIP) ; Mandy, nov. 2023 (cité par GINX) |
| SWF | Rating moyen du groupe utilisé pour chercher l'adversaire | Q&A août 2020 (extrait) |

**Non trouvés officiellement** : MMR initial d'un nouveau tueur, effet des déconnexions et des bots, plafond dur, taille des gains/pertes, 2v8. La règle « 0–1 kill = défaite, 2 = nul, 3–4 = victoire » est **communautaire** (wiki) et contredit la description officielle « quatre résultats par partie ».

## 4. Synthèse par question

### Survivants

| Question | Réponse | Fiabilité |
|---|---|:-:|
| Formule du MMR | Inconnue, serveur | 6 |
| MMR initial | Inconnu | 7 |
| Gain/perte | Depuis 10.1.0 : actions en partie via les indicateurs d'emblèmes, comparées aux autres joueurs | 3 |
| Évasion par la porte | Unbroken : +95 au départ, +125 par la porte ; les barèmes s'arrêtent à 100 points (bornes `_pointsMin/MaxClampValue` non sérialisées), d'où WinValue +4 sans dégâts subis | 1 (barème) / 4 (usage) |
| Évasion par la trappe | Unbroken +75 points ; « match nul » avant 10.1.0 | 1 / 3 |
| Mort ou sacrifice | Pas de bonus d'évasion ; −25 par crochet ; démarrage à 95 points | 1 / 4 |
| Nombre de survivants échappés | Pris en compte depuis 6.4.0 (performance d'équipe) ; pas d'action « équipe » dans le barème 10.3.0 | 3 / 1 |
| Performances individuelles | Oui depuis 10.1.0 (générateurs, soins, décrochages, poursuites, totems) | 3 + 1 |
| Points de sang | Aucun lien dans les fichiers ni dans les communications | 7 |
| Emblèmes | Base des indicateurs depuis 10.1.0 | 3 + 1 |
| MMR des coéquipiers / du tueur | Comparaison aux autres joueurs ; détail serveur | 3 / 6 |
| SWF | Moyenne du groupe pour la recherche | 3 |
| Séries | Élargissent la recherche ; poids réduit en sept. 2026 | 3 |
| Plafonds, protection des nouveaux joueurs, inactivité | Soft cap levé (2023) ; confiance réduite après une pause (2022) ; détail inconnu | 3 / 6 |
| Pénalités de déconnexion | Paramètres client (minutes de pénalité) ; effet sur le MMR inconnu | 2 / 7 |

### Tueurs

| Question | Réponse | Fiabilité |
|---|---|:-:|
| MMR individuel par tueur | Oui | 3 |
| MMR global partagé / influence des autres tueurs | Non documenté (affirmation communautaire de « rubberband » non sourcée) | 5 |
| MMR initial d'un nouveau tueur | Inconnu | 7 |
| Survivants tués / échappés | Un résultat par survivant ; Devout +15 par sacrifice ou mori | 3 / 1 |
| Accrochages | Devout +5 par état de crochet, Malicious +5,5 / +3,5 | 1 |
| Points de sang | Aucun lien | 7 |
| Emblèmes | Base des indicateurs depuis 10.1.0 | 3 + 1 |
| Durée de la partie / des poursuites | Chaser (durée de poursuite), Gatekeeper (temps entre poursuites, générateurs restants) | 1 |
| Niveau des adversaires | Comparaison des ratings (type Elo) | 3 |
| Coefficients, seuils, plafonds | Barème WinValue −2…+2/+4 ; le reste est serveur | 1 / 6 |

## 5. Analyse du MMR du site

Le site calcule une **estimation indépendante**, et l'interface l'affiche comme telle (`SurvivorMmrDetails.tsx`). Modèle actuel :

- **Survivant** (`survivor-performance-v2`, `src/services/survivor-mmr.ts`) : score de 0 à 100 composé de l'évasion individuelle (25 %), de l'évasion des coéquipiers (15 %), des emblèmes Lightbringer (20 %), Benevolent (20 %), Evader (15 %) et Unbroken (5 %), complété par 5 % de points de sang. Le delta vaut `32 × (score/100 − R)`, avec `R = 1/(1 + 10^((600 − MMR)/1200))`. Départ à 600, bornes 0–3 000.
- **Tueur** (`killerMmrChange`, `src/services/statistics-mmr.ts`) : ±9 selon le nombre d'éliminations (3 ou plus : +9 ; au moins 3 évasions possibles : −9 ; sinon 0). Une série est tenue par tueur.

### Concordances

- Un rating par tueur et un rating survivant commun : conforme aux communications officielles.
- L'usage des emblèmes et de la performance d'équipe est cohérent avec la 6.4.0 et la 10.1.0.
- La suppression des multiplicateurs de séries va dans le même sens que la réduction officielle de leur poids en septembre 2026.

### Incohérences et hypothèses à revoir

| # | Point du site | Écart avec les éléments fiables | Gravité |
|---|---|---|---|
| 1 | **Trappe = évasion complète** (`survivorEscape` renvoie 1) | Officiellement « match nul » jusqu'à la 10.1.0 ; dans le barème, la trappe vaut 75 points contre 125 pour la porte | Élevée |
| 2 | **Points de sang (5 %)** | Aucun lien entre points de sang et rating, ni dans les fichiers ni dans les communications | Moyenne |
| 3 | **Unbroken pondéré à 5 %** | C'est la seule catégorie survivant notée sur le barème « HighWinsScore » (+4) : elle pèse le plus dans le signal du jeu | Élevée |
| 4 | Évasion individuelle et évasion d'équipe comptées en plus des emblèmes | L'évasion est déjà intégrée à Unbroken dans le barème 10.3.0 : risque de double comptage | Moyenne |
| 5 | Tueur : résultat unique ±9 selon un seuil de 3 kills | Officiellement, 4 résultats par partie (un par survivant) ; la règle des 3 kills n'est que communautaire. Les 4 emblèmes tueur ne sont pas utilisés | Élevée |
| 6 | Tueur : une déconnexion ou un abandon compte comme élimination | Traitement officiel inconnu ; le jeu distingue `Escape_KillerDisconnect` et les remplacements par des bots (`BotReplacementAnalytics`) | Moyenne |
| 7 | Seuil attendu fondé sur une référence interne (600) | Le jeu compare aux autres joueurs du match. Limite assumée : le site ne connaît pas le rating des adversaires | Faible (limite documentée) |
| 8 | Départ 600, plage 0–3 000, ±32 | Choix d'échelle propres au site ; aucune valeur officielle n'existe | Aucune (à garder comme convention) |
| 9 | Qualité d'emblème convertie linéairement (0, 0,25, 0,5, 0,75, 1) | Le jeu convertit ses points en WinValue par paliers (−2 à +2), non linéairement | Moyenne |

### Paramètres manquants

- Distinction trappe/porte.
- Emblèmes tueur (Gatekeeper, Devout, Malicious, Chaser) déjà présents dans les historiques via `emblemIconUrls` / `emblemIconLabels`.
- Exclusion des parties hors « Normal » (le jeu ne suit le MMRScore qu'en type Normal) : le site compte aussi les modes Lights Out et 2v8, dans des séries séparées.

## 6. Proposition d'évolution

> **Mise en œuvre le 1ᵉʳ décembre 2026** sous la forme décrite dans [../MMR_V3.md](../MMR_V3.md) : poids 65/20/15 (survivant) et 50/50 (tueur) ; déconnexions et abandons comptés comme éliminations pour le tueur, à la demande du propriétaire du site. La proposition initiale ci-dessous est conservée pour référence.

Conformément à la demande, **aucun algorithme n'a été remplacé et aucun MMR historique n'a été recalculé**. Proposition de version `v3`, à valider puis à rejouer sur une copie de la base comme pour la v2 :

1. **Signal d'emblème aligné sur le jeu** : pour chaque emblème, convertir la qualité affichée en WinValue par paliers. Aucune / Bronze / Argent / Or / Irisé deviendraient −2 / −1 / 0 / +1 / +2, et Unbroken et Devout passeraient à +4 au niveau Irisé. **Hypothèse (fiabilité 5)** : la correspondance entre qualité d'emblème et points MMRScore n'est pas publiée. Il faudrait la calibrer sur les historiques, par exemple en vérifiant que l'Irisé correspond bien à 100 points.
2. **Survivant** : `signal = Σ WinValue des 4 emblèmes` (entre −8 et +10), normalisé en score de 0 à 100. Les points de sang seraient retirés. L'évasion individuelle serait supprimée (déjà comprise dans Unbroken) ou gardée à faible poids, avec la trappe à 0,5. La composante d'équipe serait conservée à 10–15 % (6.4.0).
3. **Tueur** : somme de quatre résultats par survivant (sacrifié ou tué +1, échappé −1, déconnecté exclu) × k/4, plus le signal des 4 emblèmes tueur. Le tout resterait par tueur.
4. **Garde-fous** : conserver l'arrondi, les bornes, la couverture minimale et la mention « estimation indépendante ». Ne publier qu'après simulation sur la sauvegarde de production, avec un rollback, comme pour la v2.

Les données nécessaires (qualités d'emblèmes, résultats par participant, mode de file) sont déjà dans les historiques. Seule la calibration de la correspondance qualité → WinValue demande des données supplémentaires.

## 7. Reproduire

```bash
npm run game-data:update          # export + snapshot + rapport (aucune modification du site)
```

Le décodage du barème est dans `scripts/game-data/lib/mmr-score.mjs`. Le snapshot (`.data/game-extract/<version>/snapshot.json`, champ `mmrScore`) contient les catégories, actions, événements déclencheurs et barèmes WinValue. Les types réfléchis sont dans `.data/game-extract/<version>/types.json`.

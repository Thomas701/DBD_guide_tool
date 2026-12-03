/** Strategic analysis tools (phase 3 and later), registered next to the base tools of the panel. */
import { CompareMapsTool, GeneratorsTool, KillerPowersTool, PatrolTool, StatsTool } from "./AdvancedTools.js";
import type { ToolDefinition } from "./AnalysisPanel.js";
import { AntiHookTool, BasementTool, ChaseTool, DeadZoneTool, LoopsTool } from "./StrategyTools.js";

export const ANALYSIS_TOOLS: ToolDefinition[] = [
  { id: "chase", category: "survivor", label: "Routes de chase", description: "Itinéraires selon la position du tueur : interceptions, raccourcis, durées estimées.", component: ChaseTool },
  { id: "loops", category: "survivor", label: "Loops", description: "Structures détectées, classement par état des palettes, bibliothèque des types.", component: LoopsTool },
  { id: "dead", category: "survivor", label: "Zones mortes", description: "Marge pour atteindre une ressource exploitable avant d'être rattrapé.", component: DeadZoneTool },
  { id: "antihook", category: "survivor", label: "Anti-crochet", description: "Temps de transport réel jusqu'au crochet le plus rapide, marge avant libération.", component: AntiHookTool },
  { id: "generators", category: "survivor", label: "Anti 3-gen", description: "Trios de générateurs faciles à défendre, priorités de réparation.", component: GeneratorsTool },
  { id: "patrol", category: "killer", label: "Patrouille", description: "Circuit optimal entre objectifs (générateurs, crochets, portes, zones).", component: PatrolTool },
  { id: "basement", category: "killer", label: "Transport vers la cave", description: "Zones depuis lesquelles un crochet de la cave est atteignable.", component: BasementTool },
  { id: "powers", category: "killer", label: "Pouvoirs", description: "Analyses propres à certains tueurs (statut de modélisation indiqué).", component: KillerPowersTool },
  { id: "stats", category: "statistics", label: "Analyse de la map", description: "Mesures objectives et indicateurs estimés de la variante.", component: StatsTool },
  { id: "compare", category: "statistics", label: "Comparaison des maps et des graines", description: "Tableau comparatif des variantes analysées.", component: CompareMapsTool },
];

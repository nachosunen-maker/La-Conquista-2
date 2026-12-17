/**
 * LA CONQUISTA — REGLAS PURAS DE EXPLORACIÓN DEL MAPA (P22, P49)
 * Control de visibilidad, niebla de guerra, costes de marcha, asignación de exploradores
 * y descubrimientos territoriales deterministas. Sin acceso directo a base de datos.
 */
import { EXPLORATION, MAP, TERRAINS, type TerrainType } from "./balanceConfig";
import {
  cellId,
  hexDistance,
  hexNeighbors,
  isInsideWorld,
  type HexCoord,
  type WorldCell,
} from "./territoryRules";
import { applyCivilizationExploration } from "./civilizationRules";

export type CellExplorationState = "owned" | "explored" | "exploring" | "fog";

/**
 * [2026-12-17, norma de Nacho] Ver una casilla NO es haberla explorado con
 * espías, y solo lo segundo habilita conquistarla con ejército (cada casilla
 * nueva hasta el tope de 100/ciudad: primero misión de espía completada,
 * después marcha de tropas adyacente; ningún camino automático o gratuito
 * concede territorios).
 *
 * Origen (`source`) de cada fila de `exploredTerritories`:
 * - `"spy"`: misión de espía completada (`completeExpedition`). Único origen
 *   que cuenta como «despejada con espía» a efectos de conquista.
 * - `"reopening"`: visión concedida por la migración de reapertura (disco
 *   radio 5 alrededor de la capital + casillas propias). Da visión, no
 *   habilita conquista: hay que mandar igualmente el espía.
 * - `"expedition"`: expedición heredada sin espías; tampoco habilita.
 *
 * Filas heredadas sin `source` (anteriores a esta marca): la reapertura del
 * 2026-12-17 borró toda la niebla previa e insertó su visión con la nota
 * `REOPENING_FOG_NOTE`, así que una fila sin marca con esa nota es visión de
 * migración y una fila sin marca con cualquier otra nota (o sin nota) solo
 * pudo nacer de una misión de espía completada tras la reapertura, el único
 * otro escritor de la tabla. Ese es el criterio documentado para lo heredado.
 */
export const REOPENING_FOG_NOTE = "Reapertura: entorno de la nueva capital";

export type ExploredTerritorySource = "spy" | "reopening" | "expedition";

export function isSpyExploredRecord(record: {
  source?: string | null;
  discoveryNote?: string | null;
}): boolean {
  if (record.source) return record.source === "spy";
  return record.discoveryNote !== REOPENING_FOG_NOTE;
}

export interface ExplorationCosts {
  gold: number;
  food: number;
}

export interface ExplorationPlan {
  distance: number;
  durationSeconds: number;
  durationMs: number;
  costs: ExplorationCosts;
  scoutsRequired: number;
}

export interface ExplorationDiscovery {
  description: string;
  isFreeTerritory: boolean;
  ownerKingdomName: string | null;
  resourceReward?: {
    resource: "gold" | "wood" | "stone" | "iron" | "food";
    amount: number;
  };
}

/**
 * [P22] Calcula el conjunto de celdas inicialmente conocidas alrededor del territorio principal.
 * Incluye la capital y sus vecinos inmediatos (radio 1 = 7 hexágonos en total).
 */
export function getInitialSightCellIds(
  homeCoord: HexCoord | null,
  sightRadius: number = EXPLORATION.INITIAL_SIGHT_RADIUS,
  worldRadius: number = MAP.RADIUS
): string[] {
  if (!homeCoord) return [];
  const result: string[] = [];
  for (let q = -sightRadius; q <= sightRadius; q++) {
    for (let r = Math.max(-sightRadius, -q - sightRadius); r <= Math.min(sightRadius, -q + sightRadius); r++) {
      const coord: HexCoord = { q: homeCoord.q + q, r: homeCoord.r + r };
      if (isInsideWorld(coord, worldRadius)) {
        result.push(cellId(coord.q, coord.r));
      }
    }
  }
  return result;
}

/**
 * [P22 / FASE 2] Fórmulas de costes progresivos de exploración según la distancia logística:
 * - Distancias 1 a 5: 30 oro, 40 alimentos (constante base)
 * - Distancias > 5: 5 × d + 5 oro, 10 × d - 10 alimentos
 */
export function calculateBaseExplorationCosts(distance: number): ExplorationCosts {
  const d = Math.max(1, distance);
  if (d <= 5) {
    return { gold: 30, food: 40 };
  }
  return {
    gold: 5 * d + 5,
    food: 10 * d - 10,
  };
}

export const MIN_EXPLORATION_DURATION_MS = EXPLORATION.MIN_DURATION_MS;

/**
 * [2026-12-17] Colaboración multi-espía: el jugador elige cuántos espías
 * manda a una casilla con niebla y la misión se acelera dividiendo la
 * duración base entre la raíz cuadrada del número de espías
 * (1 espía = duración base; 4 espías = mitad; 9 = un tercio),
 * respetando siempre la duración mínima global.
 */
export function explorationDurationWithSpiesMs(baseDurationMs: number, spiesCount: number): number {
  const n = Math.max(1, Math.floor(Number.isFinite(spiesCount) ? spiesCount : 1));
  return Math.max(MIN_EXPLORATION_DURATION_MS, Math.ceil(baseDurationMs / Math.sqrt(n)));
}

/**
 * Calcula la duración de exploración en milisegundos dividiendo por (1 + explorationSpeedBonus)
 * y respetando el mínimo global de exploración.
 */
export function calculateExplorationDurationMs(
  baseDurationMs: number,
  explorationSpeedBonus = 0
): number {
  const safeBaseDurationMs = Math.max(0, Number.isFinite(baseDurationMs) ? baseDurationMs : 0);
  const safeBonus = Math.max(0, Number.isFinite(explorationSpeedBonus) ? explorationSpeedBonus : 0);
  const explorationSpeedMultiplier = 1 + safeBonus;
  return Math.max(
    MIN_EXPLORATION_DURATION_MS,
    Math.ceil(safeBaseDurationMs / explorationSpeedMultiplier)
  );
}

/**
 * Fuente única de cálculo del plan de exploración (distancia, costes, bonificación cultural
 * y bonificación tecnológica centralizada explorationSpeedBonus).
 */
export function computeExplorationPlan(input: {
  distance: number;
  civilization?: string;
  explorationSpeedBonus?: number;
  explorationCostReduction?: number;
}): ExplorationPlan {
  const distance = Math.max(1, input.distance);
  const baseCosts = calculateBaseExplorationCosts(distance);
  const baseDurationMs = EXPLORATION.SECONDS_PER_HEX * distance * 1000;

  // Aplicar bonificaciones pasivas culturales (Navajos: Math.floor(costeBase * 0.80), Vikingos: duration * 0.85)
  const civExploration = applyCivilizationExploration(baseCosts, baseDurationMs, input.civilization);

  // Aplicar reducción tecnológica de coste de exploración
  const safeCostReduction = Number.isFinite(input.explorationCostReduction)
    ? Math.max(0, Math.min(1, input.explorationCostReduction as number))
    : 0;
  const costs: ExplorationCosts = safeCostReduction > 0
    ? {
        gold: Math.max(1, Math.floor(civExploration.costs.gold * (1 - safeCostReduction) + 1e-9)),
        food: Math.max(1, Math.floor(civExploration.costs.food * (1 - safeCostReduction) + 1e-9)),
      }
    : civExploration.costs;

  // Aplicar bonificación tecnológica centralizada de velocidad de exploración
  const durationMs = calculateExplorationDurationMs(
    civExploration.durationMs,
    input.explorationSpeedBonus ?? 0
  );
  const durationSeconds = Math.ceil(durationMs / 1000);

  return {
    distance,
    durationSeconds,
    durationMs,
    costs,
    scoutsRequired: EXPLORATION.SCOUTS_REQUIRED,
  };
}

/**
 * Valida si una celda puede ser explorada por el reino.
 * Exige:
 * 1. Estar dentro del mundo.
 * 2. No estar ya poseída ni explorada CON ESPÍAS. [2026-12-17] Verla (vista
 *    inicial radio 1 o visión de la reapertura radio 5) no basta para
 *    conquistarla, así que sí se puede mandar el espía a una casilla visible
 *    aún no explorada con espías; sin esto, el anillo adyacente a la capital
 *    sería inconquistable para siempre.
 * 3. No tener ya una expedición en camino.
 * 4. No exceder el límite de expediciones activas.
 * 5. Adyacencia: debe limitar con al menos una celda ya conocida/poseída
 *    (expansión de frontera), o ser ya visible para el reino.
 * 6. Disponer de espías y recursos suficientes (costes progresivos según distancia logística).
 */
export function canStartExploration(input: {
  targetCoord: HexCoord;
  targetCellId: string;
  knownCellIds: ReadonlySet<string>;
  activeCellIds: ReadonlySet<string>;
  ownedCoords: ReadonlyArray<HexCoord>;
  /** Casillas con misión de espía completada; si se omite, se usa el criterio heredado (conocida = explorada). */
  spyExploredCellIds?: ReadonlySet<string>;
  /** Casillas poseídas; si se omite, se usa el criterio heredado. */
  ownedCellIds?: ReadonlySet<string>;
  availableCivil?: number;
  availableSpies?: number;
  currentResources: { gold: number; food: number };
  activeExpeditionsCount: number;
  worldRadius?: number;
  civilization?: string;
  explorationSpeedBonus?: number;
  explorationCostReduction?: number;
}): { success: true; plan: ExplorationPlan } | { success: false; error: string } {
  const worldRadius = input.worldRadius ?? MAP.RADIUS;

  if (!isInsideWorld(input.targetCoord, worldRadius)) {
    return { success: false, error: "La celda seleccionada está fuera de los límites del mapa conocido." };
  }

  if (input.spyExploredCellIds || input.ownedCellIds) {
    if (input.ownedCellIds?.has(input.targetCellId)) {
      return { success: false, error: "Este territorio ya es de tu reino; no necesita exploración con espías." };
    }
    if (input.spyExploredCellIds?.has(input.targetCellId)) {
      return { success: false, error: "Este territorio ya ha sido explorado con espías por tu reino." };
    }
  } else if (input.knownCellIds.has(input.targetCellId)) {
    return { success: false, error: "Este territorio ya ha sido explorado y cartografiado por tu reino." };
  }

  if (input.activeCellIds.has(input.targetCellId)) {
    return { success: false, error: "Ya hay una expedición de exploración en camino hacia esta celda." };
  }

  if (input.activeExpeditionsCount >= EXPLORATION.MAX_CONCURRENT_EXPEDITIONS) {
    return {
      success: false,
      error: `Ya tienes el máximo de expediciones de exploración activas (${EXPLORATION.MAX_CONCURRENT_EXPEDITIONS}). Espera a que concluya o cancélala.`,
    };
  }

  // Comprobar adyacencia a territorios conocidos (expansión desde las
  // fronteras). Una casilla ya visible (vista inicial / reapertura) no
  // necesita frontera: ya se ve, solo falta explorarla con espías.
  const neighbors = hexNeighbors(input.targetCoord, worldRadius);
  const bordersKnown =
    input.knownCellIds.has(input.targetCellId) ||
    neighbors.some((n) => input.knownCellIds.has(cellId(n.q, n.r)));
  if (!bordersKnown) {
    return {
      success: false,
      error: "Para enviar una expedición, la celda debe limitar con un territorio ya conocido o poseído por tu reino.",
    };
  }

  // Cálculo de distancia al territorio propio más cercano
  let distance = 1;
  if (input.ownedCoords.length > 0) {
    distance = Math.max(1, Math.min(...input.ownedCoords.map((c) => hexDistance(c, input.targetCoord))));
  }

  const plan = computeExplorationPlan({
    distance,
    civilization: input.civilization,
    explorationSpeedBonus: input.explorationSpeedBonus,
    explorationCostReduction: input.explorationCostReduction,
  });
  const costs: ExplorationCosts = plan.costs;

  const spiesCount = (input as any).availableSpies ?? input.availableCivil ?? 0;
  if (spiesCount < EXPLORATION.SCOUTS_REQUIRED) {
    return {
      success: false,
      error: `No tienes espías profesionales disponibles en tu reino (disponibles: ${spiesCount}). Recluta espías en el Cuartel.`,
    };
  }

  if (input.currentResources.gold < costs.gold) {
    return {
      success: false,
      error: `Oro insuficiente: se requieren ${costs.gold} monedas y dispones de ${Math.floor(input.currentResources.gold)}.`,
    };
  }

  if (input.currentResources.food < costs.food) {
    return {
      success: false,
      error: `Alimentos insuficientes: se requieren ${costs.food} raciones para aprovisionar la expedición y dispones de ${Math.floor(input.currentResources.food)}.`,
    };
  }

  return {
    success: true,
    plan,
  };
}

/** Progreso de exploración acotado entre 0 % y 100 %. */
export function explorationProgress(startedAt: number, durationMs: number, nowMs: number): number {
  if (durationMs <= 0) return 100;
  const elapsed = nowMs - startedAt;
  if (elapsed <= 0) return 0;
  if (elapsed >= durationMs) return 100;
  return Math.min(100, Math.floor((elapsed / durationMs) * 100));
}

/** Reembolso al cancelar expedición en marcha (50 % según regla D-04 / D-21). */
export function calculateExplorationRefund(costs: ExplorationCosts): ExplorationCosts {
  return {
    gold: Math.floor(costs.gold * EXPLORATION.CANCELLATION_REFUND_RATIO),
    food: Math.floor(costs.food * EXPLORATION.CANCELLATION_REFUND_RATIO),
  };
}

/**
 * Genera el hallazgo o recompensa de descubrimiento de forma determinista y coherente con el terreno.
 */
export function generateExplorationDiscovery(
  cell: WorldCell,
  ownerKingdomName?: string | null
): ExplorationDiscovery {
  const terrainInfo = TERRAINS[cell.terrain as TerrainType];
  const terrainLabel = terrainInfo?.label ?? cell.terrain;

  if (ownerKingdomName) {
    return {
      description: `Los exploradores han avistado asentamientos del reino soberano ${ownerKingdomName} en este territorio (${terrainLabel}).`,
      isFreeTerritory: false,
      ownerKingdomName,
    };
  }

  // Territorio libre (P49): recompensa inicial moderada de reconocimiento
  let reward: ExplorationDiscovery["resourceReward"];
  let note = `Tierras libres descubiertas y cartografiadas en ${cell.cellId} (${terrainLabel}).`;

  switch (cell.terrain) {
    case "llanura":
      reward = { resource: "food", amount: 50 };
      note += " Los exploradores recolectaron 50 raciones de grano silvestre.";
      break;
    case "bosque":
      reward = { resource: "wood", amount: 50 };
      note += " Se talaron y transportaron 50 haces de madera de calidad.";
      break;
    case "colina":
      reward = { resource: "stone", amount: 50 };
      note += " Se localizaron canteras superficiales (+50 bloques de piedra).";
      break;
    case "montana":
      reward = { resource: "iron", amount: 40 };
      note += " Se detectaron afloramientos minerales ricos en hierro (+40 lingotes).";
      break;
    case "rio":
      reward = { resource: "food", amount: 50 };
      note += " Ribera fluvial con abundante pesca cartografiada (+50 alimentos).";
      break;
    case "costa":
      reward = { resource: "gold", amount: 30 };
      note += " Rutas marítimas y perlas de costa identificadas (+30 oro).";
      break;
    default:
      reward = { resource: "food", amount: 30 };
      break;
  }

  return {
    description: note,
    isFreeTerritory: true,
    ownerKingdomName: null,
    resourceReward: reward,
  };
}

/**
 * [BETA PARLAMENTO]: Identifica si un reino es de demostración, pruebas o verificación.
 * Estos reinos no deben figurar como rivales legítimos en el Parlamento.
 */
export function isTestOrDemoKingdom(kingdom: {
  userId?: string | null;
  name?: string | null;
  monarchName?: string | null;
}): boolean {
  if (kingdom.userId === "guest_g9ai8cz") return true;
  const name = (kingdom.name ?? "").toLowerCase().trim();
  const monarch = (kingdom.monarchName ?? "").toLowerCase().trim();

  // El reino de demostración Iberia oficial no es un rival de combate real
  if (name === "reino de iberia" || name === "iberia") return true;
  if (name.includes("prueba") || name.includes("pruebas")) return true;
  if (name.includes("verificaci") || name.includes("verificacion") || name.includes("verificación")) return true;
  if (name.includes("test")) return true;

  if (monarch.includes("test") || monarch.includes("prueba") || monarch.includes("verificaci")) return true;
  if (monarch === "rey arturo") return true;

  return false;
}

/**
 * [BETA PARLAMENTO]: Determina si un reino objetivo ha sido descubierto en el mapa por un reino observador.
 * Un reino se considera descubierto si el observador conoce al menos una de las celdas
 * territoriales que dicho reino posee (su territorio principal o territorios anexionados).
 */
export function isKingdomDiscoveredOnMap(
  targetKingdomId: string,
  knownCellIds: ReadonlySet<string>,
  targetOwnedCellIds: ReadonlyArray<string>,
  targetHomeTerritoryId?: string | null
): boolean {
  if (targetHomeTerritoryId && knownCellIds.has(targetHomeTerritoryId)) {
    return true;
  }
  return targetOwnedCellIds.some((cellId) => knownCellIds.has(cellId));
}

/**
 * [BETA PARLAMENTO]: Filtra la lista de reinos candidatos para el Parlamento, devolviendo
 * únicamente aquellos de jugadores reales descubiertos en el mapa por el reino observador,
 * excluyendo reinos de demostración, pruebas o verificación y deduplicando por nombre.
 */
export function filterDiscoveredKingdoms<T extends { kingdomId: string; name?: string; monarchName?: string; userId?: string }>(
  viewerKingdomId: string,
  candidates: ReadonlyArray<T>,
  discoveredKingdomIds: ReadonlySet<string>
): T[] {
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const result: T[] = [];

  for (const k of candidates) {
    if (k.kingdomId === viewerKingdomId) continue;
    if (seenIds.has(k.kingdomId)) continue;
    if (!discoveredKingdomIds.has(k.kingdomId)) continue;
    if (isTestOrDemoKingdom(k)) continue;

    const normName = (k.name ?? "").toLowerCase().trim();
    if (normName && seenNames.has(normName)) continue;
    if (normName) seenNames.add(normName);

    seenIds.add(k.kingdomId);
    result.push(k);
  }

  return result;
}



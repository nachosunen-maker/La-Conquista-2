/**
 * LA CONQUISTA — CARAVANA DE FUNDACIÓN (diseño aprobado 2026-12-14)
 * Reglas puras: coste por ciudad, límite de 10, separación considerable entre
 * ciudades y duración de marcha con la matemática existente (marchTimeSeconds).
 * La interceptación/saqueo en ruta queda para la actualización completa de
 * caravanas; aquí se implementa lo mínimo coherente: crear, viajar y fundar.
 */
import { EXPANSION, MAP, resourceNameSpanish, type ResourceCosts } from "./balanceConfig";
import type { ResourceType } from "./economyCalculations";
import { hexDistance, isInsideWorld, marchTimeSeconds, type HexCoord } from "./territoryRules";
import { maxCitiesUnlocked } from "./technologyRules";

/** Coste de la caravana que funda la ciudad número `cityNumber` (2 = primera nueva). */
export function foundationCaravanCosts(cityNumber: number): ResourceCosts {
  const steps = Math.max(0, Math.floor(cityNumber) - 2);
  const factor = Math.pow(EXPANSION.CARAVAN_COST_GROWTH, steps);
  const round100 = (value: number) => Math.round((value * factor) / 100) * 100;
  const base = EXPANSION.CARAVAN_BASE_COSTS;
  return {
    gold: round100(base.gold),
    wood: round100(base.wood),
    stone: round100(base.stone),
    iron: round100(base.iron),
    food: round100(base.food),
  };
}

export interface FoundationCaravanPlan {
  cityNumber: number;
  costs: ResourceCosts;
  origin: HexCoord;
  target: HexCoord;
  distance: number;
  durationMs: number;
  completesAt: number;
}

export function createFoundationCaravanPlan(input: {
  completedTechnologyIds: ReadonlyArray<string>;
  /** Ciudades ya fundadas contando la capital. */
  citiesOwned: number;
  /** Caravanas de fundación ya en ruta (ocupan plaza de ciudad). */
  caravansInTransit: number;
  resources: Record<ResourceType, number>;
  origin: HexCoord;
  target: HexCoord;
  /** Coordenadas de todas las ciudades existentes conocidas (propias y ajenas). */
  existingCityCoords: ReadonlyArray<HexCoord>;
  targetOccupied: boolean;
  now: number;
  marchSpeedBonus?: number;
}): { success: true; plan: FoundationCaravanPlan } | { success: false; error: string } {
  const maxCities = maxCitiesUnlocked(input.completedTechnologyIds);
  const committed = input.citiesOwned + input.caravansInTransit;
  if (committed >= EXPANSION.MAX_CITIES) {
    return { success: false, error: `Ya tienes el máximo de ${EXPANSION.MAX_CITIES} ciudades.` };
  }
  if (committed >= maxCities) {
    return {
      success: false,
      error: `Investiga Nuevos Horizontes ${committed} para desbloquear la ciudad ${committed + 1}.`,
    };
  }
  if (!isInsideWorld(input.target, MAP.RADIUS)) {
    return { success: false, error: "La casilla destino está fuera del mapa." };
  }
  if (input.targetOccupied) {
    return { success: false, error: "La casilla destino ya tiene dueño." };
  }
  for (const coord of input.existingCityCoords) {
    if (hexDistance(coord, input.target) < EXPANSION.MIN_CITY_SEPARATION_HEX) {
      return {
        success: false,
        error: `Demasiado cerca de otra ciudad: se exigen ${EXPANSION.MIN_CITY_SEPARATION_HEX} hexágonos de separación.`,
      };
    }
  }
  const cityNumber = committed + 1;
  const costs = foundationCaravanCosts(cityNumber);
  for (const resource of ["gold", "wood", "stone", "iron", "food"] as const) {
    const balance = input.resources[resource];
    if (!Number.isFinite(balance) || balance < costs[resource]) {
      return {
        success: false,
        error: `Recursos insuficientes: ${resourceNameSpanish(resource)} requiere ${costs[resource].toLocaleString("es-ES")} y hay ${Math.floor(balance || 0).toLocaleString("es-ES")}.`,
      };
    }
  }
  const distance = hexDistance(input.origin, input.target);
  const durationSeconds = marchTimeSeconds(
    distance,
    1,
    EXPANSION.CARAVAN_MARCH_MULTIPLIER,
    1,
    input.marchSpeedBonus ?? 0
  );
  return {
    success: true,
    plan: {
      cityNumber,
      costs,
      origin: input.origin,
      target: input.target,
      distance,
      durationMs: durationSeconds * 1000,
      completesAt: input.now + durationSeconds * 1000,
    },
  };
}

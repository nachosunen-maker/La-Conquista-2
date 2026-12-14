/**
 * LA CONQUISTA — CARAVANA DE FUNDACIÓN (diseño aprobado 2026-12-14)
 * Reglas puras: coste por ciudad, límite de 10, separación considerable entre
 * ciudades y duración de marcha con la matemática existente (marchTimeSeconds).
 * Anti-oráculo de niebla (auditoría 2026-12-14): fundar exige que la casilla
 * destino sea CONOCIDA por el reino (niebla: propia, visión inicial, explorada
 * o expedición vencida — ver `readKnownCellIds` en territories.ts). Para una
 * casilla no conocida el error es siempre el mismo genérico, esté libre,
 * ocupada o demasiado cerca de otra ciudad, para que sondear el mapa con
 * intentos de fundación no revele nada. El error específico de cercanía solo
 * se da cuando la ciudad que incumple la separación también es conocida; si
 * está en la niebla, se devuelve el genérico.
 * La interceptación/saqueo en ruta queda para la actualización completa de
 * caravanas; aquí se implementa lo mínimo coherente: crear, viajar y fundar.
 */
import { EXPANSION, MAP, resourceNameSpanish, type ResourceCosts } from "./balanceConfig";
import type { ResourceType } from "./economyCalculations";
import { hexDistance, isInsideWorld, marchTimeSeconds, type HexCoord } from "./territoryRules";
import { maxCitiesUnlocked } from "./technologyRules";

/** Coste de la caravana que funda la ciudad número `cityNumber` (2 = primera nueva). */
export function foundationCaravanCosts(cityNumber: number): ResourceCosts {
  const city = Math.max(2, Math.floor(cityNumber));
  // x1,5 hasta la 7.ª ciudad; x1,10 desde la 8.ª [OPCIÓN B 2026-12-14],
  // para que quepa en el almacén alcanzable real (436.700, Mercado 60).
  const earlySteps = Math.min(city, EXPANSION.CARAVAN_LATE_FROM_CITY - 1) - 2;
  const lateSteps = Math.max(0, city - EXPANSION.CARAVAN_LATE_FROM_CITY + 1);
  const factor =
    Math.pow(EXPANSION.CARAVAN_COST_GROWTH, earlySteps) *
    Math.pow(EXPANSION.CARAVAN_LATE_COST_GROWTH, lateSteps);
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

/**
 * Error único para todo destino que el reino no puede verificar en su mapa
 * conocido: casilla no explorada, o separación incumplida por una ciudad que
 * sigue en la niebla. No distingue ocupación de cercanía a propósito.
 */
export const FOUNDATION_TARGET_UNAVAILABLE_ERROR =
  "No puedes fundar en esa casilla: debe estar explorada por tu reino, libre y con la separación exigida respecto a otras ciudades.";

/** ¿Hay alguna ciudad/castillo a menos de la separación mínima del destino? */
export function hasCityWithinSeparation(
  target: HexCoord,
  existingCityCoords: ReadonlyArray<HexCoord>
): boolean {
  return existingCityCoords.some(
    (coord) => hexDistance(coord, target) < EXPANSION.MIN_CITY_SEPARATION_HEX
  );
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
  /** Coordenadas de todas las ciudades/castillos existentes (propias y ajenas). */
  existingCityCoords: ReadonlyArray<HexCoord>;
  targetOccupied: boolean;
  /**
   * Casillas conocidas por el reino según la niebla ("q,r"): propias, visión
   * inicial, exploradas y expediciones vencidas (`readKnownCellIds`). El
   * destino debe estar entre ellas; sin esto no se puede fundar a ciegas.
   */
  knownCellIds: ReadonlySet<string>;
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
  // Niebla primero: si el destino no es conocido, el mismo error genérico
  // esté libre, ocupado o cerca de otra ciudad (sin oráculo de sondeo).
  if (!input.knownCellIds.has(`${input.target.q},${input.target.r}`)) {
    return { success: false, error: FOUNDATION_TARGET_UNAVAILABLE_ERROR };
  }
  if (input.targetOccupied) {
    return { success: false, error: "La casilla destino ya tiene dueño." };
  }
  const tooCloseCoords = input.existingCityCoords.filter(
    (coord) => hexDistance(coord, input.target) < EXPANSION.MIN_CITY_SEPARATION_HEX
  );
  if (tooCloseCoords.length > 0) {
    // Solo se explica la cercanía si alguna ciudad en conflicto es conocida;
    // una ciudad en la niebla no debe revelarse a través del error.
    const anyKnownConflict = tooCloseCoords.some((coord) =>
      input.knownCellIds.has(`${coord.q},${coord.r}`)
    );
    return {
      success: false,
      error: anyKnownConflict
        ? `Demasiado cerca de otra ciudad: se exigen ${EXPANSION.MIN_CITY_SEPARATION_HEX} hexágonos de separación.`
        : FOUNDATION_TARGET_UNAVAILABLE_ERROR,
    };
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

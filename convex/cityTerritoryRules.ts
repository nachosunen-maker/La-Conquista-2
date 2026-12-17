/**
 * LA CONQUISTA — REGLAS PURAS DE TERRITORIO POR CIUDAD (2026-12-17)
 *
 * Decisiones de Nacho:
 * - Máximo 100 hexágonos POR CIUDAD (la capital es la primera ciudad; la
 *   casilla de la propia ciudad cuenta dentro de sus 100).
 * - Cada casilla conquistada se asigna a la ciudad propia MÁS CERCANA; si
 *   esa ciudad ya tiene 100, la casilla NO se puede conquistar (no se
 *   reasigna a otra ciudad con hueco).
 * - Ciudad fundada por caravana nace con sus 100 huecos libres; los
 *   hexágonos ya poseídos no cambian de ciudad asignada.
 * - Círculo protegido de radio 5 alrededor de cada CAPITAL (solo capital):
 *   esas casillas solo puede conquistarlas/reclamarlas su dueño. Protege
 *   también frente a la reclamación tras victoria aplastante del Parlamento
 *   y frente a la transferencia por marcha victoriosa heredada: la batalla
 *   puede ganarse, pero la casilla del círculo ajeno no cambia de dueño.
 * - Los territorios existentes sin `cityKey` se tratan como de la capital
 *   hasta que la herramienta de traslado/recorte los asigne.
 *
 * Sin acceso a Convex: funciones puras reutilizadas por reclamación, marcha
 * neutral y transferencia territorial.
 */
import { TERRITORIES } from "./balanceConfig";
import {
  civilizationSectorForCell,
  hexDistance,
  type HexCoord,
} from "./territoryRules";

export { civilizationSectorForCell };

/** Clave de ciudad para la capital en `territories.cityKey`. */
export const CAPITAL_CITY_KEY = "capital";

export interface KingdomCity extends HexCoord {
  /** "capital" o el id (texto) de la fila de `cities`. */
  cityKey: string;
  name: string;
  isCapital: boolean;
}

export interface OwnedTerritoryRef {
  cellId: string;
  q: number;
  r: number;
  cityKey?: string | null;
}

export interface ForeignCapital extends HexCoord {
  kingdomId: string;
  kingdomName?: string | null;
}

/** Ciudad a la que cuenta una casilla poseída (legacy sin asignar = capital). */
export function territoryCityKey(territory: { cityKey?: string | null }): string {
  return territory.cityKey && territory.cityKey.length > 0
    ? territory.cityKey
    : CAPITAL_CITY_KEY;
}

/**
 * Ciudad propia más cercana a una casilla. Desempate determinista: a igual
 * distancia gana la capital; si sigue el empate, la clave menor.
 */
export function nearestKingdomCity(
  cities: ReadonlyArray<KingdomCity>,
  target: HexCoord
): { city: KingdomCity; distance: number } | null {
  let best: { city: KingdomCity; distance: number } | null = null;
  for (const city of cities) {
    const distance = hexDistance(city, target);
    if (
      !best ||
      distance < best.distance ||
      (distance === best.distance && city.isCapital && !best.city.isCapital) ||
      (distance === best.distance &&
        city.isCapital === best.city.isCapital &&
        city.cityKey < best.city.cityKey)
    ) {
      best = { city, distance };
    }
  }
  return best;
}

/** Conteo de hexágonos por ciudad (legacy sin cityKey cuenta para la capital). */
export function countTerritoriesByCity(
  owned: ReadonlyArray<OwnedTerritoryRef>
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const territory of owned) {
    const key = territoryCityKey(territory);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

export type CityAcquisitionBlockReason =
  | "protected_circle"
  | "city_full"
  | "no_city";

export interface CityAcquisitionValidation {
  allowed: boolean;
  /** Ciudad a la que se asignaría la casilla (null si el reino no tiene ciudades). */
  cityKey: string | null;
  cityName: string | null;
  /** Hexágonos actuales de esa ciudad. */
  cityCount: number;
  maxPerCity: number;
  blockReason?: CityAcquisitionBlockReason;
  /** Capital ajena cuyo círculo protegido bloquea, si aplica. */
  protectingCapital?: ForeignCapital;
  error?: string;
}

/**
 * Valida adquirir una casilla (neutral o transferida) para un reino:
 * 1. Círculo protegido: si la casilla está a ≤5 de una capital ajena, bloqueada.
 * 2. Tope por ciudad: la ciudad propia más cercana debe tener <100.
 */
export function validateCityTerritoryAcquisition(input: {
  cities: ReadonlyArray<KingdomCity>;
  owned: ReadonlyArray<OwnedTerritoryRef>;
  target: HexCoord;
  foreignCapitals?: ReadonlyArray<ForeignCapital>;
  maxPerCity?: number;
  protectedRadius?: number;
}): CityAcquisitionValidation {
  const maxPerCity = input.maxPerCity ?? TERRITORIES.MAX_PER_CITY;
  const protectedRadius =
    input.protectedRadius ?? TERRITORIES.CAPITAL_PROTECTED_RADIUS;

  const nearest = nearestKingdomCity(input.cities, input.target);
  const counts = countTerritoriesByCity(input.owned);
  const cityCount = nearest ? counts.get(nearest.city.cityKey) ?? 0 : 0;

  for (const capital of input.foreignCapitals ?? []) {
    if (hexDistance(capital, input.target) <= protectedRadius) {
      const owner = capital.kingdomName ? ` de ${capital.kingdomName}` : "";
      return {
        allowed: false,
        cityKey: nearest?.city.cityKey ?? null,
        cityName: nearest?.city.name ?? null,
        cityCount,
        maxPerCity,
        blockReason: "protected_circle",
        protectingCapital: capital,
        error:
          `Esta casilla está dentro del círculo protegido de la capital${owner} ` +
          `(radio ${protectedRadius}): solo su dueño puede conquistarla. ` +
          `Así ningún reino puede quedar encerrado por un vecino.`,
      };
    }
  }

  if (!nearest) {
    return {
      allowed: false,
      cityKey: null,
      cityName: null,
      cityCount: 0,
      maxPerCity,
      blockReason: "no_city",
      error: "Tu reino aún no tiene capital ni ciudades en el mapa.",
    };
  }

  if (cityCount >= maxPerCity) {
    return {
      allowed: false,
      cityKey: nearest.city.cityKey,
      cityName: nearest.city.name,
      cityCount,
      maxPerCity,
      blockReason: "city_full",
      error:
        `${nearest.city.name} ya tiene sus ${maxPerCity} hexágonos ` +
        `(${cityCount}/${maxPerCity}) y es tu ciudad más cercana a esta casilla: ` +
        `no puedes conquistarla. Funda una ciudad nueva cerca para seguir creciendo por aquí.`,
    };
  }

  return {
    allowed: true,
    cityKey: nearest.city.cityKey,
    cityName: nearest.city.name,
    cityCount,
    maxPerCity,
  };
}

export function isInCivilizationSector(
  coord: HexCoord,
  civilization: string
): boolean {
  return civilizationSectorForCell(coord) === civilization;
}

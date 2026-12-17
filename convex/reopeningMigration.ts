/**
 * LA CONQUISTA — HERRAMIENTA DE REAPERTURA (2026-12-17, decisiones de Nacho)
 *
 * Herramienta interna por lotes, idempotente y con dry-run, para la ventana de
 * reapertura tras la parada del 12-nov al 17-dic:
 *  1. Traslada cada reino con capital a la zona de su civilización
 *     (sector del ancla, separación ≥20 entre capitales, sin solapes,
 *     círculos protegidos libres, terreno destino parecido), conservando
 *     la forma relativa de sus territorios y ciudades fundadas.
 *  2. Recorta a 100 hexágonos por ciudad: cada ciudad conserva sus 100
 *     casillas más cercanas (la casilla de la ciudad siempre se conserva);
 *     el resto vuelve a neutral.
 *  3. Resetea la niebla: solo queda visible el entorno de la nueva capital
 *     (disco radio 5) más las casillas propias conservadas.
 *  4. Amnistía total: reloj de liquidación a la fecha de reapertura,
 *     desafíos abiertos cancelados sin penalización, marchas en curso
 *     canceladas con devolución de tropas, exploraciones y caravanas de
 *     fundación canceladas con reembolso íntegro, colas y contratos
 *     desplazados para conservar el tiempo restante que tenían al parar.
 *  5. Reconcilia el censo heredado incoherente:
 *     total = asignados a oficios + civiles libres + personal militar
 *     (activos + heridos, ponderado por población por unidad) + población
 *     reservada en cola de entrenamiento. No se inventan ni se borran
 *     personas: el total pasa a ser la suma real de sus partes.
 *  6. Asigna cityKey explícito a todos los territorios conservados.
 *
 * Idempotencia: cada reino trasladado queda marcado con
 * `reopeningMigrationId`; ejecutar de nuevo con el mismo operationId no
 * mueve ni recorta nada más. El dry-run no escribe absolutamente nada.
 *
 * Solo interna: se ejecuta desde el panel/CLI de Convex por el
 * administrador, nunca desde la web del juego.
 */
import { v } from "convex/values";
import { internalMutation, type MutationCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  CIVILIZATION_ZONES,
  MAP,
  TERRAINS,
  TERRITORIES,
  UNITS,
  type TerrainType,
  type UnitType,
} from "./balanceConfig";
import {
  cellId as makeCellId,
  civilizationSectorForCell,
  hexDistance,
  isInsideWorld,
  parseCellId,
  terrainForCell,
  type HexCoord,
} from "./territoryRules";
import { CAPITAL_CITY_KEY, nearestKingdomCity, type KingdomCity } from "./cityTerritoryRules";
import { REOPENING_FOG_NOTE } from "./explorationRules";
import { normalizeCivilizationId } from "./civilizationRules";

export const REOPENING_OPERATION_ID = "reapertura-2026-12";

interface KingdomPlan {
  kingdom: Doc<"kingdoms">;
  civilization: string | null;
  capitalFrom: HexCoord;
  capitalTo: HexCoord;
  anchorDistance: number;
  zoneRadiusUsed: number;
  delta: HexCoord;
  kept: Array<{ doc: Doc<"territories"> | null; from: HexCoord; to: HexCoord; cityKey: string; isHome: boolean }>;
  releasedCount: number;
  releasedDocIds: string[];
  territoriesBefore: number;
  terrainBonusBefore: Record<string, number>;
  terrainBonusAfter: Record<string, number>;
  censusBefore: number | null;
  censusAfter: number | null;
  censusParts: { assigned: number; available: number; military: number; queued: number } | null;
  alreadyMigrated: boolean;
}

const TERRAIN_TYPES = Object.keys(TERRAINS) as TerrainType[];
const TERRAIN_INDEX = new Map(TERRAIN_TYPES.map((t, i) => [t, i]));

/** Conteo de terrenos con caché: la búsqueda de destino evalúa miles de
 *  posiciones solapadas; sin caché era el cuello de botella del timeout. */
function terrainCounts(cells: HexCoord[], cache: Map<number, number>): number[] {
  const counts = new Array(TERRAIN_TYPES.length).fill(0);
  for (const cell of cells) {
    const key = (cell.q + 256) * 512 + (cell.r + 256);
    let idx = cache.get(key);
    if (idx === undefined) {
      idx = TERRAIN_INDEX.get(terrainForCell(cell.q, cell.r) as TerrainType) ?? 0;
      cache.set(key, idx);
    }
    counts[idx]++;
  }
  return counts;
}

function bonusesFromCounts(counts: number[]): Record<string, number> {
  const totals: Record<string, number> = {};
  counts.forEach((count, i) => {
    if (!count) return;
    for (const [job, bonus] of Object.entries(TERRAINS[TERRAIN_TYPES[i]].production)) {
      totals[job] = (totals[job] ?? 0) + (bonus ?? 0) * count;
    }
  });
  return totals;
}

function terrainBonuses(cells: HexCoord[], cache: Map<number, number> = new Map()): Record<string, number> {
  return bonusesFromCounts(terrainCounts(cells, cache));
}

function bonusDistance(a: Record<string, number>, b: Record<string, number>): number {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let sum = 0;
  for (const key of keys) sum += Math.abs((a[key] ?? 0) - (b[key] ?? 0));
  return sum;
}

/** Estado acotado a un reino (lecturas por índice, nunca tablas enteras). */
interface State {
  kingdoms: Doc<"kingdoms">[];
  territories: Doc<"territories">[];
  cities: Doc<"cities">[];
  population: Doc<"population">[];
  populationJobs: Doc<"populationJobs">[];
  armyUnits: Doc<"armyUnits">[];
  trainingQueue: Doc<"trainingQueue">[];
}

function kingdomCities(state: State, kingdom: Doc<"kingdoms">, capital: HexCoord): KingdomCity[] {
  const cities: KingdomCity[] = [
    { cityKey: CAPITAL_CITY_KEY, name: "Capital", q: capital.q, r: capital.r, isCapital: true },
  ];
  for (const city of state.cities.filter((c) => c.kingdomId === kingdom._id)) {
    cities.push({ cityKey: String(city._id), name: city.name, q: city.q, r: city.r, isCapital: false });
  }
  return cities;
}

/** Recorte por ciudad: 100 casillas más cercanas a cada ciudad (su casilla siempre dentro). */
function trimKingdom(
  state: State,
  kingdom: Doc<"kingdoms">,
  capital: HexCoord
): { kept: Array<{ doc: Doc<"territories"> | null; from: HexCoord; cityKey: string; isHome: boolean }>; released: Doc<"territories">[]; before: number } {
  const owned = state.territories.filter((t) => t.ownerKingdomId === kingdom._id);
  const cities = kingdomCities(state, kingdom, capital);
  const byCity = new Map<string, Array<{ doc: Doc<"territories">; distance: number }>>();
  for (const doc of owned) {
    const nearest = nearestKingdomCity(cities, doc);
    const key = nearest?.city.cityKey ?? CAPITAL_CITY_KEY;
    const list = byCity.get(key) ?? [];
    list.push({ doc, distance: nearest?.distance ?? hexDistance(capital, doc) });
    byCity.set(key, list);
  }
  const kept: Array<{ doc: Doc<"territories"> | null; from: HexCoord; cityKey: string; isHome: boolean }> = [];
  const released: Doc<"territories">[] = [];
  for (const city of cities) {
    const list = (byCity.get(city.cityKey) ?? []).sort(
      (a, b) =>
        Number(b.doc.q === city.q && b.doc.r === city.r) - Number(a.doc.q === city.q && a.doc.r === city.r) ||
        a.distance - b.distance ||
        a.doc.cellId.localeCompare(b.doc.cellId)
    );
    list.forEach((entry, index) => {
      if (index < TERRITORIES.MAX_PER_CITY) {
        kept.push({
          doc: entry.doc,
          from: { q: entry.doc.q, r: entry.doc.r },
          cityKey: city.cityKey,
          isHome: city.isCapital && entry.doc.q === capital.q && entry.doc.r === capital.r,
        });
      } else {
        released.push(entry.doc);
      }
    });
    // La casilla de la ciudad existe siempre tras la migración.
    if (!kept.some((k) => k.from.q === city.q && k.from.r === city.r)) {
      kept.push({ doc: null, from: { q: city.q, r: city.r }, cityKey: city.cityKey, isHome: city.isCapital });
    }
  }
  return { kept, released, before: owned.length };
}

function censusParts(state: State, kingdomId: Id<"kingdoms">, kingdom?: Doc<"kingdoms">) {
  const pop = state.population.find((p) => p.kingdomId === kingdomId) ?? null;
  if (!pop) return { pop: null, parts: null, total: null };
  let assigned = state.populationJobs
    .filter((j) => j.kingdomId === kingdomId)
    .reduce((sum, j) => sum + Math.max(0, j.assignedCount), 0);
  if (assigned === 0 && kingdom?.workers) {
    // Reinos heredados sin filas de oficios: los asignados viven en kingdoms.workers.
    assigned = Object.values(kingdom.workers).reduce((sum, n) => sum + Math.max(0, n), 0);
  }
  const available = Math.max(0, pop.available);
  let military = 0;
  for (const unit of state.armyUnits.filter((u) => u.kingdomId === kingdomId)) {
    const perUnit = UNITS[unit.unitType as UnitType]?.populationPerUnit ?? 1;
    military += (Math.max(0, unit.count) + Math.max(0, unit.wounded ?? 0)) * perUnit;
  }
  let queued = 0;
  for (const entry of state.trainingQueue.filter((t) => t.kingdomId === kingdomId)) {
    queued +=
      entry.populationReserved ??
      (entry.count ?? 0) * (UNITS[entry.unitType as UnitType]?.populationPerUnit ?? 1);
  }
  const parts = { assigned, available, military, queued };
  return { pop, parts, total: assigned + available + military + queued };
}

/**
 * Calcula el plan completo sin escribir. Los reinos grandes se colocan
 * primero; cada destino debe cumplir sector propio, separación ≥20,
 * sin solapes con lo ya colocado, fuera del círculo protegido ajeno y
 * sin pisar territorio de un reino que no se traslada.
 */

export interface PlacedKingdom {
  kingdomId: string;
  capital: HexCoord;
  cells: HexCoord[];
}

interface PlacedConstraints {
  cells: Set<string>;
  capitals: Array<{ kingdomId: string; coord: HexCoord }>;
  /** Destinos de capital prohibidos: a ≤5 de alguna casilla ya colocada. */
  forbiddenCapitals: Set<string>;
  /** Casillas dentro del círculo protegido de alguna capital colocada. */
  protectedCells: Set<string>;
}

function emptyConstraints(): PlacedConstraints {
  return { cells: new Set(), capitals: [], forbiddenCapitals: new Set(), protectedCells: new Set() };
}

function addDisc(set: Set<string>, center: HexCoord, radius: number) {
  for (let dq = -radius; dq <= radius; dq++) {
    const rMin = Math.max(-radius, -dq - radius);
    const rMax = Math.min(radius, -dq + radius);
    for (let dr = rMin; dr <= rMax; dr++) set.add(makeCellId(center.q + dq, center.r + dr));
  }
}

function addPlaced(constraints: PlacedConstraints, placed: PlacedKingdom) {
  constraints.capitals.push({ kingdomId: placed.kingdomId, coord: placed.capital });
  addDisc(constraints.protectedCells, placed.capital, TERRITORIES.CAPITAL_PROTECTED_RADIUS);
  for (const cell of placed.cells) {
    constraints.cells.add(makeCellId(cell.q, cell.r));
    addDisc(constraints.forbiddenCapitals, cell, TERRITORIES.CAPITAL_PROTECTED_RADIUS);
  }
}

export function planReopening(
  state: State,
  operationId: string,
  initialPlaced: PlacedKingdom[] = [],
  foreignOwnedExtra: ReadonlySet<string> = new Set()
): { plans: KingdomPlan[]; skipped: Array<{ kingdomName: string; reason: string }> } {
  const skipped: Array<{ kingdomName: string; reason: string }> = [];
  const candidates: Array<{
    kingdom: Doc<"kingdoms">;
    civilization: string | null;
    capital: HexCoord;
    trim: ReturnType<typeof trimKingdom>;
    alreadyMigrated: boolean;
  }> = [];

  for (const kingdom of state.kingdoms) {
    const capital = kingdom.homeTerritoryId ? parseCellId(kingdom.homeTerritoryId) : null;
    if (!capital) {
      skipped.push({ kingdomName: kingdom.name, reason: "sin capital inicializada; nacerá en su zona" });
      continue;
    }
    candidates.push({
      kingdom,
      civilization: normalizeCivilizationId(kingdom.civilization),
      capital,
      trim: trimKingdom(state, kingdom, capital),
      alreadyMigrated: (kingdom as any).reopeningMigrationId === operationId,
    });
  }
  candidates.sort((a, b) => b.trim.kept.length - a.trim.kept.length || a.kingdom.name.localeCompare(b.kingdom.name));

  const movingIds = new Set(candidates.map((c) => String(c.kingdom._id)));
  const foreignOwned = new Set<string>(foreignOwnedExtra);
  for (const t of state.territories) {
    if (t.ownerKingdomId && !movingIds.has(String(t.ownerKingdomId))) foreignOwned.add(t.cellId);
  }
  const constraints = emptyConstraints();
  for (const placed of initialPlaced) addPlaced(constraints, placed);
  const terrainCache = new Map<number, number>();
  const plans: KingdomPlan[] = [];

  for (const candidate of candidates) {
    const { kingdom, civilization, capital, trim } = candidate;
    const census = censusParts(state, kingdom._id, kingdom);
    const bonusBefore = terrainBonuses(trim.kept.map((k) => k.from), terrainCache);
    const releasedDocIds = trim.released.map((d) => String(d._id));

    if (candidate.alreadyMigrated) {
      const kept = trim.kept.map((k) => ({ ...k, to: k.from }));
      addPlaced(constraints, { kingdomId: String(kingdom._id), capital, cells: kept.map((k) => k.to) });
      plans.push({
        kingdom, civilization, capitalFrom: capital, capitalTo: capital,
        anchorDistance: civilization && CIVILIZATION_ZONES[civilization]
          ? hexDistance(capital, CIVILIZATION_ZONES[civilization]) : -1,
        zoneRadiusUsed: 0, delta: { q: 0, r: 0 }, kept,
        releasedCount: trim.released.length, releasedDocIds, territoriesBefore: trim.before,
        terrainBonusBefore: bonusBefore, terrainBonusAfter: bonusBefore,
        censusBefore: census.pop?.total ?? null, censusAfter: census.total,
        censusParts: census.parts, alreadyMigrated: true,
      });
      continue;
    }

    const anchor = civilization ? CIVILIZATION_ZONES[civilization] : null;
    if (!anchor || !civilization) {
      throw new Error(`Reino '${kingdom.name}' sin civilización válida; no se puede trasladar a su zona.`);
    }
    const offsets = trim.kept.map((k) => ({ q: k.from.q - capital.q, r: k.from.r - capital.r }));

    let chosen: { dest: HexCoord; radius: number; score: number } | null = null;
    for (let radius = TERRITORIES.SPAWN_ZONE_RADIUS; radius <= MAP.RADIUS && !chosen; radius += 5) {
      let best: { dest: HexCoord; score: number } | null = null;
      for (let dq = -radius; dq <= radius; dq++) {
        const rMin = Math.max(-radius, -dq - radius);
        const rMax = Math.min(radius, -dq + radius);
        for (let dr = rMin; dr <= rMax; dr++) {
          const dest = { q: anchor.q + dq, r: anchor.r + dr };
          if (!isInsideWorld(dest)) continue;
          if (constraints.forbiddenCapitals.has(makeCellId(dest.q, dest.r))) continue;
          if (civilizationSectorForCell(dest) !== civilization) continue;
          if (constraints.capitals.some((p) => hexDistance(p.coord, dest) < TERRITORIES.SPAWN_SEPARATION_MIN)) continue;
          let valid = true;
          const destCells: HexCoord[] = [];
          for (const offset of offsets) {
            const cell = { q: dest.q + offset.q, r: dest.r + offset.r };
            if (!isInsideWorld(cell)) { valid = false; break; }
            const id = makeCellId(cell.q, cell.r);
            if (constraints.cells.has(id) || foreignOwned.has(id) || constraints.protectedCells.has(id)) {
              valid = false; break;
            }
            destCells.push(cell);
          }
          if (!valid) continue;
          const score =
            bonusDistance(bonusBefore, terrainBonuses(destCells, terrainCache)) * 10 +
            hexDistance(dest, anchor);
          if (!best || score < best.score) best = { dest, score };
        }
      }
      if (best) chosen = { dest: best.dest, radius, score: best.score };
    }
    if (!chosen) {
      throw new Error(`Sin destino válido en la zona de ${civilization} para '${kingdom.name}'.`);
    }
    const delta = { q: chosen.dest.q - capital.q, r: chosen.dest.r - capital.r };
    const kept = trim.kept.map((k) => ({ ...k, to: { q: k.from.q + delta.q, r: k.from.r + delta.r } }));
    addPlaced(constraints, { kingdomId: String(kingdom._id), capital: chosen.dest, cells: kept.map((k) => k.to) });
    plans.push({
      kingdom, civilization, capitalFrom: capital, capitalTo: chosen.dest,
      anchorDistance: hexDistance(chosen.dest, anchor), zoneRadiusUsed: chosen.radius,
      delta, kept, releasedCount: trim.released.length, releasedDocIds,
      territoriesBefore: trim.before,
      terrainBonusBefore: bonusBefore,
      terrainBonusAfter: terrainBonuses(kept.map((k) => k.to), terrainCache),
      censusBefore: census.pop?.total ?? null, censusAfter: census.total,
      censusParts: census.parts, alreadyMigrated: false,
    });
  }
  return { plans, skipped };
}

export function verifyReopeningPlans(plans: KingdomPlan[]): string[] {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const plan of plans) {
    if (!plan.alreadyMigrated && plan.civilization &&
        civilizationSectorForCell(plan.capitalTo) !== plan.civilization) {
      problems.push(`${plan.kingdom.name}: capital fuera de su sector`);
    }
    const perCity = new Map<string, number>();
    for (const cell of plan.kept) {
      const id = makeCellId(cell.to.q, cell.to.r);
      if (seen.has(id)) problems.push(`solape en ${id}`);
      seen.add(id);
      if (!isInsideWorld(cell.to)) problems.push(`${plan.kingdom.name}: ${id} fuera del mapa`);
      perCity.set(cell.cityKey, (perCity.get(cell.cityKey) ?? 0) + 1);
    }
    for (const [cityKey, count] of perCity) {
      if (count > TERRITORIES.MAX_PER_CITY) {
        problems.push(`${plan.kingdom.name}: ciudad ${cityKey} con ${count} > 100`);
      }
    }
    for (const other of plans) {
      if (other === plan) continue;
      if (hexDistance(plan.capitalTo, other.capitalTo) < TERRITORIES.SPAWN_SEPARATION_MIN) {
        problems.push(`capitales de ${plan.kingdom.name} y ${other.kingdom.name} a menos de 20`);
      }
      for (const cell of plan.kept) {
        if (hexDistance(cell.to, other.capitalTo) <= TERRITORIES.CAPITAL_PROTECTED_RADIUS) {
          problems.push(`${plan.kingdom.name} pisa el círculo protegido de ${other.kingdom.name}`);
          break;
        }
      }
    }
  }
  return [...new Set(problems)];
}

function planReport(plans: KingdomPlan[], skipped: Array<{ kingdomName: string; reason: string }>, problems: string[]) {
  return {
    kingdoms: plans.map((p) => ({
      kingdomName: p.kingdom.name,
      civilization: p.civilization,
      from: makeCellId(p.capitalFrom.q, p.capitalFrom.r),
      to: makeCellId(p.capitalTo.q, p.capitalTo.r),
      anchorDistance: p.anchorDistance,
      zoneRadiusUsed: p.zoneRadiusUsed,
      territoriesBefore: p.territoriesBefore,
      territoriesAfter: p.kept.length,
      releasedByTrim: p.releasedCount,
      censusBefore: p.censusBefore,
      censusAfter: p.censusAfter,
      censusParts: p.censusParts,
      terrainBonusBefore: p.terrainBonusBefore,
      terrainBonusAfter: p.terrainBonusAfter,
      alreadyMigrated: p.alreadyMigrated,
    })),
    skipped,
    invariantProblems: problems,
    totals: {
      kingdomsMoved: plans.filter((p) => !p.alreadyMigrated).length,
      territoriesBefore: plans.reduce((s, p) => s + p.territoriesBefore, 0),
      territoriesAfter: plans.reduce((s, p) => s + p.kept.length, 0),
      releasedByTrim: plans.reduce((s, p) => s + p.releasedCount, 0),
    },
  };
}


// ===========================================================================
// EJECUCIÓN POR LOTES (2026-12-17, arreglo del timeout en vivo)
//
// La mutación única original tardaba >1 s solo en planificar los 15 reinos
// (medido en local: ~1,37 s de CPU sin contar lecturas), así que Convex
// Cloud la mataba por timeout. Ahora:
//  1. prepareNextReopeningPlan planifica UN reino por llamada y persiste
//     su destino en `reopeningPlans` (solo escribe esa tabla; el estado del
//     juego no se toca y el plan se puede borrar con clearReopeningPlan).
//     Se auto-encadena por scheduler hasta fijar el plan global completo:
//     ningún lote se ejecuta hasta que todos los destinos están fijados,
//     así la separación ≥20 y los no-solapes valen entre migrados y por
//     migrar en cualquier orden de ejecución.
//  2. executeNextReopeningBatch ejecuta un lote acotado (maxWrites) de un
//     reino —amnistía, territorios, ciudades, niebla, cierre— y se
//     auto-encadena hasta completar. Cada lote es atómico y el cursor se
//     guarda en la misma mutación: repetir o reanudar no duplica nada.
//  3. dryRunNextReopeningPlan calcula el siguiente reino sin escribir nada.
// ===========================================================================

export const REOPENING_BATCH_MAX_WRITES = 100;

type PlanDoc = Doc<"reopeningPlans">;

function clampBatchSize(value: number | undefined): number {
  return Math.min(200, Math.max(10, Math.floor(value ?? REOPENING_BATCH_MAX_WRITES)));
}

async function loadPlans(ctx: MutationCtx, operationId: string): Promise<PlanDoc[]> {
  const plans = await ctx.db.query("reopeningPlans")
    .withIndex("by_operation", (q) => q.eq("operationId", operationId)).collect();
  return plans.sort((a, b) => a.order - b.order);
}

function candidateKingdoms(kingdoms: Doc<"kingdoms">[], plans: PlanDoc[], operationId: string) {
  const plannedIds = new Set(plans.map((p) => String(p.kingdomId)));
  return kingdoms.filter((k) =>
    k.homeTerritoryId && parseCellId(k.homeTerritoryId) &&
    (k as any).reopeningMigrationId !== operationId &&
    !plannedIds.has(String(k._id)));
}

/**
 * Calcula el plan del siguiente reino (el de más territorios primero) sin
 * escribir nada. Lee por índices: reinos (17), planes (≤15), territorios
 * con dueño vía by_owner y las filas del reino elegido.
 */
async function computeNextPlan(ctx: MutationCtx, operationId: string, reopenAt: number) {
  const [kingdoms, plans] = await Promise.all([
    ctx.db.query("kingdoms").collect(),
    loadPlans(ctx, operationId),
  ]);
  const candidates = candidateKingdoms(kingdoms, plans, operationId);
  if (candidates.length === 0) {
    return { complete: true as const, plans, kingdoms, remaining: 0 };
  }
  const plannedIdSet = new Set(plans.map((p) => String(p.kingdomId)));
  const ownedByKingdom = new Map<string, Doc<"territories">[]>();
  for (const kingdom of kingdoms) {
    if (plannedIdSet.has(String(kingdom._id))) continue; // su destino ya está fijado en el plan
    ownedByKingdom.set(String(kingdom._id), await ctx.db.query("territories")
      .withIndex("by_owner", (q) => q.eq("ownerKingdomId", kingdom._id)).collect());
  }
  const chosen = [...candidates].sort((a, b) =>
    (ownedByKingdom.get(String(b._id))?.length ?? 0) - (ownedByKingdom.get(String(a._id))?.length ?? 0) ||
    a.name.localeCompare(b.name))[0];

  const plannedIds = new Set(plans.map((p) => String(p.kingdomId)));
  const initialPlaced: PlacedKingdom[] = plans.map((p) => ({
    kingdomId: String(p.kingdomId),
    capital: p.capitalTo,
    cells: p.keptCells.map((c) => ({ q: c.toQ, r: c.toR })),
  }));
  const foreignOwned = new Set<string>();
  for (const kingdom of kingdoms) {
    const id = String(kingdom._id);
    if (id === String(chosen._id) || plannedIds.has(id)) continue;
    const isCandidate = candidates.some((c) => String(c._id) === id);
    if (isCandidate) continue; // se trasladará: su posición actual no bloquea
    const capital = kingdom.homeTerritoryId ? parseCellId(kingdom.homeTerritoryId) : null;
    if ((kingdom as any).reopeningMigrationId === operationId && capital) {
      initialPlaced.push({
        kingdomId: id, capital,
        cells: (ownedByKingdom.get(id) ?? []).map((t) => ({ q: t.q, r: t.r })),
      });
    } else {
      for (const t of ownedByKingdom.get(id) ?? []) foreignOwned.add(t.cellId);
    }
  }

  const [cities, population, populationJobs, armyUnits, trainingQueue] = await Promise.all([
    ctx.db.query("cities").withIndex("by_kingdom", (q) => q.eq("kingdomId", chosen._id)).collect(),
    ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", chosen._id)).collect(),
    ctx.db.query("populationJobs").withIndex("by_kingdom", (q) => q.eq("kingdomId", chosen._id)).collect(),
    ctx.db.query("armyUnits").withIndex("by_kingdom", (q) => q.eq("kingdomId", chosen._id)).collect(),
    ctx.db.query("trainingQueue").withIndex("by_kingdom", (q) => q.eq("kingdomId", chosen._id)).collect(),
  ]);
  const state: State = {
    kingdoms: [chosen],
    territories: ownedByKingdom.get(String(chosen._id)) ?? [],
    cities, population, populationJobs, armyUnits, trainingQueue,
  };
  const { plans: computed } = planReopening(state, operationId, initialPlaced, foreignOwned);
  const plan = computed[0];
  const problems = verifyReopeningPlans([plan]);
  // Verificación contra lo ya fijado (la búsqueda ya lo garantiza).
  const placedCells = new Set(initialPlaced.flatMap((p) => p.cells.map((c) => makeCellId(c.q, c.r))));
  for (const cell of plan.kept) {
    if (placedCells.has(makeCellId(cell.to.q, cell.to.r))) problems.push(`solape con plan previo en ${cell.to.q},${cell.to.r}`);
  }
  for (const placed of initialPlaced) {
    if (hexDistance(plan.capitalTo, placed.capital) < TERRITORIES.SPAWN_SEPARATION_MIN) {
      problems.push(`capital a menos de 20 de un reino ya planificado`);
    }
  }
  if (problems.length > 0) {
    throw new Error(`Plan de reapertura inválido para '${chosen.name}': ${[...new Set(problems)].join("; ")}`);
  }
  return {
    complete: false as const, plans, kingdoms, remaining: candidates.length,
    plan, reopenAt: plans[0]?.reopenAt ?? reopenAt,
  };
}

function planDocFromKingdomPlan(plan: KingdomPlan, operationId: string, order: number, reopenAt: number, now: number) {
  return {
    operationId, order,
    kingdomId: plan.kingdom._id, kingdomName: plan.kingdom.name,
    civilization: plan.civilization ?? undefined,
    status: "planned", phase: "amnesty", cursor: 0, reopenAt,
    capitalFrom: plan.capitalFrom, capitalTo: plan.capitalTo, delta: plan.delta,
    anchorDistance: plan.anchorDistance, zoneRadiusUsed: plan.zoneRadiusUsed,
    keptCells: plan.kept.map((k) => ({
      docId: k.doc ? String(k.doc._id) : undefined,
      fromQ: k.from.q, fromR: k.from.r, toQ: k.to.q, toR: k.to.r,
      cityKey: k.cityKey, isHome: k.isHome,
    })),
    releasedDocIds: plan.releasedDocIds,
    territoriesBefore: plan.territoriesBefore, releasedCount: plan.releasedCount,
    censusBefore: plan.censusBefore ?? undefined,
    censusAfter: plan.censusAfter ?? undefined,
    censusParts: plan.censusParts ?? undefined,
    terrainBonusBefore: plan.terrainBonusBefore,
    terrainBonusAfter: plan.terrainBonusAfter,
    summary: {}, createdAt: now, updatedAt: now,
  };
}

/** Dry-run de UN reino: no escribe absolutamente nada. */
export const dryRunNextReopeningPlan = internalMutation({
  args: { operationId: v.optional(v.string()), reopenAt: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const operationId = args.operationId?.trim() || REOPENING_OPERATION_ID;
    const result = await computeNextPlan(ctx, operationId, args.reopenAt ?? Date.now());
    if (result.complete) {
      return { dryRun: true, operationId, complete: true, remaining: 0, planned: result.plans.length };
    }
    return {
      dryRun: true, operationId, complete: false,
      remaining: result.remaining, planned: result.plans.length,
      next: planReport([result.plan], [], []).kingdoms[0],
    };
  },
});

/**
 * Fija el plan del siguiente reino en `reopeningPlans` y se auto-encadena
 * hasta completar el plan global. Solo escribe la tabla de planes.
 */
export const prepareNextReopeningPlan = internalMutation({
  args: {
    operationId: v.optional(v.string()), reopenAt: v.optional(v.number()),
    autoContinue: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const operationId = args.operationId?.trim() || REOPENING_OPERATION_ID;
    const result = await computeNextPlan(ctx, operationId, args.reopenAt ?? Date.now());
    if (result.complete) {
      return { operationId, complete: true, remaining: 0, planned: result.plans.length };
    }
    const now = Date.now();
    await ctx.db.insert("reopeningPlans",
      planDocFromKingdomPlan(result.plan, operationId, result.plans.length, result.reopenAt, now));
    const remaining = result.remaining - 1;
    if (remaining > 0 && args.autoContinue !== false) {
      await ctx.scheduler.runAfter(0, internal.reopeningMigration.prepareNextReopeningPlan, {
        operationId, reopenAt: result.reopenAt,
      });
    }
    return {
      operationId, complete: remaining === 0, remaining,
      planned: result.plans.length + 1, reopenAt: result.reopenAt,
      kingdom: planReport([result.plan], [], []).kingdoms[0],
    };
  },
});

/** Borra los planes aún no ejecutados (abortar la preparación). */
export const clearReopeningPlan = internalMutation({
  args: {
    operationId: v.optional(v.string()), maxWrites: v.optional(v.number()),
    autoContinue: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const operationId = args.operationId?.trim() || REOPENING_OPERATION_ID;
    const plans = await loadPlans(ctx, operationId);
    if (plans.some((p) => p.status !== "planned")) {
      throw new Error("Ya hay reinos en ejecución o migrados; no se puede borrar el plan.");
    }
    const batch = plans.slice(0, clampBatchSize(args.maxWrites));
    for (const plan of batch) await ctx.db.delete(plan._id);
    const remaining = plans.length - batch.length;
    if (remaining > 0 && args.autoContinue !== false) {
      await ctx.scheduler.runAfter(0, internal.reopeningMigration.clearReopeningPlan, { operationId });
    }
    return { operationId, deleted: batch.length, remaining, complete: remaining === 0 };
  },
});

export const getReopeningStatus = internalMutation({
  args: { operationId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const operationId = args.operationId?.trim() || REOPENING_OPERATION_ID;
    const [kingdoms, plans] = await Promise.all([
      ctx.db.query("kingdoms").collect(), loadPlans(ctx, operationId),
    ]);
    const unplanned = candidateKingdoms(kingdoms, plans, operationId);
    return {
      operationId,
      reopenAt: plans[0]?.reopenAt ?? null,
      plansTotal: plans.length,
      plansDone: plans.filter((p) => p.status === "done").length,
      plansExecuting: plans.filter((p) => p.status === "executing").length,
      unplannedKingdoms: unplanned.map((k) => k.name),
      complete: plans.length > 0 && unplanned.length === 0 && plans.every((p) => p.status === "done"),
      kingdoms: plans.map((p) => ({
        kingdomName: p.kingdomName, status: p.status, phase: p.phase,
        from: makeCellId(p.capitalFrom.q, p.capitalFrom.r),
        to: makeCellId(p.capitalTo.q, p.capitalTo.r),
        territoriesBefore: p.territoriesBefore, territoriesAfter: p.keptCells.length,
      })),
    };
  },
});

interface BatchSummary {
  challengesCancelled: number; marchesCancelled: number; explorationsCancelled: number;
  caravansRefunded: number; fogRowsDeleted: number; fogRowsInserted: number;
  territoriesMoved: number; territoriesReleased: number;
}

function emptySummary(): BatchSummary {
  return {
    challengesCancelled: 0, marchesCancelled: 0, explorationsCancelled: 0,
    caravansRefunded: 0, fogRowsDeleted: 0, fogRowsInserted: 0,
    territoriesMoved: 0, territoriesReleased: 0,
  };
}

/** Amnistía del reino: desafíos, marchas, exploraciones y caravanas. */
async function amnestyBatch(
  ctx: MutationCtx, plan: PlanDoc, budget: number, summary: BatchSummary
): Promise<{ writes: number; done: boolean }> {
  const kingdomId = plan.kingdomId;
  const reopenAt = plan.reopenAt;
  let writes = 0;

  const openChallenges = new Map<string, Doc<"challenges">>();
  for (const status of ["PENDING", "ACCEPTED", "FROZEN"] as const) {
    for (const row of await ctx.db.query("challenges")
      .withIndex("by_challenger_and_status", (q) => q.eq("challengerKingdomId", kingdomId).eq("status", status)).collect()) {
      openChallenges.set(String(row._id), row);
    }
    for (const row of await ctx.db.query("challenges")
      .withIndex("by_target_and_status", (q) => q.eq("targetKingdomId", kingdomId).eq("status", status)).collect()) {
      openChallenges.set(String(row._id), row);
    }
  }
  for (const challenge of openChallenges.values()) {
    if (writes >= budget) return { writes, done: false };
    await ctx.db.patch(challenge._id, {
      status: "CANCELLED", cancelledAt: reopenAt,
      cancelReason: "Amnistía de reapertura: desafío de la parada cancelado sin penalización",
      activeMarchId: undefined,
    });
    summary.challengesCancelled++; writes++;
  }

  const marches = await ctx.db.query("armyMarches")
    .withIndex("by_kingdom_and_status", (q) => q.eq("kingdomId", kingdomId).eq("status", "marchando")).collect();
  for (const march of marches) {
    if (writes >= budget && writes > 0) return { writes, done: false };
    for (const unit of march.units) {
      const existing = (await ctx.db.query("armyUnits")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect())
        .find((u) => u.unitType === unit.unitType && (u.level ?? 1) === (unit.level ?? 1) && !u.isMercenary);
      if (existing) await ctx.db.patch(existing._id, { count: existing.count + unit.count });
      else await ctx.db.insert("armyUnits", {
        kingdomId, unitType: unit.unitType, level: unit.level ?? 1, count: unit.count,
      });
      writes++;
    }
    await ctx.db.patch(march._id, {
      status: "cancelada", cancelledAt: reopenAt,
      cancelReason: "Amnistía de reapertura: marcha cancelada con devolución de tropas",
      unitsRefundedAt: reopenAt,
    });
    summary.marchesCancelled++; writes++;
  }

  const explorations = await ctx.db.query("explorationQueue")
    .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId))
    .take(Math.max(0, budget - writes));
  for (const exploration of explorations) {
    await ctx.db.delete(exploration._id);
    summary.explorationsCancelled++; writes++;
  }
  if (writes >= budget) {
    const more = await ctx.db.query("explorationQueue")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
    if (more) return { writes, done: false };
  }

  const caravans = (await ctx.db.query("foundationCaravans")
    .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect())
    .filter((c) => c.status === "en_ruta");
  for (const caravan of caravans) {
    if (writes >= budget && writes > 0) return { writes, done: false };
    const resources = (await ctx.db.query("resources")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect())[0];
    if (resources) {
      await ctx.db.patch(resources._id, {
        gold: resources.gold + caravan.costs.gold,
        wood: resources.wood + caravan.costs.wood,
        stone: resources.stone + caravan.costs.stone,
        iron: resources.iron + caravan.costs.iron,
        food: resources.food + caravan.costs.food,
      });
      writes++;
    }
    await ctx.db.patch(caravan._id, { status: "fallida", resolvedAt: reopenAt });
    summary.caravansRefunded++; writes++;
  }
  return { writes, done: true };
}

/** Traslado + recorte del reino, con cursor sobre conservadas+liberadas. */
async function territoriesBatch(
  ctx: MutationCtx, plan: PlanDoc, allPlans: PlanDoc[], budget: number, summary: BatchSummary
): Promise<{ writes: number; cursor: number; done: boolean }> {
  const operationKingdomIds = new Set(allPlans.map((p) => String(p.kingdomId)));
  const releasedDocIds = new Set(allPlans.flatMap((p) => p.releasedDocIds));
  const items: Array<{ kind: "kept"; cell: PlanDoc["keptCells"][number] } | { kind: "released"; docId: string }> = [
    ...plan.keptCells.map((cell) => ({ kind: "kept" as const, cell })),
    ...plan.releasedDocIds.map((docId) => ({ kind: "released" as const, docId })),
  ];
  let writes = 0;
  let cursor = plan.cursor;
  while (cursor < items.length) {
    if (writes > 0 && writes + 2 > budget) break;
    const item = items[cursor];
    if (item.kind === "released") {
      const doc = await ctx.db.get(item.docId as Id<"territories">);
      if (doc && doc.ownerKingdomId) {
        if (String(doc.ownerKingdomId) !== String(plan.kingdomId)) {
          throw new Error(`Territorio liberado ${doc.cellId} ya no es de ${plan.kingdomName}; plan caducado, abortando lote.`);
        }
        await ctx.db.patch(doc._id, {
          ownerKingdomId: undefined, isHome: false, claimedAt: undefined, cityKey: undefined,
        });
        summary.territoriesReleased++; writes++;
      }
      cursor++;
      continue;
    }
    const cell = item.cell;
    const destId = makeCellId(cell.toQ, cell.toR);
    const doc = cell.docId ? await ctx.db.get(cell.docId as Id<"territories">) : null;
    if (cell.docId && !doc) throw new Error(`Territorio conservado de ${plan.kingdomName} desaparecido; plan caducado.`);
    if (doc && doc.cellId === destId && String(doc.ownerKingdomId) === String(plan.kingdomId) &&
        doc.cityKey === cell.cityKey) {
      cursor++; continue; // ya movido en un lote anterior
    }
    if (doc && String(doc.ownerKingdomId) !== String(plan.kingdomId)) {
      throw new Error(`Territorio ${doc.cellId} ya no es de ${plan.kingdomName}; plan caducado, abortando lote.`);
    }
    const occupant = await ctx.db.query("territories")
      .withIndex("by_cell", (q) => q.eq("cellId", destId)).first();
    if (occupant && (!doc || occupant._id !== doc._id)) {
      if (!occupant.ownerKingdomId) {
        await ctx.db.delete(occupant._id); writes++;
      } else if (releasedDocIds.has(String(occupant._id))) {
        await ctx.db.patch(occupant._id, {
          ownerKingdomId: undefined, isHome: false, claimedAt: undefined, cityKey: undefined,
          cellId: `reopening-released:${occupant._id}`,
        });
        writes++;
      } else if (operationKingdomIds.has(String(occupant.ownerKingdomId))) {
        // Casilla conservada de otro reino aún sin mover: se aparca con un
        // cellId temporal; su lote la moverá por docId a su destino.
        await ctx.db.patch(occupant._id, { cellId: `reopening-parked:${occupant._id}` });
        writes++;
      } else {
        throw new Error(`Destino ${destId} ocupado por un reino fuera de la operación; abortando lote.`);
      }
    }
    const terrain = terrainForCell(cell.toQ, cell.toR);
    if (doc) {
      await ctx.db.patch(doc._id, {
        cellId: destId, q: cell.toQ, r: cell.toR, terrain,
        ownerKingdomId: plan.kingdomId, isHome: cell.isHome, cityKey: cell.cityKey,
      });
    } else {
      await ctx.db.insert("territories", {
        cellId: destId, q: cell.toQ, r: cell.toR, terrain,
        ownerKingdomId: plan.kingdomId, isHome: cell.isHome,
        claimedAt: plan.reopenAt, cityKey: cell.cityKey,
      });
    }
    summary.territoriesMoved++; writes++;
    cursor++;
  }
  return { writes, cursor, done: cursor >= items.length };
}

function visibleCells(plan: PlanDoc): string[] {
  const visible = new Set<string>();
  addDisc(visible, plan.capitalTo, TERRITORIES.CAPITAL_PROTECTED_RADIUS);
  for (const id of [...visible]) {
    const coord = parseCellId(id);
    if (!coord || !isInsideWorld(coord)) visible.delete(id);
  }
  plan.keptCells.forEach((c) => visible.add(makeCellId(c.toQ, c.toR)));
  return [...visible].sort();
}

/** Cierre del reino: reloj, censo, colas, contratos y marca idempotente. */
async function finalBatch(ctx: MutationCtx, plan: PlanDoc): Promise<number> {
  const kingdomId = plan.kingdomId;
  const reopenAt = plan.reopenAt;
  const kingdom = await ctx.db.get(kingdomId);
  if (!kingdom) throw new Error(`Reino ${plan.kingdomName} desaparecido.`);
  let writes = 0;

  const [resourcesRows, population, populationJobs, armyUnits, trainingQueue] = await Promise.all([
    ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
    ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
    ctx.db.query("populationJobs").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
    ctx.db.query("armyUnits").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
    ctx.db.query("trainingQueue").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
  ]);
  const resources = resourcesRows[0];
  const pauseReference = resources?.lastUpdated ?? kingdom.lastUpdated ?? reopenAt;
  const shift = Math.max(0, reopenAt - pauseReference);
  if (resources) { await ctx.db.patch(resources._id, { lastUpdated: reopenAt }); writes++; }

  const census = censusParts(
    { kingdoms: [kingdom], territories: [], cities: [], population, populationJobs, armyUnits, trainingQueue },
    kingdomId, kingdom);
  if (census.pop && census.total !== null) {
    await ctx.db.patch(census.pop._id, {
      total: census.total, starving: false, starvationSeconds: 0,
      birthFraction: 0, deathFraction: 0, desertionFraction: 0,
    });
    writes++;
  }

  const shiftQueue = async (table: "constructionQueue" | "trainingQueue" | "technologyProgress") => {
    const rows = await ctx.db.query(table)
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    for (const row of rows as any[]) {
      if (table === "technologyProgress" && row.status !== "researching") continue;
      const patch: Record<string, number> = {};
      if (typeof row.startedAt === "number") patch.startedAt = row.startedAt + shift;
      if (typeof row.completesAt === "number") patch.completesAt = row.completesAt + shift;
      if (Object.keys(patch).length) { await ctx.db.patch(row._id, patch); writes++; }
    }
  };
  await shiftQueue("constructionQueue");
  await shiftQueue("trainingQueue");
  await shiftQueue("technologyProgress");

  for (const unit of armyUnits) {
    if (unit.isMercenary && typeof unit.contractEndsAt === "number") {
      await ctx.db.patch(unit._id, { contractEndsAt: unit.contractEndsAt + shift });
      writes++;
    }
  }

  const kingdomPatch: Record<string, unknown> = {
    homeTerritoryId: makeCellId(plan.capitalTo.q, plan.capitalTo.r),
    lastUpdated: reopenAt,
    reopeningMigrationId: plan.operationId,
    reopeningMigratedAt: reopenAt,
    moraleEffects: (kingdom.moraleEffects ?? [])
      .map((e) => ({ ...e, expiresAt: e.expiresAt + shift }))
      .filter((e) => e.expiresAt > reopenAt),
    temporaryBonuses: (kingdom.temporaryBonuses ?? [])
      .map((b) => ({ ...b, expiresAt: b.expiresAt + shift }))
      .filter((b) => b.expiresAt > reopenAt),
  };
  if (census.total !== null) kingdomPatch.population = census.total;
  if (census.parts) kingdomPatch.unassignedCivil = census.parts.available;
  await ctx.db.patch(kingdomId, kingdomPatch as any);
  writes++;
  return writes;
}

/**
 * Ejecuta UN lote acotado del siguiente reino y se auto-encadena hasta
 * completar la operación. Exige el plan global ya fijado por completo.
 */
async function executeBatch(
  ctx: MutationCtx, operationId: string, budget: number, autoContinue: boolean
) {
    const [kingdoms, plans] = await Promise.all([
      ctx.db.query("kingdoms").collect(), loadPlans(ctx, operationId),
    ]);
    if (plans.length === 0) {
      throw new Error("Sin plan fijado: ejecuta antes prepareNextReopeningPlan hasta completar.");
    }
    const unplanned = candidateKingdoms(kingdoms, plans, operationId);
    if (unplanned.length > 0) {
      throw new Error(
        `Plan incompleto: faltan ${unplanned.map((k) => k.name).join(", ")}. ` +
        "Ejecuta prepareNextReopeningPlan hasta completar antes de ejecutar lotes.");
    }
    const plan = plans.find((p) => p.status !== "done");
    if (!plan) {
      return { operationId, complete: true, writes: 0, plansDone: plans.length, plansTotal: plans.length };
    }

    const summary: BatchSummary = { ...emptySummary(), ...(plan.summary ?? {}) };
    let phase = plan.phase;
    let cursor = plan.cursor;
    let writes = 0;

    // Varias fases por lote hasta agotar el presupuesto de escrituras.
    while (phase !== "done" && writes < budget) {
      const remaining = budget - writes;
      if (phase === "amnesty") {
        const result = await amnestyBatch(ctx, plan, remaining, summary);
        writes += result.writes;
        if (!result.done) break;
        phase = "territories"; cursor = 0;
      } else if (phase === "territories") {
        const result = await territoriesBatch(
          ctx, { ...plan, cursor } as PlanDoc, plans, remaining, summary);
        writes += result.writes; cursor = result.cursor;
        if (!result.done) break;
        phase = "cities"; cursor = 0;
      } else if (phase === "cities") {
        const cities = await ctx.db.query("cities")
          .withIndex("by_kingdom", (q) => q.eq("kingdomId", plan.kingdomId)).collect();
        for (const city of cities) {
          const to = { q: city.q + plan.delta.q, r: city.r + plan.delta.r };
          if (city.q !== to.q || city.r !== to.r) {
            await ctx.db.patch(city._id, { cellId: makeCellId(to.q, to.r), q: to.q, r: to.r });
            writes++;
          }
        }
        phase = "fogDelete"; cursor = 0;
      } else if (phase === "fogDelete") {
        const rows = await ctx.db.query("exploredTerritories")
          .withIndex("by_kingdom", (q) => q.eq("kingdomId", plan.kingdomId)).take(remaining);
        for (const row of rows) { await ctx.db.delete(row._id); summary.fogRowsDeleted++; writes++; }
        if (rows.length >= remaining) break;
        phase = "fogInsert"; cursor = 0;
      } else if (phase === "fogInsert") {
        const visible = visibleCells(plan);
        const slice = visible.slice(cursor, cursor + remaining);
        for (const cellId of slice) {
          // [2026-12-17, norma de Nacho] Visión, no exploración con espía:
          // origen "reopening" para que estas filas den visión sin habilitar
          // la conquista (cada casilla nueva exige espía y después ejército).
          await ctx.db.insert("exploredTerritories", {
            kingdomId: plan.kingdomId, cellId, discoveredAt: plan.reopenAt,
            discoveryNote: REOPENING_FOG_NOTE,
            source: "reopening",
          });
          summary.fogRowsInserted++; writes++;
        }
        cursor += slice.length;
        if (cursor < visible.length) break;
        phase = "final"; cursor = 0;
      } else if (phase === "final") {
        writes += await finalBatch(ctx, plan);
        phase = "done"; cursor = 0;
      } else {
        throw new Error(`Fase desconocida en el plan de ${plan.kingdomName}: ${phase}`);
      }
    }

    const done = phase === "done";
    await ctx.db.patch(plan._id, {
      status: done ? "done" : "executing", phase, cursor, summary,
      updatedAt: Date.now(), completedAt: done ? Date.now() : undefined,
    });
    const plansDone = plans.filter((p) => p.status === "done").length + (done ? 1 : 0);
    const complete = plansDone >= plans.length;
    if (!complete && autoContinue) {
      await ctx.scheduler.runAfter(0, internal.reopeningMigration.executeNextReopeningBatch, {
        operationId, maxWrites: budget,
      });
    }
    return {
      operationId, complete, writes,
      kingdomName: plan.kingdomName, phase, cursor,
      plansDone, plansTotal: plans.length, summary,
    };
}

export const executeNextReopeningBatch = internalMutation({
  args: {
    operationId: v.optional(v.string()), maxWrites: v.optional(v.number()),
    autoContinue: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => executeBatch(
    ctx, args.operationId?.trim() || REOPENING_OPERATION_ID,
    clampBatchSize(args.maxWrites), args.autoContinue !== false),
});

/**
 * Compatibilidad con la llamada original: dryRun planifica el siguiente
 * reino sin escribir; sin dryRun ejecuta un lote acotado (ya no todo de
 * golpe, que era lo que superaba el límite de 1 s).
 */
export const runReopeningMigration = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    operationId: v.optional(v.string()),
    reopenAt: v.optional(v.number()),
    maxWrites: v.optional(v.number()),
    autoContinue: v.optional(v.boolean()),
  },
  handler: async (ctx, args): Promise<any> => {
    const operationId = args.operationId?.trim() || REOPENING_OPERATION_ID;
    if (args.dryRun ?? true) {
      const result = await computeNextPlan(ctx, operationId, args.reopenAt ?? Date.now());
      if (result.complete) {
        return { dryRun: true, operationId, complete: true, remaining: 0, planned: result.plans.length };
      }
      return {
        dryRun: true, operationId, complete: false,
        remaining: result.remaining, planned: result.plans.length,
        next: planReport([result.plan], [], []).kingdoms[0],
      };
    }
    return {
      dryRun: false,
      ...(await executeBatch(ctx, operationId, clampBatchSize(args.maxWrites), args.autoContinue !== false)),
    };
  },
});

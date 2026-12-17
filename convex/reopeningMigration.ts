/**
 * LA CONQUISTA — HERRAMIENTA DE REAPERTURA (2026-12-17, decisiones de Nacho)
 *
 * Una sola mutación interna, idempotente y con dry-run, para la ventana de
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
  territoriesBefore: number;
  terrainBonusBefore: Record<string, number>;
  terrainBonusAfter: Record<string, number>;
  censusBefore: number | null;
  censusAfter: number | null;
  censusParts: { assigned: number; available: number; military: number; queued: number } | null;
  alreadyMigrated: boolean;
}

function terrainBonuses(cells: HexCoord[]): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const cell of cells) {
    const terrain = terrainForCell(cell.q, cell.r) as TerrainType;
    for (const [job, bonus] of Object.entries(TERRAINS[terrain].production)) {
      totals[job] = (totals[job] ?? 0) + (bonus ?? 0);
    }
  }
  return totals;
}

function bonusDistance(a: Record<string, number>, b: Record<string, number>): number {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  let sum = 0;
  for (const key of keys) sum += Math.abs((a[key] ?? 0) - (b[key] ?? 0));
  return sum;
}

async function loadState(ctx: MutationCtx) {
  const [kingdoms, territories, cities, population, populationJobs, armyUnits, trainingQueue] =
    await Promise.all([
      ctx.db.query("kingdoms").collect(),
      ctx.db.query("territories").collect(),
      ctx.db.query("cities").collect(),
      ctx.db.query("population").collect(),
      ctx.db.query("populationJobs").collect(),
      ctx.db.query("armyUnits").collect(),
      ctx.db.query("trainingQueue").collect(),
    ]);
  return { kingdoms, territories, cities, population, populationJobs, armyUnits, trainingQueue };
}

type State = Awaited<ReturnType<typeof loadState>>;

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
export function planReopening(state: State, operationId: string): { plans: KingdomPlan[]; skipped: Array<{ kingdomName: string; reason: string }> } {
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
  const foreignOwned = new Set(
    state.territories
      .filter((t) => t.ownerKingdomId && !movingIds.has(String(t.ownerKingdomId)))
      .map((t) => t.cellId)
  );
  const placedCells = new Set<string>();
  const placedCapitals: Array<{ kingdomId: string; coord: HexCoord }> = [];
  const plans: KingdomPlan[] = [];

  for (const candidate of candidates) {
    const { kingdom, civilization, capital, trim } = candidate;
    const census = censusParts(state, kingdom._id, kingdom);
    const bonusBefore = terrainBonuses(trim.kept.map((k) => k.from));

    if (candidate.alreadyMigrated) {
      const kept = trim.kept.map((k) => ({ ...k, to: k.from }));
      kept.forEach((k) => placedCells.add(makeCellId(k.to.q, k.to.r)));
      placedCapitals.push({ kingdomId: String(kingdom._id), coord: capital });
      plans.push({
        kingdom, civilization, capitalFrom: capital, capitalTo: capital,
        anchorDistance: civilization && CIVILIZATION_ZONES[civilization]
          ? hexDistance(capital, CIVILIZATION_ZONES[civilization]) : -1,
        zoneRadiusUsed: 0, delta: { q: 0, r: 0 }, kept,
        releasedCount: trim.released.length, territoriesBefore: trim.before,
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
      for (let q = anchor.q - radius; q <= anchor.q + radius; q++) {
        for (let r = anchor.r - radius; r <= anchor.r + radius; r++) {
          const dest = { q, r };
          if (!isInsideWorld(dest)) continue;
          if (hexDistance(dest, anchor) > radius) continue;
          if (civilizationSectorForCell(dest) !== civilization) continue;
          if (placedCapitals.some((p) => hexDistance(p.coord, dest) < TERRITORIES.SPAWN_SEPARATION_MIN)) continue;
          let valid = true;
          const destCells: HexCoord[] = [];
          for (const offset of offsets) {
            const cell = { q: dest.q + offset.q, r: dest.r + offset.r };
            if (!isInsideWorld(cell)) { valid = false; break; }
            const id = makeCellId(cell.q, cell.r);
            if (placedCells.has(id) || foreignOwned.has(id)) { valid = false; break; }
            if (placedCapitals.some((p) => hexDistance(p.coord, cell) <= TERRITORIES.CAPITAL_PROTECTED_RADIUS)) { valid = false; break; }
            destCells.push(cell);
          }
          if (!valid) continue;
          // Ninguna casilla ya colocada puede caer en el círculo protegido nuevo.
          for (const placedId of placedCells) {
            const placed = parseCellId(placedId);
            if (placed && hexDistance(placed, dest) <= TERRITORIES.CAPITAL_PROTECTED_RADIUS) { valid = false; break; }
          }
          if (!valid) continue;
          const score =
            bonusDistance(bonusBefore, terrainBonuses(destCells)) * 10 +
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
    kept.forEach((k) => placedCells.add(makeCellId(k.to.q, k.to.r)));
    placedCapitals.push({ kingdomId: String(kingdom._id), coord: chosen.dest });
    plans.push({
      kingdom, civilization, capitalFrom: capital, capitalTo: chosen.dest,
      anchorDistance: hexDistance(chosen.dest, anchor), zoneRadiusUsed: chosen.radius,
      delta, kept, releasedCount: trim.released.length, territoriesBefore: trim.before,
      terrainBonusBefore: bonusBefore,
      terrainBonusAfter: terrainBonuses(kept.map((k) => k.to)),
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

async function executePlan(
  ctx: MutationCtx,
  state: State,
  plans: KingdomPlan[],
  operationId: string,
  reopenAt: number
) {
  const allTerritories = state.territories;
  const byCell = new Map(allTerritories.map((t) => [t.cellId, t]));
  const summary = {
    challengesCancelled: 0, marchesCancelled: 0, explorationsCancelled: 0,
    caravansRefunded: 0, fogRowsDeleted: 0, fogRowsInserted: 0,
  };

  // 1) Amnistía: desafíos abiertos cancelados sin penalización.
  const challenges = await ctx.db.query("challenges").collect();
  for (const challenge of challenges) {
    if (["PENDING", "ACCEPTED", "FROZEN"].includes(challenge.status)) {
      await ctx.db.patch(challenge._id, {
        status: "CANCELLED", cancelledAt: reopenAt,
        cancelReason: "Amnistía de reapertura: desafío de la parada cancelado sin penalización",
        activeMarchId: undefined,
      });
      summary.challengesCancelled++;
    }
  }

  // 2) Marchas en curso: cancelar y devolver tropas.
  const marches = await ctx.db.query("armyMarches").collect();
  for (const march of marches) {
    if (march.status !== "marchando") continue;
    for (const unit of march.units) {
      const existing = (await ctx.db.query("armyUnits")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", march.kingdomId)).collect())
        .find((u) => u.unitType === unit.unitType && (u.level ?? 1) === (unit.level ?? 1) && !u.isMercenary);
      if (existing) await ctx.db.patch(existing._id, { count: existing.count + unit.count });
      else await ctx.db.insert("armyUnits", {
        kingdomId: march.kingdomId, unitType: unit.unitType, level: unit.level ?? 1, count: unit.count,
      });
    }
    await ctx.db.patch(march._id, {
      status: "cancelada", cancelledAt: reopenAt,
      cancelReason: "Amnistía de reapertura: marcha cancelada con devolución de tropas",
      unitsRefundedAt: reopenAt,
    });
    summary.marchesCancelled++;
  }

  // 3) Exploraciones en cola: se cancelan (los espías no se descuentan al salir).
  const explorations = await ctx.db.query("explorationQueue").collect();
  for (const exploration of explorations) {
    await ctx.db.delete(exploration._id);
    summary.explorationsCancelled++;
  }

  // 4) Caravanas de fundación en ruta: fallidas con reembolso íntegro.
  const caravans = await ctx.db.query("foundationCaravans").collect();
  for (const caravan of caravans) {
    if (caravan.status !== "en_ruta") continue;
    const resources = (await ctx.db.query("resources")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", caravan.kingdomId)).collect())[0];
    if (resources) {
      await ctx.db.patch(resources._id, {
        gold: resources.gold + caravan.costs.gold,
        wood: resources.wood + caravan.costs.wood,
        stone: resources.stone + caravan.costs.stone,
        iron: resources.iron + caravan.costs.iron,
        food: resources.food + caravan.costs.food,
      });
    }
    await ctx.db.patch(caravan._id, { status: "fallida", resolvedAt: reopenAt });
    summary.caravansRefunded++;
  }

  // 5) Traslado + recorte + cityKey. Primero neutrales destino fuera,
  //    luego se mueven las filas conservadas y se liberan las recortadas.
  const keptDocIds = new Set(plans.flatMap((p) => p.kept.map((k) => k.doc?._id).filter(Boolean).map(String)));
  for (const plan of plans) {
    if (plan.alreadyMigrated) continue;
    for (const cell of plan.kept) {
      const destId = makeCellId(cell.to.q, cell.to.r);
      const occupant = byCell.get(destId);
      if (occupant && !keptDocIds.has(String(occupant._id))) {
        if (occupant.ownerKingdomId) {
          throw new Error(`Destino ${destId} ocupado por otro reino; abortando sin completar.`);
        }
        await ctx.db.delete(occupant._id);
        byCell.delete(destId);
      }
    }
  }
  for (const plan of plans) {
    if (plan.alreadyMigrated) continue;
    const owned = allTerritories.filter((t) => t.ownerKingdomId === plan.kingdom._id);
    const keptIds = new Set(plan.kept.map((k) => k.doc?._id).filter(Boolean).map(String));
    for (const doc of owned) {
      if (!keptIds.has(String(doc._id))) {
        await ctx.db.patch(doc._id, {
          ownerKingdomId: undefined, isHome: false, claimedAt: undefined, cityKey: undefined,
        });
      }
    }
    for (const cell of plan.kept) {
      const destId = makeCellId(cell.to.q, cell.to.r);
      const terrain = terrainForCell(cell.to.q, cell.to.r);
      if (cell.doc) {
        await ctx.db.patch(cell.doc._id, {
          cellId: destId, q: cell.to.q, r: cell.to.r, terrain,
          ownerKingdomId: plan.kingdom._id, isHome: cell.isHome, cityKey: cell.cityKey,
        });
      } else {
        await ctx.db.insert("territories", {
          cellId: destId, q: cell.to.q, r: cell.to.r, terrain,
          ownerKingdomId: plan.kingdom._id, isHome: cell.isHome,
          claimedAt: reopenAt, cityKey: cell.cityKey,
        });
      }
    }
    for (const city of state.cities.filter((c) => c.kingdomId === plan.kingdom._id)) {
      const to = { q: city.q + plan.delta.q, r: city.r + plan.delta.r };
      await ctx.db.patch(city._id, { cellId: makeCellId(to.q, to.r), q: to.q, r: to.r });
    }
  }

  // 6) Niebla reseteada + amnistía de reloj + censo + marca, por reino.
  for (const plan of plans) {
    const kingdomId = plan.kingdom._id;
    if (!plan.alreadyMigrated) {
      const explored = await ctx.db.query("exploredTerritories")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
      for (const row of explored) {
        await ctx.db.delete(row._id);
        summary.fogRowsDeleted++;
      }
      const visible = new Set<string>();
      for (let q = plan.capitalTo.q - TERRITORIES.CAPITAL_PROTECTED_RADIUS;
           q <= plan.capitalTo.q + TERRITORIES.CAPITAL_PROTECTED_RADIUS; q++) {
        for (let r = plan.capitalTo.r - TERRITORIES.CAPITAL_PROTECTED_RADIUS;
             r <= plan.capitalTo.r + TERRITORIES.CAPITAL_PROTECTED_RADIUS; r++) {
          if (hexDistance({ q, r }, plan.capitalTo) <= TERRITORIES.CAPITAL_PROTECTED_RADIUS &&
              isInsideWorld({ q, r })) visible.add(makeCellId(q, r));
        }
      }
      plan.kept.forEach((k) => visible.add(makeCellId(k.to.q, k.to.r)));
      for (const cellId of visible) {
        await ctx.db.insert("exploredTerritories", {
          kingdomId, cellId, discoveredAt: reopenAt,
          discoveryNote: "Reapertura: entorno de la nueva capital",
        });
        summary.fogRowsInserted++;
      }
    }

    const resources = (await ctx.db.query("resources")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect())[0];
    const pauseReference = resources?.lastUpdated ?? plan.kingdom.lastUpdated ?? reopenAt;
    const shift = Math.max(0, reopenAt - pauseReference);
    if (resources) await ctx.db.patch(resources._id, { lastUpdated: reopenAt });

    const census = censusParts(state, kingdomId, plan.kingdom);
    if (census.pop && census.total !== null) {
      await ctx.db.patch(census.pop._id, {
        total: census.total, starving: false, starvationSeconds: 0,
        birthFraction: 0, deathFraction: 0, desertionFraction: 0,
      });
    }

    // Colas y contratos: conservar el tiempo restante que tenían al parar.
    const shiftQueue = async (table: "constructionQueue" | "trainingQueue" | "technologyProgress") => {
      const rows = await ctx.db.query(table)
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
      for (const row of rows as any[]) {
        if (table === "technologyProgress" && row.status !== "researching") continue;
        const patch: Record<string, number> = {};
        if (typeof row.startedAt === "number") patch.startedAt = row.startedAt + shift;
        if (typeof row.completesAt === "number") patch.completesAt = row.completesAt + shift;
        if (Object.keys(patch).length) await ctx.db.patch(row._id, patch);
      }
    };
    await shiftQueue("constructionQueue");
    await shiftQueue("trainingQueue");
    await shiftQueue("technologyProgress");

    const units = await ctx.db.query("armyUnits")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    for (const unit of units) {
      if (unit.isMercenary && typeof unit.contractEndsAt === "number") {
        await ctx.db.patch(unit._id, { contractEndsAt: unit.contractEndsAt + shift });
      }
    }

    const kingdomPatch: Record<string, unknown> = {
      homeTerritoryId: makeCellId(plan.capitalTo.q, plan.capitalTo.r),
      lastUpdated: reopenAt,
      reopeningMigrationId: operationId,
      reopeningMigratedAt: reopenAt,
    };
    if (census.total !== null) kingdomPatch.population = census.total;
    if (census.parts) kingdomPatch.unassignedCivil = census.parts.available;
    const moraleEffects = (plan.kingdom.moraleEffects ?? [])
      .map((e) => ({ ...e, expiresAt: e.expiresAt + shift }))
      .filter((e) => e.expiresAt > reopenAt);
    kingdomPatch.moraleEffects = moraleEffects;
    const temporaryBonuses = (plan.kingdom.temporaryBonuses ?? [])
      .map((b) => ({ ...b, expiresAt: b.expiresAt + shift }))
      .filter((b) => b.expiresAt > reopenAt);
    kingdomPatch.temporaryBonuses = temporaryBonuses;
    await ctx.db.patch(kingdomId, kingdomPatch as any);
  }
  return summary;
}

export const runReopeningMigration = internalMutation({
  args: {
    dryRun: v.optional(v.boolean()),
    operationId: v.optional(v.string()),
    reopenAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const dryRun = args.dryRun ?? true;
    const operationId = args.operationId?.trim() || REOPENING_OPERATION_ID;
    const reopenAt = args.reopenAt ?? Date.now();
    const state = await loadState(ctx);
    const { plans, skipped } = planReopening(state, operationId);
    const problems = verifyReopeningPlans(plans);
    const report = planReport(plans, skipped, problems);
    if (problems.length > 0) {
      throw new Error(`Plan de reapertura inválido: ${problems.join("; ")}`);
    }
    if (dryRun) {
      return { dryRun: true, operationId, reopenAt, ...report };
    }
    const execution = await executePlan(ctx, state, plans, operationId, reopenAt);
    return { dryRun: false, operationId, reopenAt, ...report, execution };
  },
});

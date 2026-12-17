/**
 * LA CONQUISTA — CARAVANA DE FUNDACIÓN (diseño aprobado 2026-12-14)
 * Crear la caravana tras completar el nivel de Nuevos Horizontes, viajar con
 * la matemática de marcha existente y fundar la ciudad al llegar (edificios
 * desde cero: la ciudad nace sin edificios propios; misma civilización e
 * investigaciones globales del reino). Interceptación/saqueo en ruta: queda
 * para la actualización completa de caravanas.
 */
import { internal } from "./_generated/api";
import { internalMutation, mutation, query } from "./_generated/server";
import { v, ConvexError } from "convex/values";
import { requireOwner } from "./buildings";
import { settleRelationalKingdomEconomy } from "./economy";
import { isKingdomOwner } from "./kingdomAccess";
import { EXPANSION } from "./balanceConfig";
import {
  createFoundationCaravanPlan,
  foundationCaravanCosts,
  hasCityWithinSeparation,
} from "./caravanRules";
import { getOrCreateTerritoryCell, readKnownCellIds } from "./territories";
import { readCityTerritorySummary, readForeignCapitals } from "./cityTerritories";
import { TERRITORIES } from "./balanceConfig";
import { hexDistance } from "./territoryRules";
import { computeTechnologyModifiers, maxCitiesUnlocked, readCompletedTechnologyIds } from "./technologyRules";
import { parseCellId, type HexCoord } from "./territoryRules";
import type { ResourceType } from "./economyCalculations";

async function cityState(ctx: { db: any }, kingdom: any) {
  const [cities, caravans] = await Promise.all([
    ctx.db.query("cities").withIndex("by_kingdom", (q: any) => q.eq("kingdomId", kingdom._id)).collect(),
    ctx.db.query("foundationCaravans").withIndex("by_kingdom", (q: any) => q.eq("kingdomId", kingdom._id)).collect(),
  ]);
  const homeCoord: HexCoord | null = kingdom.homeTerritoryId
    ? parseCellId(kingdom.homeTerritoryId)
    : null;
  return {
    cities,
    caravans,
    citiesOwned: 1 + cities.length, // la capital cuenta como ciudad 1
    caravansInTransit: caravans.filter((caravan: any) => caravan.status === "en_ruta").length,
    homeCoord,
  };
}

/**
 * Coordenadas de todas las ciudades fundadas y capitales (isHome) existentes.
 * Acotado: `cities` tiene como mucho 9 filas por reino y las capitales se
 * leen por el índice `by_is_home`, sin `collect()` de las 30.301 filas de
 * `territories` (antes `cityState` lo hacía en cada consulta/creación).
 */
async function existingCityCoords(ctx: { db: any }): Promise<HexCoord[]> {
  const [allCities, homeTerritories, allKingdoms] = await Promise.all([
    ctx.db.query("cities").collect(),
    ctx.db
      .query("territories")
      .withIndex("by_is_home", (q: any) => q.eq("isHome", true))
      .collect(),
    ctx.db.query("kingdoms").collect(),
  ]);
  const coords = new Map<string, HexCoord>();
  for (const city of allCities) coords.set(`${city.q},${city.r}`, { q: city.q, r: city.r });
  for (const territory of homeTerritories) {
    coords.set(`${territory.q},${territory.r}`, { q: territory.q, r: territory.r });
  }
  // Capitales heredadas sin fila de territorio: también separan 15.
  for (const kingdom of allKingdoms) {
    const coord = kingdom.homeTerritoryId ? parseCellId(kingdom.homeTerritoryId) : null;
    if (coord) coords.set(`${coord.q},${coord.r}`, coord);
  }
  return [...coords.values()];
}

/** [2026-12-17] ¿El destino cae en el círculo protegido de una capital ajena? */
async function insideForeignProtectedCircle(
  ctx: { db: any },
  kingdomId: any,
  target: HexCoord
): Promise<boolean> {
  const foreignCapitals = await readForeignCapitals(ctx as any, kingdomId);
  return foreignCapitals.some(
    (capital) => hexDistance(capital, target) <= TERRITORIES.CAPITAL_PROTECTED_RADIUS
  );
}

export const getFoundationState = query({
  args: { kingdomId: v.id("kingdoms") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    const kingdom = await ctx.db.get(args.kingdomId);
    if (!kingdom) throw new Error("Reino no encontrado.");
    if (!isKingdomOwner(kingdom.userId, identity?.subject)) {
      throw new Error("No autorizado: solo puede consultar su propio reino.");
    }
    const [state, completedIds] = await Promise.all([
      cityState(ctx, kingdom),
      readCompletedTechnologyIds(ctx, args.kingdomId),
    ]);
    const committed = state.citiesOwned + state.caravansInTransit;
    const cityTerritorySummary = await readCityTerritorySummary(ctx, kingdom);
    return {
      // [2026-12-17] Hexágonos por ciudad (tope 100/ciudad).
      maxTerritoriesPerCity: TERRITORIES.MAX_PER_CITY,
      cityTerritorySummary,
      citiesOwned: state.citiesOwned,
      maxCities: maxCitiesUnlocked(completedIds),
      absoluteMaxCities: EXPANSION.MAX_CITIES,
      minSeparationHex: EXPANSION.MIN_CITY_SEPARATION_HEX,
      nextCityNumber: committed + 1,
      nextCaravanCosts: committed < EXPANSION.MAX_CITIES ? foundationCaravanCosts(committed + 1) : null,
      cities: state.cities.map((city: any) => ({
        name: city.name, cellId: city.cellId, q: city.q, r: city.r, foundedAt: city.foundedAt,
      })),
      caravans: state.caravans.map((caravan: any) => ({
        cityNumber: caravan.cityNumber,
        cityName: caravan.cityName,
        targetCellId: caravan.targetCellId,
        status: caravan.status,
        startedAt: caravan.startedAt,
        completesAt: caravan.completesAt,
      })),
    };
  },
});

export const createFoundationCaravan = mutation({
  args: {
    kingdomId: v.id("kingdoms"),
    targetQ: v.number(),
    targetR: v.number(),
    cityName: v.string(),
  },
  handler: async (ctx, args) => {
    const { kingdom, userId } = await requireOwner(ctx, args.kingdomId);
    const cityName = args.cityName.trim();
    if (cityName.length < 3 || cityName.length > 40) {
      throw new ConvexError("El nombre de la ciudad debe contener entre 3 y 40 caracteres.");
    }
    const now = Date.now();
    const settled = await settleRelationalKingdomEconomy(ctx, kingdom, userId, now);
    const [state, completedIds, targetTerritory, cityCoords, knownCellIds] = await Promise.all([
      cityState(ctx, kingdom),
      readCompletedTechnologyIds(ctx, args.kingdomId),
      ctx.db
        .query("territories")
        .withIndex("by_q_r", (q) => q.eq("q", args.targetQ).eq("r", args.targetR))
        .first(),
      existingCityCoords(ctx),
      // Niebla: el destino debe ser conocido por el reino (anti-oráculo).
      readKnownCellIds(ctx, args.kingdomId),
    ]);
    if (!state.homeCoord) throw new ConvexError("El reino aún no tiene capital en el mapa.");
    const modifiers = computeTechnologyModifiers(completedIds);
    const planResult = createFoundationCaravanPlan({
      completedTechnologyIds: completedIds,
      citiesOwned: state.citiesOwned,
      caravansInTransit: state.caravansInTransit,
      resources: settled.settledResources,
      origin: state.homeCoord,
      target: { q: args.targetQ, r: args.targetR },
      existingCityCoords: cityCoords,
      knownCellIds,
      targetOccupied: Boolean(targetTerritory?.ownerKingdomId),
      now,
      marchSpeedBonus: modifiers.marchSpeedBonus,
    });
    if (!planResult.success) throw new ConvexError(planResult.error);
    if (
      await insideForeignProtectedCircle(ctx, args.kingdomId, {
        q: args.targetQ,
        r: args.targetR,
      })
    ) {
      throw new ConvexError(
        `No puedes fundar dentro del círculo protegido de una capital ajena (radio ${TERRITORIES.CAPITAL_PROTECTED_RADIUS}).`
      );
    }
    const plan = planResult.plan;
    const nextResources: Record<ResourceType, number> = { ...settled.settledResources };
    for (const [resource, cost] of Object.entries(plan.costs) as [ResourceType, number][]) {
      nextResources[resource] -= cost;
    }
    await ctx.db.patch(settled.resources._id, nextResources);
    const caravanId = await ctx.db.insert("foundationCaravans", {
      kingdomId: args.kingdomId,
      cityNumber: plan.cityNumber,
      cityName,
      originCellId: kingdom.homeTerritoryId as string,
      targetCellId: `${args.targetQ},${args.targetR}`,
      targetQ: args.targetQ,
      targetR: args.targetR,
      distance: plan.distance,
      costs: plan.costs,
      startedAt: now,
      durationMs: plan.durationMs,
      completesAt: plan.completesAt,
      status: "en_ruta",
    });
    await ctx.scheduler.runAt(plan.completesAt, internal.caravans.completeFoundationCaravan, { caravanId });
    return { success: true, caravanId, ...plan };
  },
});

export const completeFoundationCaravan = internalMutation({
  args: { caravanId: v.id("foundationCaravans") },
  handler: async (ctx, args) => {
    const caravan = await ctx.db.get(args.caravanId);
    if (!caravan || caravan.status !== "en_ruta") return { success: true, founded: false };
    const now = Date.now();
    if (now < caravan.completesAt) throw new Error("La caravana aún no ha llegado.");
    const [territory, existingCity, kingdomCities, cityCoords] = await Promise.all([
      ctx.db
        .query("territories")
        .withIndex("by_q_r", (q) => q.eq("q", caravan.targetQ).eq("r", caravan.targetR))
        .first(),
      ctx.db.query("cities").withIndex("by_cell", (q) => q.eq("cellId", caravan.targetCellId)).first(),
      ctx.db.query("cities").withIndex("by_kingdom", (q) => q.eq("kingdomId", caravan.kingdomId)).collect(),
      existingCityCoords(ctx),
    ]);
    const citiesOwned = 1 + kingdomCities.length;
    // Reverificación al llegar: la separación de 15 se comprueba contra las
    // ciudades/castillos existentes AHORA, no al salir. Si otra caravana
    // fundó a menos de 15 mientras esta viajaba, se aplica la misma política
    // que casilla ocupada (reembolso del 50 %, abajo).
    const tooCloseAtArrival = hasCityWithinSeparation(
      { q: caravan.targetQ, r: caravan.targetR },
      cityCoords
    );
    const blocked =
      Boolean(territory?.ownerKingdomId) ||
      Boolean(existingCity) ||
      tooCloseAtArrival ||
      citiesOwned >= EXPANSION.MAX_CITIES ||
      (await insideForeignProtectedCircle(ctx, caravan.kingdomId, {
        q: caravan.targetQ,
        r: caravan.targetR,
      }));
    if (blocked) {
      // La casilla se ocupó en ruta, quedó demasiado cerca de una ciudad
      // fundada mientras tanto, o se alcanzó el límite: vuelve la mitad.
      const resources = await ctx.db
        .query("resources")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", caravan.kingdomId))
        .first();
      if (resources) {
        const refund = (amount: number) => Math.floor(amount * EXPANSION.CARAVAN_FAILURE_REFUND_RATIO);
        await ctx.db.patch(resources._id, {
          gold: resources.gold + refund(caravan.costs.gold),
          wood: resources.wood + refund(caravan.costs.wood),
          stone: resources.stone + refund(caravan.costs.stone),
          iron: resources.iron + refund(caravan.costs.iron),
          food: resources.food + refund(caravan.costs.food),
        });
      }
      await ctx.db.patch(args.caravanId, { status: "fallida", resolvedAt: now });
      return { success: true, founded: false };
    }
    const newCityId = await ctx.db.insert("cities", {
      kingdomId: caravan.kingdomId,
      name: caravan.cityName,
      cellId: caravan.targetCellId,
      q: caravan.targetQ,
      r: caravan.targetR,
      foundedAt: now,
    });
    // [2026-12-17] La ciudad nace con sus 100 huecos libres: su casilla
    // cuenta como 1/100 de la ciudad nueva; los hexágonos ya poseídos no
    // cambian de ciudad asignada.
    const territoryDoc =
      territory ?? (await getOrCreateTerritoryCell(ctx, caravan.targetCellId));
    if (territoryDoc) {
      await ctx.db.patch(territoryDoc._id, {
        ownerKingdomId: caravan.kingdomId,
        isHome: false,
        claimedAt: now,
        cityKey: String(newCityId),
      });
    }
    await ctx.db.patch(args.caravanId, { status: "fundada", resolvedAt: now });
    return { success: true, founded: true, cityName: caravan.cityName };
  },
});

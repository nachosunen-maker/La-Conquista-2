/**
 * LA CONQUISTA — LECTURA DE CIUDADES Y VALIDACIÓN TERRITORIAL (2026-12-17)
 *
 * Puente entre la base de datos y las reglas puras de cityTerritoryRules:
 * ciudades de un reino (capital + fundadas), capitales ajenas (para el
 * círculo protegido) y validación de adquisición usada por reclamación,
 * marcha neutral y transferencia por victoria.
 */
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  CAPITAL_CITY_KEY,
  countTerritoriesByCity,
  validateCityTerritoryAcquisition,
  type CityAcquisitionValidation,
  type ForeignCapital,
  type KingdomCity,
} from "./cityTerritoryRules";
import { parseCellId, type HexCoord } from "./territoryRules";
import { TERRITORIES } from "./balanceConfig";

type Ctx = QueryCtx | MutationCtx;

/** Ciudades de un reino: capital (homeTerritoryId o isHome) + fundadas. */
export async function readKingdomCities(
  ctx: Ctx,
  kingdom: Doc<"kingdoms">
): Promise<KingdomCity[]> {
  const [founded, owned] = await Promise.all([
    ctx.db
      .query("cities")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdom._id))
      .collect(),
    ctx.db
      .query("territories")
      .withIndex("by_owner", (q) => q.eq("ownerKingdomId", kingdom._id))
      .collect(),
  ]);

  const cities: KingdomCity[] = [];
  const homeFromId = kingdom.homeTerritoryId
    ? parseCellId(kingdom.homeTerritoryId)
    : null;
  const homeDoc = owned.find((cell) => cell.isHome) ?? null;
  const homeCoord: HexCoord | null =
    homeFromId ?? (homeDoc ? { q: homeDoc.q, r: homeDoc.r } : null);
  if (homeCoord) {
    cities.push({
      cityKey: CAPITAL_CITY_KEY,
      name: kingdom.castleName
        ? `Capital (${kingdom.castleName})`
        : "Tu capital",
      q: homeCoord.q,
      r: homeCoord.r,
      isCapital: true,
    });
  }
  for (const city of founded) {
    cities.push({
      cityKey: String(city._id),
      name: city.name,
      q: city.q,
      r: city.r,
      isCapital: false,
    });
  }
  return cities;
}

/**
 * Capitales de los demás reinos, para el círculo protegido. Se leen de
 * kingdoms.homeTerritoryId (cubre capitales sin fila de territorio) y de
 * las filas isHome, deduplicadas por reino.
 */
export async function readForeignCapitals(
  ctx: Ctx,
  excludeKingdomId: Id<"kingdoms">
): Promise<ForeignCapital[]> {
  const [allKingdoms, homeTerritories] = await Promise.all([
    ctx.db.query("kingdoms").collect(),
    ctx.db
      .query("territories")
      .withIndex("by_is_home", (q) => q.eq("isHome", true))
      .collect(),
  ]);
  const byKingdom = new Map<string, ForeignCapital>();
  for (const kingdom of allKingdoms) {
    if (kingdom._id === excludeKingdomId || !kingdom.homeTerritoryId) continue;
    const coord = parseCellId(kingdom.homeTerritoryId);
    if (coord) {
      byKingdom.set(String(kingdom._id), {
        kingdomId: String(kingdom._id),
        kingdomName: kingdom.name,
        q: coord.q,
        r: coord.r,
      });
    }
  }
  for (const territory of homeTerritories) {
    const owner = territory.ownerKingdomId;
    if (!owner || owner === excludeKingdomId) continue;
    if (!byKingdom.has(String(owner))) {
      byKingdom.set(String(owner), {
        kingdomId: String(owner),
        q: territory.q,
        r: territory.r,
      });
    }
  }
  return [...byKingdom.values()];
}

/**
 * Validación completa de adquisición para un reino y casilla objetivo:
 * círculo protegido ajeno + tope de 100 de la ciudad propia más cercana.
 */
export async function validateAcquisitionForKingdom(
  ctx: Ctx,
  kingdom: Doc<"kingdoms">,
  target: HexCoord
): Promise<CityAcquisitionValidation> {
  // Releer el reino: homeTerritoryId pudo asignarse en esta misma mutación.
  const freshKingdom = (await ctx.db.get(kingdom._id)) ?? kingdom;
  const [cities, owned, foreignCapitals] = await Promise.all([
    readKingdomCities(ctx, freshKingdom),
    ctx.db
      .query("territories")
      .withIndex("by_owner", (q) => q.eq("ownerKingdomId", kingdom._id))
      .collect(),
    readForeignCapitals(ctx, kingdom._id),
  ]);
  // La casilla de la capital cuenta dentro de sus 100 aunque su fila de
  // territorio falte (reinos heredados sin fila propia).
  const ownedRefs = owned.map((cell) => ({
    cellId: cell.cellId,
    q: cell.q,
    r: cell.r,
    cityKey: cell.cityKey ?? null,
  }));
  const capital = cities.find((city) => city.isCapital);
  if (
    capital &&
    !ownedRefs.some((cell) => cell.q === capital.q && cell.r === capital.r)
  ) {
    ownedRefs.push({
      cellId: `${capital.q},${capital.r}`,
      q: capital.q,
      r: capital.r,
      cityKey: CAPITAL_CITY_KEY,
    });
  }
  return validateCityTerritoryAcquisition({
    cities,
    owned: ownedRefs,
    target,
    foreignCapitals,
  });
}

/** Resumen por ciudad para la interfaz: nombre, hexágonos y tope. */
export async function readCityTerritorySummary(
  ctx: Ctx,
  kingdom: Doc<"kingdoms">
): Promise<
  Array<{
    cityKey: string;
    name: string;
    isCapital: boolean;
    q: number;
    r: number;
    territoryCount: number;
    maxTerritories: number;
  }>
> {
  const [cities, owned] = await Promise.all([
    readKingdomCities(ctx, kingdom),
    ctx.db
      .query("territories")
      .withIndex("by_owner", (q) => q.eq("ownerKingdomId", kingdom._id))
      .collect(),
  ]);
  const counts = countTerritoriesByCity(
    owned.map((cell) => ({
      cellId: cell.cellId,
      q: cell.q,
      r: cell.r,
      cityKey: cell.cityKey ?? null,
    }))
  );
  return cities.map((city) => ({
    cityKey: city.cityKey,
    name: city.name,
    isCapital: city.isCapital,
    q: city.q,
    r: city.r,
    territoryCount: counts.get(city.cityKey) ?? 0,
    maxTerritories: TERRITORIES.MAX_PER_CITY,
  }));
}

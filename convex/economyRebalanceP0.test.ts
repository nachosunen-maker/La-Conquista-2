/**
 * [REBALANCEO P0 2026-12-14] Almacén vs costes endgame, agujero impuesto/
 * felicidad, tope de bonos de terreno y resetKingdom con ciudades/caravanas.
 *
 * Matemática antes/después (detalle en balanceConfig.ts):
 * - Almacén máximo teórico: 902.000 (vikingos) / 813.850 (resto) → 1.562.000 /
 *   1.409.350. [OPCIÓN B 2026-12-14] Los últimos costes de Nuevos Horizontes
 *   (x1,15 desde el VII) y caravanas (x1,10 desde la 8.ª) se aplanan para
 *   caber en el almacén ALCANZABLE real (Mercado 60: 436.700): coste máximo
 *   del catálogo 404.300 de oro (caravana de la 10.ª ciudad), 93 % del
 *   alcanzable. La décima ciudad pasa de inalcanzable a carísima pero pagable.
 * - Impuesto: oro fiscal por unidad de base 100 % → 0,850 antes, 0,050 ahora;
 *   20 % → 0,200 y 30 % → 0,300 sin cambios. El 100 % ya no domina.
 * - Terreno: 100 bosques +1.500 % de madera → +100 % (tope por recurso).
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  CIVILIZATIONS,
  CONSTRUCTION,
  EXPANSION,
  STORAGE,
  TAXES,
  TECHNOLOGIES,
  TERRAINS,
  TERRITORIES,
  type ResourceCosts,
} from "./balanceConfig";
import { SECRET_TECHNOLOGIES } from "./secretCatalog";
import { foundationCaravanCosts } from "./caravanRules";
import { computeTechnologyModifiers } from "./technologyModifiers";
import {
  effectiveKingdomStorageCapacity,
  simulateExtendedEconomy,
  storageCapacity,
  taxHappinessPenaltyPerDay,
  taxProductivityPenalty,
  type ExtendedEconomyInput,
} from "./economyExtended";
import {
  capTerrainProductionBonuses,
  INITIAL_KINGDOM_CONFIG,
  SECONDS_PER_GAME_YEAR,
  type KingdomState,
} from "./economyCalculations";

const RESOURCES = ["gold", "wood", "stone", "iron", "food"] as const;
const DAY_MS = SECONDS_PER_GAME_YEAR * 1000;

/** Catálogo completo de costes endgame: visibles (incl. Nuevos Horizontes I-IX) + secretas + caravanas 2..10. */
function fullCatalogCosts(): { id: string; costs: ResourceCosts }[] {
  return [
    ...TECHNOLOGIES.map((t) => ({ id: t.id, costs: t.costs })),
    ...SECRET_TECHNOLOGIES.map((t) => ({ id: t.id, costs: t.costs })),
    ...Array.from({ length: EXPANSION.MAX_CITIES - 1 }, (_, i) => ({
      id: `caravana_ciudad_${i + 2}`,
      costs: foundationCaravanCosts(i + 2),
    })),
  ];
}

/** Capacidad máxima alcanzable por recurso para una civilización (Mercado máximo + todas sus tecnologías + pasiva). */
function maxCapacityForCivilization(civilizationId: string): number {
  const ownTechnologies = TECHNOLOGIES.filter(
    (t) => !t.civilizationRequirement || t.civilizationRequirement === civilizationId
  );
  const modifiers = computeTechnologyModifiers(
    [...ownTechnologies.map((t) => t.id), ...SECRET_TECHNOLOGIES.map((t) => t.id)],
    SECRET_TECHNOLOGIES
  );
  return effectiveKingdomStorageCapacity({
    marketLevel: CONSTRUCTION.MAX_LEVEL,
    technologyMultiplier: modifiers.storageCapacity,
    civilization: civilizationId,
  });
}

describe("P0-3 Almacén vs costes endgame", () => {
  test("ningún coste del catálogo completo supera el 80 % de la capacidad máxima de ninguna civilización", () => {
    const catalog = fullCatalogCosts();
    expect(catalog).toHaveLength(200 + 60 + 9);

    // Costes máximos por recurso (documentados; si el catálogo crece, este test obliga a revisar el almacén).
    const maxCost: Record<string, number> = {};
    for (const resource of RESOURCES) {
      maxCost[resource] = Math.max(...catalog.map((entry) => entry.costs[resource]));
    }
    expect(maxCost).toEqual({
      gold: 404_300, // caravana de la 10.ª ciudad [OPCIÓN B]
      wood: 303_200,
      stone: 303_200,
      iron: 151_600,
      food: 252_700,
    });

    for (const civilization of CIVILIZATIONS) {
      const capacity = maxCapacityForCivilization(civilization.id);
      for (const entry of catalog) {
        for (const resource of RESOURCES) {
          expect(
            entry.costs[resource],
            `${civilization.id}: ${entry.id} cuesta ${entry.costs[resource]} de ${resource} y la capacidad máxima es ${capacity}`
          ).toBeLessThanOrEqual(0.8 * capacity);
        }
      }
    }
  });

  test("capacidad máxima exacta: 1.409.350 sin pasiva vikinga y 1.562.000 con ella", () => {
    // Base Mercado 200: 10.000 + 3.500×200 = 710.000.
    expect(STORAGE.BASE_CAPACITY + STORAGE.CAPACITY_PER_MARKET_LEVEL * CONSTRUCTION.MAX_LEVEL).toBe(710_000);
    // Tecnologías de almacén sin la vikinga suman +98,5 % (×1,985); con ella y
    // las secretas se llega al tope +100 % (×2,00) y la pasiva vikinga multiplica ×1,10.
    expect(maxCapacityForCivilization("romanos")).toBe(1_409_350);
    expect(maxCapacityForCivilization("vikingos")).toBe(1_562_000);
    // El coste máximo de oro (404.300) queda al ~29 % / ~26 % del teórico.
    expect(404_300 / maxCapacityForCivilization("romanos")).toBeCloseTo(0.287, 3);
    expect(404_300 / maxCapacityForCivilization("vikingos")).toBeCloseTo(0.259, 3);
  });

  test("la primera caravana (40.000 de oro) exige Mercado 9 sin tecnologías de almacén, no 15", () => {
    expect(foundationCaravanCosts(2).gold).toBe(40_000);
    expect(storageCapacity(8)).toBe(38_000);
    expect(storageCapacity(9)).toBe(41_500);
  });

  test("[OPCIÓN B] todo el catálogo cabe en el almacén ALCANZABLE real (Mercado 60: 436.700)", () => {
    // Mercado máximo pagable: el 61 cuesta más madera de la que cabe en el 60.
    // Capacidad alcanzable con todas las tecnologías de almacén (x1,985):
    const reachable = effectiveKingdomStorageCapacity({
      marketLevel: 60,
      technologyMultiplier: 1.985,
      civilization: "romanos",
    });
    expect(reachable).toBe(436_700);
    for (const entry of fullCatalogCosts()) {
      for (const resource of RESOURCES) {
        expect(
          entry.costs[resource],
          `${entry.id} cuesta ${entry.costs[resource]} de ${resource} y el almacén alcanzable es ${reachable}`
        ).toBeLessThanOrEqual(reachable);
      }
    }
    // Costes exactos aplanados (oro): Nuevos Horizontes VII/VIII/IX y
    // caravanas de la 8.ª/9.ª/10.ª ciudad.
    const nh = TECHNOLOGIES.filter((t) => t.id.startsWith("nuevos_horizontes_"));
    expect(nh.map((t) => t.costs.gold)).toEqual([
      25_000, 40_000, 64_000, 102_400, 163_800, 262_100, 301_500, 346_700, 398_700,
    ]);
    expect([8, 9, 10].map((city) => foundationCaravanCosts(city).gold)).toEqual([
      334_100, 367_500, 404_300,
    ]);
    // Crecimiento monótono y la décima ciudad sigue siendo el salto más caro.
    const caravanTotals = Array.from({ length: 9 }, (_, i) =>
      Object.values(foundationCaravanCosts(i + 2)).reduce((a, b) => a + b, 0)
    );
    for (let i = 1; i < caravanTotals.length; i++) {
      expect(caravanTotals[i]).toBeGreaterThan(caravanTotals[i - 1]);
    }
    expect(caravanTotals[8]).toBe(Math.max(...caravanTotals));
    const nhTotals = nh.map((t) => Object.values(t.costs).reduce((a, b) => a + b, 0));
    for (let i = 1; i < nhTotals.length; i++) {
      expect(nhTotals[i]).toBeGreaterThan(nhTotals[i - 1]);
    }
  });
});

function baseState(overrides: Partial<KingdomState> = {}): KingdomState {
  return {
    userId: "u",
    name: "Reino de prueba",
    ...INITIAL_KINGDOM_CONFIG,
    foodProductionWorkerLimit: 1100,
    lastUpdated: 1_000_000,
    ...overrides,
  };
}

function baseInput(overrides: Partial<ExtendedEconomyInput> = {}): ExtendedEconomyInput {
  return {
    kingdomState: baseState(),
    now: 1_000_000 + DAY_MS,
    jobCapacities: { agriculture: 1100, wood: 320, stone: 320, iron: 120, gold: 50 },
    residentialCapacity: 2000,
    technologyModifiers: computeTechnologyModifiers([]),
    taxRate: 0.1,
    happiness: 70,
    starvationSeconds: 0,
    buildingLevels: { castillo: 1 },
    militaryPersonnel: 0,
    ...overrides,
  };
}

// Base imponible diaria sin penalizar del reino inicial:
// alimentos 1100×6 + madera 250×6 + piedra 250×6 + hierro 100×6 = 10.200.
const TAXABLE_BASE = 10_200;

describe("P1 Agujero impuesto/felicidad", () => {
  test("el impuesto al 100 % ya no domina al 20-30 % en oro neto/día", () => {
    const at = (taxRate: number) => simulateExtendedEconomy(baseInput({ taxRate }));
    const tax10 = at(0.1);
    const tax20 = at(0.2);
    const tax30 = at(0.3);
    const tax60 = at(0.6);
    const tax100 = at(1);

    // Impuesto moderado intacto (sin penalización de productividad hasta el 30 %).
    expect(tax10.dailyTaxIncome).toBeCloseTo(TAXABLE_BASE * 0.1, 6);
    expect(tax20.dailyTaxIncome).toBeCloseTo(TAXABLE_BASE * 0.2, 6);
    expect(tax30.dailyTaxIncome).toBeCloseTo(TAXABLE_BASE * 0.3, 6);
    expect(tax30.productivityMultiplier).toBe(1);

    // Antes: 100 % → 10.200 × 0,85 = 8.670 oro/día. Ahora: producción al 5 %.
    expect(tax100.productivityMultiplier).toBeCloseTo(0.05, 9);
    expect(tax100.dailyTaxIncome).toBeCloseTo(TAXABLE_BASE * 0.05, 6);
    expect(tax100.dailyTaxIncome).toBeLessThan(tax20.dailyTaxIncome);
    expect(tax100.dailyTaxIncome).toBeLessThan(tax30.dailyTaxIncome);
    expect(tax100.dailyTaxIncome).toBeLessThan(tax10.dailyTaxIncome);
    // La producción también se hunde: madera al 5 % de la del impuesto del 30 %.
    expect(tax100.dailyProduction.wood).toBeCloseTo(tax30.dailyProduction.wood * 0.05, 6);
    // Y al 60 % ya no hay meseta: la penalización sigue creciendo hasta el 100 %.
    expect(taxProductivityPenalty(0.6)).toBeLessThan(taxProductivityPenalty(1));
    expect(tax60.dailyTaxIncome).toBeLessThan(tax30.dailyTaxIncome * 1.25);
  });

  test("ni con tolerancia fiscal (happiness_5) vuelve a dominar el 100 %", () => {
    const modifiers = computeTechnologyModifiers(["happiness_5"]);
    expect(modifiers.taxToleranceReduction).toBeCloseTo(0.2, 9);
    const tax100 = simulateExtendedEconomy(baseInput({ taxRate: 1, technologyModifiers: modifiers }));
    const tax30 = simulateExtendedEconomy(baseInput({ taxRate: 0.3, technologyModifiers: modifiers }));
    // Producción al 24 % y oro 10.200 × 0,24 = 2.448 < 3.060 del 30 %.
    expect(tax100.dailyTaxIncome).toBeCloseTo(TAXABLE_BASE * 0.24, 6);
    expect(tax100.dailyTaxIncome).toBeLessThan(tax30.dailyTaxIncome);
  });

  test("la felicidad sigue cayendo hasta el 100 % de impuesto y con raciones mínimas", () => {
    expect(taxHappinessPenaltyPerDay(TAXES.HIGH_BAND_MAX)).toBeCloseTo(13.5, 9);
    expect(taxHappinessPenaltyPerDay(1)).toBeGreaterThan(taxHappinessPenaltyPerDay(0.6));

    const tax30 = simulateExtendedEconomy(baseInput({ taxRate: 0.3 }));
    const tax100 = simulateExtendedEconomy(baseInput({ taxRate: 1 }));
    expect(tax30.happiness.after).toBe(67); // −3/día
    expect(tax100.happiness.after).toBe(65); // −13,5/día limitado a −5/día

    // Raciones mínimas: −4 felicidad/día (antes −2); normal estable.
    const minima = simulateExtendedEconomy(
      baseInput({ kingdomState: baseState({ foodTier: "minima" }) })
    );
    const normal = simulateExtendedEconomy(baseInput());
    expect(minima.happiness.after).toBe(66);
    expect(normal.happiness.after).toBe(70);
  });
});

describe("P1 Tope a bonos de terreno", () => {
  test("100 bosques no dan +1.500 % de madera: el bono se satura en +100 %", () => {
    const forestBonus = TERRAINS.bosque.production.wood ?? 0;
    expect(forestBonus).toBe(0.15);
    const uncapped = { wood: 100 * forestBonus };
    expect(uncapped.wood).toBeCloseTo(15, 9);

    const capped = capTerrainProductionBonuses(uncapped);
    expect(capped.wood).toBe(TERRITORIES.MAX_TERRAIN_PRODUCTION_BONUS_PER_RESOURCE);
    expect(capped.wood).toBe(1);

    // En producción: madera base 250×6 = 1.500/día; con tope 3.000, no 24.000.
    const sim = simulateExtendedEconomy(baseInput({ terrainBonuses: capped }));
    expect(sim.dailyProduction.wood).toBeCloseTo(3000, 6);
  });

  test("el tope es por recurso y no recorta bonos por debajo del máximo", () => {
    const capped = capTerrainProductionBonuses({ wood: 15, agriculture: 0.3, iron: 2.25, stone: 0 });
    expect(capped).toEqual({ wood: 1, agriculture: 0.3, iron: 1 });
  });
});

describe("resetKingdom borra ciudades y caravanas", () => {
  test("tras reiniciar no quedan cities ni foundationCaravans del reino y la llegada programada es no-op", async () => {
    const modules = import.meta.glob("./**/*.ts");
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({
      subject: "u-reset-p0",
      tokenIdentifier: "https://test.auth|u-reset-p0",
      issuer: "https://test.auth",
    });
    const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
      name: "Reino Reiniciable",
      civilization: "romanos",
      castleName: "Castillo",
      monarchName: "Monarca",
    });
    const kingdomId = kingdom._id as Id<"kingdoms">;

    const { caravanId, otherKingdomId } = await t.run(async (ctx) => {
      await ctx.db.insert("cities", {
        kingdomId, name: "Ciudad Vieja", cellId: "20,0", q: 20, r: 0, foundedAt: Date.now(),
      });
      const caravanId = await ctx.db.insert("foundationCaravans", {
        kingdomId,
        cityNumber: 3,
        cityName: "Ciudad En Ruta",
        originCellId: "0,0",
        targetCellId: "40,0",
        targetQ: 40,
        targetR: 0,
        distance: 40,
        costs: { gold: 60_000, wood: 45_000, stone: 45_000, iron: 22_500, food: 37_500 },
        startedAt: Date.now() - 1000,
        durationMs: 1000,
        completesAt: Date.now() - 1, // ya vencida: el scheduler la dispararía
        status: "en_ruta",
      });
      // Ciudad de otro reino: no debe tocarse.
      const otherKingdomId = await ctx.db.insert("kingdoms", { userId: "otro", name: "Otro Reino" });
      await ctx.db.insert("cities", {
        kingdomId: otherKingdomId, name: "Ciudad Ajena", cellId: "-20,0", q: -20, r: 0, foundedAt: Date.now(),
      });
      return { caravanId, otherKingdomId };
    });

    await asUser.mutation(api.economy.resetKingdom, { kingdomId });

    const after = await t.run(async (ctx) => ({
      cities: await ctx.db.query("cities").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
      caravans: await ctx.db.query("foundationCaravans").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect(),
      otherCities: await ctx.db.query("cities").withIndex("by_kingdom", (q) => q.eq("kingdomId", otherKingdomId)).collect(),
    }));
    expect(after.cities).toHaveLength(0);
    expect(after.caravans).toHaveLength(0);
    expect(after.otherCities).toHaveLength(1);

    // La función programada de llegada, al dispararse sobre la caravana borrada,
    // no funda nada para el reino reiniciado.
    const arrival = await t.mutation(internal.caravans.completeFoundationCaravan, { caravanId });
    expect(arrival.founded).toBe(false);
    const citiesAfterArrival = await t.run(async (ctx) =>
      ctx.db.query("cities").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect()
    );
    expect(citiesAfterArrival).toHaveLength(0);
  });
});

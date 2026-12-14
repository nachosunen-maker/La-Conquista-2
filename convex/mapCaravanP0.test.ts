/**
 * P0 mapa/caravanas (auditoría 2026-12-14):
 * 1. `expandWorld` troceado: 7.651 (radio 50) → 30.301 (radio 100) en lotes
 *    idempotentes y reanudables, sin duplicados.
 * 2. Oráculo de niebla vía caravanas: fundar exige casilla conocida y los
 *    errores para casillas no conocidas no distinguen ocupación de cercanía.
 * 3. Al llegar, la separación de 15 se reverifica; si otra ciudad fundó
 *    cerca en ruta, misma política que casilla ocupada (reembolso del 50 %).
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { EXPANSION, MAP } from "./balanceConfig";
import { generateWorldCells } from "./territoryRules";
import {
  createFoundationCaravanPlan,
  FOUNDATION_TARGET_UNAVAILABLE_ERROR,
  hasCityWithinSeparation,
} from "./caravanRules";

const modules = import.meta.glob("./**/*.ts");

function createTestBackend() {
  return convexTest(schema, modules);
}
type TestBackend = ReturnType<typeof createTestBackend>;
const RICH = { gold: 10_000_000, wood: 10_000_000, stone: 10_000_000, iron: 10_000_000, food: 10_000_000 };

describe("expandWorld troceado (P0-4)", () => {
  test(
    "mundo radio 50 parcial: lotes interrumpidos y reanudados llegan a 30.301 sin duplicados; re-ejecutar no añade nada",
    async () => {
      vi.useFakeTimers();
      try {
        const t = createTestBackend();

        // Mundo histórico radio 50 (7.651 casillas), con una fila marcada
        // para comprobar que la ampliación conserva las existentes.
        await t.run(async (ctx) => {
          for (const cell of generateWorldCells(50, MAP.WORLD_SEED)) {
            await ctx.db.insert("territories", {
              cellId: cell.cellId,
              q: cell.q,
              r: cell.r,
              terrain: cell.cellId === "10,0" ? "costa" : cell.terrain,
              ...(cell.cellId === "10,0" ? { claimedAt: 12345 } : {}),
            });
          }
          expect(await ctx.db.query("territories").collect()).toHaveLength(7651);
        });

        // Primer lote con el tamaño por defecto: acotado, no completa el
        // mundo de una vez y deja cursor para reanudar.
        const batch1: any = await t.mutation(internal.territories.expandWorld, {
          scheduleNext: false,
        });
        expect(batch1.done).toBe(false);
        expect(batch1.scheduled).toBe(false);
        expect(batch1.processedCells).toBeLessThanOrEqual(701); // 500 + columna máxima (201)
        expect(batch1.added).toBeLessThanOrEqual(batch1.processedCells);
        expect(batch1.nextCursorQ).toBeGreaterThan(-100);
        expect(batch1.isComplete).toBeNull(); // un lote parcial no certifica nada
        expect(batch1.resumeArgs).toBeTruthy();

        // Segundo lote manual y "interrupción": se deja de ejecutar aquí.
        const batch2: any = await t.mutation(
          internal.territories.expandWorld,
          batch1.resumeArgs
        );
        expect(batch2.done).toBe(false);
        const partialCount = await t.run(
          async (ctx) => (await ctx.db.query("territories").collect()).length
        );
        expect(partialCount).toBeGreaterThan(7651);
        expect(partialCount).toBeLessThan(30301);

        // Reanudación desde el cursor guardado, dejando que el scheduler
        // encadene el resto de lotes hasta completar.
        const resumed: any = await t.mutation(internal.territories.expandWorld, {
          ...batch2.resumeArgs,
          batchCells: 2000,
          scheduleNext: true,
        });
        expect(resumed.scheduled).toBe(true);
        await t.finishAllScheduledFunctions(vi.runAllTimers);

        await t.run(async (ctx) => {
          const rows = await ctx.db.query("territories").collect();
          expect(rows).toHaveLength(30301);
          const ids = new Set(rows.map((row) => row.cellId));
          expect(ids.size).toBe(30301); // sin duplicados
          for (const cell of generateWorldCells(MAP.RADIUS, MAP.WORLD_SEED)) {
            expect(ids.has(cell.cellId)).toBe(true);
          }
          const preserved = rows.find((row) => row.cellId === "10,0");
          expect(preserved?.terrain).toBe("costa");
          expect(preserved?.claimedAt).toBe(12345);
        });

        // Re-ejecutar la cadena entera con el mundo completo: idempotente.
        let resume: any = { scheduleNext: false, batchCells: 2000 };
        let addedTotal = 0;
        let lastBatch: any = null;
        do {
          lastBatch = await t.mutation(internal.territories.expandWorld, resume);
          addedTotal += lastBatch.added;
          resume = lastBatch.resumeArgs;
        } while (resume);
        expect(addedTotal).toBe(0);
        expect(lastBatch.done).toBe(true);
        expect(lastBatch.isComplete).toBe(true);
        expect(lastBatch.isExact).toBe(true);
        expect(lastBatch.canonicalCells).toBe(30301);
        expect(lastBatch.missingCanonicalCells).toBe(0);
        expect(lastBatch.totalCells).toBe(30301);
        const finalCount = await t.run(
          async (ctx) => (await ctx.db.query("territories").collect()).length
        );
        expect(finalCount).toBe(30301);
      } finally {
        vi.useRealTimers();
      }
    },
    120_000
  );
});

describe("Caravana de fundación: oráculo de niebla (reglas puras)", () => {
  const base = {
    completedTechnologyIds: ["nuevos_horizontes_1"],
    citiesOwned: 1,
    caravansInTransit: 0,
    resources: RICH,
    origin: { q: 0, r: 0 },
    target: { q: 20, r: 0 },
    existingCityCoords: [{ q: 0, r: 0 }],
    targetOccupied: false,
    knownCellIds: new Set(["0,0"]),
    now: Date.now(),
  };

  test("casilla no conocida: mismo error genérico libre, ocupada o demasiado cerca", () => {
    const free = createFoundationCaravanPlan({ ...base });
    const occupied = createFoundationCaravanPlan({ ...base, targetOccupied: true });
    const tooClose = createFoundationCaravanPlan({
      ...base,
      existingCityCoords: [{ q: 0, r: 0 }, { q: 30, r: 0 }],
    });
    for (const result of [free, occupied, tooClose]) {
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error).toBe(FOUNDATION_TARGET_UNAVAILABLE_ERROR);
    }
  });

  test("casilla conocida y libre: se puede fundar", () => {
    const ok = createFoundationCaravanPlan({
      ...base,
      knownCellIds: new Set(["0,0", "20,0"]),
    });
    expect(ok.success).toBe(true);
  });

  test("casilla conocida ocupada o cerca de ciudad conocida: error específico", () => {
    const occupied = createFoundationCaravanPlan({
      ...base,
      targetOccupied: true,
      knownCellIds: new Set(["0,0", "20,0"]),
    });
    expect(occupied.success).toBe(false);
    if (!occupied.success) {
      expect(occupied.error).toContain("ya tiene dueño");
      expect(occupied.error).not.toBe(FOUNDATION_TARGET_UNAVAILABLE_ERROR);
    }

    const tooCloseKnown = createFoundationCaravanPlan({
      ...base,
      existingCityCoords: [{ q: 0, r: 0 }, { q: 30, r: 0 }],
      knownCellIds: new Set(["0,0", "20,0", "30,0"]),
    });
    expect(tooCloseKnown.success).toBe(false);
    if (!tooCloseKnown.success) expect(tooCloseKnown.error).toContain("Demasiado cerca");
  });

  test("casilla conocida pero ciudad en conflicto en la niebla: error genérico", () => {
    const tooCloseHidden = createFoundationCaravanPlan({
      ...base,
      existingCityCoords: [{ q: 0, r: 0 }, { q: 30, r: 0 }],
      knownCellIds: new Set(["0,0", "20,0"]), // "30,0" sigue en la niebla
    });
    expect(tooCloseHidden.success).toBe(false);
    if (!tooCloseHidden.success) {
      expect(tooCloseHidden.error).toBe(FOUNDATION_TARGET_UNAVAILABLE_ERROR);
    }
  });

  test("separación al llegar: 14 incumple, 15 cumple", () => {
    expect(EXPANSION.MIN_CITY_SEPARATION_HEX).toBe(15);
    expect(hasCityWithinSeparation({ q: 20, r: 0 }, [{ q: 34, r: 0 }])).toBe(true);
    expect(hasCityWithinSeparation({ q: 20, r: 0 }, [{ q: 35, r: 0 }])).toBe(false);
    expect(hasCityWithinSeparation({ q: 20, r: 0 }, [])).toBe(false);
  });
});

describe("Caravana de fundación: niebla y llegada (API)", () => {
  function identity(subject: string) {
    return { subject, tokenIdentifier: `https://test.auth|${subject}`, issuer: "https://test.auth" };
  }

  async function setupKingdom(t: TestBackend, subject: string) {
    const asUser = t.withIdentity(identity(subject));
    const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
      name: `Reino ${subject}`,
      civilization: "romanos",
      castleName: `Castillo ${subject}`,
      monarchName: `Monarca ${subject}`,
    });
    const kingdomId = kingdom._id as Id<"kingdoms">;
    await t.run(async (ctx) => {
      await ctx.db.insert("technologyProgress", {
        kingdomId,
        technologyId: "nuevos_horizontes_1",
        status: "completed",
        completedAt: Date.now(),
      });
      // Capital determinista en 0,0: se retiran las filas del spawn inicial
      // para que no interfieran con la separación ni con la niebla.
      const owned = await ctx.db
        .query("territories")
        .withIndex("by_owner", (q) => q.eq("ownerKingdomId", kingdomId))
        .collect();
      for (const row of owned) await ctx.db.delete(row._id);
      await ctx.db.patch(kingdomId, { homeTerritoryId: "0,0" });
      await ctx.db.insert("territories", {
        cellId: "0,0", q: 0, r: 0, terrain: "llanura", ownerKingdomId: kingdomId, isHome: true,
      });
      const resources = await ctx.db
        .query("resources")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId))
        .first();
      await ctx.db.patch(resources!._id, { ...RICH });
    });
    return { asUser, kingdomId };
  }

  async function explore(
    t: TestBackend,
    kingdomId: Id<"kingdoms">,
    cellId: string
  ) {
    await t.run(async (ctx) => {
      await ctx.db.insert("exploredTerritories", {
        kingdomId, cellId, discoveredAt: Date.now(),
      });
    });
  }

  async function arriveCaravan(t: TestBackend, targetCellId: string) {
    const caravan = await t.run(async (ctx) => {
      const rows = await ctx.db.query("foundationCaravans").collect();
      const found = rows.find((row) => row.targetCellId === targetCellId && row.status === "en_ruta");
      await ctx.db.patch(found!._id, { completesAt: Date.now() - 1000 });
      return found!;
    });
    const done: any = await t.mutation(internal.caravans.completeFoundationCaravan, {
      caravanId: caravan._id,
    });
    return { caravan, done };
  }

  async function resourcesOf(t: TestBackend, kingdomId: Id<"kingdoms">) {
    return t.run(async (ctx) =>
      ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first()
    );
  }

  test("sin explorar el destino no se crea caravana; explorado sí, y si en ruta fundan cerca, falla con reembolso del 50 %", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await setupKingdom(t, "u-fog-arrival");

    // Destino libre y con separación, pero en la niebla: rechazo genérico.
    await expect(
      asUser.mutation(api.caravans.createFoundationCaravan, {
        kingdomId, targetQ: 20, targetR: 0, cityName: "Nueva Esperanza",
      })
    ).rejects.toThrow(/explorada/);
    const caravansAfterReject = await t.run(async (ctx) =>
      ctx.db.query("foundationCaravans").collect()
    );
    expect(caravansAfterReject).toHaveLength(0);

    // Tras explorarla, la misma fundación se acepta.
    await explore(t, kingdomId, "20,0");
    const created = await asUser.mutation(api.caravans.createFoundationCaravan, {
      kingdomId, targetQ: 20, targetR: 0, cityName: "Nueva Esperanza",
    });
    expect(created.success).toBe(true);

    // Mientras viaja, otra caravana funda a 10 hexágonos del destino.
    await t.run(async (ctx) => {
      await ctx.db.insert("cities", {
        kingdomId, name: "Ciudad Vecina", cellId: "30,0", q: 30, r: 0, foundedAt: Date.now(),
      });
    });

    const before = await resourcesOf(t, kingdomId);
    const { caravan, done } = await arriveCaravan(t, "20,0");
    expect(done.founded).toBe(false);

    const after = await resourcesOf(t, kingdomId);
    for (const resource of ["gold", "wood", "stone", "iron", "food"] as const) {
      const refund = Math.floor(caravan.costs[resource] * EXPANSION.CARAVAN_FAILURE_REFUND_RATIO);
      expect(after![resource]).toBe(before![resource] + refund);
    }
    await t.run(async (ctx) => {
      const resolved = await ctx.db.get(caravan._id);
      expect(resolved?.status).toBe("fallida");
      const cities = await ctx.db.query("cities").collect();
      expect(cities.map((city) => city.cellId)).toEqual(["30,0"]); // no fundó en 20,0
    });
  });

  test("si la casilla se ocupa en ruta, misma política: falla con reembolso del 50 %", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await setupKingdom(t, "u-occupied-arrival");
    await explore(t, kingdomId, "20,0");
    const created = await asUser.mutation(api.caravans.createFoundationCaravan, {
      kingdomId, targetQ: 20, targetR: 0, cityName: "Nueva Esperanza",
    });
    expect(created.success).toBe(true);

    // La casilla destino pasa a tener dueño mientras la caravana viaja.
    await t.run(async (ctx) => {
      await ctx.db.insert("territories", {
        cellId: "20,0", q: 20, r: 0, terrain: "llanura",
        ownerKingdomId: kingdomId, isHome: false, claimedAt: Date.now(),
      });
    });

    const before = await resourcesOf(t, kingdomId);
    const { caravan, done } = await arriveCaravan(t, "20,0");
    expect(done.founded).toBe(false);
    const after = await resourcesOf(t, kingdomId);
    for (const resource of ["gold", "wood", "stone", "iron", "food"] as const) {
      const refund = Math.floor(caravan.costs[resource] * EXPANSION.CARAVAN_FAILURE_REFUND_RATIO);
      expect(after![resource]).toBe(before![resource] + refund);
    }
    const cities = await t.run(async (ctx) => ctx.db.query("cities").collect());
    expect(cities).toHaveLength(0);
  });
});

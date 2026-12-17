/**
 * Regresión 2026-12-17: la pantalla de Ejército marcaba 23 civiles libres y
 * el servidor aceptaba entrenar 200 arqueros. Causa: getArmyState devolvía
 * population.available guardado en la última liquidación, mientras que
 * startTraining liquida antes de comprobar y los nacimientos acumulados
 * (30 %/día sobre el censo) aparecían de golpe. La pantalla debe mostrar los
 * civiles libres proyectados a ahora, con el mismo motor de liquidación.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { createTestBackend } from "./test.setup";

const T0 = new Date("2026-12-17T13:00:00Z").getTime();
const HOUR = 3600_000;

function identity(subject: string) {
  return { subject, tokenIdentifier: `https://accounts.google.com|${subject}`, issuer: "https://accounts.google.com" };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

/** Reino tipo Okuku: censo 3.226, 23 libres guardados, 2.138 asignados, 1.589 soldados. */
async function seedKingdom(t: ReturnType<typeof createTestBackend>, lastUpdated: number) {
  const asUser = t.withIdentity(identity("user-a"));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name: "OkukuLike", civilization: "japoneses", castleName: "Castillo", monarchName: "Wormey",
  });
  const kingdomId = kingdom._id as any;
  await t.run(async (ctx) => {
    const pop = await ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
    await ctx.db.patch(pop!._id, { total: 3226, available: 23 });
    const res = await ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
    await ctx.db.patch(res!._id, {
      gold: 500000, wood: 500000, stone: 500000, iron: 500000, food: 500000,
      lastUpdated, settlementInitialized: true,
    });
    const jobs = await ctx.db.query("populationJobs").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    for (const j of jobs) await ctx.db.delete(j._id);
    for (const [jobType, assignedCount] of [["agriculture", 664], ["wood", 500], ["stone", 553], ["iron", 387], ["gold", 34]] as const) {
      await ctx.db.insert("populationJobs", { kingdomId, jobType, assignedCount });
    }
    const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    for (const [type, level] of [["cuartel", 14], ["viviendas", 31], ["granja", 20], ["mercado", 18], ["castillo", 20]] as const) {
      const doc = buildings.find((b) => b.buildingType === type);
      if (doc) await ctx.db.patch(doc._id, { level });
      else await ctx.db.insert("buildings", { kingdomId, buildingType: type, level });
    }
    await ctx.db.insert("armyUnits", { kingdomId, unitType: "infanteria", count: 995, level: 1 });
    await ctx.db.insert("armyUnits", { kingdomId, unitType: "arqueria", count: 384, level: 1 });
    await ctx.db.insert("armyUnits", { kingdomId, unitType: "caballeria", count: 210, level: 1 });
  });
  return { asUser, kingdomId };
}

describe("civiles libres: pantalla y entrenamiento coinciden", () => {
  test("sin tiempo transcurrido, 23 libres no permiten entrenar 200 arqueros", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await seedKingdom(t, T0);
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.availableCivil).toBe(23);
    await expect(asUser.mutation(api.army.startTraining, { kingdomId, unitType: "arqueria", count: 200 }))
      .rejects.toThrow(/Población civil libre insuficiente: se necesitan 200 y hay 23/);
  });

  test("con 5 h sin liquidar, la pantalla muestra los nacimientos acumulados que verá el servidor", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await seedKingdom(t, T0 - 5 * HOUR);
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    // 23 guardados + ~181 nacimientos (30 %/día sobre 3.226 durante 5 h).
    expect(state.availableCivil).toBeGreaterThanOrEqual(200);
    const shown = state.availableCivil!;
    const result = await asUser.mutation(api.army.startTraining, { kingdomId, unitType: "arqueria", count: 200 });
    expect(result.populationReserved).toBe(200);
    const after = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(after.availableCivil).toBe(shown - 200);
    expect(after.trainingQueue).toHaveLength(1);
  });

  test("un lote en cola ya descuenta su población de los civiles libres mostrados", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await seedKingdom(t, T0);
    await asUser.mutation(api.army.startTraining, { kingdomId, unitType: "arqueria", count: 20 });
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.availableCivil).toBe(3);
    await expect(asUser.mutation(api.army.startTraining, { kingdomId, unitType: "arqueria", count: 200 }))
      .rejects.toThrow(/Población civil libre insuficiente/);
  });
});

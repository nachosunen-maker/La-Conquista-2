import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { planSpyTrim, spyCapacity } from "./armyRules";

const modules = import.meta.glob("./**/*.ts");

describe("tope de espías por cuartel", () => {
  test("capacidad = nivel de cuartel / 2", () => {
    expect(spyCapacity(17)).toBe(8);
    expect(spyCapacity(2)).toBe(1);
    expect(spyCapacity(1)).toBe(0);
  });

  test("recorte conserva los de mayor nivel (caso Okuku: 86 nivel 1 + 27 nivel 5, tope 8)", () => {
    const plan = planSpyTrim({
      capacity: 8, busySpies: 0, inQueueSpies: 0,
      docs: [
        { id: "a", level: 1, count: 86, wounded: 0 },
        { id: "b", level: 5, count: 27, wounded: 0 },
      ],
    });
    expect(plan.excess).toBe(105);
    expect(plan.patches).toEqual([
      { id: "a", count: 0, wounded: 0, removed: 86 },
      { id: "b", count: 8, wounded: 0, removed: 19 },
    ]);
  });

  test("activos antes que heridos (caso Kuroshima: 8 activos + 22 heridos, tope 6 → quedan 6 activos)", () => {
    const plan = planSpyTrim({
      capacity: 6, busySpies: 0, inQueueSpies: 0,
      docs: [{ id: "a", level: 1, count: 8, wounded: 22 }],
    });
    expect(plan.excess).toBe(24);
    expect(plan.patches).toEqual([{ id: "a", count: 6, wounded: 0, removed: 24 }]);
  });

  test("bajo el tope no recorta; heridos cuentan como ocupados", () => {
    expect(planSpyTrim({ capacity: 8, busySpies: 0, inQueueSpies: 0, docs: [{ id: "a", level: 1, count: 5, wounded: 0 }] }).excess).toBe(0);
    const plan = planSpyTrim({ capacity: 1, busySpies: 0, inQueueSpies: 0, docs: [{ id: "a", level: 1, count: 0, wounded: 12 }] });
    expect(plan.patches).toEqual([{ id: "a", count: 0, wounded: 1, removed: 11 }]);
  });

  test("limpieza en vivo deja el reino en el tope y es idempotente", async () => {
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({ subject: "spy-trim", tokenIdentifier: "x|spy-trim", issuer: "x" });
    const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
      name: "Reino Espías", civilization: "romanos", castleName: "Castillo", monarchName: "Monarca",
    });
    const kingdomId = kingdom._id as Id<"kingdoms">;
    await t.run(async (ctx) => {
      const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
      const cuartel = buildings.find((b) => b.buildingType === "cuartel");
      if (cuartel) await ctx.db.patch(cuartel._id, { level: 17 });
      else await ctx.db.insert("buildings", { kingdomId, buildingType: "cuartel", level: 17 } as any);
      await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 1, count: 86, isSpy: true } as any);
      await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 5, count: 27, isSpy: true } as any);
      const pop = await ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
      if (pop) await ctx.db.patch(pop._id, { total: pop.total + 113 });
    });
    const popBefore = await t.run(async (ctx) =>
      ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first());
    const first = await t.mutation(internal.army.trimExcessSpiesAll, {});
    expect(first.removed).toBe(105);
    expect(first.returnedToCivil).toBe(105);
    const popAfter = await t.run(async (ctx) =>
      ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first());
    expect(popAfter!.available).toBe(popBefore!.available + 105);
    expect(popAfter!.total).toBe(popBefore!.total);
    const state: any = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.active).toBe(8);
    expect(state.spies.usable).toBe(8);
    expect(state.spies.capacity).toBe(8);
    expect(state.spies.remaining).toBe(0);
    const second = await t.mutation(internal.army.trimExcessSpiesAll, {});
    expect(second.removed).toBe(0);
    expect(second.returnedToCivil).toBe(0);
    const popFinal = await t.run(async (ctx) =>
      ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first());
    expect(popFinal!.available).toBe(popAfter!.available);
  });

  test("al sincronizar recorta 113→9 (cuartel 18), sin auto-entrenar al subir cuartel y manual solo con hueco", async () => {
    const t = convexTest(schema, modules);
    const asUser = t.withIdentity({ subject: "spy-sync", tokenIdentifier: "x|spy-sync", issuer: "x" });
    const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
      name: "Reino Sync", civilization: "romanos", castleName: "Castillo", monarchName: "Monarca",
    });
    const kingdomId = kingdom._id as Id<"kingdoms">;
    await t.run(async (ctx) => {
      const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
      const cuartel = buildings.find((b) => b.buildingType === "cuartel");
      if (cuartel) await ctx.db.patch(cuartel._id, { level: 18 });
      else await ctx.db.insert("buildings", { kingdomId, buildingType: "cuartel", level: 18 } as any);
      await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 1, count: 86, isSpy: true } as any);
      await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 5, count: 27, isSpy: true } as any);
      // Lote heredado vencido: no debe incorporarse solo por encima del tope.
      await ctx.db.insert("trainingQueue", {
        kingdomId, unitType: "espia", count: 1, level: 1,
        startedAt: Date.now() - 60_000, durationMs: 30_000, costs: {}, populationReserved: 1,
      } as any);
      // Censo reconciliado como tras la migración: los 113 espías cuentan en el total.
      const pop = await ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
      if (pop) await ctx.db.patch(pop._id, { total: pop.total + 113 });
    });
    const popBefore = await t.run(async (ctx) =>
      ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first());
    // Sincronización automática al cargar (liquidación), sin panel.
    await asUser.mutation(api.economy.settleKingdomEconomy, { kingdomId });
    let state: any = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.capacity).toBe(9);
    expect(state.spies.occupied).toBe(9);
    expect(state.spies.active).toBe(9);
    expect(state.spies.usable).toBe(9);
    const popAfter = await t.run(async (ctx) =>
      ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first());
    // 104 sobrantes + 1 del lote cancelado vuelven a civiles (salvo nacimientos del instante).
    expect(popAfter!.available).toBeGreaterThanOrEqual(popBefore!.available + 104);
    expect(popAfter!.total).toBe(popBefore!.total);
    // En el tope, entrenar a mano se rechaza.
    await expect(asUser.mutation(api.army.recruitSpy, { kingdomId, count: 1 }))
      .rejects.toThrow(/Capacidad de espías excedida/i);
    // Subir el cuartel no entrena ningún espía solo.
    await t.run(async (ctx) => {
      const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
      const cuartel = buildings.find((b) => b.buildingType === "cuartel")!;
      await ctx.db.patch(cuartel._id, { level: 20 });
    });
    await asUser.mutation(api.economy.settleKingdomEconomy, { kingdomId });
    state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.capacity).toBe(10);
    expect(state.spies.active).toBe(9);
    expect(state.spies.inQueue).toBe(0);
    // Con hueco, el jugador entrena uno a mano.
    const recruited: any = await asUser.mutation(api.army.recruitSpy, { kingdomId, count: 1 });
    expect(recruited.success).toBe(true);
    state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.inQueue).toBe(1);
    expect(state.spies.occupied).toBe(10);
  });
});

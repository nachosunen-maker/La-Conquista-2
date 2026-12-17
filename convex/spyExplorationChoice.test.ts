/**
 * [2026-12-17] Elección de espías por misión de exploración (norma de Nacho):
 * el jugador manda uno o los que elija a una casilla con niebla; más espías
 * = misión más rápida (duración base ÷ √n, mínimo 60 s); tope utilizable
 * cuartel÷2 descontando en misión y heridos; cancelación idempotente que
 * devuelve los espías sin despejar la niebla.
 */
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { explorationDurationWithSpiesMs } from "./explorationRules";
import { cellId, hexNeighbors, parseCellId } from "./territoryRules";
import { MAP } from "./balanceConfig";

const modules = import.meta.glob("./**/*.ts");
const T0 = Date.UTC(2026, 11, 17, 14, 0, 0);

function identity(subject: string) {
  return { subject, tokenIdentifier: `https://accounts.google.com|${subject}`, issuer: "https://accounts.google.com" };
}

async function setup(subject: string, cuartelLevel: number, spies: number) {
  const t = convexTest(schema, modules);
  const asUser = t.withIdentity(identity(subject));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name: `Reino ${subject}`, civilization: "romanos",
    castleName: "Castillo", monarchName: "Monarca",
  });
  const kingdomId = kingdom._id as Id<"kingdoms">;
  await t.run(async (ctx) => {
    const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    const cuartel = buildings.find((b) => b.buildingType === "cuartel");
    if (cuartel) await ctx.db.patch(cuartel._id, { level: cuartelLevel });
    else await ctx.db.insert("buildings", { kingdomId, buildingType: "cuartel", level: cuartelLevel });
    const res = await ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
    if (res) await ctx.db.patch(res._id, { gold: 100000, food: 100000 });
    if (spies > 0) await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 1, count: spies, isSpy: true });
  });
  const cells = await t.run(async (ctx) => {
    const k = await ctx.db.get(kingdomId);
    const home = k?.homeTerritoryId ? parseCellId(k.homeTerritoryId) : { q: 0, r: 0 };
    const origin = home ?? { q: 0, r: 0 };
    const ring1 = hexNeighbors(origin, MAP.RADIUS);
    const known = new Set([cellId(origin.q, origin.r), ...ring1.map((c) => cellId(c.q, c.r))]);
    const out: string[] = [];
    for (const r1 of ring1) for (const r2 of hexNeighbors(r1, MAP.RADIUS)) {
      const id = cellId(r2.q, r2.r);
      if (!known.has(id) && !out.includes(id)) out.push(id);
    }
    return out;
  });
  return { t, asUser, kingdomId, cells };
}

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

describe("Exploración con elección de espías", () => {
  test("fórmula: duración base ÷ √n con mínimo de 60 s", () => {
    expect(explorationDurationWithSpiesMs(3600_000, 1)).toBe(3600_000);
    expect(explorationDurationWithSpiesMs(3600_000, 4)).toBe(1800_000);
    expect(explorationDurationWithSpiesMs(3600_000, 9)).toBe(1200_000);
    expect(explorationDurationWithSpiesMs(3600_000, 10000)).toBe(60_000);
  });

  test("más espías elegidos = misión más rápida y quedan reservados", async () => {
    const { asUser, kingdomId, cells } = await setup("choice-fast", 18, 9); // tope 9
    const one = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[0], spiesCount: 1 });
    const four = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[1], spiesCount: 4 });
    expect(four.durationMs).toBeLessThan(one.durationMs);
    expect(four.durationMs).toBe(Math.max(60_000, Math.ceil(one.durationMs / 2)));
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.busy).toBe(5);
    expect(state.spies.usable).toBe(4);
  });

  test("cantidad inválida o por encima de utilizables rechazada; sobrantes heredados no se pueden mandar", async () => {
    const { asUser, kingdomId, cells } = await setup("choice-cap", 17, 113); // tope 8, como Okuku
    await expect(asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[0], spiesCount: 0 })).rejects.toThrow(/entero positivo/i);
    await expect(asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[0], spiesCount: 9 })).rejects.toThrow(/espías/i);
    const ok = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[0], spiesCount: 8 });
    expect(ok.success).toBe(true);
    // Con los 8 del tope en misión, no se puede mandar ni uno más aunque queden 105 heredados.
    await expect(asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[1], spiesCount: 1 })).rejects.toThrow(/espías/i);
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.usable).toBe(0);
    expect(state.spies.busy).toBe(8);
  });

  test("cancelar devuelve los espías al instante, no despeja niebla y repetir es inocuo", async () => {
    const { t, asUser, kingdomId, cells } = await setup("choice-cancel", 10, 5); // tope 5
    const exp = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[0], spiesCount: 3 });
    const cancelled = await asUser.mutation(api.territories.cancelExploration, { kingdomId, expeditionId: exp.expeditionId });
    expect(cancelled.success).toBe(true);
    expect(cancelled.returnedSpies).toBe(3);
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.active).toBe(5);
    expect(state.spies.busy).toBe(0);
    expect(state.spies.usable).toBe(5);
    // Niebla intacta: la casilla no consta explorada.
    const explored = await t.run(async (ctx) =>
      ctx.db.query("exploredTerritories").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect());
    expect(explored.some((e) => e.cellId === cells[0])).toBe(false);
    // Repetir la cancelación: idempotente, sin doble devolución.
    const again = await asUser.mutation(api.territories.cancelExploration, { kingdomId, expeditionId: exp.expeditionId });
    expect(again.success).toBe(true);
    expect(again.returnedSpies).toBe(0);
    // La tarea programada de finalización dispara después: inocua.
    vi.setSystemTime(exp.completesAt + 1000);
    const scheduled = await t.mutation(internal.territories.completeExplorationScheduled, { expeditionId: exp.expeditionId });
    expect(scheduled).toBeNull();
    const after = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(after.spies.active).toBe(5);
  });

  test("misión completada despeja la niebla y devuelve los espías elegidos", async () => {
    const { t, asUser, kingdomId, cells } = await setup("choice-done", 10, 5);
    const exp = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: cells[0], spiesCount: 2 });
    vi.setSystemTime(exp.completesAt + 1000);
    const done = await t.mutation(internal.territories.completeExplorationScheduled, { expeditionId: exp.expeditionId });
    expect(done?.success).toBe(true);
    const explored = await t.run(async (ctx) =>
      ctx.db.query("exploredTerritories").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect());
    expect(explored.some((e) => e.cellId === cells[0])).toBe(true);
    const state = await asUser.query(api.army.getArmyState, { kingdomId });
    expect(state.spies.active).toBe(5);
    expect(state.spies.busy).toBe(0);
  });
});

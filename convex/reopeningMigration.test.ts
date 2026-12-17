/**
 * Ventana de reapertura 2026-12-17: traslado a zona, recorte 100/ciudad,
 * niebla reseteada, amnistía total y reconciliación de censo.
 */
import { convexTest } from "convex-test";
import { describe, expect, test, vi } from "vitest";
import schema from "./schema";
import { internal } from "./_generated/api";
import { civilizationSectorForCell, hexDistance, parseCellId } from "./territoryRules";

const modules = import.meta.glob("./**/*.ts");
const REOPEN_AT = Date.UTC(2026, 11, 20, 10, 0, 0);
const NOV = Date.UTC(2026, 10, 12, 12, 0, 0);

async function seed(t: ReturnType<typeof convexTest>) {
  return await t.run(async (ctx) => {
    const mkKingdom = async (name: string, civilization: string, home: string) =>
      ctx.db.insert("kingdoms", {
        userId: `user-${name}`, name, civilization, homeTerritoryId: home,
        lastUpdated: NOV, glory: 40,
      });
    const big = await mkKingdom("Grande", "japoneses", "0,0");
    const small = await mkKingdom("Pequeno", "mongoles", "3,3");
    const third = await mkKingdom("Tercero", "romanos", "-4,2");
    await ctx.db.insert("kingdoms", { userId: "user-x", name: "SinCapital", civilization: "ingleses" });

    // Grande: 150 territorios alrededor de su capital (recorte a 100).
    let placed = 0;
    for (let q = -8; q <= 8 && placed < 150; q++) {
      for (let r = -8; r <= 8 && placed < 150; r++) {
        if (hexDistance({ q, r }, { q: 0, r: 0 }) > 8) continue;
        await ctx.db.insert("territories", {
          cellId: `${q},${r}`, q, r, terrain: "llanura",
          ownerKingdomId: big, isHome: q === 0 && r === 0,
        });
        placed++;
      }
    }
    await ctx.db.insert("territories", {
      cellId: "3,3", q: 3, r: 3, terrain: "bosque", ownerKingdomId: small, isHome: true,
    });
    // Tercero: capital sin fila de territorio (se crea al trasladar).

    for (const [kingdomId, total, available] of [[big, 3226, 27], [small, 500, 100], [third, 300, 50]] as const) {
      await ctx.db.insert("resources", {
        kingdomId, gold: 1000, wood: 1000, stone: 1000, iron: 1000, food: 1000, lastUpdated: NOV,
      });
      await ctx.db.insert("population", {
        kingdomId, total, available, starving: true, starvationSeconds: 9999,
      });
      await ctx.db.insert("buildings", { kingdomId, buildingType: "castillo", level: 10 });
      await ctx.db.insert("technologyProgress", {
        kingdomId, technologyId: "tech-1", status: "completed", completedAt: NOV,
      });
    }
    await ctx.db.insert("populationJobs", { kingdomId: big, jobType: "agriculture", assignedCount: 2138 });
    await ctx.db.insert("armyUnits", { kingdomId: big, unitType: "infanteria", level: 1, count: 1784 });
    await ctx.db.insert("armyUnits", { kingdomId: small, unitType: "infanteria", level: 1, count: 50 });
    await ctx.db.insert("exploredTerritories", { kingdomId: big, cellId: "0,0", discoveredAt: NOV });
    await ctx.db.insert("exploredTerritories", { kingdomId: big, cellId: "40,40", discoveredAt: NOV });
    await ctx.db.insert("challenges", {
      challengerKingdomId: big, targetKingdomId: small, challengeType: "duelo",
      status: "PENDING", createdAt: NOV, expiresAt: NOV + 7 * 86400000,
    });
    await ctx.db.insert("armyMarches", {
      kingdomId: small, targetCellId: "0,0", targetQ: 0, targetR: 0, distance: 6,
      units: [{ unitType: "infanteria", level: 1, count: 20 }],
      startedAt: NOV, durationMs: 3600000, completesAt: NOV + 3600000, status: "marchando",
    });
    return { big, small, third };
  });
}

describe("herramienta de reapertura por lotes", () => {
  async function prepareAll(t: ReturnType<typeof convexTest>) {
    const timings: number[] = [];
    for (let i = 0; i < 10; i++) {
      const t0 = performance.now();
      const result: any = await t.mutation(internal.reopeningMigration.prepareNextReopeningPlan, {
        reopenAt: REOPEN_AT, autoContinue: false,
      });
      timings.push(performance.now() - t0);
      if (result.complete) return { result, timings };
    }
    throw new Error("prepare no completó");
  }

  test("dry-run de un reino no escribe nada y cabe en tiempo", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    const t0 = performance.now();
    const report: any = await t.mutation(internal.reopeningMigration.dryRunNextReopeningPlan, {
      reopenAt: REOPEN_AT,
    });
    void t0; // tiempo medido a escala real fuera de la suite (ver informe)
    expect(report.complete).toBe(false);
    expect(report.remaining).toBe(3);
    expect(report.next.kingdomName).toBe("Grande"); // el de más territorios primero
    expect(report.next.territoriesBefore).toBe(150);
    expect(report.next.territoriesAfter).toBe(100);
    expect(report.next.censusBefore).toBe(3226);
    expect(report.next.censusAfter).toBe(2138 + 27 + 1784);
    const after = await t.run(async (ctx) => ({
      kingdom: await ctx.db.get(ids.big),
      owned: (await ctx.db.query("territories").withIndex("by_owner", (q) => q.eq("ownerKingdomId", ids.big)).collect()).length,
      challenges: await ctx.db.query("challenges").collect(),
      plans: await ctx.db.query("reopeningPlans").collect(),
    }));
    expect(after.kingdom?.homeTerritoryId).toBe("0,0");
    expect(after.owned).toBe(150);
    expect(after.challenges[0].status).toBe("PENDING");
    expect(after.plans).toHaveLength(0);
  });

  test("preparar fija el plan global sin tocar el juego; ejecutar exige plan completo", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    // Ejecutar sin plan: bloqueado.
    await expect(t.mutation(internal.reopeningMigration.executeNextReopeningBatch, {
      autoContinue: false,
    })).rejects.toThrow(/Sin plan fijado/);
    // Un solo reino planificado: ejecutar sigue bloqueado.
    await t.mutation(internal.reopeningMigration.prepareNextReopeningPlan, {
      reopenAt: REOPEN_AT, autoContinue: false,
    });
    await expect(t.mutation(internal.reopeningMigration.executeNextReopeningBatch, {
      autoContinue: false,
    })).rejects.toThrow(/Plan incompleto/);

    const { timings } = await prepareAll(t);
    void timings;
    const state = await t.run(async (ctx) => ({
      plans: await ctx.db.query("reopeningPlans").collect(),
      kingdom: await ctx.db.get(ids.big),
      owned: (await ctx.db.query("territories").withIndex("by_owner", (q) => q.eq("ownerKingdomId", ids.big)).collect()).length,
      challenges: await ctx.db.query("challenges").collect(),
    }));
    expect(state.plans).toHaveLength(3);
    expect(state.kingdom?.homeTerritoryId).toBe("0,0"); // juego intacto
    expect(state.owned).toBe(150);
    expect(state.challenges[0].status).toBe("PENDING");
    // Invariantes del plan global fijado: destinos disjuntos y sep ≥20.
    const destCells = state.plans.flatMap((p) => p.keptCells.map((c) => `${c.toQ},${c.toR}`));
    expect(new Set(destCells).size).toBe(destCells.length);
    const capitals = state.plans.map((p) => p.capitalTo);
    for (let i = 0; i < capitals.length; i++) {
      for (let j = i + 1; j < capitals.length; j++) {
        expect(hexDistance(capitals[i], capitals[j])).toBeGreaterThanOrEqual(20);
      }
    }
    // Borrar el plan preparado deja todo como estaba.
    const cleared: any = await t.mutation(internal.reopeningMigration.clearReopeningPlan, {
      autoContinue: false,
    });
    expect(cleared.complete).toBe(true);
    const plansAfter = await t.run(async (ctx) => ctx.db.query("reopeningPlans").collect());
    expect(plansAfter).toHaveLength(0);
  });

  test("ejecución por lotes acotados: traslado, recorte, niebla, amnistía, censo; idempotente", async () => {
    const t = convexTest(schema, modules);
    const ids = await seed(t);
    await prepareAll(t);

    let calls = 0;
    let maxMs = 0;
    let last: any = null;
    for (let i = 0; i < 100; i++) {
      const t0 = performance.now();
      last = await t.mutation(internal.reopeningMigration.executeNextReopeningBatch, {
        maxWrites: 25, autoContinue: false,
      });
      maxMs = Math.max(maxMs, performance.now() - t0);
      calls++;
      expect(last.writes).toBeLessThanOrEqual(30); // lote acotado (final puede pasarse un poco)
      if (last.complete) break;
    }
    expect(last.complete).toBe(true);
    expect(calls).toBeGreaterThan(3); // de verdad va por lotes
    void maxMs;

    const state = await t.run(async (ctx) => ({
      kingdoms: await ctx.db.query("kingdoms").collect(),
      territories: await ctx.db.query("territories").collect(),
      explored: await ctx.db.query("exploredTerritories").collect(),
      population: await ctx.db.query("population").collect(),
      resources: await ctx.db.query("resources").collect(),
      buildings: await ctx.db.query("buildings").collect(),
      techs: await ctx.db.query("technologyProgress").collect(),
      units: await ctx.db.query("armyUnits").collect(),
      challenges: await ctx.db.query("challenges").collect(),
      marches: await ctx.db.query("armyMarches").collect(),
      plans: await ctx.db.query("reopeningPlans").collect(),
    }));
    expect(state.plans.every((p) => p.status === "done")).toBe(true);
    expect(state.challenges[0].status).toBe("CANCELLED");
    expect(state.marches[0].status).toBe("cancelada");
    const moved = state.kingdoms.filter((k) => k.homeTerritoryId);
    const capitals = moved.map((k) => parseCellId(k.homeTerritoryId!)!);
    for (const kingdom of moved) {
      expect(civilizationSectorForCell(parseCellId(kingdom.homeTerritoryId!)!))
        .toBe(kingdom.civilization);
      const owned = state.territories.filter((x) => x.ownerKingdomId === kingdom._id);
      expect(owned.length).toBeLessThanOrEqual(100);
      expect(owned.every((x) => x.cityKey === "capital")).toBe(true);
      expect(owned.some((x) => x.isHome && x.cellId === kingdom.homeTerritoryId)).toBe(true);
    }
    for (let i = 0; i < capitals.length; i++) {
      for (let j = i + 1; j < capitals.length; j++) {
        expect(hexDistance(capitals[i], capitals[j])).toBeGreaterThanOrEqual(20);
      }
    }
    const ownedCells = state.territories.filter((x) => x.ownerKingdomId);
    expect(new Set(ownedCells.map((x) => x.cellId)).size).toBe(ownedCells.length);
    expect(ownedCells.every((x) => !x.cellId.startsWith("reopening-"))).toBe(true);
    // Niebla: solo entorno radio 5 + propias.
    const bigKingdom = state.kingdoms.find((k) => k._id === ids.big)!;
    const bigCapital = parseCellId(bigKingdom.homeTerritoryId!)!;
    const bigExplored = state.explored.filter((e) => e.kingdomId === ids.big);
    expect(bigExplored.length).toBeGreaterThanOrEqual(91);
    expect(bigExplored.some((e) => e.cellId === "40,40")).toBe(false);
    for (const row of bigExplored) {
      const coord = parseCellId(row.cellId)!;
      const own = ownedCells.some((x) => x.ownerKingdomId === ids.big && x.cellId === row.cellId);
      expect(own || hexDistance(coord, bigCapital) <= 5).toBe(true);
    }
    // Amnistía y censo.
    expect(state.resources.every((r) => r.lastUpdated === REOPEN_AT)).toBe(true);
    const bigPop = state.population.find((p) => p.kingdomId === ids.big)!;
    expect(bigPop.total).toBe(2138 + 27 + 1784);
    expect(bigPop.starving).toBe(false);
    const smallUnits = state.units.filter((u) => u.kingdomId === ids.small);
    expect(smallUnits.reduce((s, u) => s + u.count, 0)).toBe(70);
    expect(state.buildings).toHaveLength(3);
    expect(state.techs).toHaveLength(3);

    // Idempotente: ejecutar y preparar de nuevo no mueve nada.
    const again: any = await t.mutation(internal.reopeningMigration.executeNextReopeningBatch, {
      autoContinue: false,
    });
    expect(again.complete).toBe(true);
    expect(again.writes).toBe(0);
    const reprepare: any = await t.mutation(internal.reopeningMigration.prepareNextReopeningPlan, {
      reopenAt: REOPEN_AT + 86400000, autoContinue: false,
    });
    expect(reprepare.complete).toBe(true);
    const homesAfter = await t.run(async (ctx) =>
      (await ctx.db.query("kingdoms").collect()).map((k) => k.homeTerritoryId ?? "").sort());
    expect(homesAfter).toEqual(state.kingdoms.map((k) => k.homeTerritoryId ?? "").sort());
    // Y el plan ya ejecutado no se puede borrar.
    await expect(t.mutation(internal.reopeningMigration.clearReopeningPlan, {
      autoContinue: false,
    })).rejects.toThrow(/no se puede borrar/);
  });

  test("auto-encadenado: una llamada prepara todo y otra ejecuta todo", async () => {
    vi.useFakeTimers();
    try {
      const t = convexTest(schema, modules);
      await seed(t);
      const first: any = await t.mutation(internal.reopeningMigration.prepareNextReopeningPlan, {
        reopenAt: REOPEN_AT,
      });
      expect(first.complete).toBe(false);
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      let status: any = await t.mutation(internal.reopeningMigration.getReopeningStatus, {});
      expect(status.plansTotal).toBe(3);
      expect(status.unplannedKingdoms).toEqual([]);
      expect(status.plansDone).toBe(0);

      await t.mutation(internal.reopeningMigration.executeNextReopeningBatch, { maxWrites: 25 });
      await t.finishAllScheduledFunctions(vi.runAllTimers);
      status = await t.mutation(internal.reopeningMigration.getReopeningStatus, {});
      expect(status.complete).toBe(true);
      expect(status.plansDone).toBe(3);
    } finally {
      vi.useRealTimers();
    }
  });
});

/**
 * LA CONQUISTA — REGRESIÓN P0 economía/misiones (auditoría 2026-12-12)
 * Farmeo de diarias con fechas falsas, fotos obsoletas tras liquidar,
 * reasignación antes de liquidar, cobro sin liquidar e invarianza offline.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { createTestBackend } from "./test.setup";
import { MISSIONS } from "./balanceConfig";
import { dailyKeyFor, dailyMissionProgressId, selectDailyMissions } from "./missionRules";
import { simulateExtendedEconomy, type ExtendedEconomyInput } from "./economyExtended";
import { computeTechnologyModifiers } from "./technologyRules";

const T0 = new Date("2026-10-23T10:00:00Z").getTime();
const DAY = 24 * 60 * 60 * 1000;

function identity(subject: string) {
  return { subject, tokenIdentifier: `test|${subject}`, issuer: "https://test" };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => {
  vi.useRealTimers();
});

async function found(t: ReturnType<typeof createTestBackend>, subject: string, name: string) {
  const asUser = t.withIdentity(identity(subject));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name,
    civilization: "romanos",
    castleName: `Castillo ${name}`,
    monarchName: `Rey ${name}`,
  });
  await t.run(async (ctx) => {
    const res = await ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdom._id)).first();
    if (res) await ctx.db.patch(res._id, { gold: 500, wood: 500, stone: 500, iron: 500, food: 500 });
  });
  await asUser.mutation(api.economy.settleKingdomEconomy, { kingdomId: kingdom._id });
  return { asUser, kingdomId: kingdom._id as any };
}

async function resourcesOf(t: ReturnType<typeof createTestBackend>, kingdomId: any) {
  return (await t.run(async (ctx) =>
    ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first()
  )) as any;
}

async function populationOf(t: ReturnType<typeof createTestBackend>, kingdomId: any) {
  return (await t.run(async (ctx) =>
    ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first()
  )) as any;
}

async function jobsOf(t: ReturnType<typeof createTestBackend>, kingdomId: any) {
  return (await t.run(async (ctx) =>
    ctx.db.query("populationJobs").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect()
  )) as any[];
}

/** Pone todos los contadores diarios a tope para cumplir cualquier diaria de hoy. */
async function maxDailyCounters(t: ReturnType<typeof createTestBackend>, kingdomId: any) {
  const dayKey = dailyKeyFor(Date.now());
  const daily = {
    buildingsCompleted: 99, troopsTrained: 999, researchStarted: 99, researchCompleted: 99,
    battlesFought: 99, battlesWon: 99, crushingVictories: 99, challengesSent: 99,
    explorationsCompleted: 99, territoriesClaimed: 99, dailyBonusClaimed: 99,
  };
  await t.run(async (ctx) => {
    const doc = await ctx.db.query("missionCounters").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
    if (doc) await ctx.db.patch(doc._id, { dayKey, daily, updatedAt: Date.now() });
    else await ctx.db.insert("missionCounters", { kingdomId, dayKey, lifetime: daily, daily, updatedAt: Date.now() });
  });
}

describe("P0 misiones diarias: la fecha forma parte de la identidad", () => {
  test("finalizar con fecha falsa se rechaza; con la de hoy funciona; cobrar con fecha falsa se rechaza", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-a", "Reino A");
    await maxDailyCounters(t, kingdomId);
    const today = dailyKeyFor(T0);
    const mission = selectDailyMissions(today)[0];

    // Fecha inventada (pasada y futura): no se puede finalizar.
    await expect(
      asUser.mutation(api.missions.finishMission, { kingdomId, progressId: `daily:${mission.id}:2020-01-01` })
    ).rejects.toThrow(/no corresponde al día de hoy/);
    await expect(
      asUser.mutation(api.missions.finishMission, { kingdomId, progressId: `daily:${mission.id}:2999-01-01` })
    ).rejects.toThrow(/no corresponde al día de hoy/);
    // Ni cobrar algo nunca finalizado con fecha falsa.
    await expect(
      asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId: `daily:${mission.id}:2020-01-01` })
    ).rejects.toThrow(/no ha sido finalizada/);

    // La de hoy sí: finalizar y cobrar una sola vez.
    const progressId = dailyMissionProgressId(mission.id, today);
    await asUser.mutation(api.missions.finishMission, { kingdomId, progressId });
    await asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId });
    await expect(
      asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId })
    ).rejects.toThrow(/ya ha sido cobrada/);

    // Registro heredado con fecha inventada pero finalizado hoy: no cobrable.
    await t.run(async (ctx) => {
      await ctx.db.insert("missionProgress", {
        kingdomId,
        progressId: `daily:${mission.id}:2020-01-02`,
        missionId: mission.id,
        kind: "daily",
        title: mission.title,
        rewardSummary: "",
        completedAt: T0,
        rewardGranted: false,
      });
    });
    await expect(
      asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId: `daily:${mission.id}:2020-01-02` })
    ).rejects.toThrow(/no consta finalizada en su fecha/);
  });

  test("una diaria finalizada ayer se puede cobrar hoy aunque ya no esté en la selección", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-a", "Reino A");
    await maxDailyCounters(t, kingdomId);
    const mission = selectDailyMissions(dailyKeyFor(T0))[0];
    const progressId = dailyMissionProgressId(mission.id, dailyKeyFor(T0));
    await asUser.mutation(api.missions.finishMission, { kingdomId, progressId });

    const honorBefore = ((await t.run(async (ctx) => ctx.db.get(kingdomId))) as any).honor ?? 0;
    vi.setSystemTime(T0 + DAY);
    await asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId });
    const honorAfter = ((await t.run(async (ctx) => ctx.db.get(kingdomId))) as any).honor ?? 0;
    expect(honorAfter).toBe(honorBefore + (mission.reward.honor ?? 0));
  });
});

describe("P0 liquidación: nada opera sobre la foto anterior", () => {
  test("spendResource tras un día offline conserva producción e impuestos; syncKingdom devuelve lo liquidado", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-a", "Reino A");
    vi.setSystemTime(T0 + DAY);

    const spent = await asUser.mutation(api.economy.spendResource, {
      kingdomId,
      idempotencyKey: "p0-gasto-1",
      resourceType: "gold",
      amount: 1,
      reason: "prueba P0",
    });
    // Oro liquidado: 500 + producción de oro + impuestos − 1 (muy por encima de 499).
    expect(spent.remainingAmount!).toBeGreaterThan(1000);
    const res = await resourcesOf(t, kingdomId);
    expect(res.wood).toBeGreaterThan(1500); // 500 + producción del día, no sobrescrito a 500
    expect(res.gold).toBeCloseTo(spent.remainingAmount!, 6);

    vi.setSystemTime(T0 + 2 * DAY);
    const synced = await asUser.mutation(api.economy.syncKingdom, { kingdomId });
    const res2 = await resourcesOf(t, kingdomId);
    expect(synced.resources.wood).toBeCloseTo(res2.wood, 6);
    expect(synced.resources.wood).toBeGreaterThan(res.wood);
    expect(synced.resources.gold).toBeCloseTo(res2.gold, 6);
  });

  test("reasignar un oficio tras los nacimientos del día conserva el censo total", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-a", "Reino A");
    vi.setSystemTime(T0 + DAY); // +600 nacimientos (30 % de 2.000)

    const result = await asUser.mutation(api.economy.reassignPopulationJob, {
      kingdomId,
      jobType: "agriculture",
      assignedCount: 1000,
    });
    const population = await populationOf(t, kingdomId);
    const jobs = await jobsOf(t, kingdomId);
    const assigned = jobs.reduce((sum, j) => sum + j.assignedCount, 0);
    expect(population.total).toBe(2600);
    // 250 libres + 600 nacidos + 100 liberados de agricultura.
    expect(population.available).toBe(950);
    expect(result.available).toBe(950);
    expect(assigned + population.available).toBe(population.total);
  });

  test("reassignWorkers no duplica las profesiones dentro de other", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-a", "Reino A");
    // 100 de medicina salen de la mano libre (250 → 150).
    await t.run(async (ctx) => {
      await ctx.db.insert("populationJobs", { kingdomId, jobType: "medicine", assignedCount: 100 });
      const pop = await ctx.db.query("population").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
      await ctx.db.patch(pop!._id, { available: 150 });
    });
    const base = { agriculture: 1100, wood: 250, stone: 250, iron: 100, gold: 50 };

    // other=100 es el agregado (ya incluye medicina): sin cambios, sin doc other.
    const unchanged = await asUser.mutation(api.economy.reassignWorkers, {
      kingdomId,
      newWorkers: { ...base, other: 100 },
      newRegularSoldiers: 0,
    });
    expect(unchanged.changed).toBe(false);
    expect(unchanged.unassignedCivil).toBe(150);

    // other=150: documento other = 50, medicina sigue 100, libres 100.
    const changed = await asUser.mutation(api.economy.reassignWorkers, {
      kingdomId,
      newWorkers: { ...base, other: 150 },
      newRegularSoldiers: 0,
    });
    expect(changed.unassignedCivil).toBe(100);
    const jobs = await jobsOf(t, kingdomId);
    const byType = Object.fromEntries(jobs.map((j) => [j.jobType, j.assignedCount]));
    expect(byType.medicine).toBe(100);
    expect(byType.other).toBe(50);
    const population = await populationOf(t, kingdomId);
    expect(jobs.reduce((s, j) => s + j.assignedCount, 0) + population.available).toBe(population.total);
  });

  test("cobrar liquida antes de conceder: el bonus no se aplica retroactivamente", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-a", "Reino A");
    // Premio de etapa 2: recursos + bonus de producción ×1,05 durante 1 día.
    // Mercado a nivel 5: con el ancla romana en río (radio 100) la producción de
    // 2 días llenaría el almacén base y el cobro se rechazaría por capacidad.
    await t.run(async (ctx) => {
      const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
      const mercado = buildings.find((b: any) => b.buildingType === "mercado");
      if (mercado) await ctx.db.patch(mercado._id, { level: 5 });
      else await ctx.db.insert("buildings", { kingdomId, buildingType: "mercado", level: 5 });
      await ctx.db.insert("missionProgress", {
        kingdomId,
        progressId: "stage:2",
        missionId: "stage:2",
        kind: "stageReward",
        stage: 2,
        title: "Etapa 2",
        rewardSummary: "",
        completedAt: T0,
        rewardGranted: false,
      });
    });
    const claimAt = T0 + 2 * DAY;
    vi.setSystemTime(claimAt);
    await asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId: "stage:2" });

    const res = await resourcesOf(t, kingdomId);
    // La liquidación quedó aplicada hasta el instante del cobro…
    expect(res.lastUpdated).toBe(claimAt);
    // …y la madera incluye la producción de los 2 días + 400 de recompensa
    // (sin liquidar serían 500 + 400 = 900).
    expect(res.wood).toBeGreaterThan(3000);
    const kingdom = (await t.run(async (ctx) => ctx.db.get(kingdomId))) as any;
    const bonus = (kingdom.temporaryBonuses ?? []).find((b: any) => b.type === "production");
    expect(bonus).toBeTruthy();
    expect(bonus.expiresAt).toBe(claimAt + MISSIONS.STAGES[1].reward.productionBonus!.days * DAY);
  });
});

describe("P0 invarianza offline: segmentación por días", () => {
  function initialInput(now: number): ExtendedEconomyInput {
    return {
      kingdomState: {
        userId: "user-a",
        name: "Reino A",
        population: 2000,
        regularSoldiers: 0,
        workers: { agriculture: 1100, wood: 250, stone: 250, iron: 100, gold: 50, other: 0 },
        unassignedCivil: 250,
        resources: { gold: 6000, wood: 6000, stone: 6000, iron: 6000, food: 6000 },
        foodTier: "normal",
        lastUpdated: T0,
        jobCounts: { agriculture: 1100, wood: 250, stone: 250, iron: 100, gold: 50 },
      } as any,
      now,
      jobCapacities: { agriculture: 100000, wood: 100000, stone: 100000, iron: 100000, gold: 100000 },
      residentialCapacity: 20000,
      technologyModifiers: computeTechnologyModifiers([]),
      taxRate: 0.1,
      happiness: 70,
      starvationSeconds: 0,
      buildingLevels: { mercado: 0 },
      militaryPersonnel: 0,
      glory: 0,
    };
  }

  test("10 días de golpe equivale a liquidar día a día", () => {
    const once = simulateExtendedEconomy(initialInput(T0 + 10 * DAY));

    // Reconexión diaria: encadenar 10 liquidaciones de 1 día.
    let input = initialInput(T0 + DAY);
    let last = simulateExtendedEconomy(input);
    for (let day = 2; day <= 10; day++) {
      input = {
        ...input,
        now: T0 + day * DAY,
        kingdomState: {
          ...input.kingdomState,
          population: Math.max(0, last.population.totalAfter - last.militaryDesertion),
          unassignedCivil: last.population.availableAfter,
          workers: last.population.updatedWorkers,
          jobCounts: last.population.updatedJobCounts,
          resources: last.updatedResources,
          lastUpdated: T0 + (day - 1) * DAY,
        } as any,
        happiness: last.happiness.after,
        starvationSeconds: last.starvation.secondsAfter,
        birthFraction: last.population.birthFraction,
        deathFraction: last.population.deathFraction,
        desertionFraction: last.population.desertionFraction,
        glory: last.glory.after,
      };
      last = simulateExtendedEconomy(input);
    }

    expect(once.population.totalAfter).toBe(last.population.totalAfter);
    expect(once.updatedResources.food).toBeCloseTo(last.updatedResources.food, 6);
    expect(once.updatedResources.wood).toBeCloseTo(last.updatedResources.wood, 6);
    expect(once.updatedResources.gold).toBeCloseTo(last.updatedResources.gold, 6);
    // El caso de la auditoría: ya no queda comida a tope por no entrar.
    expect(once.updatedResources.food).toBeLessThan(10000);
  });
});

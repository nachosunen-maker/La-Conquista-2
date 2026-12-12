/**
 * Correcciones P0 del sistema de batallas (2026-12-12):
 * anti-farmeo, caducidad con coste, una batalla activa y bots con enfriamiento.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api } from "./_generated/api";
import { createTestBackend } from "./test.setup";
import { PARLIAMENT } from "./balanceConfig";
import { emptyComposition, simulateBattle, type BattleSide } from "./battleRules";
import { validateAcceptChallenge, validateNewChallenge } from "./challengeRules";

const T0 = new Date("2026-12-12T12:00:00Z").getTime();
const DAY_MS = 24 * 60 * 60 * 1000;

function identity(subject: string) {
  return {
    subject,
    tokenIdentifier: `https://accounts.google.com|${subject}`,
    issuer: "https://accounts.google.com",
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});

afterEach(() => {
  vi.useRealTimers();
});

function side(kingdomId: string, infantry: number): BattleSide {
  return {
    kingdomId,
    name: kingdomId,
    composition: { ...emptyComposition(), infanteria: infantry },
    trainingMultiplier: 1,
    weaponTier: "espadaHierro",
    armorTier: "cueroReforzado",
    strategy: "concentracion",
    morale: 70,
    foodTier: "normal",
    fatigue: 0,
    wallsLevel: 0,
    terrainDefenseBonus: 0,
  };
}

async function foundKingdom(
  t: ReturnType<typeof createTestBackend>,
  subject: string,
  name: string
) {
  const asUser = t.withIdentity(identity(subject));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name,
    civilization: "romanos",
    castleName: `Castillo de ${name}`,
    monarchName: `Monarca de ${name}`,
  });
  return { asUser, kingdomId: kingdom._id as any };
}

async function setBuildingLevel(
  t: ReturnType<typeof createTestBackend>,
  kingdomId: any,
  buildingType: string,
  level: number
) {
  await t.run(async (ctx) => {
    const existing = await ctx.db
      .query("buildings")
      .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId))
      .collect();
    const doc = existing.find((b) => b.buildingType === buildingType);
    if (doc) await ctx.db.patch(doc._id, { level });
    else await ctx.db.insert("buildings", { kingdomId, buildingType, level });
  });
}

describe("P0 recompensas anti-farmeo", () => {
  test("0 contra 0, 1 contra 0 y 1 contra 1 no dan honor ni gloria", () => {
    for (const [attacker, defender] of [[0, 0], [1, 0], [1, 1], [9, 9]] as const) {
      const report = simulateBattle(side("A", attacker), side("B", defender));
      expect(report.honorAwarded).toEqual({ attacker: 0, defender: 0, pending: false });
      expect(report.gloryAwarded).toEqual({ attacker: 0, defender: 0, pending: false });
      expect(report.crushingVictory).toBe(false);
    }
  });

  test("aplastar con una superioridad enorme da mucha menos recompensa que un duelo equilibrado", () => {
    const balancedWin = simulateBattle(side("A", 2000), side("B", 1000));
    const farmWin = simulateBattle(side("A", 100000), side("B", 1000));
    expect(balancedWin.outcome).toBe("victoria");
    expect(farmWin.crushingVictory).toBe(true);
    expect(farmWin.honorAwarded.attacker).toBeLessThan(balancedWin.honorAwarded.attacker);
    expect(farmWin.honorAwarded.attacker).toBeLessThanOrEqual(16);
  });
});

describe("P0 límites de desafíos", () => {
  test("tope de desafíos entrantes y enfriamiento tras resolver", () => {
    const incoming = Array.from({ length: PARLIAMENT.MAX_PENDING_INCOMING_PER_KINGDOM }, (_, i) => ({
      challengerKingdomId: `rival-${i}`,
      targetKingdomId: "B",
      status: "PENDING" as const,
      createdAt: T0 - DAY_MS,
    }));
    const capped = validateNewChallenge({
      challengerKingdomId: "A",
      targetKingdomId: "B",
      challengerParliamentLevel: 1,
      targetParliamentLevel: 1,
      existing: incoming,
      now: T0,
    });
    expect(capped.success).toBe(false);

    const coolingDown = validateNewChallenge({
      challengerKingdomId: "A",
      targetKingdomId: "B",
      challengerParliamentLevel: 1,
      targetParliamentLevel: 1,
      existing: [{
        challengerKingdomId: "B",
        targetKingdomId: "A",
        status: "RESOLVED",
        createdAt: T0 - 8 * DAY_MS,
        resolvedAt: T0 - 60_000,
      }],
      now: T0,
    });
    expect(coolingDown.success).toBe(false);
  });

  test("un reino no puede aceptar una segunda batalla activa", () => {
    const validation = validateAcceptChallenge({
      challengerKingdomId: "A",
      targetKingdomId: "B",
      currentChallengeId: "nuevo",
      existing: [
        {
          _id: "nuevo",
          challengerKingdomId: "A",
          targetKingdomId: "B",
          status: "PENDING",
          createdAt: T0,
        },
        {
          _id: "activo",
          challengerKingdomId: "C",
          targetKingdomId: "B",
          status: "ACCEPTED",
          createdAt: T0 - DAY_MS,
        },
      ],
    });
    expect(validation.success).toBe(false);
  });
});

describe("P0 Parlamento en servidor", () => {
  test("exige descubrimiento y dejar caducar aplica la penalización de rechazo", async () => {
    const t = createTestBackend();
    const a = await foundKingdom(t, "p0-a", "Reino P0 A");
    const b = await foundKingdom(t, "p0-b", "Reino P0 B");
    for (const kingdom of [a, b]) {
      await setBuildingLevel(t, kingdom.kingdomId, "parlamento", 1);
    }

    await expect(
      a.asUser.mutation(api.parliament.createChallenge, {
        challengerKingdomId: a.kingdomId,
        targetKingdomId: b.kingdomId,
        challengeType: "batalla",
      })
    ).rejects.toThrow(/descubrir/);

    await t.run(async (ctx) => {
      const target: any = await ctx.db.get(b.kingdomId);
      await ctx.db.insert("exploredTerritories", {
        kingdomId: a.kingdomId,
        cellId: target.homeTerritoryId,
        discoveredAt: T0,
      });
      const resources = await ctx.db
        .query("resources")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", b.kingdomId))
        .first();
      if (resources) {
        await ctx.db.patch(resources._id, {
          gold: 10000,
          wood: 10000,
          stone: 10000,
          iron: 10000,
          food: 10000,
        });
      }
    });

    const created = await a.asUser.mutation(api.parliament.createChallenge, {
      challengerKingdomId: a.kingdomId,
      targetKingdomId: b.kingdomId,
      challengeType: "batalla",
    });
    expect(created.expiresAt).toBe(T0 + PARLIAMENT.PENDING_EXPIRY_MS);
    expect(PARLIAMENT.PENDING_EXPIRY_MS).toBe(2 * DAY_MS);

    vi.setSystemTime(created.expiresAt + 1_000);
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const expired = await t.run(async (ctx) => ctx.db.get(created.challengeId));
    expect(expired?.status).toBe("EXPIRED");
    expect(expired?.penaltyApplied?.gold).toBeGreaterThan(0);
    expect(expired?.penaltyApplied?.food).toBeGreaterThan(0);
  });
});

describe("P0 bots", () => {
  test("exige Parlamento y contingente mínimo en servidor", async () => {
    const t = createTestBackend();
    const noParliament = await foundKingdom(t, "p0-bot-a", "Reino Bot A");
    await t.run(async (ctx) => {
      await ctx.db.insert("armyUnits", {
        kingdomId: noParliament.kingdomId,
        unitType: "infanteria",
        level: 1,
        count: 100,
      });
    });
    await expect(
      noParliament.asUser.mutation(api.bots.attackBot, {
        kingdomId: noParliament.kingdomId,
        botId: "bot_perm_narbona",
      })
    ).rejects.toThrow(/Parlamento/);

    const tinyArmy = await foundKingdom(t, "p0-bot-b", "Reino Bot B");
    await setBuildingLevel(t, tinyArmy.kingdomId, "parlamento", 1);
    await t.run(async (ctx) => {
      await ctx.db.insert("armyUnits", {
        kingdomId: tinyArmy.kingdomId,
        unitType: "infanteria",
        level: 1,
        count: 5,
      });
    });
    await expect(
      tinyArmy.asUser.mutation(api.bots.attackBot, {
        kingdomId: tinyArmy.kingdomId,
        botId: "bot_perm_narbona",
      })
    ).rejects.toThrow(/al menos 10/);
  });

  test("un bot no da territorio y no puede repetirse durante 24 horas", async () => {
    const t = createTestBackend();
    const player = await foundKingdom(t, "p0-bot-c", "Reino Bot C");
    await setBuildingLevel(t, player.kingdomId, "parlamento", 1);
    await t.run(async (ctx) => {
      await ctx.db.insert("armyUnits", {
        kingdomId: player.kingdomId,
        unitType: "infanteria",
        level: 5,
        count: 100000,
      });
      const population = await ctx.db
        .query("population")
        .filter((q) => q.eq(q.field("kingdomId"), player.kingdomId))
        .first();
      if (population) await ctx.db.patch(population._id, { total: population.total + 100000 });
    });

    const result = await player.asUser.mutation(api.bots.attackBot, {
      kingdomId: player.kingdomId,
      botId: "bot_perm_narbona",
    });
    expect(result.success).toBe(true);
    expect(result.cooldownUntil).toBe(T0 + PARLIAMENT.BOT_BATTLE_COOLDOWN_MS);

    const kingdomAfter: any = await t.run(async (ctx) => ctx.db.get(player.kingdomId));
    expect(kingdomAfter?.pendingTerritoryClaims ?? 0).toBe(0);

    const bots = await player.asUser.query(api.bots.listBots, { kingdomId: player.kingdomId });
    const narbona = bots.bots.find((bot: any) => bot.id === "bot_perm_narbona");
    expect(narbona?.cooldownUntil).toBe(T0 + PARLIAMENT.BOT_BATTLE_COOLDOWN_MS);

    await expect(
      player.asUser.mutation(api.bots.attackBot, {
        kingdomId: player.kingdomId,
        botId: "bot_perm_narbona",
      })
    ).rejects.toThrow(/esperar/);
  });
});

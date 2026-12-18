/**
 * [2026-12-17, norma de Nacho] «Los 100 territorios adyacentes a la capital
 * hay que explorarlos con espías y conquistarlos con ejército si aún no se
 * ha llegado a ese tamaño de ciudad».
 *
 * Cada casilla nueva hasta el tope de 100/ciudad: primero despejada con una
 * misión de espía completada, después conquistada con marcha de ejército
 * adyacente. Verla no basta (vista inicial radio 1 ni visión radio 5 de la
 * reapertura) y ningún camino automático o gratuito concede territorios
 * (reclamación gratuita, Parlamento, misiones, compensación, bots).
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { createTestBackend } from "./test.setup";
import { getAllActiveBots } from "./botConfig";
import { isSpyExploredRecord, REOPENING_FOG_NOTE } from "./explorationRules";

const T0 = new Date("2026-12-17T10:00:00Z").getTime();
function identity(subject: string) {
  return { subject, tokenIdentifier: `https://accounts.google.com|${subject}`, issuer: "https://accounts.google.com" };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

type Backend = ReturnType<typeof createTestBackend>;

async function found(t: Backend, subject: string, name: string) {
  const asUser = t.withIdentity(identity(subject));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name, civilization: "romanos", castleName: `Castillo ${name}`, monarchName: `Monarca ${name}`,
  });
  const kingdomId = kingdom._id as any;
  const territories = await asUser.query(api.territories.getKingdomTerritories, { kingdomId });
  const [hq, hr] = territories.homeTerritoryId!.split(",").map(Number);
  return { asUser, kingdomId, hq, hr, homeCellId: territories.homeTerritoryId! };
}

async function ownedCellIds(t: Backend, kingdomId: any): Promise<string[]> {
  return t.run(async (ctx) =>
    (await ctx.db.query("territories").withIndex("by_owner", (q) => q.eq("ownerKingdomId", kingdomId)).collect())
      .map((c) => c.cellId)
  );
}

async function giveArmyAndSpies(t: Backend, kingdomId: any, troops = 50, spies = 5) {
  await t.run(async (ctx) => {
    await ctx.db.insert("armyUnits", { kingdomId, unitType: "infanteria", level: 1, count: troops, isSpy: false });
    if (spies > 0) {
      await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 1, count: spies, isSpy: true });
    }
    const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    const cuartel = buildings.find((b) => b.buildingType === "cuartel");
    if (cuartel) await ctx.db.patch(cuartel._id, { level: 10 });
    else await ctx.db.insert("buildings", { kingdomId, buildingType: "cuartel", level: 10 });
    const res = await ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
    if (res) await ctx.db.patch(res._id, { gold: 100000, food: 100000 });
  });
}

async function setBuildingLevel(t: Backend, kingdomId: any, buildingType: string, level: number) {
  await t.run(async (ctx) => {
    const buildings = await ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).collect();
    const doc = buildings.find((b) => b.buildingType === buildingType);
    if (doc) await ctx.db.patch(doc._id, { level });
    else await ctx.db.insert("buildings", { kingdomId, buildingType, level });
  });
}

describe("norma espía + ejército 2026-12-17", () => {
  test("criterio de origen: solo la misión de espía cuenta; reapertura y heredadas se distinguen", () => {
    expect(isSpyExploredRecord({ source: "spy" })).toBe(true);
    expect(isSpyExploredRecord({ source: "reopening", discoveryNote: REOPENING_FOG_NOTE })).toBe(false);
    expect(isSpyExploredRecord({ source: "expedition" })).toBe(false);
    // Heredadas sin marca: la nota de reapertura es visión; otra nota solo
    // pudo venir de una misión de espía completada tras la reapertura.
    expect(isSpyExploredRecord({ discoveryNote: REOPENING_FOG_NOTE })).toBe(false);
    expect(isSpyExploredRecord({ discoveryNote: "Tierras libres descubiertas y cartografiadas" })).toBe(true);
    expect(isSpyExploredRecord({})).toBe(true);
  });

  test("adyacente en vista inicial sin espía NO conquistable; tras misión de espía completada + ejército SÍ", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId, hq, hr } = await found(t, "user-spy-1", "Reino Espía");
    await giveArmyAndSpies(t, kingdomId);
    const target = `${hq + 1},${hr}`; // anillo adyacente: visible por vista inicial radio 1

    // Se ve en el mapa, pero no consta explorada con espías ni se ofrece marcha.
    const mapBefore: any = await asUser.query(api.territories.getWorldMapCompact, { kingdomId });
    const cellBefore = mapBefore.visibleCells.find((c: any) => c.cellId === target);
    expect(cellBefore.state).toBe("explored");
    expect(cellBefore.spyExplored ?? false).toBe(false);
    expect(cellBefore.canExplore).toBe(true);
    expect(cellBefore.canConquer ?? false).toBe(false);

    await expect(
      asUser.mutation(api.army.launchAttack, {
        kingdomId, cellId: target, units: [{ unitType: "infanteria", level: 1, count: 5 }],
      })
    ).rejects.toThrow(/explorada con un espía/i);
    expect(await ownedCellIds(t, kingdomId)).not.toContain(target);

    // La misión de espía SÍ se puede mandar a la casilla visible.
    const exp = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: target, spiesCount: 1 });
    expect(exp.success).toBe(true);

    // Con la misión aún en curso tampoco se puede conquistar.
    await expect(
      asUser.mutation(api.army.launchAttack, {
        kingdomId, cellId: target, units: [{ unitType: "infanteria", level: 1, count: 5 }],
      })
    ).rejects.toThrow(/explorada con un espía/i);

    vi.setSystemTime(exp.completesAt + 1000);
    const done: any = await t.mutation(internal.territories.completeExplorationScheduled, { expeditionId: exp.expeditionId });
    expect(done?.success).toBe(true);
    const rows = await t.run(async (ctx) =>
      ctx.db.query("exploredTerritories").withIndex("by_kingdom_and_cell", (q) => q.eq("kingdomId", kingdomId).eq("cellId", target)).collect());
    expect(rows).toHaveLength(1);
    expect(rows[0].source).toBe("spy");

    const march = await asUser.mutation(api.army.launchAttack, {
      kingdomId, cellId: target, units: [{ unitType: "infanteria", level: 1, count: 5 }],
    });
    expect(march.success).toBe(true);
    const res: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: march.marchId });
    expect(res.outcome).toBe("conquista_neutral");
    expect(await ownedCellIds(t, kingdomId)).toContain(target);
  });

  test("visión de reapertura (radio 5) no habilita conquista; la misión de espía asciende la fila", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId, hq, hr } = await found(t, "user-spy-2", "Reino Reapertura");
    await giveArmyAndSpies(t, kingdomId);
    const withSource = `${hq + 1},${hr}`;
    const legacyNote = `${hq},${hr + 1}`;
    await t.run(async (ctx) => {
      // Fila nueva de migración, con marca.
      await ctx.db.insert("exploredTerritories", {
        kingdomId, cellId: withSource, discoveredAt: T0,
        discoveryNote: REOPENING_FOG_NOTE, source: "reopening",
      });
      // Fila heredada de la reapertura real, sin marca, solo la nota.
      await ctx.db.insert("exploredTerritories", {
        kingdomId, cellId: legacyNote, discoveredAt: T0, discoveryNote: REOPENING_FOG_NOTE,
      });
    });

    for (const target of [withSource, legacyNote]) {
      await expect(
        asUser.mutation(api.army.launchAttack, {
          kingdomId, cellId: target, units: [{ unitType: "infanteria", level: 1, count: 5 }],
        })
      ).rejects.toThrow(/explorada con un espía/i);
    }
    expect(await ownedCellIds(t, kingdomId)).toHaveLength(1);

    // La visión se conserva (se sigue viendo) y se puede mandar el espía.
    const map: any = await asUser.query(api.territories.getWorldMapCompact, { kingdomId });
    const cell = map.visibleCells.find((c: any) => c.cellId === withSource);
    expect(cell.state).toBe("explored");
    expect(cell.spyExplored ?? false).toBe(false);
    expect(cell.canExplore).toBe(true);

    const exp = await asUser.mutation(api.territories.startExploration, { kingdomId, cellId: withSource, spiesCount: 1 });
    vi.setSystemTime(exp.completesAt + 1000);
    await t.mutation(internal.territories.completeExplorationScheduled, { expeditionId: exp.expeditionId });
    const rows = await t.run(async (ctx) =>
      ctx.db.query("exploredTerritories").withIndex("by_kingdom_and_cell", (q) => q.eq("kingdomId", kingdomId).eq("cellId", withSource)).collect());
    expect(rows).toHaveLength(1); // asciende la misma fila, sin duplicar
    expect(rows[0].source).toBe("spy");

    const march = await asUser.mutation(api.army.launchAttack, {
      kingdomId, cellId: withSource, units: [{ unitType: "infanteria", level: 1, count: 5 }],
    });
    const res: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: march.marchId });
    expect(res.outcome).toBe("conquista_neutral");
    expect(await ownedCellIds(t, kingdomId)).toContain(withSource);
  });

  test("explorada con espía pero sin tropas NO se concede (ni marcha vacía ni reclamación gratuita)", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId, hq, hr } = await found(t, "user-spy-3", "Reino Sin Tropas");
    await giveArmyAndSpies(t, kingdomId);
    const target = `${hq + 1},${hr}`;
    await t.run(async (ctx) => {
      await ctx.db.patch(kingdomId, { pendingTerritoryClaims: 5 });
      await ctx.db.insert("exploredTerritories", { kingdomId, cellId: target, discoveredAt: T0, source: "spy" });
    });

    await expect(
      asUser.mutation(api.army.launchAttack, { kingdomId, cellId: target, units: [] })
    ).rejects.toThrow(/al menos un tipo de tropa/i);
    // Los espías no son ejército conquistador.
    await expect(
      asUser.mutation(api.army.launchAttack, {
        kingdomId, cellId: target, units: [{ unitType: "espia", level: 1, count: 1 }],
      })
    ).rejects.toThrow(/espías no participan/i);
    await expect(
      asUser.mutation(api.territories.claimFreeTerritory, { kingdomId, cellId: target })
    ).rejects.toThrow(/marcha con tropas/i);
    expect(await ownedCellIds(t, kingdomId)).toHaveLength(1);
  });

  test("marcha heredada que llega sin espía previo no anexa; con espía previo sí", async () => {
    const t = createTestBackend();
    const { kingdomId, hq, hr } = await found(t, "user-spy-4", "Reino Heredado");
    await giveArmyAndSpies(t, kingdomId);
    const target = `${hq + 1},${hr}`;

    const insertMarch = () =>
      t.run(async (ctx) =>
        ctx.db.insert("armyMarches", {
          kingdomId, targetCellId: target, targetQ: hq + 1, targetR: hr,
          distance: 1, terrainMultiplier: 1,
          units: [{ unitType: "infanteria", level: 1, count: 5 }],
          startedAt: T0, durationMs: 60_000, completesAt: T0 + 60_000,
          status: "marchando", isConquest: true,
        })
      );

    const marchWithoutSpy = await insertMarch();
    const blocked: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: marchWithoutSpy });
    expect(blocked.outcome).toBe("limite_territorios_alcanzado");
    expect(blocked.territoryCapBlocked).toBe(true);
    expect(await ownedCellIds(t, kingdomId)).not.toContain(target);

    await t.run(async (ctx) => {
      await ctx.db.insert("exploredTerritories", { kingdomId, cellId: target, discoveredAt: T0, source: "spy" });
    });
    const marchWithSpy = await insertMarch();
    const ok: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: marchWithSpy });
    expect(ok.outcome).toBe("conquista_neutral");
    expect(await ownedCellIds(t, kingdomId)).toContain(target);
  });

  test("transferencia tras victoria también exige espía previo", async () => {
    const t = createTestBackend();
    const attacker = await found(t, "user-spy-atk", "Reino Atacante Espía");
    const defender = await found(t, "user-spy-def", "Reino Defensor Espía");
    await giveArmyAndSpies(t, attacker.kingdomId, 500, 0);
    // Casilla rival no capital, adyacente a la capital atacante.
    const target = `${attacker.hq + 1},${attacker.hr}`;
    await t.run(async (ctx) => {
      await ctx.db.insert("armyUnits", { kingdomId: defender.kingdomId, unitType: "infanteria", level: 1, count: 1, isSpy: false });
      const existing = await ctx.db.query("territories").withIndex("by_cell", (q) => q.eq("cellId", target)).first();
      if (existing) {
        await ctx.db.patch(existing._id, { ownerKingdomId: defender.kingdomId, isHome: false, claimedAt: T0 });
      } else {
        await ctx.db.insert("territories", {
          cellId: target, q: attacker.hq + 1, r: attacker.hr, terrain: "llanura",
          ownerKingdomId: defender.kingdomId, isHome: false, claimedAt: T0,
        });
      }
    });

    const insertMarch = () =>
      t.run(async (ctx) =>
        ctx.db.insert("armyMarches", {
          kingdomId: attacker.kingdomId, targetCellId: target, targetQ: attacker.hq + 1, targetR: attacker.hr,
          distance: 1, terrainMultiplier: 1,
          units: [{ unitType: "infanteria", level: 1, count: 500 }],
          startedAt: T0, durationMs: 60_000, completesAt: T0 + 60_000,
          status: "marchando", isConquest: false,
        })
      );

    const withoutSpy: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: await insertMarch() });
    expect(withoutSpy.outcome).toBe("victoria");
    expect(await ownedCellIds(t, attacker.kingdomId)).not.toContain(target);
    expect(await ownedCellIds(t, defender.kingdomId)).toContain(target);

    await t.run(async (ctx) => {
      await ctx.db.insert("exploredTerritories", {
        kingdomId: attacker.kingdomId, cellId: target, discoveredAt: T0, source: "spy",
      });
    });
    const withSpy: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: await insertMarch() });
    expect(withSpy.outcome).toBe("victoria");
    expect(await ownedCellIds(t, attacker.kingdomId)).toContain(target);
    expect(await ownedCellIds(t, defender.kingdomId)).not.toContain(target);
  });

  test("Parlamento: ganar el desafío pactado no concede ninguna casilla", async () => {
    const t = createTestBackend();
    const a = await found(t, "user-spy-parl-a", "Reino Parlamento A");
    const b = await found(t, "user-spy-parl-b", "Reino Parlamento B");
    await giveArmyAndSpies(t, a.kingdomId, 500, 0);
    await giveArmyAndSpies(t, b.kingdomId, 50, 0);
    const beforeA = await ownedCellIds(t, a.kingdomId);
    const beforeB = await ownedCellIds(t, b.kingdomId);

    const challengeId = await t.run(async (ctx) =>
      ctx.db.insert("challenges", {
        challengerKingdomId: a.kingdomId, targetKingdomId: b.kingdomId,
        challengeType: "batalla", status: "ACCEPTED",
        createdAt: T0, expiresAt: T0 + 86_400_000, respondedAt: T0,
        window: "proxima", freezeAt: T0, scheduledAt: T0 + 900_000,
      })
    );
    await t.mutation(internal.parliament.freezeChallenge, { challengeId });
    const resolved: any = await t.mutation(internal.parliament.resolveChallenge, { challengeId });
    expect(resolved.resolved).toBe(true);
    expect(await ownedCellIds(t, a.kingdomId)).toEqual(beforeA);
    expect(await ownedCellIds(t, b.kingdomId)).toEqual(beforeB);
  });

  test("misión: cobrar la recompensa no concede ninguna casilla", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-spy-mission", "Reino Misión");
    await setBuildingLevel(t, kingdomId, "castillo", 2);
    const before = await ownedCellIds(t, kingdomId);
    await asUser.mutation(api.missions.finishMission, { kingdomId, progressId: "s1_castillo2" });
    await asUser.mutation(api.missions.claimMissionReward, { kingdomId, progressId: "s1_castillo2" });
    expect(await ownedCellIds(t, kingdomId)).toEqual(before);
  });

  test("compensación: cobrar el regalo único no concede ninguna casilla", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-spy-comp", "Reino Compensación");
    await setBuildingLevel(t, kingdomId, "mercado", 20);
    await t.run(async (ctx) => {
      const res = await ctx.db.query("resources").withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
      if (res) await ctx.db.patch(res._id, { gold: 0, wood: 0, stone: 0, iron: 0, food: 0 });
    });
    const before = await ownedCellIds(t, kingdomId);
    const claimed: any = await asUser.mutation(api.compensation.claimOutageCompensation, { kingdomId });
    expect(claimed.success).toBe(true);
    expect(await ownedCellIds(t, kingdomId)).toEqual(before);
  });

  test("bot: ganar al monarca bot no concede ninguna casilla", async () => {
    const t = createTestBackend();
    const { asUser, kingdomId } = await found(t, "user-spy-bot", "Reino Bots");
    await giveArmyAndSpies(t, kingdomId, 500, 0);
    await setBuildingLevel(t, kingdomId, "parlamento", 1);
    const before = await ownedCellIds(t, kingdomId);
    const bot = getAllActiveBots(T0)[0];
    const result: any = await asUser.mutation(api.bots.attackBot, { kingdomId, botId: bot.id });
    expect(result.success).toBe(true);
    expect(await ownedCellIds(t, kingdomId)).toEqual(before);
  });
});

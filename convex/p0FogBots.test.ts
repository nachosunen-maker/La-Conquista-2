/**
 * Correcciones P0 niebla/espionaje/bots (2026-12-12):
 * sin IDs ni capitales de rivales no descubiertos, sin oráculo de ocupación,
 * espionaje solo a descubiertos sin revelar territorio y bots solo activos.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { createTestBackend } from "./test.setup";
import { getAllActiveBots, ROTATING_POOLS } from "./botConfig";
import { canClaimTerritory } from "./territoryRules";
import { ensureKingdomColors, getKingdomColors } from "./kingdomColors";

const T0 = new Date("2026-12-12T12:00:00Z").getTime();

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

type Backend = ReturnType<typeof createTestBackend>;

/** Reino mínimo sembrado directamente: capital en homeCell y, si se pide, otra celda. */
async function seedKingdom(
  t: Backend,
  userId: string,
  name: string,
  homeCell: string,
  extra: Record<string, unknown> = {}
) {
  const [q, r] = homeCell.split(",").map(Number);
  const kingdomId = await t.run(async (ctx) => {
    const id = await ctx.db.insert("kingdoms", {
      userId,
      name,
      monarchName: `Monarca de ${name}`,
      honor: 10,
      glory: 5,
      homeTerritoryId: homeCell,
      pendingTerritoryClaims: 1,
      ...extra,
    } as any);
    await ctx.db.insert("territories", {
      cellId: homeCell,
      q,
      r,
      terrain: "llanura",
      ownerKingdomId: id,
      isHome: true,
    });
    return id;
  });
  return { asUser: t.withIdentity(identity(userId)), kingdomId, homeCell };
}

describe("P0 niebla: leaderboard, colores y preview", () => {
  test("anónimo no obtiene clasificación ni leyenda; rival no descubierto va sin kingdomId", async () => {
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-me", "Reino Propio", "0,0");
    const hidden = await seedKingdom(t, "fog-hidden", "Reino Oculto", "30,0", { honor: 999 });
    const found = await seedKingdom(t, "fog-found", "Reino Hallado", "10,0");
    // Solo "Reino Hallado" está descubierto por mí (su capital cartografiada).
    await t.run(async (ctx) => {
      await ctx.db.insert("exploredTerritories", {
        kingdomId: me.kingdomId,
        cellId: found.homeCell,
        discoveredAt: T0,
      });
    });

    await expect(t.query(api.parliament.getLeaderboard, {})).rejects.toThrow(/No autorizado/i);
    await expect(t.query(api.parliament.getLeaderboard, { kingdomId: me.kingdomId })).rejects.toThrow(/No autorizado/i);
    await expect(t.query(api.kingdomColors.getKingdomColors, {})).rejects.toThrow(/No autorizado/i);
    // Un rival no puede consultar "desde" mi reino para heredar mis descubrimientos.
    await expect(
      hidden.asUser.query(api.parliament.getLeaderboard, { kingdomId: me.kingdomId })
    ).rejects.toThrow(/No autorizado/i);

    const board = await me.asUser.query(api.parliament.getLeaderboard, { kingdomId: me.kingdomId });
    const byName = new Map(board.rankings.map((row: any) => [row.name, row]));
    expect(byName.get("Reino Propio").kingdomId).toBe(me.kingdomId);
    expect(byName.get("Reino Propio").isPlayer).toBe(true);
    expect(byName.get("Reino Hallado").kingdomId).toBe(found.kingdomId);
    expect(byName.get("Reino Oculto").kingdomId).toBeNull();

    const legend: any = await me.asUser.query(api.kingdomColors.getKingdomColors, { kingdomId: me.kingdomId });
    expect(legend[String(me.kingdomId)]).toBeDefined();
    expect(legend[String(found.kingdomId)]).toBeDefined();
    expect(legend[String(hidden.kingdomId)]).toBeUndefined();
  });

  test("previewArmyMarchPlan solo para el propietario: anónimo y rival no obtienen la capital", async () => {
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-prev-me", "Reino Preview", "0,0");
    const rival = await seedKingdom(t, "fog-prev-rival", "Reino Rival Preview", "20,0");

    await expect(
      t.query(api.territories.previewArmyMarchPlan, { kingdomId: rival.kingdomId, targetCellId: "0,0" })
    ).rejects.toThrow(/No autorizado/i);
    await expect(
      me.asUser.query(api.territories.previewArmyMarchPlan, { kingdomId: rival.kingdomId, targetCellId: "0,0" })
    ).rejects.toThrow(/No autorizado/i);

    const own = await me.asUser.query(api.territories.previewArmyMarchPlan, {
      kingdomId: me.kingdomId,
      targetCellId: "1,0",
    });
    expect(own.homeCoord).toEqual({ q: 0, r: 0 });
  });

  test("ensureKingdomColors ya no es invocable como mutación pública", async () => {
    const t = createTestBackend();
    await seedKingdom(t, "fog-color", "Reino Color", "0,0");
    // convex-test no aplica la visibilidad al invocar por referencia; se
    // verifica el registro: interna = no alcanzable por clientes públicos.
    expect((ensureKingdomColors as any).isInternal).toBe(true);
    expect((getKingdomColors as any).isInternal).toBeFalsy();
    const res = await t.mutation(internal.kingdomColors.ensureKingdomColors, {});
    expect(res.success).toBe(true);
  });
});

describe("P0 niebla: oráculo de reclamación", () => {
  test("celda ocupada en niebla y libre en niebla dan el mismo error", async () => {
    // Regla pura
    const base = { ownedCells: [{ q: 0, r: 0 }], pendingClaims: 1, exploredCellIds: new Set(["0,0"]) };
    const occupied = canClaimTerritory({
      ...base,
      target: { cellId: "30,0", q: 30, r: 0, terrain: "llanura", ownerKingdomId: "otro" } as any,
    });
    const free = canClaimTerritory({
      ...base,
      target: { cellId: "31,0", q: 31, r: 0, terrain: "llanura", ownerKingdomId: null } as any,
    });
    expect(occupied.success).toBe(false);
    expect(free.success).toBe(false);
    expect((occupied as any).error).toBe((free as any).error);
    expect((occupied as any).error).toMatch(/explorar/i);

    // Mutación real
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-claim-me", "Reino Reclama", "0,0");
    await seedKingdom(t, "fog-claim-rival", "Reino Lejano", "30,0");
    const errors: string[] = [];
    for (const cellId of ["30,0", "31,0"]) {
      try {
        await me.asUser.mutation(api.territories.claimFreeTerritory, { kingdomId: me.kingdomId, cellId });
        errors.push("SIN ERROR");
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }
    expect(errors[0]).toBe(errors[1]);
    expect(errors[0]).toMatch(/marcha con tropas/i);
  });
});

describe("P0 espionaje parlamentario", () => {
  async function seedSpy(t: Backend, kingdomId: any) {
    await t.run(async (ctx) => {
      await ctx.db.insert("technologyProgress", {
        kingdomId,
        technologyId: "espionage_1",
        status: "completed",
        completedAt: T0,
      });
      await ctx.db.insert("armyUnits", { kingdomId, unitType: "espia", level: 1, count: 2, isSpy: true });
      await ctx.db.insert("resources", {
        kingdomId,
        gold: 5000,
        food: 5000,
        wood: 5000,
        stone: 5000,
        iron: 5000,
        lastUpdated: T0,
      } as any);
      await ctx.db.insert("population", { kingdomId, total: 2000, available: 250 } as any);
    });
  }

  test("objetivo no descubierto rechazado; descubierto no revela territorios nuevos", async () => {
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-spy-me", "Reino Espía Fog", "0,0");
    const rival = await seedKingdom(t, "fog-spy-rival", "Reino Espiado Fog", "20,0");
    // Segunda celda rival que el espionaje antes regalaba como explorada.
    await t.run(async (ctx) => {
      await ctx.db.insert("territories", {
        cellId: "21,0",
        q: 21,
        r: 0,
        terrain: "bosque",
        ownerKingdomId: rival.kingdomId,
        isHome: false,
      });
    });
    await seedSpy(t, me.kingdomId);

    await expect(
      me.asUser.mutation(api.parliament.requestEspionageReport, {
        kingdomId: me.kingdomId,
        targetKingdomId: rival.kingdomId,
        spiesCount: 1,
      })
    ).rejects.toThrow(/descubrir ese reino/i);

    // Descubrimiento legítimo de la capital; la otra celda sigue en niebla.
    await t.run(async (ctx) => {
      await ctx.db.insert("exploredTerritories", {
        kingdomId: me.kingdomId,
        cellId: rival.homeCell,
        discoveredAt: T0,
      });
    });
    const report = await me.asUser.mutation(api.parliament.requestEspionageReport, {
      kingdomId: me.kingdomId,
      targetKingdomId: rival.kingdomId,
      spiesCount: 1,
    });
    expect(report.success).toBe(true);

    const explored = await t.run(async (ctx) =>
      ctx.db
        .query("exploredTerritories")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", me.kingdomId))
        .collect()
    );
    expect(explored.map((e) => e.cellId)).toEqual([rival.homeCell]);
  });

  test("objetivo demo/prueba y de la misma cuenta rechazados", async () => {
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-spy-me2", "Reino Espía Dos", "0,0");
    const sameAccount = await seedKingdom(t, "fog-spy-me2", "Reino Hermano", "10,0");
    const demo = await seedKingdom(t, "guest_g9ai8cz", "Reino de Iberia", "20,0");
    await seedSpy(t, me.kingdomId);
    await t.run(async (ctx) => {
      for (const cellId of [sameAccount.homeCell, demo.homeCell]) {
        await ctx.db.insert("exploredTerritories", { kingdomId: me.kingdomId, cellId, discoveredAt: T0 });
      }
    });

    await expect(
      me.asUser.mutation(api.parliament.requestEspionageReport, {
        kingdomId: me.kingdomId,
        targetKingdomId: sameAccount.kingdomId,
        spiesCount: 1,
      })
    ).rejects.toThrow(/misma cuenta/i);
    await expect(
      me.asUser.mutation(api.parliament.requestEspionageReport, {
        kingdomId: me.kingdomId,
        targetKingdomId: demo.kingdomId,
        spiesCount: 1,
      })
    ).rejects.toThrow(/no es un objetivo real/i);
  });
});

describe("P0 bots activos y marcha ajena", () => {
  test("bot rotatorio inactivo rechazado al atacar y al espiar", async () => {
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-bot-me", "Reino Bots Fog", "0,0");
    const activeIds = new Set(getAllActiveBots(T0).map((bot) => bot.id));
    const inactive = Object.values(ROTATING_POOLS)
      .flat()
      .find((bot) => !activeIds.has(bot.id));
    expect(inactive).toBeDefined();

    await expect(
      me.asUser.mutation(api.bots.attackBot, { kingdomId: me.kingdomId, botId: inactive!.id })
    ).rejects.toThrow(/no está activo/i);
    await expect(
      me.asUser.mutation(api.bots.requestBotEspionage, { kingdomId: me.kingdomId, botId: inactive!.id })
    ).rejects.toThrow(/no está activo/i);
  });

  test("getArmyMarch ajeno y anónimo rechazados; propietario sí", async () => {
    const t = createTestBackend();
    const me = await seedKingdom(t, "fog-march-me", "Reino Marcha", "0,0");
    const rival = await seedKingdom(t, "fog-march-rival", "Reino Curioso", "20,0");
    const marchId = await t.run(async (ctx) =>
      ctx.db.insert("armyMarches", {
        kingdomId: me.kingdomId,
        targetCellId: "1,0",
        targetQ: 1,
        targetR: 0,
        distance: 1,
        units: [{ unitType: "infanteria", level: 1, count: 50 }],
        startedAt: T0,
        durationMs: 60_000,
        completesAt: T0 + 60_000,
        status: "marchando",
      })
    );

    await expect(t.query(api.army.getArmyMarch, { marchId })).rejects.toThrow(/No autorizado/i);
    await expect(rival.asUser.query(api.army.getArmyMarch, { marchId })).rejects.toThrow(/No autorizado/i);
    const own = await me.asUser.query(api.army.getArmyMarch, { marchId });
    expect(own?._id).toBe(marchId);
  });
});

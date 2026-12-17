/**
 * [2026-12-17, regla de Nacho] No se puede reclamar un territorio así
 * sin más: hay que mandar una unidad de tropas, adyacente al reino o
 * ciudad y con la casilla despejada de la niebla con un espía.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import { createTestBackend } from "./test.setup";

const T0 = new Date("2026-12-17T10:00:00Z").getTime();
function identity(subject: string) {
  return { subject, tokenIdentifier: `https://accounts.google.com|${subject}`, issuer: "https://accounts.google.com" };
}
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(T0); });
afterEach(() => { vi.useRealTimers(); });

async function setup() {
  const t = createTestBackend();
  const asUser = t.withIdentity(identity("user-rule"));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name: "Reino Regla", civilization: "romanos", castleName: "Castillo Regla", monarchName: "Monarca Regla",
  });
  const kingdomId = kingdom._id as any;
  const territories = await asUser.query(api.territories.getKingdomTerritories, { kingdomId });
  const [hq, hr] = territories.homeTerritoryId!.split(",").map(Number);
  await t.run(async (ctx) => {
    await ctx.db.patch(kingdomId, { pendingTerritoryClaims: 5 });
    await ctx.db.insert("armyUnits", { kingdomId, unitType: "infanteria", level: 1, count: 50, isSpy: false });
    // Casilla lejana pero explorada (no adyacente).
    await ctx.db.insert("exploredTerritories", { kingdomId, cellId: `${hq + 10},${hr}`, discoveredAt: T0 });
  });
  return { t, asUser, kingdomId, hq, hr };
}

describe("regla de adquisición territorial 2026-12-17", () => {
  test("reclamación gratuita rechazada aunque haya reclamaciones pendientes", async () => {
    const { asUser, kingdomId, hq, hr } = await setup();
    await expect(
      asUser.mutation(api.territories.claimFreeTerritory, { kingdomId, cellId: `${hq + 1},${hr}` })
    ).rejects.toThrow(/marcha con tropas/i);
  });

  test("marcha neutral sin tropas rechazada", async () => {
    const { asUser, kingdomId, hq, hr } = await setup();
    await expect(
      asUser.mutation(api.army.launchAttack, { kingdomId, cellId: `${hq + 1},${hr}`, units: [] })
    ).rejects.toThrow(/al menos un tipo de tropa/i);
  });

  test("marcha neutral no adyacente rechazada aunque esté explorada", async () => {
    const { asUser, kingdomId, hq, hr } = await setup();
    await expect(
      asUser.mutation(api.army.launchAttack, {
        kingdomId, cellId: `${hq + 10},${hr}`,
        units: [{ unitType: "infanteria", level: 1, count: 5 }],
      })
    ).rejects.toThrow(/limitar con una de tus casillas|adyacente/i);
  });

  test("marcha neutral en niebla rechazada", async () => {
    const { asUser, kingdomId, hq, hr } = await setup();
    await expect(
      asUser.mutation(api.army.launchAttack, {
        kingdomId, cellId: `${hq},${hr - 20}`,
        units: [{ unitType: "infanteria", level: 1, count: 5 }],
      })
    ).rejects.toThrow(/explorado|descubierto|niebla/i);
  });

  test("camino válido: adyacente + despejada + con tropas conquista al llegar", async () => {
    const { t, asUser, kingdomId, hq, hr } = await setup();
    const target = `${hq + 1},${hr}`;
    const march = await asUser.mutation(api.army.launchAttack, {
      kingdomId, cellId: target,
      units: [{ unitType: "infanteria", level: 1, count: 5 }],
    });
    expect(march.success).toBe(true);
    const res: any = await t.mutation(internal.army.completeMarchScheduled, { marchId: march.marchId });
    expect(res.outcome).toBe("conquista_neutral");
    const territories = await asUser.query(api.territories.getKingdomTerritories, { kingdomId });
    expect(territories.territories.some((c: any) => c.cellId === target)).toBe(true);
  });
});

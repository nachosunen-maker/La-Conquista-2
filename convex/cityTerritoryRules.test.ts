/**
 * Reglas 2026-12-17 (decisiones de Nacho):
 * - 100 hexágonos por ciudad, asignación a la ciudad más cercana sin
 *   reasignación si está llena.
 * - Círculo protegido radio 5 solo en capitales.
 * - Nacimiento solo en la zona de la civilización, separación 20 y
 *   ampliación automática del círculo si la zona está llena.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api, internal } from "./_generated/api";
import { CIVILIZATION_ZONES, MAP, TERRITORIES } from "./balanceConfig";
import {
  CAPITAL_CITY_KEY,
  countTerritoriesByCity,
  nearestKingdomCity,
  validateCityTerritoryAcquisition,
  type KingdomCity,
} from "./cityTerritoryRules";
import {
  chooseHomeCellWithDiagnostics,
  civilizationSectorForCell,
  generateWorldCells,
  hexDistance,
} from "./territoryRules";

const modules = import.meta.glob("./**/*.ts");

function asUser(t: ReturnType<typeof convexTest>, userId: string) {
  return t.withIdentity({
    subject: userId,
    tokenIdentifier: `https://accounts.google.com|${userId}`,
    issuer: "https://accounts.google.com",
  });
}

const CAPITAL: KingdomCity = {
  cityKey: CAPITAL_CITY_KEY,
  name: "Tu capital",
  q: 0,
  r: 0,
  isCapital: true,
};
const FOUNDED: KingdomCity = {
  cityKey: "city-2",
  name: "Puerto Nuevo",
  q: 30,
  r: 0,
  isCapital: false,
};

describe("reglas puras por ciudad", () => {
  test("ciudad más cercana con desempate determinista a favor de la capital", () => {
    expect(nearestKingdomCity([CAPITAL, FOUNDED], { q: 28, r: 0 })?.city.cityKey).toBe("city-2");
    expect(nearestKingdomCity([CAPITAL, FOUNDED], { q: 2, r: 0 })?.city.cityKey).toBe("capital");
    // Equidistante (15 y 15): gana la capital.
    expect(nearestKingdomCity([FOUNDED, CAPITAL], { q: 15, r: 0 })?.city.cityKey).toBe("capital");
  });

  test("conteo por ciudad: legacy sin cityKey cuenta para la capital", () => {
    const counts = countTerritoriesByCity([
      { cellId: "0,0", q: 0, r: 0 },
      { cellId: "1,0", q: 1, r: 0, cityKey: null },
      { cellId: "30,0", q: 30, r: 0, cityKey: "city-2" },
    ]);
    expect(counts.get("capital")).toBe(2);
    expect(counts.get("city-2")).toBe(1);
  });

  test("ciudad más cercana llena bloquea aunque otra ciudad tenga hueco", () => {
    const owned = Array.from({ length: TERRITORIES.MAX_PER_CITY }, (_, i) => ({
      cellId: `${i},50`,
      q: i,
      r: 50,
      cityKey: CAPITAL_CITY_KEY,
    }));
    const result = validateCityTerritoryAcquisition({
      cities: [CAPITAL, FOUNDED],
      owned,
      target: { q: 2, r: 0 },
    });
    expect(result.allowed).toBe(false);
    expect(result.blockReason).toBe("city_full");
    expect(result.error).toContain("100 hexágonos");
    // Cerca de la ciudad fundada sí cabe: cuenta para ella.
    const nearFounded = validateCityTerritoryAcquisition({
      cities: [CAPITAL, FOUNDED],
      owned,
      target: { q: 28, r: 0 },
    });
    expect(nearFounded.allowed).toBe(true);
    expect(nearFounded.cityKey).toBe("city-2");
  });

  test("círculo protegido: bloquea a ajenos a ≤5 de su capital", () => {
    const result = validateCityTerritoryAcquisition({
      cities: [CAPITAL],
      owned: [{ cellId: "0,0", q: 0, r: 0, cityKey: "capital" }],
      target: { q: 6, r: 0 },
      foreignCapitals: [{ kingdomId: "otro", kingdomName: "Vecino", q: 10, r: 0 }],
    });
    expect(result.allowed).toBe(false);
    expect(result.blockReason).toBe("protected_circle");
    // A 6 de la capital ajena ya no protege.
    const outside = validateCityTerritoryAcquisition({
      cities: [CAPITAL],
      owned: [{ cellId: "0,0", q: 0, r: 0, cityKey: "capital" }],
      target: { q: 4, r: 0 },
      foreignCapitals: [{ kingdomId: "otro", q: 10, r: 0 }],
    });
    expect(outside.allowed).toBe(true);
  });
});

describe("nacimiento por zonas de civilización", () => {
  const world = generateWorldCells(MAP.RADIUS, MAP.WORLD_SEED);

  test("primer reino de una civilización nace en su ancla; el segundo en su sector a ≥20", () => {
    const anchor = CIVILIZATION_ZONES.romanos;
    const first = chooseHomeCellWithDiagnostics(world, new Set(), [], {
      civilization: "romanos",
      existingKingdoms: [],
    });
    expect(first.cell?.cellId).toBe(`${anchor.q},${anchor.r}`);

    const second = chooseHomeCellWithDiagnostics(
      world,
      new Set([first.cell!.cellId]),
      [{ q: anchor.q, r: anchor.r }],
      {
        civilization: "romanos",
        existingKingdoms: [{ q: anchor.q, r: anchor.r, civilization: "romanos" }],
      }
    );
    expect(second.cell).not.toBeNull();
    expect(civilizationSectorForCell(second.cell!)).toBe("romanos");
    expect(hexDistance(second.cell!, anchor)).toBeLessThanOrEqual(TERRITORIES.SPAWN_ZONE_RADIUS);
    expect(hexDistance(second.cell!, anchor)).toBeGreaterThanOrEqual(20);
    expect(second.meetsMinSeparation).toBe(true);
  });

  test("zona llena: el círculo de nacimiento se amplía automáticamente dentro del sector", () => {
    const anchor = CIVILIZATION_ZONES.romanos;
    // Ocupar todo el círculo inicial de radio 25: debe ampliar a 30.
    const occupied = new Set<string>();
    for (const cell of world) {
      if (hexDistance(cell, anchor) <= TERRITORIES.SPAWN_ZONE_RADIUS) {
        occupied.add(cell.cellId);
      }
    }
    const result = chooseHomeCellWithDiagnostics(world, occupied, [anchor], {
      civilization: "romanos",
      existingKingdoms: [{ q: anchor.q, r: anchor.r, civilization: "romanos" }],
    });
    expect(result.cell).not.toBeNull();
    expect(result.spawnZoneRadiusUsed).toBe(30);
    expect(result.distanceToAnchor).toBeGreaterThan(25);
    expect(result.distanceToAnchor).toBeLessThanOrEqual(30);
    expect(civilizationSectorForCell(result.cell!)).toBe("romanos");
    expect(hexDistance(result.cell!, anchor)).toBeGreaterThanOrEqual(20);
  });

  test("sector agotado: no nace fuera de su zona (sin fallback silencioso)", () => {
    const anchor = CIVILIZATION_ZONES.romanos;
    const occupied = new Set<string>();
    for (const cell of world) {
      if (civilizationSectorForCell(cell) === "romanos") occupied.add(cell.cellId);
    }
    const result = chooseHomeCellWithDiagnostics(world, occupied, [anchor], {
      civilization: "romanos",
      existingKingdoms: [{ q: anchor.q, r: anchor.r, civilization: "romanos" }],
    });
    expect(result.cell).toBeNull();
    expect(result.provenInfeasible).toBe(true);
  });
});

describe("integración: reclamación, círculo y fundación", () => {
  test("reclamar asigna a la ciudad más cercana y respeta el tope por ciudad", async () => {
    const t = convexTest(schema, modules);
    const userId = "user_city_cap";
    const { kingdomId, foundedCityId } = await t.run(async (ctx) => {
      const kingdomId = await ctx.db.insert("kingdoms", {
        userId,
        name: "Reino Ciudades",
        civilization: "romanos",
        castleName: "Castillo Uno",
        pendingTerritoryClaims: 5,
        homeTerritoryId: "0,0",
      });
      await ctx.db.insert("territories", {
        cellId: "0,0", q: 0, r: 0, terrain: "llanura",
        ownerKingdomId: kingdomId, isHome: true, cityKey: "capital",
      });
      const foundedCityId = await ctx.db.insert("cities", {
        kingdomId, name: "Puerto Nuevo", cellId: "30,0", q: 30, r: 0, foundedAt: 1,
      });
      await ctx.db.insert("territories", {
        cellId: "30,0", q: 30, r: 0, terrain: "costa",
        ownerKingdomId: kingdomId, isHome: false, cityKey: String(foundedCityId),
      });
      await ctx.db.insert("territories", { cellId: "29,0", q: 29, r: 0, terrain: "llanura" });
      await ctx.db.insert("exploredTerritories", {
        kingdomId, cellId: "29,0", discoveredAt: Date.now(),
      });
      return { kingdomId, foundedCityId };
    });

    await asUser(t, userId).mutation(api.territories.claimFreeTerritory, {
      kingdomId,
      cellId: "29,0",
    });
    const claimed = await t.run(async (ctx) =>
      ctx.db.query("territories").withIndex("by_cell", (q) => q.eq("cellId", "29,0")).first()
    );
    expect(claimed?.ownerKingdomId).toBe(kingdomId);
    expect(claimed?.cityKey).toBe(String(foundedCityId));
  });

  test("capital llena (100) bloquea reclamar cerca aunque la ciudad nueva tenga hueco", async () => {
    const t = convexTest(schema, modules);
    const userId = "user_city_full";
    const kingdomId = await t.run(async (ctx) => {
      const kingdomId = await ctx.db.insert("kingdoms", {
        userId,
        name: "Reino Lleno",
        civilization: "romanos",
        pendingTerritoryClaims: 5,
        homeTerritoryId: "0,0",
      });
      await ctx.db.insert("territories", {
        cellId: "0,0", q: 0, r: 0, terrain: "llanura",
        ownerKingdomId: kingdomId, isHome: true, cityKey: "capital",
      });
      // 99 más de la capital (legacy sin cityKey también cuenta) = 100.
      for (let i = 1; i < TERRITORIES.MAX_PER_CITY; i++) {
        await ctx.db.insert("territories", {
          cellId: `${i},50`, q: i, r: 50, terrain: "llanura",
          ownerKingdomId: kingdomId, isHome: false,
        });
      }
      const foundedCityId = await ctx.db.insert("cities", {
        kingdomId, name: "Puerto Nuevo", cellId: "30,0", q: 30, r: 0, foundedAt: 1,
      });
      await ctx.db.insert("territories", {
        cellId: "30,0", q: 30, r: 0, terrain: "costa",
        ownerKingdomId: kingdomId, isHome: false, cityKey: String(foundedCityId),
      });
      await ctx.db.insert("territories", { cellId: "1,0", q: 1, r: 0, terrain: "llanura" });
      await ctx.db.insert("exploredTerritories", {
        kingdomId, cellId: "1,0", discoveredAt: Date.now(),
      });
      return kingdomId;
    });

    await expect(
      asUser(t, userId).mutation(api.territories.claimFreeTerritory, {
        kingdomId,
        cellId: "1,0",
      })
    ).rejects.toThrow(/100 hexágonos/);
  });

  test("círculo protegido bloquea reclamar junto a capital ajena; el dueño sí puede", async () => {
    const t = convexTest(schema, modules);
    const { attackerId, defenderId } = await t.run(async (ctx) => {
      const attackerId = await ctx.db.insert("kingdoms", {
        userId: "user_attacker_circle",
        name: "Atacante",
        civilization: "romanos",
        pendingTerritoryClaims: 5,
        homeTerritoryId: "0,0",
      });
      await ctx.db.insert("territories", {
        cellId: "0,0", q: 0, r: 0, terrain: "llanura",
        ownerKingdomId: attackerId, isHome: true, cityKey: "capital",
      });
      await ctx.db.insert("territories", {
        cellId: "5,0", q: 5, r: 0, terrain: "llanura",
        ownerKingdomId: attackerId, isHome: false, cityKey: "capital",
      });
      const defenderId = await ctx.db.insert("kingdoms", {
        userId: "user_defender_circle",
        name: "Defensor",
        civilization: "vikingos",
        pendingTerritoryClaims: 5,
        homeTerritoryId: "10,0",
      });
      await ctx.db.insert("territories", {
        cellId: "10,0", q: 10, r: 0, terrain: "llanura",
        ownerKingdomId: defenderId, isHome: true, cityKey: "capital",
      });
      await ctx.db.insert("territories", { cellId: "6,0", q: 6, r: 0, terrain: "llanura" });
      await ctx.db.insert("territories", { cellId: "9,0", q: 9, r: 0, terrain: "llanura" });
      await ctx.db.insert("exploredTerritories", {
        kingdomId: attackerId, cellId: "6,0", discoveredAt: Date.now(),
      });
      await ctx.db.insert("exploredTerritories", {
        kingdomId: defenderId, cellId: "9,0", discoveredAt: Date.now(),
      });
      return { attackerId, defenderId };
    });

    // 6,0 está a 4 de la capital defensora: protegido.
    await expect(
      asUser(t, "user_attacker_circle").mutation(api.territories.claimFreeTerritory, {
        kingdomId: attackerId,
        cellId: "6,0",
      })
    ).rejects.toThrow(/círculo protegido/);

    // El dueño de la capital sí reclama dentro de su círculo.
    await asUser(t, "user_defender_circle").mutation(api.territories.claimFreeTerritory, {
      kingdomId: defenderId,
      cellId: "9,0",
    });
    const claimed = await t.run(async (ctx) =>
      ctx.db.query("territories").withIndex("by_cell", (q) => q.eq("cellId", "9,0")).first()
    );
    expect(claimed?.ownerKingdomId).toBe(defenderId);
    expect(claimed?.cityKey).toBe("capital");
  });

  test("ciudad fundada por caravana nace con su casilla asignada (1/100) y huecos libres", async () => {
    const t = convexTest(schema, modules);
    const kingdomId = await t.run(async (ctx) => {
      const kingdomId = await ctx.db.insert("kingdoms", {
        userId: "user_founder_city",
        name: "Fundador",
        civilization: "romanos",
        homeTerritoryId: "0,0",
      });
      await ctx.db.insert("territories", {
        cellId: "0,0", q: 0, r: 0, terrain: "llanura",
        ownerKingdomId: kingdomId, isHome: true, cityKey: "capital",
      });
      return kingdomId;
    });
    const caravanId = await t.run(async (ctx) =>
      ctx.db.insert("foundationCaravans", {
        kingdomId,
        cityNumber: 2,
        cityName: "Puerto Nuevo",
        originCellId: "0,0",
        targetCellId: "20,0",
        targetQ: 20,
        targetR: 0,
        distance: 20,
        costs: { gold: 1, wood: 1, stone: 1, iron: 1, food: 1 },
        startedAt: 1,
        durationMs: 1,
        completesAt: 2,
        status: "en_ruta",
      })
    );

    const result: any = await t.mutation(internal.caravans.completeFoundationCaravan, {
      caravanId,
    });
    expect(result.founded).toBe(true);

    const { city, territory } = await t.run(async (ctx) => {
      const city = await ctx.db
        .query("cities")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId))
        .first();
      const territory = await ctx.db
        .query("territories")
        .withIndex("by_cell", (q) => q.eq("cellId", "20,0"))
        .first();
      return { city, territory };
    });
    expect(city?.name).toBe("Puerto Nuevo");
    expect(territory?.ownerKingdomId).toBe(kingdomId);
    expect(territory?.cityKey).toBe(String(city!._id));

    const state: any = await asUser(t, "user_founder_city").query(
      api.caravans.getFoundationState,
      { kingdomId }
    );
    const summary = state.cityTerritorySummary as Array<any>;
    expect(summary.find((c) => c.isCapital)?.territoryCount).toBe(1);
    expect(summary.find((c) => !c.isCapital)?.territoryCount).toBe(1);
    expect(summary.find((c) => !c.isCapital)?.maxTerritories).toBe(100);
  });

  test("reino nuevo nace en la zona de su civilización con separación 20", async () => {
    const t = convexTest(schema, modules);
    const anchor = CIVILIZATION_ZONES.japoneses;
    const { firstId, secondId } = await t.run(async (ctx) => {
      const firstId = await ctx.db.insert("kingdoms", {
        userId: "user_jp_1",
        name: "Primero",
        civilization: "japoneses",
      });
      const secondId = await ctx.db.insert("kingdoms", {
        userId: "user_jp_2",
        name: "Segundo",
        civilization: "japoneses",
      });
      return { firstId, secondId };
    });

    const first: any = await asUser(t, "user_jp_1").mutation(
      api.territories.ensureMyHomeTerritory,
      { kingdomId: firstId }
    );
    expect(first.homeTerritoryId).toBe(`${anchor.q},${anchor.r}`);

    const second: any = await asUser(t, "user_jp_2").mutation(
      api.territories.ensureMyHomeTerritory,
      { kingdomId: secondId }
    );
    const [q, r] = String(second.homeTerritoryId).split(",").map(Number);
    expect(civilizationSectorForCell({ q, r })).toBe("japoneses");
    expect(hexDistance({ q, r }, anchor)).toBeGreaterThanOrEqual(20);
    expect(hexDistance({ q, r }, anchor)).toBeLessThanOrEqual(25);

    const home = await t.run(async (ctx) =>
      ctx.db
        .query("territories")
        .withIndex("by_cell", (q2) => q2.eq("cellId", second.homeTerritoryId))
        .first()
    );
    expect(home?.cityKey).toBe("capital");
    expect(home?.isHome).toBe(true);
  });
});

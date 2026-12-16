/**
 * [2026-12-14] Nuevos Horizontes I-IX, caravana de fundación y árbol secreto.
 * Crítico: las secretas no se filtran en la API antes de completar las 114
 * visibles; Nuevos Horizontes no cuenta para ese desbloqueo.
 */
import { convexTest } from "convex-test";
import { describe, expect, test } from "vitest";
import schema from "./schema";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import {
  BASE_TECHNOLOGIES,
  EXPANSION,
  NUEVOS_HORIZONTES_TECHNOLOGIES,
} from "./balanceConfig";
import { SECRET_TECHNOLOGIES } from "./secretCatalog";
import {
  baseVisibleTechnologiesForCivilization,
  computeTechnologyModifiers,
  createResearchPlan,
  filterVisibleTechnologies,
  FULL_TECHNOLOGIES,
  isSecretTreeUnlocked,
  maxCitiesUnlocked,
} from "./technologyRules";
import { createFoundationCaravanPlan, foundationCaravanCosts } from "./caravanRules";

const modules = import.meta.glob("./**/*.ts");
const RICH = { gold: 10_000_000, wood: 10_000_000, stone: 10_000_000, iron: 10_000_000, food: 10_000_000 };

function identity(subject: string) {
  return { subject, tokenIdentifier: `https://test.auth|${subject}`, issuer: "https://test.auth" };
}

async function foundKingdom(t: ReturnType<typeof convexTest>, subject: string, civilization = "romanos") {
  const asUser = t.withIdentity(identity(subject));
  const kingdom = await asUser.mutation(api.economy.getOrInitializeKingdom, {
    name: `Reino ${subject}`,
    civilization,
    castleName: `Castillo ${subject}`,
    monarchName: `Monarca ${subject}`,
  });
  return { asUser, kingdomId: kingdom._id as Id<"kingdoms"> };
}

async function seedCompleted(t: ReturnType<typeof convexTest>, kingdomId: Id<"kingdoms">, ids: string[]) {
  await t.run(async (ctx) => {
    for (const technologyId of ids) {
      await ctx.db.insert("technologyProgress", {
        kingdomId, technologyId, status: "completed", completedAt: Date.now(),
      });
    }
  });
}

describe("Nuevos Horizontes I-IX (diseño 2026-12-14)", () => {
  test("9 niveles encadenados con duraciones y costes del diseño", () => {
    expect(NUEVOS_HORIZONTES_TECHNOLOGIES).toHaveLength(9);
    expect(NUEVOS_HORIZONTES_TECHNOLOGIES.map((t) => t.durationSeconds / 3600))
      .toEqual([12, 18, 27, 40, 60, 90, 135, 200, 300]);
    const first = NUEVOS_HORIZONTES_TECHNOLOGIES[0];
    expect(first.costs).toEqual({ gold: 25_000, wood: 15_000, stone: 15_000, iron: 8_000, food: 10_000 });
    expect(Object.values(first.costs).reduce((a, b) => a + b, 0)).toBe(73_000);
    expect(first.buildingRequirements).toEqual({ castillo: 8, universidad: 8 });
    for (let i = 1; i < 9; i++) {
      const prev = NUEVOS_HORIZONTES_TECHNOLOGIES[i - 1];
      const current = NUEVOS_HORIZONTES_TECHNOLOGIES[i];
      expect(current.technologyRequirements).toEqual([prev.id]);
      const total = (t: typeof current) => Object.values(t.costs).reduce((a, b) => a + b, 0);
      // x1,6 hasta el VI; x1,15 desde el VII [OPCIÓN B 2026-12-14].
      expect(total(current) / total(prev)).toBeCloseTo(i + 1 >= 7 ? 1.15 : 1.6, 1);
      expect(current.expansionLevel).toBe(i + 1);
    }
  });

  test("cada nivel desbloquea una ciudad más hasta 10", () => {
    expect(maxCitiesUnlocked([])).toBe(1);
    expect(maxCitiesUnlocked(["nuevos_horizontes_1"])).toBe(2);
    expect(maxCitiesUnlocked(NUEVOS_HORIZONTES_TECHNOLOGIES.map((t) => t.id))).toBe(10);
    expect(computeTechnologyModifiers(["nuevos_horizontes_3"]).maxCities).toBe(4);
  });
});

describe("Árbol secreto: desbloqueo y no-filtración", () => {
  test("60 secretas en 5 ramas de 12, duraciones 2-48 h", () => {
    expect(SECRET_TECHNOLOGIES).toHaveLength(60);
    const branches = new Map<string, number>();
    for (const tech of SECRET_TECHNOLOGIES) {
      branches.set(tech.secretBranch!, (branches.get(tech.secretBranch!) ?? 0) + 1);
      expect(tech.secret).toBe(true);
      expect(tech.durationSeconds).toBeGreaterThanOrEqual(2 * 3600);
      expect(tech.durationSeconds).toBeLessThanOrEqual(48 * 3600);
    }
    expect([...branches.values()]).toEqual([12, 12, 12, 12, 12]);
    expect(FULL_TECHNOLOGIES).toHaveLength(260);
    expect(BASE_TECHNOLOGIES).toHaveLength(191);
  });

  test("desbloqueo solo con las 114 visibles; Nuevos Horizontes no cuenta", () => {
    const visible114 = baseVisibleTechnologiesForCivilization("romanos").map((t) => t.id);
    expect(visible114).toHaveLength(114);
    expect(isSecretTreeUnlocked(visible114, "romanos")).toBe(true);
    expect(isSecretTreeUnlocked(visible114.slice(1), "romanos")).toBe(false);
    // Completar Nuevos Horizontes no sustituye a ninguna visible.
    expect(isSecretTreeUnlocked(
      [...visible114.slice(1), ...NUEVOS_HORIZONTES_TECHNOLOGIES.map((t) => t.id)],
      "romanos"
    )).toBe(false);
    // Las de otra civilización no desbloquean el árbol propio.
    const griegos = baseVisibleTechnologiesForCivilization("griegos").map((t) => t.id);
    expect(isSecretTreeUnlocked(griegos, "romanos")).toBe(false);
  });

  test("el catálogo filtrado no contiene secretas antes del desbloqueo", () => {
    const before = filterVisibleTechnologies(FULL_TECHNOLOGIES, "romanos", []);
    expect(before).toHaveLength(123); // 114 visibles + 9 Nuevos Horizontes
    expect(before.some((t) => t.secret)).toBe(false);
    const visible114 = baseVisibleTechnologiesForCivilization("romanos").map((t) => t.id);
    const after = filterVisibleTechnologies(FULL_TECHNOLOGIES, "romanos", visible114);
    expect(after).toHaveLength(183);
    expect(after.filter((t) => t.secret)).toHaveLength(60);
  });

  test("investigar una secreta sin desbloqueo se rechaza sin revelar su nombre", () => {
    const secret = SECRET_TECHNOLOGIES[0];
    const result = createResearchPlan({
      technologyId: secret.id,
      resources: RICH,
      completedIds: [],
      activeResearch: [],
      buildingLevels: { castillo: 20, universidad: 20 },
      now: Date.now(),
      kingdomCivilization: "romanos",
    });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error).not.toContain(secret.name);
  });

  test("API: getTechnologies no filtra secretas y las revela al completar las 114", async () => {
    const t = convexTest(schema, modules);
    const { asUser, kingdomId } = await foundKingdom(t, "u-secret");
    const before = await asUser.query(api.technologies.getTechnologies, { kingdomId });
    expect(before.catalogStates).toHaveLength(123);
    expect(before.advancedCatalog).toEqual([]);
    expect(JSON.stringify(before)).not.toContain("secreta_");
    expect(before.advancedResearchUnlocked).toBe(false);

    await seedCompleted(t, kingdomId, baseVisibleTechnologiesForCivilization("romanos").map((x) => x.id));
    const after = await asUser.query(api.technologies.getTechnologies, { kingdomId });
    expect(after.advancedResearchUnlocked).toBe(true);
    expect(after.catalogStates).toHaveLength(183);
    expect(after.advancedCatalog).toHaveLength(60);
    expect(after.advancedCatalog.every((c: any) => c.secret)).toBe(true);
  });
});

describe("No-filtración al bundle del frontend", () => {
  test("ningún módulo de src/ importa el catálogo secreto ni technologyRules", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const walk = (dir: string): string[] =>
      fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory() ? walk(path.join(dir, entry.name)) : [path.join(dir, entry.name)]
      );
    const srcFiles = walk("src").filter((f) => /\.(ts|tsx)$/.test(f));
    for (const file of srcFiles) {
      const content = fs.readFileSync(file, "utf8");
      expect(content, file).not.toContain("secretCatalog");
      expect(content, file).not.toContain("technologyRules");
    }
    // La cadena histórica de fuga: economyAdapter debe usar el módulo seguro.
    expect(fs.readFileSync("convex/economyAdapter.ts", "utf8")).toContain("technologyModifiers");
  });
});

describe("Caravana de fundación", () => {
  test("coste primera 140.000 con el reparto aprobado, x1,5 hasta la 7.ª y x1,10 desde la 8.ª [OPCIÓN B]", () => {
    expect(foundationCaravanCosts(2)).toEqual(
      { gold: 40_000, wood: 30_000, stone: 30_000, iron: 15_000, food: 25_000 }
    );
    expect(Object.values(foundationCaravanCosts(2)).reduce((a, b) => a + b, 0)).toBe(140_000);
    expect(foundationCaravanCosts(3).gold).toBe(60_000);
    expect(foundationCaravanCosts(7).gold).toBe(303_800);
    expect(foundationCaravanCosts(8).gold).toBe(334_100);
    expect(foundationCaravanCosts(10).gold).toBe(404_300);
  });

  const basePlan = {
    resources: RICH,
    origin: { q: 0, r: 0 },
    target: { q: 20, r: 0 },
    existingCityCoords: [{ q: 0, r: 0 }],
    targetOccupied: false,
    // Destino y capital conocidos según la niebla (requisito anti-oráculo).
    knownCellIds: new Set(["0,0", "14,0", "20,0"]),
    now: Date.now(),
  };

  test("sin Nuevos Horizontes no hay caravana; con el nivel I sí", () => {
    const locked = createFoundationCaravanPlan({
      ...basePlan, completedTechnologyIds: [], citiesOwned: 1, caravansInTransit: 0,
    });
    expect(locked.success).toBe(false);
    const ok = createFoundationCaravanPlan({
      ...basePlan, completedTechnologyIds: ["nuevos_horizontes_1"], citiesOwned: 1, caravansInTransit: 0,
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      expect(ok.plan.cityNumber).toBe(2);
      expect(ok.plan.distance).toBe(20);
      expect(ok.plan.durationMs).toBeGreaterThan(0);
    }
  });

  test("límite de 10 ciudades y separación considerable", () => {
    const all = NUEVOS_HORIZONTES_TECHNOLOGIES.map((t) => t.id);
    const full = createFoundationCaravanPlan({
      ...basePlan, completedTechnologyIds: all, citiesOwned: 10, caravansInTransit: 0,
    });
    expect(full.success).toBe(false);
    const tooClose = createFoundationCaravanPlan({
      ...basePlan,
      completedTechnologyIds: all,
      citiesOwned: 1,
      caravansInTransit: 0,
      target: { q: EXPANSION.MIN_CITY_SEPARATION_HEX - 1, r: 0 },
    });
    expect(tooClose.success).toBe(false);
    const occupied = createFoundationCaravanPlan({
      ...basePlan, completedTechnologyIds: all, citiesOwned: 1, caravansInTransit: 0, targetOccupied: true,
    });
    expect(occupied.success).toBe(false);
  });

  test("API: crear caravana descuenta, viaja y funda la ciudad", async () => {
    const t = convexTest(schema, modules);
    const { asUser, kingdomId } = await foundKingdom(t, "u-caravan");
    await seedCompleted(t, kingdomId, ["nuevos_horizontes_1"]);
    await t.run(async (ctx) => {
      const kingdom = await ctx.db.get(kingdomId);
      await ctx.db.patch(kingdomId, { homeTerritoryId: "0,0" });
      expect(kingdom).toBeTruthy();
      const resources = await ctx.db.query("resources")
        .withIndex("by_kingdom", (q) => q.eq("kingdomId", kingdomId)).first();
      await ctx.db.patch(resources!._id, { ...RICH });
      await ctx.db.insert("territories", {
        cellId: "0,0", q: 0, r: 0, terrain: "llanura", ownerKingdomId: kingdomId, isHome: true,
      });
      // El destino debe estar explorado/conocido por el reino (niebla).
      await ctx.db.insert("exploredTerritories", {
        kingdomId, cellId: "20,0", discoveredAt: Date.now(),
      });
    });
    const stateBefore = await asUser.query(api.caravans.getFoundationState, { kingdomId });
    expect(stateBefore.citiesOwned).toBe(1);
    expect(stateBefore.maxCities).toBe(2);
    expect(stateBefore.nextCaravanCosts).toEqual(foundationCaravanCosts(2));

    const created = await asUser.mutation(api.caravans.createFoundationCaravan, {
      kingdomId, targetQ: 20, targetR: 0, cityName: "Nueva Esperanza",
    });
    expect(created.success).toBe(true);
    expect(created.cityNumber).toBe(2);

    // Segunda caravana sin nivel II: rechazada (la plaza está ocupada en ruta).
    await expect(asUser.mutation(api.caravans.createFoundationCaravan, {
      kingdomId, targetQ: -20, targetR: 0, cityName: "Otra Ciudad",
    })).rejects.toThrow(/Nuevos Horizontes/);

    await t.run(async (ctx) => {
      const caravan = await ctx.db.query("foundationCaravans").first();
      await ctx.db.patch(caravan!._id, { completesAt: Date.now() - 1000 });
    });
    const { internal } = await import("./_generated/api");
    const caravanId = await t.run(async (ctx) => (await ctx.db.query("foundationCaravans").first())!._id);
    const done = await t.mutation(internal.caravans.completeFoundationCaravan, { caravanId });
    expect(done.founded).toBe(true);
    const stateAfter = await asUser.query(api.caravans.getFoundationState, { kingdomId });
    expect(stateAfter.citiesOwned).toBe(2);
    expect(stateAfter.cities[0].name).toBe("Nueva Esperanza");
  });
});

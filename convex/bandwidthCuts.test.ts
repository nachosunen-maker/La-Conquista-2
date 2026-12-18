import { describe, expect, test } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { api } from "./_generated/api";

const modules = import.meta.glob("./**/*.ts");
const identity = (s: string) => ({ subject: s, tokenIdentifier: `bw|${s}`, name: s });

describe("Recortes de ancho de banda 2026-12-18", () => {
  test("mapa ligero: sin nulos/falsos ni ownerName/ownerColor por casilla", async () => {
    const t = convexTest(schema, modules);
    const user = t.withIdentity(identity("bw-user"));
    const kingdom = await user.mutation(api.economy.getOrInitializeKingdom, {
      name: "Reino BW",
      civilization: "japoneses",
      castleName: "Castillo BW",
      monarchName: "Monarca BW",
    });
    const map: any = await user.query(api.territories.getWorldMapCompact, { kingdomId: kingdom._id });
    expect(map.visibleCells.length).toBeGreaterThan(0);
    for (const cell of map.visibleCells) {
      expect(cell).not.toHaveProperty("ownerName");
      expect(cell).not.toHaveProperty("ownerColor");
      if ("canExplore" in cell) expect(cell.canExplore).toBe(true);
      if ("canConquer" in cell) expect(cell.canConquer).toBe(true);
      if ("spyExplored" in cell) expect(cell.spyExplored).toBe(true);
      if ("explorationPlan" in cell) expect(cell.explorationPlan).not.toBeNull();
      if ("expedition" in cell) expect(cell.expedition).not.toBeNull();
    }
    const home = map.visibleCells.find((c: any) => c.cellId === map.homeTerritoryId);
    expect(home?.state).toBe("owned");
    expect(home?.ownerKingdomId).toBe(kingdom._id);
  });

  test("getArmySummary ligero con espías y totales", async () => {
    const t = convexTest(schema, modules);
    const user = t.withIdentity(identity("bw-user-2"));
    const kingdom = await user.mutation(api.economy.getOrInitializeKingdom, {
      name: "Reino BW2",
      civilization: "romanos",
      castleName: "Castillo BW2",
      monarchName: "Monarca BW2",
    });
    const summary: any = await user.query(api.army.getArmySummary, { kingdomId: kingdom._id });
    expect(summary.spies.capacity).toBeGreaterThanOrEqual(0);
    expect(summary.spies.usable).toBeLessThanOrEqual(summary.spies.capacity);
    expect(typeof summary.army.totalActive).toBe("number");
    expect(Buffer.byteLength(JSON.stringify(summary))).toBeLessThan(1000);
  });
});

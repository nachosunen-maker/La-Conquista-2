import { describe, it, expect } from "vitest";
import { convexTest } from "convex-test";
import schema from "./schema";
import { api } from "./_generated/api";
import { MAP } from "./balanceConfig";
import { generateWorldCells, hexDistance, terrainForCell } from "./territoryRules";

describe("Ampliación del Mapa Mundial a Radio 100 (30.301 casillas)", () => {
  it("Fórmula matemática N = 1 + 3r(r+1) da exactamente 30.301 para r=100", () => {
    const r = 100;
    const formulaN = 1 + 3 * r * (r + 1);
    expect(formulaN).toBe(30301);
  });

  it("generateWorldCells(100) genera exactamente 30.301 celdas únicas", () => {
    const cells = generateWorldCells(100, MAP.WORLD_SEED);
    expect(cells).toHaveLength(30301);
    const ids = new Set(cells.map((c) => c.cellId));
    expect(ids.size).toBe(30301);

    // Todas las celdas cumplen hexDistance <= 100
    for (const cell of cells) {
      const dist = hexDistance(cell, { q: 0, r: 0 });
      expect(dist).toBeLessThanOrEqual(100);
    }
  });

  it("Los 331 hexágonos originales (radio 10) están contenidos en los 30.301 y conservan sus coordenadas", () => {
    const cells10 = generateWorldCells(10, MAP.WORLD_SEED);
    expect(cells10).toHaveLength(331);

    const cells50 = generateWorldCells(100, MAP.WORLD_SEED);
    const map50 = new Map(cells50.map((c) => [c.cellId, c]));

    for (const c10 of cells10) {
      const c50 = map50.get(c10.cellId);
      expect(c50).toBeDefined();
      expect(c50?.q).toBe(c10.q);
      expect(c50?.r).toBe(c10.r);
      expect(c50?.terrain).toBe(c10.terrain);
    }
  });
  it("Ampliación 2026-12-14: el terreno de todas las casillas de radio <= 50 no cambia (incluido el anillo de costa de radio 50)", () => {
    const before = generateWorldCells(MAP.PREVIOUS_RADIUS, MAP.WORLD_SEED);
    expect(before).toHaveLength(MAP.PREVIOUS_CELLS);
    let coastRing = 0;
    for (const cell of before) {
      expect(terrainForCell(cell.q, cell.r, MAP.WORLD_SEED, MAP.RADIUS)).toBe(cell.terrain);
      if (hexDistance(cell, { q: 0, r: 0 }) === MAP.PREVIOUS_RADIUS && cell.terrain === "costa") coastRing++;
    }
    expect(coastRing).toBeGreaterThan(0);
  });
});

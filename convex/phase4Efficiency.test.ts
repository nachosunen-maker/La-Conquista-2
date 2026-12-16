/**
 * [Fase 4 eficiencia 2026-12-16] Historial del Parlamento acotado
 * (activos + últimos 20 cerrados, «cargar más» de 20 en 20) y purga
 * de sesiones caducadas (solo authRefreshTokens expirados).
 */
import { describe, expect, test } from "vitest";
import { api, internal } from "./_generated/api";
import { createTestBackend } from "./test.setup";

const T0 = new Date("2026-12-16T10:00:00Z").getTime();
const identity = { subject: "user-a", tokenIdentifier: "test|user-a", issuer: "test" };

async function seedKingdoms(t: ReturnType<typeof createTestBackend>) {
  return t.run(async (ctx) => {
    const mine = await ctx.db.insert("kingdoms", { userId: "user-a", name: "Reino A" });
    const rival = await ctx.db.insert("kingdoms", { userId: "user-b", name: "Reino B" });
    return { mine, rival };
  });
}

describe("Fase 4: historial del Parlamento acotado", () => {
  test("activos siempre + últimos 20 cerrados; cargar más trae tandas sin duplicar", async () => {
    const t = createTestBackend();
    const { mine, rival } = await seedKingdoms(t);
    await t.run(async (ctx) => {
      for (let i = 0; i < 50; i++) {
        const challengeId = await ctx.db.insert("challenges", {
          challengerKingdomId: mine, targetKingdomId: rival, challengeType: "batalla",
          status: "RESOLVED", createdAt: T0 - 100_000 - i, expiresAt: T0,
        });
        await ctx.db.insert("Battle", {
          challengeId,
          attackerKingdomId: i % 2 ? mine : rival,
          defenderKingdomId: i % 2 ? rival : mine,
          resolvedAt: T0 + i * 1000,
          outcome: "victoria",
          crushingVictory: false,
          report: { outcome: "victoria", rounds: [], explanation: ["x".repeat(200)] },
        });
      }
      for (let i = 0; i < 100; i++) {
        await ctx.db.insert("challenges", {
          challengerKingdomId: i % 2 ? mine : rival,
          targetKingdomId: i % 2 ? rival : mine,
          challengeType: "batalla",
          status: i % 3 === 0 ? "REJECTED" : "RESOLVED",
          createdAt: T0 + i * 1000,
          expiresAt: T0 + i * 1000 + 1000,
          messages: [{ fromKingdomId: mine, messageId: "saludos", at: T0 + i * 1000 }],
        });
      }
      // Activos antiguos: deben venir siempre aunque sean viejos.
      await ctx.db.insert("challenges", {
        challengerKingdomId: rival, targetKingdomId: mine, challengeType: "batalla",
        status: "PENDING", createdAt: T0 - 10_000, expiresAt: T0 + 10_000,
      });
      await ctx.db.insert("challenges", {
        challengerKingdomId: mine, targetKingdomId: rival, challengeType: "batalla",
        status: "FROZEN", createdAt: T0 - 9_000, expiresAt: T0 + 10_000,
      });
    });
    const asUser = t.withIdentity(identity);

    const page1 = await asUser.query(api.parliament.getParliament, { kingdomId: mine });
    const closed1 = page1.challenges.filter((c) => !["PENDING", "ACCEPTED", "FROZEN"].includes(c.status));
    expect(page1.challenges.filter((c) => c.status === "PENDING")).toHaveLength(1);
    expect(page1.challenges.filter((c) => c.status === "FROZEN")).toHaveLength(1);
    expect(page1.badgeCount).toBe(1);
    expect(closed1).toHaveLength(20);
    expect(page1.hasMoreClosedChallenges).toBe(true);
    // Los 20 cerrados son los más recientes.
    expect(Math.min(...closed1.map((c) => c.createdAt))).toBe(T0 + 80 * 1000);

    const page2 = await asUser.query(api.parliament.getParliament, { kingdomId: mine, closedLimit: 40 });
    const closed2 = page2.challenges.filter((c) => !["PENDING", "ACCEPTED", "FROZEN"].includes(c.status));
    expect(closed2).toHaveLength(40);
    const ids2 = new Set(closed2.map((c) => c._id));
    expect(ids2.size).toBe(40);
    for (const c of closed1) expect(ids2.has(c._id)).toBe(true);

    const all = await asUser.query(api.parliament.getParliament, { kingdomId: mine, closedLimit: 1000 });
    expect(all.hasMoreClosedChallenges).toBe(false);
    expect(all.challenges).toHaveLength(152);

    const battles1 = await asUser.query(api.parliament.getBattles, { kingdomId: mine });
    expect(battles1.battles).toHaveLength(20);
    expect(battles1.hasMoreBattles).toBe(true);
    expect(battles1.battles[0].resolvedAt).toBe(T0 + 49 * 1000);
    const battlesAll = await asUser.query(api.parliament.getBattles, { kingdomId: mine, limit: 1000 });
    expect(battlesAll.battles).toHaveLength(50);
    expect(battlesAll.hasMoreBattles).toBe(false);

    // Medición: respuesta acotada frente a historial completo.
    const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;
    console.log(
      `[fase4] getParliament 20 cerrados: ${bytes(page1)} B · completo: ${bytes(all)} B · ` +
      `getBattles 20: ${bytes(battles1)} B · completo: ${bytes(battlesAll)} B`
    );
    expect(bytes(page1)).toBeLessThan(bytes(all));
    expect(bytes(battles1)).toBeLessThan(bytes(battlesAll));
  });

  test("un ajeno sigue sin poder leer el historial", async () => {
    const t = createTestBackend();
    const { mine } = await seedKingdoms(t);
    const stranger = t.withIdentity({ subject: "user-z", tokenIdentifier: "test|user-z", issuer: "test" });
    await expect(stranger.query(api.parliament.getParliament, { kingdomId: mine })).rejects.toThrow(/No autorizado/);
    await expect(stranger.query(api.parliament.getBattles, { kingdomId: mine })).rejects.toThrow(/No autorizado/);
  });
});

describe("Fase 4: purga de sesiones caducadas", () => {
  async function seedTokens(t: ReturnType<typeof createTestBackend>, expired: number, valid: number) {
    return t.run(async (ctx) => {
      const userId = await ctx.db.insert("users", {});
      const sessionId = await ctx.db.insert("authSessions", { userId, expirationTime: T0 + 86_400_000 });
      const expiredIds = [];
      for (let i = 0; i < expired; i++) {
        expiredIds.push(await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: T0 - 1000 - i }));
      }
      const validIds = [];
      for (let i = 0; i < valid; i++) {
        validIds.push(await ctx.db.insert("authRefreshTokens", { sessionId, expirationTime: T0 + 1000 + i }));
      }
      return { expiredIds, validIds, sessionId };
    });
  }

  test("borra solo caducados, nunca vigentes ni la sesión", async () => {
    const t = createTestBackend();
    const { expiredIds, validIds, sessionId } = await seedTokens(t, 5, 3);
    const result = await t.mutation(internal.sessionCleanup.purgeExpiredRefreshTokens, { now: T0 });
    expect(result).toEqual({ deleted: 5, hasMore: false });
    await t.run(async (ctx) => {
      for (const id of expiredIds) expect(await ctx.db.get(id)).toBeNull();
      for (const id of validIds) expect(await ctx.db.get(id)).not.toBeNull();
      expect(await ctx.db.get(sessionId)).not.toBeNull();
    });
  });

  test("lote acotado respeta el máximo y se reprograma hasta vaciar", async () => {
    const t = createTestBackend();
    const { expiredIds, validIds } = await seedTokens(t, 5, 1);
    const result = await t.mutation(internal.sessionCleanup.purgeExpiredRefreshTokens, { now: T0, batchSize: 2 });
    expect(result.deleted).toBe(2);
    expect(result.hasMore).toBe(true);
    await t.finishAllScheduledFunctions(() => {});
    await t.run(async (ctx) => {
      for (const id of expiredIds) expect(await ctx.db.get(id)).toBeNull();
      for (const id of validIds) expect(await ctx.db.get(id)).not.toBeNull();
    });
  });

  test("sin tokens no falla", async () => {
    const t = createTestBackend();
    const result = await t.mutation(internal.sessionCleanup.purgeExpiredRefreshTokens, { now: T0 });
    expect(result).toEqual({ deleted: 0, hasMore: false });
  });
});

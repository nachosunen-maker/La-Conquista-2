/**
 * [Fase 4 eficiencia 2026-12-16] Purga de sesiones caducadas.
 *
 * Decisión de Nacho: limpiar SOLO sesiones caducadas. Esta mutación interna
 * borra únicamente documentos de `authRefreshTokens` (@convex-dev/auth) cuyo
 * `expirationTime` ya pasó. Un token caducado ya es inválido para la librería
 * (refreshTokenIfValid lo rechaza por caducidad antes que cualquier otro
 * uso, incluido ser padre del token activo), así que borrarlo no cierra
 * ninguna sesión viva ni cambia el comportamiento de acceso.
 *
 * NO toca: tokens vigentes, `authSessions`, cuentas, ni ninguna tabla del
 * juego (marchas, mercado e historia de la partida quedan intactos).
 *
 * Lotes acotados: máximo 500 borrados por ejecución; si quedan más
 * caducados, se reprograma a sí misma hasta vaciar. La programa a diario
 * convex/crons.ts.
 */
import { internal } from "./_generated/api";
import { internalMutation } from "./_generated/server";
import { v } from "convex/values";

export const EXPIRED_TOKEN_BATCH = 500;

export const purgeExpiredRefreshTokens = internalMutation({
  args: {
    // Solo para tests: instante de referencia y tamaño de lote.
    now: v.optional(v.number()),
    batchSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const batchSize = Math.min(
      EXPIRED_TOKEN_BATCH,
      Math.max(1, Math.floor(args.batchSize ?? EXPIRED_TOKEN_BATCH))
    );
    // Sin índice por expirationTime en authTables: el filtro recorre la
    // tabla (miles de documentos, una vez al día) y take() acota el lote.
    const expired = await ctx.db
      .query("authRefreshTokens")
      .filter((q) => q.lt(q.field("expirationTime"), now))
      .take(batchSize);
    for (const token of expired) {
      await ctx.db.delete(token._id);
    }
    let hasMore = false;
    if (expired.length === batchSize) {
      const next = await ctx.db
        .query("authRefreshTokens")
        .filter((q) => q.lt(q.field("expirationTime"), now))
        .first();
      hasMore = next !== null;
      if (hasMore) {
        await ctx.scheduler.runAfter(0, internal.sessionCleanup.purgeExpiredRefreshTokens, {
          now,
          batchSize,
        });
      }
    }
    return { deleted: expired.length, hasMore };
  },
});

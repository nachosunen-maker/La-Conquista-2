/**
 * Tareas programadas de La Conquista.
 *
 * [Fase 4 eficiencia 2026-12-16] Purga diaria de sesiones caducadas
 * (solo authRefreshTokens con expirationTime pasado; ver sessionCleanup.ts).
 * 04:30 UTC ≈ 05:30/06:30 en España, hora tranquila.
 */
import { cronJobs } from "convex/server";
import { internal } from "./_generated/api";

const crons = cronJobs();

crons.daily(
  "purge expired refresh tokens",
  { hourUTC: 4, minuteUTC: 30 },
  internal.sessionCleanup.purgeExpiredRefreshTokens,
  {}
);

export default crons;

/**
 * LA CONQUISTA — INVESTIGACIÓN (Bloque C, D-16 a D-21)
 * Catálogo global inmutable (balanceConfig.TECHNOLOGIES) y progreso por reino
 * en technologyProgress con estado researching | completed.
 */
import { internal } from "./_generated/api";
import { internalMutation, mutation, query, type MutationCtx } from "./_generated/server";
import type { Id } from "./_generated/dataModel";
import { v, ConvexError } from "convex/values";
import { recordMissionEvent } from "./missions";
import { isKingdomOwner } from "./kingdomAccess";
import { settleRelationalKingdomEconomy } from "./economy";
import { requireOwner } from "./buildings";
import { validateBuildingCollection } from "./buildingRules";
import {
  calculateResearchCancellationRefund,
  computeResearchDuration,
  computeTechnologyModifiers,
  createResearchPlan,
  evaluateTechnologyStatus,
  expansionLevelCompleted,
  FULL_TECHNOLOGIES,
  filterVisibleTechnologies,
  getTechnology,
  isSecretTechnology,
  isSecretTreeUnlocked,
  maxCitiesUnlocked,
  normalizeTechnologyId,
  researchProgress,
  researchSlots,
  type ResearchQueueEntry,
} from "./technologyRules";
import { getCivilizationPassive } from "./civilizationRules";

import type { ResourceType } from "./economyCalculations";

async function readProgress(ctx: { db: any }, kingdomId: Id<"kingdoms">) {
  return ctx.db
    .query("technologyProgress")
    .withIndex("by_kingdom", (q: any) => q.eq("kingdomId", kingdomId))
    .collect() as Promise<any[]>;
}

export const getTechnologies = query({
  args: { kingdomId: v.id("kingdoms") },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    const kingdom = await ctx.db.get(args.kingdomId);
    if (!kingdom) throw new Error("Reino no encontrado.");
    const isDemoRead = kingdom.userId === "guest_g9ai8cz";
    if (!isDemoRead && !isKingdomOwner(kingdom.userId, identity?.subject)) {
      throw new Error("No autorizado: solo puede consultar su propio reino.");
    }
    const [progress, buildings] = await Promise.all([
      readProgress(ctx, args.kingdomId),
      ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", args.kingdomId)).collect(),
    ]);
    const collection = validateBuildingCollection(buildings);
    const buildingLevels = collection.success ? collection.levels : {};
    const completedIds = new Set<string>(
      progress
        .filter((doc) => doc.status === "completed" && typeof doc.technologyId === "string")
        .map((doc) => normalizeTechnologyId(doc.technologyId))
    );
    const researching = progress.filter((doc) => doc.status === "researching" && typeof doc.technologyId === "string");
    const researchingIds = new Set<string>(researching.map((doc) => normalizeTechnologyId(doc.technologyId)));
    const serverTimeMs = Date.now();
    const slots = researchSlots(buildingLevels.universidad ?? 0);
    const techModifiers = computeTechnologyModifiers([...completedIds]);
    const civPassive = getCivilizationPassive(kingdom.civilization);
    const civMultiplier = typeof civPassive.researchDurationMultiplier === "number" ? civPassive.researchDurationMultiplier : 1.0;

    const secretUnlocked = isSecretTreeUnlocked(completedIds, kingdom.civilization);
    return {
      serverTimeMs,
      // [2026-12-14] Solo se anuncia el endgame cuando ya está desbloqueado.
      advancedResearchUnlocked: secretUnlocked,
      expansion: {
        nuevosHorizontesLevel: expansionLevelCompleted([...completedIds]),
        maxCities: maxCitiesUnlocked([...completedIds]),
      },
      writable: isKingdomOwner(kingdom.userId, identity?.subject),
      slots,
      slotsFree: Math.max(0, slots - researching.length),
      modifiers: techModifiers,
      researching: researching
        .filter((doc) => {
          const tech = getTechnology(normalizeTechnologyId(doc.technologyId));
          return secretUnlocked || !tech || !isSecretTechnology(tech);
        })
        .map((doc) => {
        const canonicalId = normalizeTechnologyId(doc.technologyId);
        return {
          ...doc,
          technologyId: canonicalId,
          name: getTechnology(canonicalId)?.name ?? doc.technologyId,
          progressPercent: typeof doc.startedAt === "number" && typeof doc.durationMs === "number"
            ? researchProgress(doc as ResearchQueueEntry, serverTimeMs)
            : null,
          completesAt: typeof doc.startedAt === "number" && typeof doc.durationMs === "number"
            ? doc.startedAt + doc.durationMs
            : null,
        };
      }),
      // [2026-12-16 Eficiencia fase 2] El catálogo visible estático ya no
      // viaja en cada respuesta (71 KB): el cliente lo lee de balanceConfig
      // y fusiona estos estados por id. Las entradas completas del árbol
      // secreto SOLO salen del servidor cuando está desbloqueado, como
      // antes; antes del desbloqueo no viaja ni un id secreto.
      civilization: kingdom.civilization ?? null,
      catalogStates: filterVisibleTechnologies(FULL_TECHNOLOGIES, kingdom.civilization, completedIds)
        .map((technology) => {
          const evaluation = evaluateTechnologyStatus({
            technology,
            completedIds,
            researchingIds,
            buildingLevels,
            kingdomCivilization: kingdom.civilization,
          });
          const baseDuration = typeof technology.durationSeconds === "number" ? technology.durationSeconds : 60;
          const { durationSeconds: bonifiedDurationSeconds } = computeResearchDuration(
            baseDuration,
            techModifiers.researchDuration,
            civMultiplier
          );

          return {
            id: technology.id,
            status: evaluation.status,
            blockers: evaluation.blockers,
            bonifiedDurationSeconds,
          };
        }),
      advancedCatalog: secretUnlocked
        ? filterVisibleTechnologies(FULL_TECHNOLOGIES, kingdom.civilization, completedIds)
            .filter((technology) => isSecretTechnology(technology))
            .map((technology) => {
              const evaluation = evaluateTechnologyStatus({
                technology,
                completedIds,
                researchingIds,
                buildingLevels,
                kingdomCivilization: kingdom.civilization,
              });
              const baseDuration = typeof technology.durationSeconds === "number" ? technology.durationSeconds : 60;
              const { durationSeconds: bonifiedDurationSeconds } = computeResearchDuration(
                baseDuration,
                techModifiers.researchDuration,
                civMultiplier
              );
              return {
                ...technology,
                status: evaluation.status,
                blockers: evaluation.blockers,
                bonifiedDurationSeconds,
              };
            })
        : [],
    };
  },
});

export const researchTechnology = mutation({
  args: { kingdomId: v.id("kingdoms"), techType: v.string() },
  handler: async (ctx, args) => {
    const { kingdom, userId } = await requireOwner(ctx, args.kingdomId);
    
    // Captura de estado previo para diagnóstico
    console.log(`[CONVEX M(technologies:researchTechnology)] Inicio: Reino ${args.kingdomId}, Tecnología ${args.techType}`);
    
    try {
      const now = Date.now();
      const settled = await settleRelationalKingdomEconomy(ctx, kingdom, userId, now);
      const [progress, buildings] = await Promise.all([
        readProgress(ctx, args.kingdomId),
        ctx.db.query("buildings").withIndex("by_kingdom", (q) => q.eq("kingdomId", args.kingdomId)).collect(),
      ]);
      const collection = validateBuildingCollection(buildings);
      if (!collection.success) throw new ConvexError(collection.error);
      const planResult = createResearchPlan({
        technologyId: args.techType,
        resources: settled.settledResources,
        completedIds: progress.filter((doc) => doc.status === "completed").map((doc) => doc.technologyId),
        activeResearch: progress.filter((doc) => doc.status === "researching") as ResearchQueueEntry[],
        buildingLevels: collection.levels,
        now,
        kingdomCivilization: kingdom.civilization,
      });
      if (!planResult.success) throw new ConvexError(planResult.error);
      const plan = planResult.plan;
      const nextResources: Record<ResourceType, number> = { ...settled.settledResources };
      for (const [resource, cost] of Object.entries(plan.costs) as [ResourceType, number][]) {
        nextResources[resource] -= cost;
      }
      await ctx.db.patch(settled.resources._id, nextResources);
      const progressId = await ctx.db.insert("technologyProgress", {
        kingdomId: args.kingdomId,
        technologyId: plan.technologyId,
        status: "researching",
        startedAt: plan.startedAt,
        durationMs: plan.durationMs,
        costs: plan.costs,
      });
      await ctx.scheduler.runAt(plan.completesAt, internal.technologies.completeResearch, { progressId });
      await recordMissionEvent(ctx, args.kingdomId, "researchStarted", 1);
      return { success: true, progressId, ...plan };
    } catch (err: any) {
      console.error(`[CONVEX M(technologies:researchTechnology)] ERROR en Reino ${args.kingdomId}:`, {
        message: err.message,
        stack: err.stack,
        techType: args.techType,
        kingdomName: kingdom.name,
        civilization: kingdom.civilization,
      });
      throw err;
    }
  },
});

export const cancelResearch = mutation({
  args: { kingdomId: v.id("kingdoms"), progressId: v.id("technologyProgress") },
  handler: async (ctx, args) => {
    const { kingdom, userId } = await requireOwner(ctx, args.kingdomId);
    const doc = await ctx.db.get(args.progressId);
    if (!doc || doc.kingdomId !== args.kingdomId) throw new ConvexError("La investigación no existe en este reino.");
    if (doc.status !== "researching") throw new ConvexError("Solo se puede cancelar una investigación en curso.");
    const now = Date.now();
    const settled = await settleRelationalKingdomEconomy(ctx, kingdom, userId, now);
    const refundResult = calculateResearchCancellationRefund({ entry: doc as ResearchQueueEntry, serverTimeMs: now });
    if (!refundResult.success) throw new ConvexError(refundResult.error);
    const nextResources: Record<ResourceType, number> = { ...settled.settledResources };
    for (const [resource, amount] of Object.entries(refundResult.refund) as [ResourceType, number][]) {
      nextResources[resource] += amount;
    }
    await ctx.db.patch(settled.resources._id, nextResources);
    await ctx.db.delete(args.progressId);
    return { success: true, refund: refundResult.refund };
  },
});

async function finalizeResearch(ctx: MutationCtx, doc: any, now: number, evaluateMissionsNow: boolean = true): Promise<boolean> {
  if (doc.status !== "researching") return false;
  if (typeof doc.startedAt !== "number" || typeof doc.durationMs !== "number") return false;
  if (researchProgress(doc as ResearchQueueEntry, now) !== 100) return false;
  // Idempotencia: si ya existe un documento completado de la misma tecnología (incluyendo alias heredados), se elimina el duplicado.
  const canonicalId = typeof doc.technologyId === "string" ? normalizeTechnologyId(doc.technologyId) : doc.technologyId;
  const siblings = await readProgress(ctx, doc.kingdomId);
  const alreadyCompleted = siblings.some(
    (other) =>
      other._id !== doc._id &&
      typeof other.technologyId === "string" &&
      normalizeTechnologyId(other.technologyId) === canonicalId &&
      other.status === "completed"
  );
  if (alreadyCompleted) {
    await ctx.db.delete(doc._id);
    return true;
  }
  await ctx.db.patch(doc._id, {
    status: "completed",
    completedAt: now,
    ...(canonicalId && canonicalId !== doc.technologyId ? { technologyId: canonicalId } : {}),
  });
  await recordMissionEvent(ctx, doc.kingdomId, "researchCompleted", 1, evaluateMissionsNow);
  return true;
}

export const completeResearch = internalMutation({
  args: { progressId: v.id("technologyProgress") },
  handler: async (ctx, args) => {
    const doc = await ctx.db.get(args.progressId);
    if (!doc) return { success: true, completed: false };
    if (doc.status === "completed") return { success: true, completed: true };
    const completed = await finalizeResearch(ctx, doc, Date.now());
    if (!completed) throw new Error("La investigación aún no ha alcanzado su tiempo de finalización.");
    return { success: true, completed: true, technologyId: doc.technologyId };
  },
});

/** Salvaguarda: completa las investigaciones vencidas de un reino en la misma transacción. */
export async function completeDueResearch(ctx: MutationCtx, kingdomId: Id<"kingdoms">, now: number): Promise<number> {
  const progress = await readProgress(ctx, kingdomId);
  let completed = 0;
  for (const doc of progress) {
    if (await finalizeResearch(ctx, doc, now, false)) completed += 1;
  }
  return completed;
}

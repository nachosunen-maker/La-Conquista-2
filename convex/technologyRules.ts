/**
 * LA CONQUISTA — REGLAS PURAS DE TECNOLOGÍAS (Bloque C, D-16 a D-21)
 * Catálogo inmutable (balanceConfig.TECHNOLOGIES) separado del progreso por reino.
 * Las funciones puras no acceden a Convex; readCompletedTechnologyIds es el único
 * lector de base de datos y se mantiene aquí para que construcción, entrenamiento
 * y economía obtengan los modificadores desde una sola ruta.
 */
import type { ResourceType } from "./economyCalculations";
import {
  BASE_TECHNOLOGIES,
  EXPANSION,
  PARLIAMENT,
  RESEARCH,
  RESEARCH_SLOTS_BY_UNIVERSITY,
  TECHNOLOGIES,
  TECH_EFFECT_CAPS,
  resourceNameSpanish,
  type TechnologyBalance,
  type TechnologyEffectKey,
  LEGACY_TECHNOLOGY_IDS,
} from "./balanceConfig";
import { BUILDING_RULES } from "./buildingRules";
import { SECRET_TECHNOLOGIES } from "./secretCatalog";
import {
  computeTechnologyModifiers as computeVisibleTechnologyModifiers,
  type TechnologyModifiers,
} from "./technologyModifiers";

export type { TechnologyModifiers };

/** Modificadores con catálogo completo (incluye secretas). Solo servidor. */
export function computeTechnologyModifiers(completedIds: ReadonlyArray<string>): TechnologyModifiers {
  return computeVisibleTechnologyModifiers(completedIds, SECRET_TECHNOLOGIES);
}
import {
  getCivilizationPassive,
  validateCivilizationTechAccess,
} from "./civilizationRules";

export type TechnologyStatus = "locked" | "available" | "researching" | "completed";

/** Catálogo completo solo-servidor: visible + Nuevos Horizontes + secretas. */
export const FULL_TECHNOLOGIES: readonly TechnologyBalance[] = [...TECHNOLOGIES, ...SECRET_TECHNOLOGIES];

export const TECHNOLOGY_CATALOG: Readonly<Record<string, TechnologyBalance>> = Object.fromEntries(
  FULL_TECHNOLOGIES.map((technology) => [technology.id, technology])
);

/** Traduce identificadores de tecnología antiguos (civilizaciones renombradas) al vigente. */
export function normalizeTechnologyId(id: string): string {
  return LEGACY_TECHNOLOGY_IDS[id] ?? id;
}

export function getTechnology(id: string): TechnologyBalance | null {
  return TECHNOLOGY_CATALOG[normalizeTechnologyId(id)] ?? null;
}

export interface ResearchQueueEntry {
  technologyId: string;
  startedAt: number;
  durationMs: number;
  costs: Partial<Record<ResourceType, number>>;
}

/**
 * [DECISIÓN 17-10-2026, M-03 opción B] Ranuras de investigación por nivel de Universidad
 * (nivel 1 = 1, nivel 3 = 2, nivel 5 = 3). Sustituye a los supervisores formados de P25
 * hasta que exista esa mecánica; el máximo sigue siendo RESEARCH.MAX_SLOTS.
 */
export function researchSlots(universityLevel: number = 0): number {
  const level = Number.isInteger(universityLevel) && universityLevel > 0 ? universityLevel : 0;
  if (level === 0) return 0;
  let slots = 0;
  for (const row of RESEARCH_SLOTS_BY_UNIVERSITY) if (level >= row.minLevel) slots = row.slots;
  return Math.min(RESEARCH.MAX_SLOTS, Math.max(RESEARCH.BASE_SLOTS, slots));
}

/** Calcula duración final de investigación estabilizando ruido IEEE-754 y unificando segundos y milisegundos. */
export function computeResearchDuration(
  baseDurationSeconds: number,
  techResearchDurationMultiplier: number = 1,
  civResearchDurationMultiplier: number = 1
): { durationSeconds: number; durationMs: number } {
  const base = Number.isFinite(baseDurationSeconds) && baseDurationSeconds > 0 ? baseDurationSeconds : 60;
  const techMul = Number.isFinite(techResearchDurationMultiplier) && techResearchDurationMultiplier > 0
    ? techResearchDurationMultiplier
    : 1;
  const civMul = Number.isFinite(civResearchDurationMultiplier) && civResearchDurationMultiplier > 0
    ? civResearchDurationMultiplier
    : 1;
  const combinedMultiplier = Math.round(techMul * civMul * 1e9) / 1e9;
  const rawSeconds = Math.round(base * combinedMultiplier * 1e9) / 1e9;
  const durationSeconds = Math.max(1, Math.ceil(rawSeconds));
  return { durationSeconds, durationMs: durationSeconds * 1000 };
}

/** Determina si una tecnología debe ser visible e investigable para la civilización del reino (independiente de la rama). */
export function isTechnologyVisibleForCivilization(
  technology: Pick<TechnologyBalance, "civilizationRequirement">,
  kingdomCivilization?: string | null
): boolean {
  return validateCivilizationTechAccess(technology.civilizationRequirement, kingdomCivilization).allowed;
}

/** Filtra el catálogo tecnológico dejando visibles únicamente las tecnologías universales y las de la civilización del reino. */
export function filterVisibleTechnologiesForCivilization(
  catalog: ReadonlyArray<TechnologyBalance>,
  kingdomCivilization?: string | null
): TechnologyBalance[] {
  return catalog.filter((technology) => isTechnologyVisibleForCivilization(technology, kingdomCivilization));
}

/** [2026-12-14] ¿Es una investigación secreta de endgame? */
export function isSecretTechnology(technology: Pick<TechnologyBalance, "secret">): boolean {
  return technology.secret === true;
}

/** [2026-12-14] ¿Es un nivel de Nuevos Horizontes (expansión de ciudades)? */
export function isExpansionTechnology(technology: Pick<TechnologyBalance, "expansionLevel">): boolean {
  return typeof technology.expansionLevel === "number";
}

/**
 * [2026-12-14] Árbol visible original de un jugador: 107 genéricas + 7 de su
 * civilización = 114. Nuevos Horizontes y el árbol secreto NO forman parte.
 */
export function baseVisibleTechnologiesForCivilization(
  kingdomCivilization?: string | null
): TechnologyBalance[] {
  return filterVisibleTechnologiesForCivilization(BASE_TECHNOLOGIES, kingdomCivilization);
}

/**
 * [2026-12-14] El árbol secreto se revela solo al completar las 114 visibles.
 * Nuevos Horizontes no cuenta para el desbloqueo (decisión documentada).
 */
export function isSecretTreeUnlocked(
  completedIds: ReadonlyArray<string> | ReadonlySet<string>,
  kingdomCivilization?: string | null
): boolean {
  const completed = new Set(Array.from(completedIds, (id) => normalizeTechnologyId(id)));
  return baseVisibleTechnologiesForCivilization(kingdomCivilization).every((technology) =>
    completed.has(technology.id)
  );
}

/**
 * [2026-12-14] Catálogo que puede salir por la API: civilización propia y,
 * solo si el árbol secreto está desbloqueado, también las secretas. Antes del
 * desbloqueo no se filtra ni la existencia de las secretas.
 */
export function filterVisibleTechnologies(
  catalog: ReadonlyArray<TechnologyBalance>,
  kingdomCivilization: string | null | undefined,
  completedIds: ReadonlyArray<string> | ReadonlySet<string>
): TechnologyBalance[] {
  const secretUnlocked = isSecretTreeUnlocked(completedIds, kingdomCivilization);
  return catalog.filter(
    (technology) =>
      isTechnologyVisibleForCivilization(technology, kingdomCivilization) &&
      (secretUnlocked || !isSecretTechnology(technology))
  );
}

/** [2026-12-14] Nivel de Nuevos Horizontes completado (0-9) y ciudades totales desbloqueadas. */
export function expansionLevelCompleted(completedIds: ReadonlyArray<string>): number {
  let level = 0;
  for (const rawId of completedIds) {
    const technology = TECHNOLOGY_CATALOG[normalizeTechnologyId(rawId)];
    if (technology && typeof technology.expansionLevel === "number") {
      level = Math.max(level, technology.expansionLevel);
    }
  }
  return Math.min(EXPANSION.MAX_CITIES - 1, level);
}

export function maxCitiesUnlocked(completedIds: ReadonlyArray<string>): number {
  return Math.min(EXPANSION.MAX_CITIES, 1 + expansionLevelCompleted(completedIds));
}

/** Consulta individual de tecnología respetando el aislamiento estricto por civilización. */
export function getVisibleTechnologyForCivilization(
  id: string,
  kingdomCivilization?: string | null
): TechnologyBalance | null {
  const technology = getTechnology(id);
  if (!technology) return null;
  return isTechnologyVisibleForCivilization(technology, kingdomCivilization) ? technology : null;
}

/** Calcula el coste en oro de un informe de espionaje aplicando la reducción tecnológica acumulada. */
export function calculateEspionageCost(espionageLevel: number, espionageCostReduction: number = 0): number {
  const level = Math.max(1, Math.min(TECH_EFFECT_CAPS.espionageAccuracyMax, Math.floor(espionageLevel || 1)));
  const baseCost = PARLIAMENT.ESPIONAGE.costByLevel[level] ?? PARLIAMENT.ESPIONAGE.costByLevel[1];
  const safeReduction = Number.isFinite(espionageCostReduction)
    ? Math.max(0, Math.min(TECH_EFFECT_CAPS.espionageCost, espionageCostReduction))
    : 0;
  return Math.max(1, Math.round(baseCost * (1 - safeReduction)));
}

export function getConstructionDurationModifier(completedIds: ReadonlyArray<string>): number {
  return computeTechnologyModifiers(completedIds).constructionDuration;
}

/** Estado de una tecnología para un reino según progreso persistido, edificios, requisitos y civilización. */
export function evaluateTechnologyStatus(input: {
  technology: TechnologyBalance;
  completedIds: ReadonlySet<string>;
  researchingIds: ReadonlySet<string>;
  buildingLevels: Readonly<Record<string, number>>;
  kingdomCivilization?: string | null;
}): { status: TechnologyStatus; blockers: string[] } {
  const { technology, buildingLevels, kingdomCivilization } = input;
  const completedIds = new Set(Array.from(input.completedIds, (id) => normalizeTechnologyId(id)));
  const researchingIds = new Set(Array.from(input.researchingIds, (id) => normalizeTechnologyId(id)));
  const techId = normalizeTechnologyId(technology.id);
  if (isSecretTechnology(technology) && !isSecretTreeUnlocked(completedIds, kingdomCivilization)) {
    return { status: "locked", blockers: ["No disponible"] };
  }
  if (completedIds.has(techId)) return { status: "completed", blockers: [] };
  if (researchingIds.has(techId)) return { status: "researching", blockers: [] };
  const blockers: string[] = [];

  // Validación de civilización exclusiva (P62)
  if (technology.civilizationRequirement) {
    const access = validateCivilizationTechAccess(technology.civilizationRequirement, kingdomCivilization);
    if (!access.allowed) {
      blockers.push(access.error ?? `Exclusiva de la civilización: ${technology.civilizationRequirement}`);
    }
  }

  if ((buildingLevels.universidad ?? 0) < technology.universityLevel) {
    blockers.push(`Universidad nivel ${technology.universityLevel}`);
  }

  // Comprobar requisitos de edificios (Castillo, y edificios extra)
  for (const [buildingType, reqLevel] of Object.entries(technology.buildingRequirements)) {
    if (buildingType === "universidad" && reqLevel <= technology.universityLevel) {
      continue;
    }
    const current = buildingLevels[buildingType] ?? 0;
    if (current < reqLevel) {
      const label = BUILDING_RULES[buildingType]?.label ?? buildingType;
      blockers.push(`${label} nivel ${reqLevel}`);
    }
  }

  for (const rawRequiredId of technology.technologyRequirements) {
    const requiredId = normalizeTechnologyId(rawRequiredId);
    if (!completedIds.has(requiredId)) {
      blockers.push(`Requiere ${TECHNOLOGY_CATALOG[requiredId]?.name ?? rawRequiredId}`);
    }
  }
  return { status: blockers.length === 0 ? "available" : "locked", blockers };
}

export interface ResearchPlan {
  technologyId: string;
  startedAt: number;
  durationMs: number;
  completesAt: number;
  costs: Partial<Record<ResourceType, number>>;
}

export function createResearchPlan(input: {
  technologyId: string;
  resources: Record<ResourceType, number>;
  completedIds: ReadonlyArray<string>;
  activeResearch: ReadonlyArray<ResearchQueueEntry>;
  buildingLevels: Readonly<Record<string, number>>;
  now: number;
  kingdomCivilization?: string | null;
}): { success: true; plan: ResearchPlan } | { success: false; error: string } {
  const technology = TECHNOLOGY_CATALOG[normalizeTechnologyId(input.technologyId)];
  if (!technology) return { success: false, error: `La tecnología '${input.technologyId}' no existe en el catálogo.` };
  if (!Number.isFinite(input.now) || input.now < 0) return { success: false, error: "Marca temporal inválida." };

  const normalizedCompletedIds = input.completedIds.map((id) => normalizeTechnologyId(id));
  // [2026-12-14] Sin desbloqueo, una secreta ni existe a efectos de la API:
  // error genérico, sin nombre ni pista de su existencia.
  if (isSecretTechnology(technology) && !isSecretTreeUnlocked(normalizedCompletedIds, input.kingdomCivilization)) {
    return { success: false, error: "Esa investigación no está disponible." };
  }
  const completedIds = new Set(normalizedCompletedIds);
  const researchingIds = new Set(input.activeResearch.map((entry) => normalizeTechnologyId(entry.technologyId)));
  if (input.activeResearch.some((entry) =>
    !entry.technologyId || !Number.isFinite(entry.startedAt) || !Number.isFinite(entry.durationMs) || entry.durationMs <= 0
  )) {
    return { success: false, error: "La cola de investigación contiene una entrada incompleta; requiere conciliación." };
  }
  const slots = researchSlots(input.buildingLevels.universidad ?? 0);
  if (input.activeResearch.length >= slots) {
    return { success: false, error: `No hay ranuras de investigación libres (${slots} con Universidad nivel ${input.buildingLevels.universidad ?? 0}).` };
  }
  const evaluation = evaluateTechnologyStatus({
    technology,
    completedIds,
    researchingIds,
    buildingLevels: input.buildingLevels,
    kingdomCivilization: input.kingdomCivilization,
  });
  if (evaluation.status === "completed") return { success: false, error: `'${technology.name}' ya está investigada.` };
  if (evaluation.status === "researching") return { success: false, error: `'${technology.name}' ya se está investigando.` };
  if (evaluation.status === "locked") return { success: false, error: `Bloqueada: ${evaluation.blockers.join("; ")}.` };

  const costs: Partial<Record<ResourceType, number>> = {};
  for (const resource of ["gold", "wood", "stone", "iron", "food"] as const) {
    const cost = technology.costs[resource];
    const balance = input.resources[resource];
    if (!Number.isFinite(cost) || cost < 0 || !Number.isFinite(balance) || balance < 0) {
      return { success: false, error: `Coste o saldo inválido para '${resource}'.` };
    }
    if (cost > 0) {
      if (balance < cost) {
        return { success: false, error: `Recursos insuficientes: ${resourceNameSpanish(resource)} requiere ${cost} y hay ${Math.floor(balance)}.` };
      }
      costs[resource] = cost;
    }
  }

  const techModifiers = computeTechnologyModifiers(normalizedCompletedIds);
  const civPassive = getCivilizationPassive(input.kingdomCivilization);
  const { durationMs } = computeResearchDuration(
    technology.durationSeconds,
    techModifiers.researchDuration,
    civPassive.researchDurationMultiplier
  );

  return {
    success: true,
    plan: { technologyId: technology.id, startedAt: input.now, durationMs, completesAt: input.now + durationMs, costs },
  };
}

export function researchProgress(entry: Pick<ResearchQueueEntry, "startedAt" | "durationMs">, serverTimeMs: number): number | null {
  if (!Number.isFinite(entry.startedAt) || !Number.isFinite(entry.durationMs) || entry.durationMs <= 0 || !Number.isFinite(serverTimeMs)) {
    return null;
  }
  return Math.max(0, Math.min(100, ((serverTimeMs - entry.startedAt) / entry.durationMs) * 100));
}

/** [COMPLEMENTO §4] Reembolso del 50 % al cancelar antes de completar. */
export function calculateResearchCancellationRefund(input: {
  entry: ResearchQueueEntry;
  serverTimeMs: number;
}): { success: true; refund: Partial<Record<ResourceType, number>> } | { success: false; error: string } {
  const progress = researchProgress(input.entry, input.serverTimeMs);
  if (progress === null) return { success: false, error: "La investigación no contiene marcas temporales válidas." };
  if (progress >= 100) return { success: false, error: "No se puede cancelar una investigación ya completada." };
  const refund: Partial<Record<ResourceType, number>> = {};
  for (const resource of ["gold", "wood", "stone", "iron", "food"] as const) {
    const paid = input.entry.costs[resource];
    if (paid === undefined) continue;
    if (!Number.isFinite(paid) || paid < 0) return { success: false, error: `El coste persistido de '${resource}' no es válido.` };
    const amount = Math.floor(paid * RESEARCH.CANCEL_REFUND_RATIO);
    if (amount > 0) refund[resource] = amount;
  }
  return { success: true, refund };
}

/** Lector de base de datos: identificadores de tecnologías completadas de un reino. */
export async function readCompletedTechnologyIds(ctx: { db: any }, kingdomId: unknown): Promise<string[]> {
  try {
    const docs: Array<{ technologyId?: string; status?: string }> = await ctx.db
      .query("technologyProgress")
      .withIndex("by_kingdom", (q: any) => q.eq("kingdomId", kingdomId))
      .collect();
    return docs
      .filter((doc) => doc.status === "completed" && typeof doc.technologyId === "string")
      .map((doc) => normalizeTechnologyId(doc.technologyId as string));
  } catch {
    return [];
  }
}

/**
 * LA CONQUISTA — MODIFICADORES TECNOLÓGICOS (seguro para cliente)
 * [2026-12-14] Extraído de technologyRules para que el frontend (que importa
 * economyAdapter) no arrastre el catálogo secreto al bundle JS público.
 * Aquí solo vive el catálogo visible; el servidor pasa las secretas como
 * `extraTechnologies` a través del envoltorio de technologyRules.
 */
import {
  EXPANSION,
  LEGACY_TECHNOLOGY_IDS,
  TECHNOLOGIES,
  TECH_EFFECT_CAPS,
  type TechnologyBalance,
  type TechnologyEffectKey,
} from "./balanceConfig";

const VISIBLE_CATALOG: Readonly<Record<string, TechnologyBalance>> = Object.fromEntries(
  TECHNOLOGIES.map((technology) => [technology.id, technology])
);

function normalizeId(id: string): string {
  return LEGACY_TECHNOLOGY_IDS[id] ?? id;
}

function maxCitiesFromSeen(seen: ReadonlySet<string>): number {
  let level = 0;
  for (const id of seen) {
    const technology = VISIBLE_CATALOG[id];
    if (technology && typeof technology.expansionLevel === "number") {
      level = Math.max(level, technology.expansionLevel);
    }
  }
  return Math.min(EXPANSION.MAX_CITIES, 1 + level);
}

/** Modificadores agregados de las tecnologías completadas. Idempotente: cada tecnología cuenta una vez. */
export interface TechnologyModifiers {
  agricultureProduction: number; // multiplicador (1,05 = +5 %)
  miningProduction: number; // multiplicador aplicado a madera, piedra y hierro
  storageCapacity: number; // multiplicador
  woundedRecoveryBonus: number; // puntos porcentuales adicionales (0,05 = +5 pp)
  espionageLevel: number; // 0..4 (TECH_EFFECT_CAPS.espionageAccuracyMax)
  trainingDuration: number; // multiplicador (0,95 = −5 %)
  constructionDuration: number; // multiplicador (0,95 = −5 %)
  happinessBase: number; // puntos
  unlockedWeapons: string[];
  unlockedArmors: string[];
  combatAttackBonus: number; // bonificación ofensiva aditiva (+0,05 = +5 %)
  combatDefenseBonus: number; // bonificación defensiva aditiva (+0,05 = +5 %)
  marchSpeedBonus: number; // bonificación de velocidad de marcha (+0,15 = +15 %)
  marchFatigueReduction: number; // reducción de fatiga acumulada (0,20 = −20 %)
  foodConsumptionReduction: number; // reducción de consumo de alimentos de población (0,04 = −4 %, máx 0,15)
  woodProductionBonus: number; // bonificación específica de madera (+0,10 = +10 %, máx +0,30)
  stoneProductionBonus: number; // bonificación específica de piedra (+0,10 = +10 %, máx +0,30)
  ironProductionBonus: number; // bonificación específica de hierro (+0,10 = +10 %, máx +0,30)
  goldProductionBonus: number; // bonificación específica de oro (+0,06 = +6 %, máx +0,60)
  researchDuration: number; // multiplicador de duración de investigación (mín 0,60)
  constructionCost: number; // multiplicador de coste de construcción (mín 0,75)
  housingCapacityBonus: number; // bonificación de capacidad residencial (máx 0,30)
  taxToleranceReduction: number; // reducción de penalización fiscal (máx 0,50)
  moraleBase: number;
  unitEfficiencyInf: number;
  unitEfficiencyArc: number;
  unitEfficiencyCav: number;
  unitEfficiencySiege: number;
  mercenaryCostReduction: number; // reducción de coste (e.g. 0.08 = -8 %, máx 0.30)
  woundedRateBonus: number; // puntos porcentuales adicionales (0,05 = +5 pp)
  fatigueAccrualReduction: number; // reducción de fatiga acumulada (0,05 = −5 %)
  counterEspionage: number; // probabilidad de contrainteligencia (e.g. 0.10 = 10 %, máx 0.60)
  explorationSpeedBonus: number; // bonificación de velocidad en expediciones de exploración (+0,10 = +10 %)
  espionageCostReduction: number; // reducción de coste en oro de informes de espionaje (máx 0,40)
  explorationCostReduction: number; // reducción de coste en expediciones de exploración (máx 0,35)
  maxCities: number; // [2026-12-14] ciudades totales desbloqueadas por Nuevos Horizontes (1-10)
}

export function computeTechnologyModifiers(
  completedIds: ReadonlyArray<string>,
  extraTechnologies: ReadonlyArray<TechnologyBalance> = []
): TechnologyModifiers {
  const catalog: Readonly<Record<string, TechnologyBalance>> = extraTechnologies.length
    ? { ...VISIBLE_CATALOG, ...Object.fromEntries(extraTechnologies.map((t) => [t.id, t])) }
    : VISIBLE_CATALOG;
  let sumAgri = 0;
  let sumMining = 0;
  let sumStorage = 0;
  let sumWounded = 0;
  let baseEspionage = 0;
  let navajoEspionageBonus = 0;
  let sumTraining = 0;
  let sumConstruction = 0;
  let sumHappiness = 0;
  let sumCombatAttack = 0;
  let sumCombatDefense = 0;
  let sumMarchSpeed = 0;
  let sumMarchFatigue = 0;
  let sumFoodCons = 0;
  let sumWoodProd = 0;
  let sumStoneProd = 0;
  let sumIronProd = 0;
  let sumGoldProd = 0;
  let sumResearchDuration = 0;
  let sumConstructionCost = 0;
  let sumHousingCapacity = 0;
  let sumTaxTolerance = 0;
  let sumMorale = 0;
  let sumEffInf = 0;
  let sumEffArc = 0;
  let sumEffCav = 0;
  let sumEffSiege = 0;
  let sumMercCost = 0;
  let sumWoundedRate = 0;
  let sumFatigueAccrual = 0;
  let sumCounterEspionage = 0;
  let sumExplorationSpeed = 0;
  let sumEspionageCost = 0;
  let sumExplorationCost = 0;
  const unlockedWeapons: string[] = [];
  const unlockedArmors: string[] = [];

  const seen = new Set<string>();
  for (const rawId of completedIds) {
    const id = normalizeId(rawId);
    if (seen.has(id)) continue;
    seen.add(id);
    const technology = catalog[id];
    if (!technology) continue;
    const effectEntries = technology.secondaryEffects
      ? [technology.effect, ...technology.secondaryEffects]
      : [technology.effect];
    for (const { key, value } of effectEntries) {
      switch (key as TechnologyEffectKey) {
        case "agricultureProduction": sumAgri += value; break;
        case "miningProduction": sumMining += value; break;
        case "storageCapacity": sumStorage += value; break;
        case "woundedRecovery": sumWounded += value; break;
        case "espionageAccuracy":
          if (id === "tech_civ_navajos_a") {
            navajoEspionageBonus += value;
          } else {
            baseEspionage = Math.max(baseEspionage, value);
          }
          break;
        case "trainingDuration": sumTraining += value; break; // Convención: valor negativo e.g. -0.05
        case "constructionDuration": sumConstruction += value; break; // Convención: valor negativo e.g. -0.05
        case "happinessBase": sumHappiness += value; break;
        case "unlockWeaponSteel": unlockedWeapons.push("acero"); break;
        case "unlockWeaponAdvancedSteel": unlockedWeapons.push("aceroAvanzado"); break;
        case "unlockArmorSteel": unlockedArmors.push("acero"); break;
        case "combatAttack": sumCombatAttack += value; break;
        case "combatDefense": sumCombatDefense += value; break;
        case "marchSpeed": sumMarchSpeed += value; break;
        case "marchFatigue": sumMarchFatigue += Math.abs(value); break;
        case "foodConsumption": sumFoodCons += Math.abs(value); break; // Convención: e.g. -0.04 -> 0.04
        case "woodProduction": sumWoodProd += value; break;
        case "stoneProduction": sumStoneProd += value; break;
        case "ironProduction": sumIronProd += value; break;
        case "goldProduction": sumGoldProd += value; break;
        case "researchDuration": sumResearchDuration += value; break; // Convención: valor negativo e.g. -0.08
        case "constructionCost": sumConstructionCost += value; break; // Convención: valor negativo e.g. -0.06
        case "housingCapacity": sumHousingCapacity += value; break;
        case "taxTolerance": sumTaxTolerance += Math.abs(value); break; // Convención: e.g. -0.50 -> 0.50
        case "moraleBase": sumMorale += value; break;
        case "unitEfficiencyInf": sumEffInf += value; break;
        case "unitEfficiencyArc": sumEffArc += value; break;
        case "unitEfficiencyCav": sumEffCav += value; break;
        case "unitEfficiencyAll": sumEffInf += value; sumEffArc += value; sumEffCav += value; break;
        case "unitEfficiencySiege": sumEffSiege += value; break;
        case "mercenaryCost": sumMercCost += Math.abs(value); break;
        case "woundedRate": sumWoundedRate += value; break;
        case "fatigueAccrual": sumFatigueAccrual += Math.abs(value); break;
        case "counterEspionage": sumCounterEspionage += value; break;
        case "explorationSpeed": sumExplorationSpeed += value; break;
        case "espionageCost": sumEspionageCost += Math.abs(value); break;
        case "explorationCost": sumExplorationCost += Math.abs(value); break;
        case "cityCapacity": break; // se resuelve abajo con expansionLevel (máximo, no suma)
      }
    }
  }

  return {
    agricultureProduction: 1 + Math.min(TECH_EFFECT_CAPS.agricultureProduction, Math.max(0, sumAgri)),
    miningProduction: 1 + Math.min(TECH_EFFECT_CAPS.miningProduction, Math.max(0, sumMining)),
    storageCapacity: 1 + Math.min(TECH_EFFECT_CAPS.storageCapacity, Math.max(0, sumStorage)),
    woundedRecoveryBonus: Math.min(TECH_EFFECT_CAPS.woundedRecovery, Math.max(0, sumWounded)),
    espionageLevel: baseEspionage > 0
      ? Math.min(TECH_EFFECT_CAPS.espionageAccuracyMax, baseEspionage + navajoEspionageBonus)
      : 0,
    trainingDuration: Math.max(TECH_EFFECT_CAPS.trainingDurationFloor, 1 + sumTraining),
    constructionDuration: Math.max(TECH_EFFECT_CAPS.constructionDurationFloor, 1 + sumConstruction),
    happinessBase: Math.min(TECH_EFFECT_CAPS.happinessBase, sumHappiness),
    unlockedWeapons,
    unlockedArmors,
    combatAttackBonus: Math.min(TECH_EFFECT_CAPS.combatAttack, sumCombatAttack),
    combatDefenseBonus: Math.min(TECH_EFFECT_CAPS.combatDefense, sumCombatDefense),
    marchSpeedBonus: Math.min(TECH_EFFECT_CAPS.marchSpeed, sumMarchSpeed),
    marchFatigueReduction: Math.min(TECH_EFFECT_CAPS.marchFatigue, sumMarchFatigue),
    foodConsumptionReduction: Math.min(TECH_EFFECT_CAPS.foodConsumption, Math.max(0, sumFoodCons)),
    woodProductionBonus: Math.min(TECH_EFFECT_CAPS.woodProduction, Math.max(0, sumWoodProd)),
    stoneProductionBonus: Math.min(TECH_EFFECT_CAPS.stoneProduction, Math.max(0, sumStoneProd)),
    ironProductionBonus: Math.min(TECH_EFFECT_CAPS.ironProduction, Math.max(0, sumIronProd)),
    goldProductionBonus: Math.min(TECH_EFFECT_CAPS.goldProduction, Math.max(0, sumGoldProd)),
    researchDuration: Math.max(1 - TECH_EFFECT_CAPS.researchDuration, 1 + sumResearchDuration),
    constructionCost: Math.max(1 - TECH_EFFECT_CAPS.constructionCost, 1 + sumConstructionCost),
    housingCapacityBonus: Math.min(TECH_EFFECT_CAPS.housingCapacity, Math.max(0, sumHousingCapacity)),
    taxToleranceReduction: Math.min(TECH_EFFECT_CAPS.taxTolerance, Math.max(0, sumTaxTolerance)),
    moraleBase: Math.min(TECH_EFFECT_CAPS.moraleBase, sumMorale),
    unitEfficiencyInf: Math.min(TECH_EFFECT_CAPS.unitEfficiency, Math.max(0, sumEffInf)),
    unitEfficiencyArc: Math.min(TECH_EFFECT_CAPS.unitEfficiency, Math.max(0, sumEffArc)),
    unitEfficiencyCav: Math.min(TECH_EFFECT_CAPS.unitEfficiency, Math.max(0, sumEffCav)),
    unitEfficiencySiege: Math.min(TECH_EFFECT_CAPS.unitEfficiency, Math.max(0, sumEffSiege)),
    mercenaryCostReduction: Math.min(TECH_EFFECT_CAPS.mercenaryCost, Math.max(0, sumMercCost)),
    woundedRateBonus: Math.min(TECH_EFFECT_CAPS.woundedRate, Math.max(0, sumWoundedRate)),
    fatigueAccrualReduction: Math.min(TECH_EFFECT_CAPS.fatigueAccrual, Math.max(0, sumFatigueAccrual)),
    counterEspionage: Math.min(TECH_EFFECT_CAPS.counterEspionage, Math.max(0, sumCounterEspionage)),
    explorationSpeedBonus: Math.min(TECH_EFFECT_CAPS.explorationSpeed, Math.max(0, sumExplorationSpeed)),
    espionageCostReduction: Math.min(TECH_EFFECT_CAPS.espionageCost, Math.max(0, sumEspionageCost)),
    explorationCostReduction: Math.min(TECH_EFFECT_CAPS.explorationCost, Math.max(0, sumExplorationCost)),
    maxCities: maxCitiesFromSeen(seen),
  };
}


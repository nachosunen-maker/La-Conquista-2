/**
 * LA CONQUISTA — ÁRBOL SECRETO DE INVESTIGACIONES (diseño aprobado 2026-12-14)
 * Solo servidor: este módulo NO debe importarse desde src/ (frontend), o los
 * nombres secretos acabarían en el bundle JS público. Lo consumen
 * technologyRules (catálogo completo) y technologies (API filtrada).
 */
import {
  scaledCosts,
  type TechnologyBalance,
  type TechnologyEffectKey,
} from "./balanceConfig";

/**
 * [2026-12-14] Árbol secreto de endgame: 60 investigaciones en 5 ramas de 12.
 * Invisibles (ni nombres ni siluetas) hasta completar las 114 visibles del
 * jugador (107 genéricas + 7 de su civilización). Nuevos Horizontes NO cuenta
 * para el desbloqueo. Duraciones geométricas de 2 h a 48 h dentro de cada
 * rama; beneficios pequeños (1-2 %, 3 % al cierre de rama) reutilizando las
 * claves de efecto existentes y sus topes.
 */
const SECRET_BRANCHES: ReadonlyArray<{
  id: string;
  label: string;
  names: readonly string[];
  effects: ReadonlyArray<{ key: TechnologyEffectKey; value: number; description: string }>;
}> = [
  {
    id: "economia_profunda",
    label: "Economía profunda",
    names: [
      "Censos y catastros del reino", "Moneda de ley y cecas reales", "Crédito de los mercaderes-banqueros",
      "Rotación científica de cultivos", "Minería de profundidad", "Aserraderos de sierra sin fin",
      "Canteras de granito pulido", "Hornos de reverbero", "Fletes y seguros marítimos",
      "Almacenes reales descentralizados", "Impuesto único y recaudación eficaz", "Tesoro de la Corona y reserva estratégica",
    ],
    effects: [
      { key: "goldProduction", value: 0.02, description: "+2 % producción de oro" },
      { key: "agricultureProduction", value: 0.02, description: "+2 % producción agrícola" },
      { key: "miningProduction", value: 0.02, description: "+2 % madera, piedra y hierro" },
      { key: "storageCapacity", value: 0.03, description: "+3 % capacidad de almacenamiento" },
    ],
  },
  {
    id: "guerra_total",
    label: "Guerra total",
    names: [
      "Doctrina de guerra de maniobra", "Artillería de campaña ligera", "Caballería de choque disciplinada",
      "Infantería de picas y arcabuces", "Ingenieros de sitio permanentes", "Logística de trenes de bagaje",
      "Hospitales de campaña móviles", "Estado mayor del reino", "Reservas estratégicas de grano y armas",
      "Fortificaciones abaluartadas", "Guardia real veterana", "Arte supremo de la guerra",
    ],
    effects: [
      { key: "combatAttack", value: 0.01, description: "+1 % ataque militar" },
      { key: "combatDefense", value: 0.01, description: "+1 % defensa militar" },
      { key: "unitEfficiencyAll", value: 0.01, description: "+1 % eficacia de infantería, arquería y caballería" },
      { key: "trainingDuration", value: -0.02, description: "−2 % duración de entrenamiento militar" },
    ],
  },
  {
    id: "civilizacion_avanzada",
    label: "Civilización avanzada",
    names: [
      "Universidades con fuero propio", "Imprenta de tipos móviles", "Academias de bellas artes",
      "Medicina universitaria y hospitales civiles", "Derecho común del reino", "Ingeniería hidráulica mayor",
      "Arquitectura de cúpulas y puentes", "Escuelas públicas de primeras letras", "Observatorios y astronomía aplicada",
      "Biblioteca mayor del reino", "Consejo de sabios permanente", "Siglo de oro del reino",
    ],
    effects: [
      { key: "researchDuration", value: -0.01, description: "−1 % duración de investigaciones" },
      { key: "happinessBase", value: 1, description: "+1 felicidad base" },
      { key: "constructionDuration", value: -0.02, description: "−2 % duración de construcción" },
      { key: "housingCapacity", value: 0.02, description: "+2 % capacidad residencial" },
    ],
  },
  {
    id: "inteligencia_suprema",
    label: "Inteligencia suprema",
    names: [
      "Red de correos cifrados", "Agentes durmientes en cortes rivales", "Cartografía secreta de fronteras",
      "Contrainteligencia de palacio", "Palomas mensajeras y relevos", "Códigos de un solo uso",
      "Exploradores de larga distancia", "Vigilancia de caminos y puertos", "Desinformación y señuelos",
      "Archivo secreto de la Corona", "Maestros de espías hereditarios", "Ojo que todo lo ve",
    ],
    effects: [
      { key: "counterEspionage", value: 0.02, description: "+2 % contrainteligencia" },
      { key: "espionageCost", value: -0.02, description: "−2 % coste en oro de informes de espionaje" },
      { key: "explorationSpeed", value: 0.02, description: "+2 % velocidad en expediciones de exploración" },
      { key: "marchSpeed", value: 0.01, description: "+1 % velocidad de marcha" },
    ],
  },
  {
    id: "maravillas",
    label: "Maravillas del reino",
    names: [
      "Canales navegables del reino", "Acueductos de gran luz", "Faro mayor de la costa",
      "Catedral del reino", "Palacio de invierno", "Jardines colgantes de la capital",
      "Gran muralla de la frontera", "Puerto franco y lonja mayor", "Universidad mayor y observatorio",
      "Mausoleo de los fundadores", "Coloso del puerto", "Maravilla de las maravillas",
    ],
    effects: [
      { key: "moraleBase", value: 1, description: "+1 moral base" },
      { key: "happinessBase", value: 1, description: "+1 felicidad base" },
      { key: "goldProduction", value: 0.02, description: "+2 % producción de oro" },
      { key: "constructionCost", value: -0.01, description: "−1 % coste de construcción" },
    ],
  },
];

export const SECRET_TECHNOLOGIES: readonly TechnologyBalance[] = SECRET_BRANCHES.flatMap((branch) =>
  branch.names.map((name, index) => {
    const effect = branch.effects[index % branch.effects.length];
    const isBranchCapstone = index === branch.names.length - 1;
    return {
      id: `secreta_${branch.id}_${index + 1}`,
      name,
      branch: "secreta" as const,
      secret: true,
      secretBranch: branch.id,
      universityLevel: 8,
      costs: scaledCosts({ gold: 9_000, wood: 5_000, stone: 5_000, iron: 3_000, food: 3_000 }, 1.35, index),
      // 2 h -> 48 h en progresión geométrica dentro de cada rama.
      durationSeconds: Math.round(2 * Math.pow(24, index / (branch.names.length - 1))) * 3600,
      buildingRequirements: { castillo: 10, universidad: 8 },
      technologyRequirements: index === 0 ? [] : [`secreta_${branch.id}_${index}`],
      effect: isBranchCapstone
        ? { ...effect, value: effect.value * 1.5, description: `${effect.description} (cierre de la rama secreta ${branch.label})` }
        : effect,
    };
  })
);


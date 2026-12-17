import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";
import { authTables } from "@convex-dev/auth/server";

export default defineSchema({
  ...authTables,
  // Tabla principal de reinos
    kingdoms: defineTable({
      userId: v.string(),
      name: v.string(),
      civilization: v.optional(v.string()),
      castleName: v.optional(v.string()),
      monarchName: v.optional(v.string()),
      color: v.optional(v.string()), // [Bloque 6] Color exclusivo y persistente del reino
      taxPolicy: v.optional(v.string()),
      happiness: v.optional(v.number()),
      militaryMorale: v.optional(v.number()),
      updatedAt: v.optional(v.number()),
      createdAt: v.optional(v.number()),

      // Campos escalares / unificados (opcionales para reinos preexistentes)
      armyLevel: v.optional(v.number()), // Nivel militar global del reino (1-5)
      population: v.optional(v.number()),
      regularSoldiers: v.optional(v.number()),
      workers: v.optional(
        v.object({
          agriculture: v.number(),
          wood: v.number(),
          stone: v.number(),
          iron: v.number(),
          gold: v.number(),
          other: v.number(),
        })
      ),
      unassignedCivil: v.optional(v.number()),
      resources: v.optional(
        v.object({
          gold: v.number(),
          wood: v.number(),
          stone: v.number(),
          iron: v.number(),
          food: v.number(),
        })
      ),
      foodTier: v.optional(
        v.union(
          v.literal("minima"),
          v.literal("normal"),
          v.literal("abundante"),
          v.literal("excelente")
        )
      ),
      lastUpdated: v.optional(v.number()),
      // Bloque B: equipamiento y estrategia del ejército (P30, P31, P35) y fatiga (P32)
      weaponTier: v.optional(v.string()),
      armorTier: v.optional(v.string()),
      strategy: v.optional(v.string()),
      tacticalFormation: v.optional(v.string()), // [DECISIÓN 21-10-2026] ofensiva | defensiva | equilibrada | flanqueo
      armyFatigue: v.optional(v.number()),
      // Ronda 2: política de descanso (M-04) y formación de combate (P37, M-11)
      restPolicy: v.optional(v.string()),
      formation: v.optional(v.object({
        infanteria: v.optional(v.number()),
        arqueria: v.optional(v.number()),
        caballeria: v.optional(v.number()),
        asedio: v.optional(v.number()),
      })),
      // Bloques D-F: bienestar, impuestos, honor y gloria
      taxRate: v.optional(v.number()),
      honor: v.optional(v.number()),
      glory: v.optional(v.number()),
      lastDailyBonusAt: v.optional(v.number()),
      moraleEffects: v.optional(v.array(v.object({ amount: v.number(), expiresAt: v.number() }))),
      temporaryBonuses: v.optional(v.array(v.object({ type: v.string(), multiplier: v.number(), expiresAt: v.number() }))), // Misiones: bonificaciones temporales
      // Bloque G: territorio principal, reclamaciones pendientes (P47) y contador de recompensas de conquista
      homeTerritoryId: v.optional(v.string()),
      // [2026-12-17] Marca idempotente de la ventana de reapertura.
      reopeningMigrationId: v.optional(v.string()),
      reopeningMigratedAt: v.optional(v.number()),
      pendingTerritoryClaims: v.optional(v.number()),
      conquestRewardsGranted: v.optional(v.number()),
    })
      .index("by_user_id", ["userId"])
      .index("by_user_id_and_name", ["userId", "name"])
      .index("by_name", ["name"]),

    // Tablas relacionales observadas en el despliegue (recursos, censo y oficios). Se declaran con
    // campos opcionales para tipado y pruebas; schemaValidation sigue desactivada por compatibilidad.
    resources: defineTable({
      kingdomId: v.id("kingdoms"),
      gold: v.number(),
      wood: v.number(),
      stone: v.number(),
      iron: v.number(),
      food: v.number(),
      lastUpdated: v.optional(v.number()),
      settlementInitialized: v.optional(v.boolean()),
      foodTier: v.optional(v.string()),
    }).index("by_kingdom", ["kingdomId"]),
    population: defineTable({
      kingdomId: v.id("kingdoms"),
      total: v.number(),
      available: v.number(),
      capacity: v.optional(v.number()),
      starving: v.optional(v.boolean()),
      starvationSeconds: v.optional(v.number()),
      birthFraction: v.optional(v.number()),
      deathFraction: v.optional(v.number()),
      desertionFraction: v.optional(v.number()),
    }).index("by_kingdom", ["kingdomId"]),
    populationJobs: defineTable({
      kingdomId: v.id("kingdoms"),
      jobType: v.string(),
      assignedCount: v.number(),
    }).index("by_kingdom", ["kingdomId"]),

    // Tabla para registro atómico e idempotente de transacciones de gasto
    transactions: defineTable({
      kingdomId: v.id("kingdoms"),
      idempotencyKey: v.string(),
      resourceType: v.string(),
      amount: v.number(),
      reason: v.string(),
      createdAt: v.number(),
    })
      .index("by_idempotency_key", ["idempotencyKey"])
      .index("by_kingdom_and_key", ["kingdomId", "idempotencyKey"]),

    // Tabla para registro atómico e historial de intercambios de recursos en el Mercado
    marketTrades: defineTable({
      kingdomId: v.id("kingdoms"),
      idempotencyKey: v.string(),
      fromResource: v.string(),
      fromAmount: v.number(),
      toResource: v.string(),
      toAmount: v.number(),
      createdAt: v.number(),
    })
      .index("by_kingdom", ["kingdomId"])
      .index("by_kingdom_and_key", ["kingdomId", "idempotencyKey"]),

    // Building documents already exist relationally; the observed contract is type + level.
    buildings: defineTable({
      kingdomId: v.id("kingdoms"),
      buildingType: v.string(),
      level: v.number(),
    }).index("by_kingdom", ["kingdomId"]),

    // Queue fields are the minimal server-owned lifecycle data needed for timed construction.
    constructionQueue: defineTable({
      kingdomId: v.id("kingdoms"),
      buildingType: v.optional(v.string()),
      targetLevel: v.optional(v.number()),
      startedAt: v.optional(v.number()),
      durationMs: v.optional(v.number()),
      costs: v.optional(v.object({
        gold: v.optional(v.number()),
        wood: v.optional(v.number()),
        stone: v.optional(v.number()),
        iron: v.optional(v.number()),
        food: v.optional(v.number()),
      })),
    }).index("by_kingdom", ["kingdomId"]),

    // Cola de entrenamiento militar (ciclo de vida de reclutamiento)
    trainingQueue: defineTable({
      kingdomId: v.id("kingdoms"),
      unitType: v.optional(v.string()),
      count: v.optional(v.number()),
      level: v.optional(v.number()), // Nivel militar P29 (1-5)
      populationReserved: v.optional(v.number()), // Civiles libres reservados hasta completar
      startedAt: v.optional(v.number()),
      durationMs: v.optional(v.number()),
      costs: v.optional(v.object({
        gold: v.optional(v.number()),
        wood: v.optional(v.number()),
        stone: v.optional(v.number()),
        iron: v.optional(v.number()),
        food: v.optional(v.number()),
      })),
    }).index("by_kingdom", ["kingdomId"]),

    // Progreso tecnológico por reino (Bloque C): un documento por tecnología iniciada o completada.
    technologyProgress: defineTable({
      kingdomId: v.id("kingdoms"),
      technologyId: v.string(),
      status: v.union(v.literal("researching"), v.literal("completed")),
      startedAt: v.optional(v.number()),
      durationMs: v.optional(v.number()),
      completedAt: v.optional(v.number()),
      costs: v.optional(v.object({
        gold: v.optional(v.number()),
        wood: v.optional(v.number()),
        stone: v.optional(v.number()),
        iron: v.optional(v.number()),
        food: v.optional(v.number()),
      })),
    })
      .index("by_kingdom", ["kingdomId"])
      .index("by_kingdom_and_technology", ["kingdomId", "technologyId"]),

    // Mapa hexagonal (Bloque G): una fila por celda; ownerKingdomId ausente = territorio libre (P49).
    territories: defineTable({
      cellId: v.string(),
      q: v.number(),
      r: v.number(),
      terrain: v.string(),
      ownerKingdomId: v.optional(v.id("kingdoms")),
      isHome: v.optional(v.boolean()),
      claimedAt: v.optional(v.number()),
      /**
       * [2026-12-17] Ciudad a la que cuenta esta casilla para el tope de 100
       * hexágonos por ciudad: "capital" o el id (como texto) de la fila de
       * `cities`. Opcional por compatibilidad: los territorios existentes
       * sin cityKey se tratan como de la capital hasta que la herramienta de
       * traslado/recorte los asigne explícitamente.
       */
      cityKey: v.optional(v.string()),
    })
      .index("by_cell", ["cellId"])
      .index("by_owner", ["ownerKingdomId"])
      .index("by_q_r", ["q", "r"])
      // [2026-12-14] Aditivo: capitales (isHome) sin collect() de las 30.301
      // filas al comprobar la separación entre ciudades (caravans.ts).
      .index("by_is_home", ["isHome"]),

    // Territorios explorados y visibilidad por reino (P22, P49)
    exploredTerritories: defineTable({
      kingdomId: v.id("kingdoms"),
      cellId: v.string(), // "q,r" axial
      discoveredAt: v.number(),
      discoveryNote: v.optional(v.string()),
      /**
       * [2026-12-17, norma de Nacho] Origen del registro: "spy" (misión de
       * espía completada, único que habilita conquistar la casilla con
       * ejército), "reopening" (visión de la migración de reapertura, radio
       * 5: ver no es explorar) o "expedition" (expedición heredada sin
       * espías). Opcional por compatibilidad con filas anteriores a la
       * marca; su criterio está documentado en `isSpyExploredRecord`
       * (explorationRules.ts).
       */
      source: v.optional(v.string()),
    })
      .index("by_kingdom", ["kingdomId"])
      .index("by_kingdom_and_cell", ["kingdomId", "cellId"]),

    // Cola de expediciones de exploración en curso (autoritativa)
    explorationQueue: defineTable({
      kingdomId: v.id("kingdoms"),
      cellId: v.string(), // "q,r" objetivo
      targetQ: v.number(),
      targetR: v.number(),
      distance: v.number(),
      startedAt: v.number(),
      durationMs: v.number(),
      completesAt: v.number(),
      scoutsCount: v.number(),
      costs: v.object({
        gold: v.number(),
        food: v.number(),
      }),
      isSpyMission: v.optional(v.boolean()),
    })
      .index("by_kingdom", ["kingdomId"])
      .index("by_kingdom_and_cell", ["kingdomId", "cellId"]),

    // Marchas y campañas militares en curso sobre el mapa (Bloque G)
    armyMarches: defineTable({
      kingdomId: v.id("kingdoms"),
      targetCellId: v.string(),
      targetQ: v.number(),
      targetR: v.number(),
      distance: v.number(),
      terrainMultiplier: v.optional(v.number()), // [R-14] media del terreno del camino
      units: v.array(v.object({
        unitType: v.string(),
        level: v.optional(v.number()),
        count: v.number(),
      })),
      startedAt: v.number(),
      durationMs: v.number(),
      completesAt: v.number(),
      status: v.union(v.literal("marchando"), v.literal("completada"), v.literal("cancelada")),
      battleResult: v.optional(v.any()),
      isConquest: v.optional(v.boolean()),
      challengeId: v.optional(v.id("challenges")),
      cancelledAt: v.optional(v.number()),
      cancelReason: v.optional(v.string()),
      unitsRefundedAt: v.optional(v.number()),
    })
      .index("by_kingdom", ["kingdomId"])
      // [Fase 5 eficiencia 2026-12-16] Marchas activas sin leer el historial.
      .index("by_kingdom_and_status", ["kingdomId", "status"]),

    // [2026-12-14] Ciudades adicionales fundadas con caravana (la capital sigue en kingdoms/territories).
    cities: defineTable({
      kingdomId: v.id("kingdoms"),
      name: v.string(),
      cellId: v.string(),
      q: v.number(),
      r: v.number(),
      foundedAt: v.number(),
    })
      .index("by_kingdom", ["kingdomId"])
      .index("by_cell", ["cellId"]),

    // [2026-12-14] Caravanas de fundación en ruta o resueltas.
    foundationCaravans: defineTable({
      kingdomId: v.id("kingdoms"),
      cityNumber: v.number(),
      cityName: v.string(),
      originCellId: v.string(),
      targetCellId: v.string(),
      targetQ: v.number(),
      targetR: v.number(),
      distance: v.number(),
      costs: v.object({
        gold: v.number(),
        wood: v.number(),
        stone: v.number(),
        iron: v.number(),
        food: v.number(),
      }),
      startedAt: v.number(),
      durationMs: v.number(),
      completesAt: v.number(),
      status: v.union(v.literal("en_ruta"), v.literal("fundada"), v.literal("fallida")),
      resolvedAt: v.optional(v.number()),
    }).index("by_kingdom", ["kingdomId"]),

    // Desafíos del Parlamento (Bloque E): máquina de estados server-authoritative (BLOQUE 9).
    challenges: defineTable({
      challengerKingdomId: v.id("kingdoms"),
      targetKingdomId: v.id("kingdoms"),
      challengeType: v.string(),
      status: v.union(
        v.literal("PENDING"), v.literal("ACCEPTED"), v.literal("REJECTED"),
        v.literal("FROZEN"), v.literal("RESOLVED"), v.literal("EXPIRED"), v.literal("CANCELLED")
      ),
      createdAt: v.number(),
      expiresAt: v.number(),
      respondedAt: v.optional(v.number()),
      window: v.optional(v.string()),
      scheduledAt: v.optional(v.number()),
      freezeAt: v.optional(v.number()),
      frozenAt: v.optional(v.number()),
      resolvedAt: v.optional(v.number()),
      cancelledAt: v.optional(v.number()),
      cancelReason: v.optional(v.string()),
      activeMarchId: v.optional(v.id("armyMarches")),
      resolutionLockedBy: v.optional(v.union(v.literal("parliament"), v.literal("march"))),
      distance: v.optional(v.number()),
      marchSeconds: v.optional(v.number()),
      terrainMultiplier: v.optional(v.number()), // [R-14] media del terreno del camino
      battleId: v.optional(v.id("Battle")),
      penaltyApplied: v.optional(v.any()),
      frozen: v.optional(v.any()),
      messages: v.optional(v.array(v.object({ fromKingdomId: v.id("kingdoms"), messageId: v.string(), at: v.number() }))),
    })
      .index("by_challenger", ["challengerKingdomId"])
      .index("by_target", ["targetKingdomId"])
      // [Fase 5 eficiencia 2026-12-16] Insignia (PENDING entrantes) y
      // comprobación de batalla congelada (FROZEN) sin leer el historial.
      .index("by_challenger_and_status", ["challengerKingdomId", "status"])
      .index("by_target_and_status", ["targetKingdomId", "status"]),

    // Informes de batalla (Bloque F, P43). Nombre de tabla confirmado con mayúscula.
    Battle: defineTable({
      challengeId: v.id("challenges"),
      attackerKingdomId: v.id("kingdoms"),
      defenderKingdomId: v.id("kingdoms"),
      resolvedAt: v.number(),
      outcome: v.string(),
      winnerKingdomId: v.optional(v.id("kingdoms")),
      crushingVictory: v.boolean(),
      report: v.any(),
    })
      .index("by_attacker", ["attackerKingdomId"])
      .index("by_defender", ["defenderKingdomId"])
      .index("by_challenge", ["challengeId"]),

    // Informes de espionaje (D-39), caducan a las 24 h reales.
    espionageReports: defineTable({
      kingdomId: v.id("kingdoms"),
      targetKingdomId: v.id("kingdoms"),
      level: v.number(),
      createdAt: v.number(),
      expiresAt: v.number(),
      estimate: v.object({ min: v.number(), max: v.number() }),
      composition: v.optional(v.any()),
    }).index("by_kingdom", ["kingdomId"]),

    // Unidades militares del reino (esquema mínimo persistido)
    armyUnits: defineTable({
      kingdomId: v.id("kingdoms"),
      unitType: v.string(), // "infanteria", "caballeria", "arqueria", "asedio", "espia"
      level: v.optional(v.number()), // Nivel militar P29 (1-5); ausente = 1
      count: v.number(),    // Activos: cantidad entera no negativa
      wounded: v.optional(v.number()), // Heridos (P44) separados de los disponibles
      recoveryProgress: v.optional(v.number()), // Fracción acumulada de recuperación hospitalaria (P45)
      isMercenary: v.optional(v.boolean()), // [M-02] Contrato de mercenarios (P53)
      mercenaryTypeId: v.optional(v.string()), // [DECISIÓN 21-10-2026] Tipo contratado (MERCENARIES.TYPES)
      contractEndsAt: v.optional(v.number()),
      isSpy: v.optional(v.boolean()),
      migratedFromLegacyId: v.optional(v.string()), // Trazabilidad 1:1 del documento origen en Armyunits
      migratedFromLegacyIds: v.optional(v.array(v.string())), // Trazabilidad acumulada de documentos migrados
      migrationAmbiguous: v.optional(v.boolean()), // Marcador explícito cuando coexistía sin vínculo con un canónico del mismo tipo/nivel
    }).index("by_kingdom", ["kingdomId"]),

    // Misiones (sección 17 de CLAUDE.md, decisión 2026-10-21): cada misión concedida una sola vez.
    missionProgress: defineTable({
      kingdomId: v.id("kingdoms"),
      progressId: v.string(), // id de misión; "daily:<id>:<día>" para diarias; "stage:<n>" para premios de etapa
      missionId: v.string(),
      kind: v.string(), // stage | daily | secret | stageReward
      stage: v.optional(v.number()),
      title: v.string(),
      rewardSummary: v.string(),
      completedAt: v.number(),
      rewardGranted: v.boolean(),
      seenAt: v.optional(v.number()),
    })
      .index("by_kingdom", ["kingdomId"])
      .index("by_kingdom_and_progress", ["kingdomId", "progressId"])
      // [2026-12-17 eficiencia] Celebraciones pendientes sin leer todo el historial.
      .index("by_kingdom_reward_seen", ["kingdomId", "rewardGranted", "seenAt"]),
    missionCounters: defineTable({
      kingdomId: v.id("kingdoms"),
      dayKey: v.string(),
      lifetime: v.any(),
      daily: v.any(),
      updatedAt: v.number(),
    }).index("by_kingdom", ["kingdomId"]),

    // Código de recuperación de la cuenta (sección 5 de CLAUDE.md, [DECISIÓN 21-10-2026]).
    // Solo se guarda el hash SHA-256; el código en claro se muestra una única vez al jugador.
    accountRecovery: defineTable({
      userId: v.id("users"),
      codeHash: v.string(),
      issuedAt: v.number(),
      lastUsedAt: v.optional(v.number()),
      failedAttempts: v.number(),
      lockedUntil: v.optional(v.number()),
    }).index("by_user", ["userId"]),

    // Compensación extraordinaria por caída de la plataforma: 1 reclamación atómica por cuenta (userId) e incidente.
    outageCompensations: defineTable({
      userId: v.string(),
      incidentId: v.optional(v.string()),
      campaignId: v.string(),
      status: v.union(v.literal("pending"), v.literal("claimed")),
      resources: v.object({
        gold: v.number(),
        wood: v.number(),
        stone: v.number(),
        iron: v.number(),
        food: v.number(),
      }),
      claimedKingdomId: v.optional(v.id("kingdoms")),
      createdAt: v.number(),
      claimedAt: v.optional(v.number()),
    })
      .index("by_user", ["userId"])
      .index("by_user_and_campaign", ["userId", "campaignId"])
      .index("by_user_and_incident", ["userId", "incidentId"]),

    // [2026-12-17] Plan persistido de la ventana de reapertura, un documento
    // por reino. La planificación global se fija reino a reino antes de
    // ejecutar ningún lote (la mutación única superaba el límite de 1 s de
    // Convex Cloud); la ejecución avanza por fases con cursor y es
    // idempotente. Solo lo escribe/lee la herramienta interna de reapertura.
    reopeningPlans: defineTable({
      operationId: v.string(),
      order: v.number(),
      kingdomId: v.id("kingdoms"),
      kingdomName: v.string(),
      civilization: v.optional(v.string()),
      status: v.string(), // planned | executing | done
      phase: v.string(), // amnesty | territories | cities | fogDelete | fogInsert | final | done
      cursor: v.number(),
      reopenAt: v.number(),
      capitalFrom: v.object({ q: v.number(), r: v.number() }),
      capitalTo: v.object({ q: v.number(), r: v.number() }),
      delta: v.object({ q: v.number(), r: v.number() }),
      anchorDistance: v.number(),
      zoneRadiusUsed: v.number(),
      keptCells: v.array(v.object({
        docId: v.optional(v.string()),
        fromQ: v.number(), fromR: v.number(), toQ: v.number(), toR: v.number(),
        cityKey: v.string(), isHome: v.boolean(),
      })),
      releasedDocIds: v.array(v.string()),
      territoriesBefore: v.number(),
      releasedCount: v.number(),
      censusBefore: v.optional(v.number()),
      censusAfter: v.optional(v.number()),
      censusParts: v.optional(v.any()),
      terrainBonusBefore: v.optional(v.any()),
      terrainBonusAfter: v.optional(v.any()),
      summary: v.optional(v.any()),
      createdAt: v.number(),
      updatedAt: v.number(),
      completedAt: v.optional(v.number()),
    })
      .index("by_operation", ["operationId"])
      .index("by_operation_and_kingdom", ["operationId", "kingdomId"])
      .index("by_operation_and_status", ["operationId", "status"]),

    // Registro persistente e inmutable para usuarios normales de saneamientos del límite de 100 territorios (Punto 2).
    territoryCapAuditLogs: defineTable({
      operationId: v.string(),
      executedAt: v.number(),
      adminIdentity: v.string(),
      mode: v.union(v.literal("dryRun"), v.literal("effective")),
      kingdomId: v.id("kingdoms"),
      kingdomName: v.string(),
      initialTerritoryCount: v.number(),
      capitalCellId: v.string(),
      keptCellIds: v.array(v.string()),
      releasedCellIds: v.array(v.string()),
      releasedCount: v.number(),
      referentialIntegrityBefore: v.any(),
      referentialIntegrityAfter: v.any(),
      outcome: v.union(
        v.literal("simulated"),
        v.literal("cleaned"),
        v.literal("noop"),
        v.literal("skipped_demo"),
        v.literal("blocked")
      ),
      errors: v.array(v.string()),
      requestedScope: v.optional(v.union(v.literal("single_kingdom"), v.literal("all_kingdoms"))),
      requestedKingdomId: v.optional(v.string()),
      targetKingdomIds: v.optional(v.array(v.string())),
    })
      .index("by_operation", ["operationId"])
      .index("by_operation_and_kingdom", ["operationId", "kingdomId"])
      .index("by_kingdom", ["kingdomId"]),
  },
  {
    schemaValidation: false,
    strictTableNameTypes: false,
  }
);

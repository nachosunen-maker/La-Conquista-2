# Norma espía + ejército (2026-12-17, decisión de Nacho)

> «Los 100 territorios adyacentes a la capital hay que explorarlos con
> espías y conquistarlos con ejército si aún no se ha llegado a ese tamaño
> de ciudad».

Cada casilla nueva hasta el tope de 100/ciudad: **primero** despejada con
una misión de espía completada, **después** conquistada con marcha de
ejército adyacente a territorio/ciudad propia. Ningún camino automático o
gratuito concede territorios. Ver una casilla no es haberla explorado con
espías: la vista inicial (radio 1 alrededor de la capital) y la visión de
la reapertura (radio 5) dan visión, nunca propiedad ni derecho de
conquista. Poseer ya una casilla no exige re-explorarla.

## Cómo se distingue «explorada con espía» de «visible»

`exploredTerritories.source`:

| Origen | Significado | ¿Habilita conquistar? |
|---|---|---|
| `"spy"` | Misión de espía completada (`completeExpedition`) | Sí |
| `"reopening"` | Visión de la migración de reapertura (radio 5 + propias) | No, solo visión |
| `"expedition"` | Expedición heredada sin espías | No |

Filas heredadas sin `source`: la reapertura del 2026-12-17 borró toda la
niebla previa e insertó su visión con la nota «Reapertura: entorno de la
nueva capital», así que una fila sin marca con esa nota es visión de
migración y una fila sin marca con cualquier otra nota (o sin nota) solo
pudo nacer de una misión de espía completada tras la reapertura, el único
otro escritor de la tabla. Criterio en `isSpyExploredRecord`
(`convex/explorationRules.ts`); consultas en `readSpyExploredCellIds` /
`hasSpyExploredCell` (`convex/territories.ts`).

La misión de espía se puede mandar a una casilla visible aún no explorada
con espías (vista inicial o reapertura); al completarse, la fila de visión
asciende a `source: "spy"` sin duplicarse y sin quitar la visión. Las
misiones de espía ya vencidas se registran antes de lanzar/resolver una
marcha de conquista, para no bloquear por un trámite pendiente.

## Tabla de caminos de ganar una casilla

Escrituras de `ownerKingdomId` en todo el servidor (auditoría 2026-12-17):

| Camino | ¿Espía + ejército? | ¿Concede sin explorar/conquistar? | Veredicto |
|---|---|---|---|
| Marcha neutral (`army.ts` `resolveMarch`) | Sí: `launchAttack` y la llegada exigen fila de espía, ≥1 tropa (espías no valen), adyacencia, 100/ciudad y círculo protegido | No | Camino válido |
| Transferencia tras victoria (`army.ts` `resolveMarch`, rama enemiga) | Sí: misma `validateTerritoryAcquisitionRule` al transferir; el lanzamiento manual contra rival sigue cerrado (Parlamento) | No; ganar sin espía previo no transfiere | Camino válido |
| Parlamento (`parliament.ts` `resolveChallenge`) | No aplica | No concede casilla: solo honor/gloria/moral/bajas; `pendingTerritoryClaims` siempre 0 | Sin concesión |
| Fundación con caravana (`caravans.ts`) | Camino aprobado distinto: destino conocido (visión), costes, tecnología, separación 15 y círculo protegido; 1 casilla de la ciudad nueva | No es conquista de hexágono: es la casilla de la ciudad fundada, como estaba aprobado | Se mantiene como está |
| Spawn capital (`territories.ts` `ensureHomeTerritory`) | No aplica | 1 casilla capital al fundar el reino (excepción aprobada); idempotente si ya posee | Se mantiene |
| Recolocación admin supersedida (`territories.ts` `applyKingdomSpawnRelocation*`) | No | **Antes sí**: con 2..99 territorios conservaba la capital antigua y sumaba +1. **Ahora no**: intercambio 1×1 (la antigua se libera siempre), postcondición de ganancia neta cero con rollback, y sin capital antigua que intercambiar aborta | Cerrada a regalos |
| Migración de reapertura (`reopeningMigration.ts`) | No aplica | No concede netas: traslada y recorta a 100/ciudad lo ya poseído; su niebla radio 5 queda marcada `source: "reopening"` (visión, no exploración) | Sin concesión neta |
| Misiones/recompensas (`missions.ts`) | No aplica | No: `MissionReward` es recursos/honor/gloria/tropas/bonus, sin territorio | Sin concesión |
| Compensación por caída (`compensation.ts`) | No aplica | No: solo recursos | Sin concesión |
| Bots (`bots.ts` `attackBot`) | No aplica | No: solo honor/gloria/moral/bajas, sin territorio ni reclamaciones | Sin concesión |
| Reclamación gratuita (`territories.ts` `claimFreeTerritory`) | No | No: rechaza siempre; `pendingTerritoryClaims` es campo heredado que nadie incrementa y el helper puro `canClaimTerritory` no tiene llamador en ninguna mutación | Retirada |
| Bonus diario, mercado, tecnologías, limpieza de tope, reducción de mapa, reset | No aplica | No escriben propietario nuevo (recursos, liberaciones o borrados) | Sin concesión |

## Tests

`convex/spyConquestRule.test.ts`: adyacente en vista inicial sin espía no
conquistable y tras misión completada + ejército sí; visión de reapertura
(con marca y heredada por nota) no habilita y la misión asciende la fila;
explorada sin tropas no se concede; marcha heredada sin espía no anexa;
transferencia tras victoria exige espía; Parlamento, misión, compensación
y bot no conceden casilla. La recolocación sin ganancia neta queda cubierta
en `convex/mapPerformance.test.ts`.

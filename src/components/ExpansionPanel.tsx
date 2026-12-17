import React from 'react';
import { useMutation, useQuery } from 'convex/react';
import { makeFunctionReference } from 'convex/server';
import { Castle, Clock, GraduationCap, MapPin, Route, Tent } from 'lucide-react';
import { EXPANSION, MAP } from '../../convex/balanceConfig';
import { hexDistance, marchTimeSeconds, parseCellId, type HexCoord } from '../../convex/territoryRules';
import { foundationCaravanImage } from '../gameImages';
import {
  PanelSection,
  ProgressRow,
  RESOURCE_LABELS,
  RESOURCE_ORDER,
  StatusMessages,
  cardClass,
  formatCosts,
  formatDateTime,
  formatSecondsDuration,
  inputClass,
  normalizeErrorMessage,
  primaryButton,
  readOnlyNote,
  useServerClock,
} from './shared';

const getFoundationStateQuery = makeFunctionReference<'query'>('caravans:getFoundationState');
const createFoundationCaravanMutation = makeFunctionReference<'mutation'>('caravans:createFoundationCaravan');

/** Contrato de `caravans:getFoundationState` (convex/caravans.ts). */
interface FoundationState {
  maxTerritoriesPerCity?: number;
  cityTerritorySummary?: Array<{
    cityKey: string;
    name: string;
    isCapital: boolean;
    territoryCount: number;
    maxTerritories: number;
  }>;
  citiesOwned: number;
  maxCities: number;
  absoluteMaxCities: number;
  minSeparationHex: number;
  nextCityNumber: number;
  nextCaravanCosts: Record<string, number> | null;
  cities: Array<{ name: string; cellId: string; q: number; r: number; foundedAt: number }>;
  caravans: Array<{
    cityNumber: number;
    cityName: string;
    targetCellId: string;
    status: string;
    startedAt: number;
    completesAt: number;
  }>;
}

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX'] as const;

const CARAVAN_STATUS_LABELS: Record<string, string> = {
  en_ruta: 'en ruta',
  fundada: 'fundada',
  fallida: 'fallida',
};

function parseIntegerInput(value: string): number | null {
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * Panel de Expansión: ciudades fundadas, caravanas de fundación en ruta y
 * lanzamiento de la siguiente caravana (`caravans:getFoundationState` /
 * `caravans:createFoundationCaravan`). El destino se elige por coordenadas
 * (la selección de casilla del Mapa es estado interno de MapPanel); el
 * servidor valida de nuevo separación, ocupación, desbloqueo y recursos.
 */
export function ExpansionPanel(props: {
  kingdomId: string;
  isOwner: boolean;
  capitalName: string;
  homeTerritoryId: string | null;
  onOpenUniversity: () => void;
  onOpenMap: () => void;
}) {
  const { kingdomId, isOwner, capitalName, homeTerritoryId, onOpenUniversity, onOpenMap } = props;
  // getFoundationState solo autoriza al dueño: en consulta de solo lectura
  // (reino de demostración) no se lanza la query para no tumbar la vista.
  const state = useQuery(
    getFoundationStateQuery,
    isOwner ? { kingdomId } : 'skip',
  ) as FoundationState | undefined;
  const createCaravan = useMutation(createFoundationCaravanMutation);
  const now = useServerClock(undefined);

  const [cityName, setCityName] = React.useState('');
  const [targetQ, setTargetQ] = React.useState('');
  const [targetR, setTargetR] = React.useState('');
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);

  const capitalCoord: HexCoord | null = homeTerritoryId ? parseCellId(homeTerritoryId) : null;

  const editForm = (apply: () => void) => {
    apply();
    setConfirming(false);
    setError(null);
    setMessage(null);
  };

  if (!isOwner) {
    return (
      <PanelSection icon={<Tent className="w-4 h-4 text-[#d4af37]" />} title="Expansión">
        <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">
          Las ciudades y caravanas de fundación solo pueden consultarse en tu propio reino.
        </p>
        <p className="text-[11px] text-[#8e816d]">{readOnlyNote}</p>
      </PanelSection>
    );
  }

  if (!state) {
    return <p className="text-xs text-[#8e816d] italic p-4">Consultando la expansión del reino en el servidor…</p>;
  }

  const inTransit = state.caravans.filter((caravan) => caravan.status === 'en_ruta');
  const resolved = state.caravans
    .filter((caravan) => caravan.status !== 'en_ruta')
    .slice()
    .sort((a, b) => b.completesAt - a.completesAt);
  const committed = state.citiesOwned + inTransit.length;
  const atAbsoluteMax = committed >= state.absoluteMaxCities;
  const slotUnlocked = !atAbsoluteMax && committed < state.maxCities;
  // Para fundar la ciudad `committed + 1` hace falta Nuevos Horizontes de
  // nivel `committed` (capital = ciudad 1; nivel I desbloquea la 2.ª).
  const neededHorizonsLevel = committed;
  const neededHorizonsName =
    neededHorizonsLevel >= 1 && neededHorizonsLevel <= ROMAN.length
      ? `Nuevos Horizontes ${ROMAN[neededHorizonsLevel - 1]}`
      : null;

  const sortedCities = state.cities.slice().sort((a, b) => a.foundedAt - b.foundedAt);

  // --- Validación del destino (el servidor repite todas estas comprobaciones
  // y además la ocupación y la separación frente a ciudades ajenas) ---
  const parsedQ = parseIntegerInput(targetQ);
  const parsedR = parseIntegerInput(targetR);
  const target: HexCoord | null = parsedQ !== null && parsedR !== null ? { q: parsedQ, r: parsedR } : null;
  const trimmedName = cityName.trim();
  const nameValid = trimmedName.length >= 3 && trimmedName.length <= 40;

  const knownCityCoords: Array<{ label: string; coord: HexCoord }> = [
    ...(capitalCoord ? [{ label: `tu capital (${capitalName})`, coord: capitalCoord }] : []),
    ...sortedCities.map((city) => ({ label: `tu ciudad ${city.name}`, coord: { q: city.q, r: city.r } })),
    // Las caravanas en ruta ya ocupan plaza y destino: se exige la misma
    // separación frente a ellas para no fundar dos ciudades pegadas.
    ...inTransit.flatMap((caravan) => {
      const coord = parseCellId(caravan.targetCellId);
      return coord ? [{ label: `el destino de tu caravana hacia ${caravan.cityName}`, coord }] : [];
    }),
  ];

  let targetProblem: string | null = null;
  let distanceFromCapital: number | null = null;
  let estimatedSeconds: number | null = null;
  if (target) {
    if (hexDistance(target, { q: 0, r: 0 }) > MAP.RADIUS) {
      targetProblem = `La casilla (${target.q}, ${target.r}) está fuera del mapa (radio ${MAP.RADIUS}).`;
    } else {
      const tooClose = knownCityCoords.find(
        (known) => hexDistance(known.coord, target) < state.minSeparationHex,
      );
      if (tooClose) {
        targetProblem =
          `Demasiado cerca de ${tooClose.label}: hay ${hexDistance(tooClose.coord, target)} hexágonos ` +
          `y se exigen ${state.minSeparationHex} de separación entre ciudades.`;
      }
    }
    if (capitalCoord) {
      distanceFromCapital = hexDistance(capitalCoord, target);
      // Misma matemática que el servidor: 1.800 s/hexágono ×1,5 (carro
      // cargado), con los topes de marcha. Las bonificaciones de velocidad
      // de marcha de tus tecnologías pueden acortarlo en el servidor.
      estimatedSeconds = marchTimeSeconds(distanceFromCapital, 1, EXPANSION.CARAVAN_MARCH_MULTIPLIER);
    }
  }

  const formReady =
    slotUnlocked && nameValid && target !== null && targetProblem === null && capitalCoord !== null;
  const totalCost = state.nextCaravanCosts
    ? RESOURCE_ORDER.reduce((sum, resource) => sum + (state.nextCaravanCosts?.[resource] ?? 0), 0)
    : null;

  const handleLaunch = async () => {
    if (!formReady || !target || busy) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const result = await createCaravan({
        kingdomId,
        targetQ: target.q,
        targetR: target.r,
        cityName: trimmedName,
      });
      const arrival =
        result && typeof result.completesAt === 'number'
          ? ` Llegada prevista: ${formatDateTime(result.completesAt)}.`
          : '';
      setMessage(
        `Caravana de fundación lanzada hacia (${target.q}, ${target.r}) para fundar ${trimmedName}.${arrival}`,
      );
      setCityName('');
      setTargetQ('');
      setTargetR('');
      setConfirming(false);
    } catch (err) {
      // El mensaje del servidor se muestra tal cual (solo se retira la
      // envoltura técnica de Convex): separación, ocupación, desbloqueo o
      // recursos insuficientes los decide él.
      setError(normalizeErrorMessage(err));
      setConfirming(false);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <PanelSection
        icon={<Tent className="w-4 h-4 text-[#d4af37]" />}
        title="Expansión: ciudades y caravanas de fundación"
        aside={
          <span>
            {state.citiesOwned} de {state.maxCities} ciudades desbloqueadas · máximo absoluto{' '}
            {state.absoluteMaxCities}
          </span>
        }
      >
        <div className="flex flex-col sm:flex-row gap-4">
          <img
            src={foundationCaravanImage()}
            alt="Caravana de fundación con su representante diplomático"
            className="w-full sm:w-56 h-40 object-cover rounded-lg border border-[#2c2419] flex-shrink-0"
            loading="lazy"
            decoding="async"
            onError={(e) => {
              e.currentTarget.style.display = 'none';
            }}
          />
          <div className="text-xs text-[#c7beac] space-y-2">
            <p>
              Con <strong className="text-[#e6ded0]">Nuevos Horizontes</strong> (rama Expansión de la
              Universidad) desbloqueas fundar ciudades nuevas, hasta {state.absoluteMaxCities} contando la
              capital. Cada ciudad nueva exige una caravana de fundación que sale de tu capital y marcha
              hasta la casilla elegida, a {state.minSeparationHex} hexágonos como mínimo de cualquier otra
              ciudad.
            </p>
            <p>
              Sé honesto contigo mismo antes de gastar: la ciudad nace <em>desde cero</em>, sin edificios,
              población ni producción propios que gestionar; hoy fundarla marca tu ciudad en el mapa y tu
              reino se sigue gestionando desde la capital. La caravana tampoco se puede cancelar ni
              interceptar en ruta con las reglas actuales. Si al llegar la casilla ya tiene dueño o ha
              quedado demasiado cerca de una ciudad fundada mientras tanto, la fundación fracasa y se
              devuelve la mitad del coste.
            </p>
            {state.cityTerritorySummary && state.cityTerritorySummary.length > 0 && (
              <p aria-label="Hexágonos por ciudad">
                Hexágonos por ciudad (máximo {state.maxTerritoriesPerCity ?? 100} por ciudad):{' '}
                {state.cityTerritorySummary
                  .map((city) => `${city.name}: ${city.territoryCount}/${city.maxTerritories}`)
                  .join(' · ')}
              </p>
            )}
            <div className="flex flex-wrap gap-1.5 pt-1" aria-label="Plazas de ciudad">
              {Array.from({ length: state.absoluteMaxCities }, (_, index) => {
                const number = index + 1;
                const founded = number <= state.citiesOwned;
                const enRoute = !founded && number <= committed;
                const unlocked = number <= state.maxCities;
                return (
                  <span
                    key={number}
                    title={
                      founded
                        ? `Ciudad ${number}: fundada`
                        : enRoute
                          ? `Ciudad ${number}: caravana en ruta`
                          : unlocked
                            ? `Ciudad ${number}: desbloqueada, sin fundar`
                            : `Ciudad ${number}: bloqueada (Nuevos Horizontes ${ROMAN[number - 2] ?? ''})`
                    }
                    className={`min-w-[26px] h-[26px] px-1 rounded border text-[11px] font-mono flex items-center justify-center ${
                      founded
                        ? 'border-[#6e5520] bg-[#2a1f10] text-[#d4af37]'
                        : enRoute
                          ? 'border-amber-800/60 bg-amber-950/30 text-amber-300'
                          : unlocked
                            ? 'border-[#3b3121] bg-[#14110d] text-[#c7beac]'
                            : 'border-[#2b2419] bg-[#100e0b] text-[#695d4c]'
                    }`}
                  >
                    {number}
                  </span>
                );
              })}
            </div>
            <p className="text-[11px] text-[#8e816d]">
              Dorado: fundada · ámbar: caravana en ruta · claro: desbloqueada sin fundar · oscuro: aún
              bloqueada.
            </p>
          </div>
        </div>
      </PanelSection>

      <PanelSection
        icon={<Castle className="w-4 h-4 text-[#d4af37]" />}
        title="Tus ciudades"
        aside={<span>{state.citiesOwned} fundada(s), capital incluida</span>}
      >
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className={`${cardClass} text-[11px] space-y-1`}>
            <div className="flex items-start justify-between gap-2">
              <span className="font-semibold text-[#f0e8d4] text-xs">{capitalName}</span>
              <span className="px-2 py-0.5 rounded border border-[#6e5520] bg-[#241a10] text-[#d4af37] text-[10px] uppercase tracking-wider shrink-0">
                Capital
              </span>
            </div>
            <p className="text-[#8e816d]">
              {capitalCoord
                ? `Coordenadas (${capitalCoord.q}, ${capitalCoord.r}) · de aquí salen las caravanas`
                : 'Tu reino aún no tiene capital en el mapa.'}
            </p>
          </div>
          {sortedCities.map((city) => (
            <div key={city.cellId} className={`${cardClass} text-[11px] space-y-1`}>
              <span className="font-semibold text-[#f0e8d4] text-xs block">{city.name}</span>
              <p className="text-[#8e816d]">
                Coordenadas ({city.q}, {city.r}) · fundada el {formatDateTime(city.foundedAt)}
              </p>
            </div>
          ))}
        </div>
        {sortedCities.length === 0 && (
          <p className="text-xs text-[#8e816d] italic">
            Todavía no has fundado ninguna ciudad nueva: solo tienes tu capital.
          </p>
        )}
      </PanelSection>

      <PanelSection
        icon={<Route className="w-4 h-4 text-sky-400" />}
        title="Caravanas en ruta"
        aside={<span>{inTransit.length} en marcha</span>}
      >
        {inTransit.length > 0 ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {inTransit.map((caravan) => {
              const destination = parseCellId(caravan.targetCellId);
              return (
                <ProgressRow
                  key={`${caravan.cityNumber}-${caravan.targetCellId}-${caravan.startedAt}`}
                  title={`Ciudad ${caravan.cityNumber}: ${caravan.cityName}`}
                  subtitle={`Destino (${destination ? `${destination.q}, ${destination.r}` : caravan.targetCellId}) · llegada ${formatDateTime(caravan.completesAt)}`}
                  startedAt={caravan.startedAt}
                  durationMs={caravan.completesAt - caravan.startedAt}
                  serverTimeMs={now}
                />
              );
            })}
          </div>
        ) : (
          <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">
            Ninguna caravana de fundación está en ruta ahora mismo.
          </p>
        )}
        {resolved.length > 0 && (
          <div className="text-[11px] text-[#8e816d] space-y-1">
            <span className="font-semibold text-[#c7beac] block">Caravanas anteriores</span>
            {resolved.map((caravan) => (
              <p key={`${caravan.cityNumber}-${caravan.targetCellId}-${caravan.startedAt}`}>
                Ciudad {caravan.cityNumber}: {caravan.cityName} → ({caravan.targetCellId}) ·{' '}
                {CARAVAN_STATUS_LABELS[caravan.status] ?? caravan.status} · llegada{' '}
                {formatDateTime(caravan.completesAt)}
              </p>
            ))}
          </div>
        )}
      </PanelSection>

      <PanelSection
        icon={<MapPin className="w-4 h-4 text-[#d4af37]" />}
        title={
          atAbsoluteMax
            ? 'Has alcanzado el máximo de ciudades'
            : `Fundar la ciudad ${state.nextCityNumber}`
        }
        aside={
          state.nextCaravanCosts ? (
            <span>
              Coste de la caravana: {formatCosts(state.nextCaravanCosts)}
              {totalCost !== null ? ` · total ${totalCost.toLocaleString('es-ES')} recursos` : ''}
            </span>
          ) : undefined
        }
      >
        {state.nextCaravanCosts && (
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
            {RESOURCE_ORDER.map((resource) => (
              <div key={resource} className={`${cardClass} text-center`}>
                <span className="text-[10px] text-[#8e816d] uppercase tracking-wider block">
                  {RESOURCE_LABELS[resource]}
                </span>
                <span className="text-sm font-bold text-[#e6ded0] font-serif">
                  {(state.nextCaravanCosts?.[resource] ?? 0).toLocaleString('es-ES')}
                </span>
              </div>
            ))}
          </div>
        )}

        {atAbsoluteMax ? (
          <p className="text-xs text-[#c7beac]">
            Ya tienes {state.absoluteMaxCities} ciudades entre fundadas y caravanas en ruta, el máximo
            absoluto del reino. No se pueden lanzar más caravanas de fundación.
          </p>
        ) : !slotUnlocked ? (
          <div className="space-y-2 text-xs text-[#c7beac]">
            <p>
              {state.maxCities <= 1 ? (
                <>
                  Aún no has desbloqueado <strong className="text-[#e6ded0]">Nuevos Horizontes I</strong>,
                  así que de momento solo tienes tu capital. Investígala en la{' '}
                  <strong className="text-[#e6ded0]">Universidad</strong>, en la rama{' '}
                  <strong className="text-[#e6ded0]">Expansión</strong>: es una tecnología avanzada y allí
                  verás su coste, su duración y los requisitos de Universidad y edificios. Al completarla
                  podrás lanzar aquí la caravana que funde tu segunda ciudad.
                </>
              ) : (
                <>
                  Has desbloqueado hasta {state.maxCities} ciudades y ya las tienes fundadas o en ruta. Para
                  fundar la ciudad {state.nextCityNumber} investiga{' '}
                  <strong className="text-[#e6ded0]">{neededHorizonsName ?? 'el siguiente nivel de Nuevos Horizontes'}</strong>{' '}
                  en la rama Expansión de la Universidad; cada nivel desbloquea una ciudad más, hasta{' '}
                  {state.absoluteMaxCities}.
                </>
              )}
            </p>
            <button type="button" className={primaryButton} onClick={onOpenUniversity}>
              <span className="inline-flex items-center gap-1.5">
                <GraduationCap className="w-3.5 h-3.5" /> Ir a la Universidad
              </span>
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {!capitalCoord && (
              <p role="alert" className="text-xs text-rose-400">
                Tu reino aún no tiene capital en el mapa, así que la caravana no tiene desde dónde salir.
              </p>
            )}
            <p className="text-[11px] text-[#8e816d]">
              Elige la casilla destino por sus coordenadas axiales (q, r): en la pestaña Mapa, al tocar una
              casilla verás sus coordenadas. Debe estar explorada por tu reino (fuera de la niebla), libre
              de dueño y a {state.minSeparationHex} hexágonos o más de cualquier ciudad (la tuya, las de
              otros reinos y tus caravanas en ruta); el servidor lo comprueba todo al lanzar.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-[11px] text-[#c7beac] space-y-1 block">
                <span className="block">Nombre de la ciudad (3–40 caracteres)</span>
                <input
                  className={`${inputClass} w-full`}
                  type="text"
                  value={cityName}
                  maxLength={40}
                  disabled={busy}
                  placeholder="Ej.: Puerto Nuevo"
                  onChange={(e) => editForm(() => setCityName(e.target.value))}
                />
                <span className="text-[#695d4c] block">{trimmedName.length}/40</span>
              </label>
              <label className="text-[11px] text-[#c7beac] space-y-1 block">
                <span className="block">Coordenada q del destino</span>
                <input
                  className={`${inputClass} w-full`}
                  type="text"
                  inputMode="numeric"
                  value={targetQ}
                  disabled={busy}
                  placeholder="Ej.: 20"
                  onChange={(e) => editForm(() => setTargetQ(e.target.value))}
                />
              </label>
              <label className="text-[11px] text-[#c7beac] space-y-1 block">
                <span className="block">Coordenada r del destino</span>
                <input
                  className={`${inputClass} w-full`}
                  type="text"
                  inputMode="numeric"
                  value={targetR}
                  disabled={busy}
                  placeholder="Ej.: -5"
                  onChange={(e) => editForm(() => setTargetR(e.target.value))}
                />
              </label>
            </div>

            {(targetQ.trim() !== '' || targetR.trim() !== '') && target === null && (
              <p className="text-xs text-amber-300">
                Las coordenadas deben ser números enteros (pueden ser negativos).
              </p>
            )}
            {targetProblem && (
              <p role="alert" className="text-xs text-rose-400">
                {targetProblem}
              </p>
            )}
            {target && !targetProblem && distanceFromCapital !== null && estimatedSeconds !== null && (
              <p className="text-xs text-[#c7beac] flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#d4af37] flex-shrink-0" />
                Destino ({target.q}, {target.r}): {distanceFromCapital} hexágonos desde tu capital ·
                marcha estimada {formatSecondsDuration(estimatedSeconds)} (carro cargado; tus
                bonificaciones de velocidad pueden acortarla).
              </p>
            )}
            {cityName !== '' && !nameValid && (
              <p className="text-xs text-amber-300">
                El nombre debe tener entre 3 y 40 caracteres.
              </p>
            )}

            <div className="flex flex-wrap gap-2">
              <button type="button" className={primaryButton} onClick={onOpenMap} disabled={busy}>
                Ver el mapa para elegir coordenadas
              </button>
              {!confirming && (
                <button
                  type="button"
                  className={primaryButton}
                  disabled={!formReady || busy}
                  onClick={() => {
                    setError(null);
                    setMessage(null);
                    setConfirming(true);
                  }}
                >
                  Revisar lanzamiento
                </button>
              )}
            </div>

            {confirming && target && estimatedSeconds !== null && state.nextCaravanCosts && (
              <div className="bg-[#18140f] border border-[#6e5520] rounded-lg p-3 space-y-2 text-xs text-[#c7beac]">
                <p className="font-semibold text-[#f0e8d4]">Confirma el lanzamiento de la caravana</p>
                <p>
                  Fundar <strong className="text-[#e6ded0]">{trimmedName}</strong> en ({target.q},{' '}
                  {target.r})
                  {distanceFromCapital !== null ? `, a ${distanceFromCapital} hexágonos de tu capital` : ''}.
                </p>
                <p>
                  Coste total que se descontará al lanzar: {formatCosts(state.nextCaravanCosts)}
                  {totalCost !== null ? ` (${totalCost.toLocaleString('es-ES')} recursos en total)` : ''}.
                </p>
                <p>
                  Tiempo de marcha estimado: {formatSecondsDuration(estimatedSeconds)} · llegada
                  aproximada {formatDateTime(now + estimatedSeconds * 1000)} (el servidor fija la hora
                  exacta al lanzar, con tus bonificaciones de velocidad).
                </p>
                <p className="text-[#8e816d]">
                  La ciudad nacerá desde cero, sin edificios propios que gestionar, y la caravana no se
                  podrá cancelar en ruta. Si la casilla se ocupa antes de llegar o queda demasiado cerca
                  de otra ciudad fundada mientras tanto, se devuelve la mitad del coste.
                </p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    className={primaryButton}
                    disabled={busy}
                    onClick={() => void handleLaunch()}
                  >
                    {busy ? 'Lanzando caravana…' : 'Confirmar y lanzar caravana'}
                  </button>
                  <button
                    type="button"
                    className={primaryButton}
                    disabled={busy}
                    onClick={() => setConfirming(false)}
                  >
                    Volver a editar
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
        <StatusMessages error={error} message={message} />
      </PanelSection>
    </div>
  );
}

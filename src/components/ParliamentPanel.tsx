import React, { useState, useMemo, useEffect } from 'react';
import { useConvex, useMutation, useQuery } from 'convex/react';
import { makeFunctionReference } from 'convex/server';
import { Landmark, Swords, Scroll, Eye, Coins, Award, Trophy, Shield, RefreshCw } from 'lucide-react';
import { isTestOrDemoKingdom } from '../../convex/explorationRules';
import {
  getAllActiveBots,
  getRotationCycle,
  BOT_DIFFICULTY_LABELS,
  BOT_DIFFICULTY_LEVELS,
  type BotDefinition,
  type BotDifficulty,
} from '../../convex/botConfig';
import { estimateBotArmy } from '../../convex/botRules';
import {
  PanelSection,
  StatusMessages,
  UNIT_LABELS,
  cardClass,
  dangerButton,
  formatCosts,
  formatDateTime,
  formatSecondsDuration,
  inputClass,
  primaryButton,
  readOnlyNote,
  selectClass,
  useActionState,
  useServerClock,
} from './shared';

const getParliamentQuery = makeFunctionReference<"query">("parliament:getParliament");
const listRivalsQuery = makeFunctionReference<"query">("parliament:listRivals");
const getBattlesQuery = makeFunctionReference<"query">("parliament:getBattles");
const getLeaderboardQuery = makeFunctionReference<"query">("parliament:getLeaderboard");
const listBotsQuery = makeFunctionReference<"query">("bots:listBots");
const requestBotEspionageMutation = makeFunctionReference<"mutation">("bots:requestBotEspionage");
const attackBotMutation = makeFunctionReference<"mutation">("bots:attackBot");
const createChallengeMutation = makeFunctionReference<"mutation">("parliament:createChallenge");
const acceptChallengeMutation = makeFunctionReference<"mutation">("parliament:acceptChallenge");
const rejectChallengeMutation = makeFunctionReference<"mutation">("parliament:rejectChallenge");
const sendPredefinedMessageMutation = makeFunctionReference<"mutation">("parliament:sendPredefinedMessage");
const requestEspionageReportMutation = makeFunctionReference<"mutation">("parliament:requestEspionageReport");
const claimDailyBonusMutation = makeFunctionReference<"mutation">("kingdoms:claimDailyBonus");
const setTaxRateMutation = makeFunctionReference<"mutation">("economy:setTaxRate");

interface ParliamentState {
  serverTimeMs: number;
  writable: boolean;
  parliamentLevel: number;
  requiredParliamentLevel: number;
  badgeCount: number;
  hasMoreClosedChallenges?: boolean;
  windows: Record<string, number>;
  predefinedMessages: ReadonlyArray<{ id: string; text: string }>;
  honor: number;
  glory: number;
  pendingTerritoryClaims: number;
  challenges: Array<{
    _id: string;
    direction: 'incoming' | 'outgoing';
    rivalKingdomId: string;
    rivalName: string;
    challengeType: string;
    status: string;
    createdAt: number;
    expiresAt: number;
    window: string | null;
    scheduledAt: number | null;
    freezeAt: number | null;
    resolvedAt: number | null;
    battleId: string | null;
    distance: number | null;
    marchSeconds: number | null;
    messages: Array<{ fromKingdomId: string; messageId: string; at: number; text: string }>;
  }>;
}

interface RivalsState {
  serverTimeMs: number;
  rivals: Array<{
    kingdomId: string;
    name: string;
    civilization: string | null;
    parliamentLevel: number;
    canBeChallenged: boolean;
    approximatePopulation: number;
    armyEstimate: { min: number; max: number; error: number };
    honor: number;
    distance: number | null;
    espionageReport: { level: number; expiresAt: number; composition: Record<string, { min: number; max: number }> | null } | null;
  }>;
}

interface LeaderboardState {
  serverTimeMs: number;
  rankings: Array<{
    rank: number;
    // Solo presente para el reino propio y rivales ya descubiertos en el mapa.
    kingdomId: string | null;
    name: string;
    monarchName: string;
    civilization: string | null;
    honor: number;
    glory: number;
    isPlayer: boolean;
  }>;
}

interface SideResult {
  name: string;
  initial: number;
  survivors: number;
  casualties: number;
  wounded: number;
  dead: number;
  lossRatio: number;
  retreated: boolean;
  casualtiesComposition: Record<string, number>;
}

interface BattleRecord {
  _id: string;
  resolvedAt: number;
  outcome: string;
  crushingVictory: boolean;
  role: 'attacker' | 'defender';
  report: {
    outcome: string;
    rounds: Array<{ round: number; ratio: number; attackerCasualties: number; defenderCasualties: number }>;
    attacker: SideResult;
    defender: SideResult;
    explanation: string[];
    honorAwarded: { attacker: number; defender: number; pending: boolean };
    gloryAwarded: { attacker: number; defender: number; pending: boolean };
    equipmentWear: { attacker: number; defender: number };
    lootTransferred: boolean;
  };
}

const STATUS_LABELS: Record<string, string> = {
  PENDING: 'Pendiente de respuesta',
  ACCEPTED: 'Aceptado · programado',
  FROZEN: 'Contingentes congelados',
  RESOLVED: 'Resuelto',
  REJECTED: 'Rechazado',
  EXPIRED: 'Caducado',
};

const WINDOW_LABELS: Record<string, string> = {
  proxima: 'Más próxima',
  dias: 'Dentro de unos días',
  semana: 'En una semana',
};

const CIVILIZATION_LABELS: Record<string, string> = {
  ingleses: 'Ingleses', romanos: 'Romanos', griegos: 'Griegos', vikingos: 'Vikingos', bizantinos: 'Bizantinos', arabes: 'Árabes',
  mongoles: 'Mongoles', chinos: 'Chinos', japoneses: 'Japoneses', navajos: 'Navajos', aztecas: 'Aztecas', masais: 'Masáis',
};

const DIFFICULTY_STYLES: Record<string, { badge: string; border: string; text: string }> = {
  facil: { badge: 'bg-emerald-950/40 text-emerald-300 border-emerald-800/50', border: 'border-emerald-900/40', text: 'text-emerald-400' },
  media: { badge: 'bg-sky-950/40 text-sky-300 border-sky-800/50', border: 'border-sky-900/40', text: 'text-sky-400' },
  dificil: { badge: 'bg-amber-950/40 text-amber-300 border-amber-800/50', border: 'border-amber-900/40', text: 'text-amber-400' },
  muy_dificil: { badge: 'bg-orange-950/40 text-orange-300 border-orange-800/50', border: 'border-orange-900/40', text: 'text-orange-400' },
  extrema: { badge: 'bg-rose-950/40 text-rose-300 border-rose-800/50', border: 'border-rose-900/40', text: 'text-rose-400' },
};

export function ParliamentPanel(props: {
  kingdomId: string;
  isOwner: boolean;
  kingdomName: string;
  taxRate: number | null;
  lastDailyBonusAt: number | null;
  dailyBonusCooldownMs: number;
  dailyBonusHonor: number;
}) {
  const { kingdomId, isOwner } = props;
  const convex = useConvex();
  // [Fase 4 eficiencia] Historial acotado: activos + últimos 20 cerrados,
  // «cargar más» sube el límite de 20 en 20 (prefijo estable, sin duplicar).
  const [closedLimit, setClosedLimit] = useState(20);
  const [battlesLimit, setBattlesLimit] = useState(20);
  const parliament = useQuery(getParliamentQuery, kingdomId ? { kingdomId, closedLimit } : "skip") as ParliamentState | undefined;
  const rivals = useQuery(listRivalsQuery, kingdomId ? { kingdomId } : "skip") as RivalsState | undefined;
  const battlesState = useQuery(getBattlesQuery, kingdomId ? { kingdomId, limit: battlesLimit } : "skip") as { battles: BattleRecord[]; hasMoreBattles: boolean } | undefined;
  const battles = battlesState?.battles;
  const leaderboard = useQuery(getLeaderboardQuery, kingdomId ? { kingdomId } : "skip") as LeaderboardState | undefined;
  const createChallenge = useMutation(createChallengeMutation);
  const acceptChallenge = useMutation(acceptChallengeMutation);
  const rejectChallenge = useMutation(rejectChallengeMutation);
  const sendMessage = useMutation(sendPredefinedMessageMutation);
  const requestReport = useMutation(requestEspionageReportMutation);
  const claimDailyBonus = useMutation(claimDailyBonusMutation);
  const setTaxRate = useMutation(setTaxRateMutation);
  const requestBotEspionage = useMutation(requestBotEspionageMutation);
  const attackBot = useMutation(attackBotMutation);
  const serverNow = useServerClock(parliament?.serverTimeMs);
  const action = useActionState();

  const [windowChoice, setWindowChoice] = useState<Record<string, string>>({});
  const [messageChoice, setMessageChoice] = useState<Record<string, string>>({});
  const [taxInput, setTaxInput] = useState<number | null>(null);
  const [openBattle, setOpenBattle] = useState<string | null>(null);
  const [remoteBotData, setRemoteBotData] = useState<any>(null);
  const [botTab, setBotTab] = useState<'permanent' | 'rotating'>('permanent');

  useEffect(() => {
    if (!kingdomId) return;
    let cancelled = false;
    convex
      .query(listBotsQuery, { kingdomId })
      .then((data) => {
        if (!cancelled) setRemoteBotData(data);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [kingdomId, convex]);

  const localRotation = useMemo(() => getRotationCycle(serverNow), [serverNow]);
  const localActiveBots = useMemo(() => getAllActiveBots(serverNow), [serverNow]);

  const botData = useMemo(() => {
    if (remoteBotData) return remoteBotData;
    return {
      serverTimeMs: serverNow,
      parliamentLevel: parliament?.parliamentLevel ?? 0,
      requiredParliamentLevel: parliament?.requiredParliamentLevel ?? 1,
      canEngageBots: (parliament?.parliamentLevel ?? 0) >= (parliament?.requiredParliamentLevel ?? 1),
      rotationCycle: localRotation.cycleIndex,
      cycleExpiresAtMs: localRotation.cycleExpiresAtMs,
      hasEspionage1: true,
      hasEspionage2: false,
      hasEspionage3: false,
      hasEspionage4: false,
      playerEspionageLevel: 1,
      espionageCost: 100,
      bots: localActiveBots.map((bot) => {
        const est = estimateBotArmy(bot, 0);
        return {
          id: bot.id,
          monarchName: bot.monarchName,
          name: bot.name,
          civilization: bot.civilization,
          difficulty: bot.difficulty,
          difficultyLabel: BOT_DIFFICULTY_LABELS[bot.difficulty],
          militaryLevel: BOT_DIFFICULTY_LEVELS[bot.difficulty].level,
          isPermanent: bot.isPermanent,
          description: bot.description,
          armyEstimate: est.total,
          compositionEstimate: null,
          espionageReport: null,
        };
      }),
    };
  }, [remoteBotData, serverNow, parliament, localRotation, localActiveBots]);

  const displayBots = useMemo(() => {
    if (!botData?.bots) return [];
    return botData.bots.filter((b: any) => (botTab === 'permanent' ? b.isPermanent : !b.isPermanent));
  }, [botData, botTab]);

  const visibleRivals = useMemo(() => {
    if (!rivals?.rivals) return [];

    const seenIds = new Set<string>();
    const seenNames = new Set<string>();
    const filtered: typeof rivals.rivals = [];

    for (const rival of rivals.rivals) {
      if (rival.kingdomId === kingdomId) continue;
      if (seenIds.has(rival.kingdomId)) continue;
      if (isTestOrDemoKingdom({ name: rival.name })) continue;

      const normName = (rival.name || '').toLowerCase().trim();
      if (normName && seenNames.has(normName)) continue;
      if (normName) seenNames.add(normName);

      seenIds.add(rival.kingdomId);
      filtered.push(rival);
    }

    return filtered;
  }, [rivals?.rivals, kingdomId]);

  if (!parliament) {
    return <p className="text-xs text-[#8e816d] italic p-4">Convocando al Parlamento…</p>;
  }
  const writable = isOwner && parliament.writable;
  const hasParliament = parliament.parliamentLevel >= parliament.requiredParliamentLevel;
  const currentTax = taxInput ?? Math.round((props.taxRate ?? 0.1) * 100);
  const nextBonusAt = (props.lastDailyBonusAt ?? 0) + props.dailyBonusCooldownMs;
  const bonusAvailable = serverNow >= nextBonusAt;

  const handleCreate = (rivalKingdomId: string, rivalName: string) =>
    action.run(`challenge-${rivalKingdomId}`, async () => {
      const result = await createChallenge({ challengerKingdomId: kingdomId, targetKingdomId: rivalKingdomId, challengeType: 'batalla' });
      if (result && result.success === false) return result;
      return `Desafío enviado a ${rivalName}; caduca ${formatDateTime(result.expiresAt)}${typeof result.distance === 'number' ? ` · distancia ${result.distance} hexágonos` : ''}.`;
    });

  const handleAccept = (challengeId: string) =>
    action.run(`accept-${challengeId}`, async () => {
      const result = await acceptChallenge({ kingdomId, challengeId, window: windowChoice[challengeId] ?? 'proxima' });
      if (result && result.success === false) return result;
      return `Batalla programada para ${formatDateTime(result.scheduledAt)}; los contingentes se congelan ${formatDateTime(result.freezeAt)}.`;
    });

  const handleReject = (challengeId: string, rivalName: string) => {
    if (!window.confirm(`¿Rechazar el desafío de ${rivalName}? Se aplica una penalización del 2 % de cada recurso (mínimo 10, máximo 500).`)) return;
    action.run(`reject-${challengeId}`, async () => {
      const result = await rejectChallenge({ kingdomId, challengeId });
      if (result && result.success === false) return result;
      return `Desafío rechazado. Penalización aplicada: ${formatCosts(result.penalty)}.`;
    });
  };

  const handleMessage = (challengeId: string) =>
    action.run(`message-${challengeId}`, async () => {
      const result = await sendMessage({ kingdomId, challengeId, messageId: messageChoice[challengeId] ?? parliament.predefinedMessages[0].id });
      if (result && result.success === false) return result;
      return `Mensaje enviado: "${result.text}".`;
    });

  const handleSpy = (targetKingdomId: string, name: string) =>
    action.run(`spy-${targetKingdomId}`, async () => {
      const result = await requestReport({ kingdomId, targetKingdomId });
      if (result && result.success === false) return result;
      return `Informe de ${name} (nivel ${result.level}) por ${result.cost} oro: ejército estimado ${result.estimate.min}-${result.estimate.max}.`;
    });

  const handleBotSpy = (botId: string, botName: string) =>
    action.run(`spy-bot-${botId}`, async () => {
      try {
        const result: any = await requestBotEspionage({ kingdomId, botId });
        if (result && result.success === false) return result;
        convex.query(listBotsQuery, { kingdomId }).then((d) => setRemoteBotData(d)).catch(() => {});
        return `Informe de espionaje sobre ${botName} (nivel ${result.level}) por ${result.cost} oro: ejército estimado ${result.estimate.min}–${result.estimate.max}.`;
      } catch (err: any) {
        return { success: false, error: err?.message ?? `Error al espiar a ${botName}.` };
      }
    });

  const handleBotAttack = (botId: string, botName: string) =>
    action.run(`attack-bot-${botId}`, async () => {
      try {
        const result: any = await attackBot({ kingdomId, botId });
        if (result && result.success === false) return result;
        convex.query(listBotsQuery, { kingdomId }).then((d) => setRemoteBotData(d)).catch(() => {});
        const outcome = result.outcome === 'victoria'
          ? `¡Victoria contra ${botName}!${result.crushingVictory ? ' (Victoria aplastante)' : ''}`
          : result.outcome === 'empate'
          ? `Empate técnico contra ${botName}.`
          : `Derrota ante ${botName}.`;
        if (result.battleId) setOpenBattle(result.battleId);
        return `Combate finalizado: ${outcome} Revisa el informe en el Historial de Batallas.`;
      } catch (err: any) {
        return { success: false, error: err?.message ?? `Error al combatir con ${botName}.` };
      }
    });

  const handleBonus = () =>
    action.run('bonus', async () => {
      const result = await claimDailyBonus({ kingdomId });
      if (result && result.success === false) return result;
      return `Bonus diario reclamado: +${result.awarded} honor (total ${result.honor}).`;
    });

  const handleTax = () =>
    action.run('tax', async () => {
      const result = await setTaxRate({ kingdomId, taxRate: currentTax / 100 });
      if (result && result.success === false) return result;
      setTaxInput(null);
      return `Tasa impositiva fijada en ${Math.round(result.taxRate * 100)} %.`;
    });

  const incoming = parliament.challenges.filter((c) => c.direction === 'incoming');
  const outgoing = parliament.challenges.filter((c) => c.direction === 'outgoing');

  const renderChallenge = (c: ParliamentState['challenges'][number]) => {
    const countdownTarget = c.status === 'PENDING' ? c.expiresAt : c.status === 'ACCEPTED' ? c.freezeAt : c.status === 'FROZEN' ? c.scheduledAt : null;
    const countdown = countdownTarget ? Math.max(0, (countdownTarget - serverNow) / 1000) : null;
    return (
      <div key={c._id} className={`${cardClass} text-[11px] space-y-2`}>
        <div className="flex items-center justify-between gap-2">
          <span className="font-semibold text-[#f0e8d4] text-xs">
            {c.direction === 'incoming' ? `${c.rivalName} te desafía` : `Desafío a ${c.rivalName}`}
          </span>
          <span className="text-[10px] uppercase tracking-wider text-[#d4af37]">{STATUS_LABELS[c.status] ?? c.status}</span>
        </div>
        <p className="text-[#8e816d]">
          Creado {formatDateTime(c.createdAt)}
          {c.distance !== null ? ` · distancia ${c.distance} hexágonos` : ''}
          {c.marchSeconds !== null ? ` · marcha ${formatSecondsDuration(c.marchSeconds)}` : ''}
          {c.scheduledAt ? ` · batalla ${formatDateTime(c.scheduledAt)} (${WINDOW_LABELS[c.window ?? ''] ?? c.window})` : ''}
        </p>
        {countdown !== null && (
          <p className="text-amber-300">
            {c.status === 'PENDING' ? 'Caduca en' : c.status === 'ACCEPTED' ? 'Congelación del contingente en' : 'Batalla en'} {formatSecondsDuration(countdown)}
          </p>
        )}
        {c.status === 'RESOLVED' && <p className="text-emerald-300">Resuelto {formatDateTime(c.resolvedAt)}; consulta el informe en el historial de batallas.</p>}
        {c.messages.length > 0 && (
          <ul className="space-y-0.5 text-[#c7beac]">
            {c.messages.map((m, index) => (
              <li key={index}>
                <span className="text-[#8e816d]">{m.fromKingdomId === kingdomId ? props.kingdomName : c.rivalName}:</span> {m.text}
              </li>
            ))}
          </ul>
        )}
        {writable && c.direction === 'incoming' && c.status === 'PENDING' && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <select className={selectClass} value={windowChoice[c._id] ?? 'proxima'} onChange={(e) => setWindowChoice({ ...windowChoice, [c._id]: e.target.value })}>
              {Object.entries(parliament.windows).map(([id, ms]) => (
                <option key={id} value={id}>{WINDOW_LABELS[id] ?? id}: {formatDateTime(serverNow + ms)}</option>
              ))}
            </select>
            <button type="button" className={primaryButton} disabled={action.busy !== null} onClick={() => handleAccept(c._id)}>
              {action.busy === `accept-${c._id}` ? 'Aceptando…' : 'Aceptar'}
            </button>
            <button type="button" className={dangerButton} disabled={action.busy !== null} onClick={() => handleReject(c._id, c.rivalName)}>
              {action.busy === `reject-${c._id}` ? 'Rechazando…' : 'Rechazar (penalización 2 %)'}
            </button>
          </div>
        )}
        {writable && ['PENDING', 'ACCEPTED', 'FROZEN'].includes(c.status) && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <select className={selectClass} value={messageChoice[c._id] ?? parliament.predefinedMessages[0].id} onChange={(e) => setMessageChoice({ ...messageChoice, [c._id]: e.target.value })}>
              {parliament.predefinedMessages.map((m) => (
                <option key={m.id} value={m.id}>{m.text}</option>
              ))}
            </select>
            <button type="button" className={primaryButton} disabled={action.busy !== null} onClick={() => handleMessage(c._id)}>
              {action.busy === `message-${c._id}` ? 'Enviando…' : 'Enviar mensaje'}
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderBattle = (battle: BattleRecord) => {
    const r = battle.report;
    const mine = battle.role === 'attacker' ? r.attacker : r.defender;
    const theirs = battle.role === 'attacker' ? r.defender : r.attacker;
    const myOutcome = r.outcome === 'empate' ? 'Empate' : (battle.role === 'attacker') === (r.outcome === 'victoria') ? 'Victoria' : 'Derrota';
    const open = openBattle === battle._id;
    return (
      <div key={battle._id} className={`${cardClass} text-[11px] space-y-2`}>
        <button type="button" className="w-full flex items-center justify-between gap-2 text-left" onClick={() => setOpenBattle(open ? null : battle._id)}>
          <span className="font-semibold text-[#f0e8d4] text-xs">
            {myOutcome}{battle.crushingVictory ? ' aplastante' : ''} · {mine.name} contra {theirs.name}
          </span>
          <span className="text-[#8e816d]">{formatDateTime(battle.resolvedAt)} {open ? '▲' : '▼'}</span>
        </button>
        {open && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 gap-2">
              {[mine, theirs].map((side, index) => (
                <div key={index} className="rounded border border-[#2b2419] bg-[#100e0b] p-2">
                  <span className="font-semibold text-[#e6ded0] block">{side.name}{index === 0 ? ' (tú)' : ''}</span>
                  <span className="text-[#c7beac] block">Iniciales {side.initial} · supervivientes {side.survivors}</span>
                  <span className="text-rose-300 block">Muertos {side.dead} · heridos {side.wounded} · pérdidas {(side.lossRatio * 100).toFixed(1)} %</span>
                  {side.retreated && <span className="text-amber-300 block">Se retiró</span>}
                  <span className="text-[#8e816d] block">
                    Bajas: {Object.entries(side.casualtiesComposition).filter(([, n]) => n > 0).map(([type, n]) => `${UNIT_LABELS[type] ?? type} ${n}`).join(', ') || 'ninguna'}
                  </span>
                </div>
              ))}
            </div>
            <div>
              <span className="font-semibold text-[#e6ded0] block">Por qué se decidió así</span>
              <ul className="list-disc pl-4 text-[#c7beac] space-y-0.5">
                {r.explanation.map((line, index) => <li key={index}>{line}</li>)}
              </ul>
            </div>
            <p className="text-[#8e816d]">
              Rondas: {r.rounds.map((round) => `R${round.round} ratio ${round.ratio.toFixed(2)}`).join(' · ')}
            </p>
            <p className="text-[#8e816d]">
              Honor y gloria: {r.honorAwarded.pending
                ? 'importes calculados por el servidor'
                : `tú +${battle.role === 'attacker' ? r.honorAwarded.attacker : r.honorAwarded.defender} honor / ${battle.role === 'attacker' ? r.gloryAwarded.attacker : r.gloryAwarded.defender} gloria · rival +${battle.role === 'attacker' ? r.honorAwarded.defender : r.honorAwarded.attacker} honor / ${battle.role === 'attacker' ? r.gloryAwarded.defender : r.gloryAwarded.attacker} gloria`}
              {' · '}Desgaste de equipo: {battle.role === 'attacker' ? r.equipmentWear.attacker : r.equipmentWear.defender} %
              {' · '}Botín: {r.lootTransferred ? 'transferido' : 'sin botín'}
              {' · '}Territorio: {(r as any).botBattle ? 'sin reclamación territorial contra bots' : battle.crushingVictory ? 'el vencedor puede reclamar un territorio libre cercano' : 'sin cambios'}
            </p>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-6">
      <PanelSection
        icon={<Landmark className="w-4 h-4 text-[#d4af37]" />}
        title="Parlamento"
        aside={<span>Nivel {parliament.parliamentLevel} · honor {parliament.honor} · gloria {parliament.glory} · reclamaciones territoriales {parliament.pendingTerritoryClaims}</span>}
      >
        {!hasParliament && (
          <p className="text-xs text-amber-300 bg-amber-950/30 border border-amber-800/50 rounded p-3">
            Se necesita Parlamento nivel {parliament.requiredParliamentLevel} para enviar o recibir desafíos. Constrúyelo desde la Aldea.
          </p>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div className={`${cardClass} space-y-2`}>
            <span className="font-semibold text-[#e6ded0] flex items-center gap-1.5"><Award className="w-3.5 h-3.5 text-[#d4af37]" /> Bonus diario</span>
            <p className="text-[#8e816d]">+{props.dailyBonusHonor} honor una vez cada 24 horas, validado por el servidor.</p>
            {writable ? (
              <button type="button" className={primaryButton} disabled={!bonusAvailable || action.busy !== null} onClick={handleBonus}>
                {action.busy === 'bonus' ? 'Reclamando…' : bonusAvailable ? 'Reclamar bonus' : `Disponible en ${formatSecondsDuration((nextBonusAt - serverNow) / 1000)}`}
              </button>
            ) : (
              <p className="text-[#8e816d] italic">{readOnlyNote}</p>
            )}
          </div>
          <div className={`${cardClass} space-y-2`}>
            <span className="font-semibold text-[#e6ded0] flex items-center gap-1.5"><Coins className="w-3.5 h-3.5 text-amber-400" /> Impuestos</span>
            <p className="text-[#8e816d]">0 %–100 %. Por encima del 10 % baja la felicidad; del 30 % al 60 % penaliza la productividad hasta un 15 %; más del 60 % reduce la moral militar.</p>
            <div className="flex items-center gap-2">
              <input className={`${inputClass} w-20 text-right`} type="number" min={0} max={100} step={1} value={currentTax} disabled={!writable} onChange={(e) => setTaxInput(Number(e.target.value))} />
              <span className="text-[#c7beac]">%</span>
              {writable && (
                <button type="button" className={primaryButton} disabled={action.busy !== null || taxInput === null} onClick={handleTax}>
                  {action.busy === 'tax' ? 'Guardando…' : 'Fijar tasa'}
                </button>
              )}
            </div>
          </div>
        </div>
        <StatusMessages error={action.error} message={action.message} />
      </PanelSection>

      <PanelSection icon={<Scroll className="w-4 h-4 text-rose-400" />} title="Desafíos" aside={<span>{parliament.badgeCount} pendiente(s) de tu respuesta</span>}>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#a89b84] uppercase tracking-wider">Recibidos</h3>
            {incoming.length ? incoming.map(renderChallenge) : <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">Nadie te ha desafiado.</p>}
          </div>
          <div className="space-y-2">
            <h3 className="text-xs font-semibold text-[#a89b84] uppercase tracking-wider">Enviados</h3>
            {outgoing.length ? outgoing.map(renderChallenge) : <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">No has enviado desafíos.</p>}
          </div>
        </div>
        {parliament.hasMoreClosedChallenges && (
          <div className="flex justify-center pt-1">
            <button type="button" className={primaryButton} onClick={() => setClosedLimit((n) => n + 20)}>
              Cargar más desafíos anteriores
            </button>
          </div>
        )}
        <p className="text-[10px] text-[#615545]">
          Todo combate entre jugadores pasa por el Parlamento y se resuelve en la fecha pactada. Hay 48 horas para responder: rechazar o dejar caducar cuesta el 2 % de cada recurso. Aceptar fija la batalla a 1, 3 o 7 días reales, congela el contingente 15 minutos antes y solo puede haber una batalla aceptada activa por reino.
        </p>
      </PanelSection>

      <PanelSection
        icon={<Swords className="w-4 h-4 text-amber-400" />}
        title="Frente Militar — Monarcas y Adversarios (Bots)"
        aside={
          <span className="text-amber-300">
            Rotación semanal en: {formatSecondsDuration(Math.max(0, (botData.cycleExpiresAtMs - serverNow) / 1000))}
          </span>
        }
      >
        <div className="space-y-3">
          <p className="text-xs text-[#a89b84] leading-relaxed">
            Adversarios militares canónicos preparados para combatir desde el Parlamento. Los monarcas no tienen economía ni ciudades en el mapa y luchan siempre con sus efectivos al completo. Hay 5 monarcas permanentes y 5 rotatorios semanales (uno por dificultad).
          </p>

          <div className="flex items-center gap-2 border-b border-[#2b2419] pb-2">
            <button
              type="button"
              className={`px-3 py-1.5 rounded text-xs font-serif transition-colors ${
                botTab === 'permanent'
                  ? 'bg-[#2b2419] text-[#f0e8d4] font-semibold border border-[#443826]'
                  : 'text-[#8e816d] hover:text-[#c7beac]'
              }`}
              onClick={() => setBotTab('permanent')}
            >
              👑 Monarcas Permanentes (5)
            </button>
            <button
              type="button"
              className={`px-3 py-1.5 rounded text-xs font-serif transition-colors ${
                botTab === 'rotating'
                  ? 'bg-[#2b2419] text-[#f0e8d4] font-semibold border border-[#443826]'
                  : 'text-[#8e816d] hover:text-[#c7beac]'
              }`}
              onClick={() => setBotTab('rotating')}
            >
              🔄 Monarcas Rotatorios Semanales (5)
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {displayBots.map((bot: any) => {
              const diffStyle = DIFFICULTY_STYLES[bot.difficulty] ?? DIFFICULTY_STYLES.facil;
              const hasReport = !!bot.espionageReport;
              return (
                <div key={bot.id} className={`${cardClass} border ${diffStyle.border} space-y-2.5 p-3`}>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-[#f0e8d4] text-xs">
                          {bot.monarchName}
                        </span>
                        <span className={`text-[10px] px-1.5 py-0.5 rounded border uppercase tracking-wider ${diffStyle.badge}`}>
                          {bot.difficultyLabel} (N{bot.militaryLevel})
                        </span>
                      </div>
                      <span className="text-[11px] text-[#a89b84] block font-serif">
                        {bot.name} · {CIVILIZATION_LABELS[bot.civilization] ?? bot.civilization}
                      </span>
                    </div>
                    <span className="text-[10px] text-[#8e816d] border border-[#2b2419] bg-[#14110d] px-1.5 py-0.5 rounded">
                      {bot.isPermanent ? 'Permanente' : 'Rotatorio'}
                    </span>
                  </div>

                  <p className="text-[11px] text-[#c7beac] leading-normal italic">
                    «{bot.description}»
                  </p>

                  <div className="bg-[#120f0c] p-2 rounded border border-[#2b2419] text-[11px] space-y-1">
                    <div className="flex justify-between items-center text-[#8e816d]">
                      <span>Efectivos totales estimados:</span>
                      <span className="font-mono text-[#f0e8d4]">
                        {bot.armyEstimate.min.toLocaleString('es-ES')}–{bot.armyEstimate.max.toLocaleString('es-ES')}
                        <span className="text-[10px] text-[#8e816d] ml-1">
                          (±{Math.round(bot.armyEstimate.error * 100)} %)
                        </span>
                      </span>
                    </div>

                    {hasReport && bot.compositionEstimate && (
                      <div className="pt-1 border-t border-[#2b2419]/70 space-y-0.5">
                        <span className="text-sky-300 text-[10px] block font-semibold">
                          Informe de espionaje N{bot.espionageReport.level} (válido hasta {formatDateTime(bot.espionageReport.expiresAt)}):
                        </span>
                        <div className="grid grid-cols-2 gap-1 text-[10px] text-[#c7beac]">
                          <span>Infantería: {bot.compositionEstimate.infanteria.min}–{bot.compositionEstimate.infanteria.max}</span>
                          <span>Arquería: {bot.compositionEstimate.arqueria.min}–{bot.compositionEstimate.arqueria.max}</span>
                          <span>Caballería: {bot.compositionEstimate.caballeria.min}–{bot.compositionEstimate.caballeria.max}</span>
                          <span>Asedio: {bot.compositionEstimate.asedio.min}–{bot.compositionEstimate.asedio.max}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {writable && (
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        className={primaryButton}
                        disabled={!hasParliament || action.busy !== null || Boolean(bot.cooldownUntil)}
                        onClick={() => handleBotAttack(bot.id, bot.monarchName)}
                        title={bot.cooldownUntil ? `Disponible de nuevo el ${formatDateTime(bot.cooldownUntil)}` : 'Iniciar combate inmediato contra este monarca (una vez cada 24 horas)'}
                      >
                        {action.busy === `attack-bot-${bot.id}` ? 'Combatiendo…' : bot.cooldownUntil ? '⏳ Enfriamiento 24 h' : '⚔️ Atacar'}
                      </button>
                      <button
                        type="button"
                        className={primaryButton}
                        disabled={!hasParliament || action.busy !== null}
                        onClick={() => handleBotSpy(bot.id, bot.monarchName)}
                        title={`Requiere Espionaje I investigado · Cuesta ${botData.espionageCost} oro`}
                      >
                        {action.busy === `spy-bot-${bot.id}` ? 'Espiando…' : `👁️ Espiar (${botData.espionageCost} oro)`}
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </PanelSection>

      <PanelSection icon={<Eye className="w-4 h-4 text-sky-400" />} title="Reinos rivales">
        {!rivals ? (
          <p className="text-xs text-[#8e816d] italic">Consultando reinos…</p>
        ) : visibleRivals.length === 0 ? (
          <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">
            Aún no has descubierto otros reinos en el mapa. Envía expediciones de exploración para entablar contacto diplomático.
          </p>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {visibleRivals.map((rival) => (
              <div key={rival.kingdomId} className={`${cardClass} text-[11px] space-y-1.5`}>
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#f0e8d4] text-xs">{rival.name}</span>
                  <span className="text-[#8e816d]">{rival.civilization ? CIVILIZATION_LABELS[rival.civilization] ?? rival.civilization : 'sin civilización'}</span>
                </div>
                <p className="text-[#c7beac]">
                  Población: aproximadamente {rival.approximatePopulation.toLocaleString('es-ES')} · Ejército estimado: {rival.armyEstimate.min.toLocaleString('es-ES')}–{rival.armyEstimate.max.toLocaleString('es-ES')} (±{Math.round(rival.armyEstimate.error * 100)} %) · Honor: {rival.honor}
                </p>
                <p className="text-[#8e816d]">
                  Parlamento nivel {rival.parliamentLevel}{rival.distance !== null ? ` · distancia ${rival.distance} hexágonos` : ''}
                  {rival.espionageReport ? ` · informe nivel ${rival.espionageReport.level} válido hasta ${formatDateTime(rival.espionageReport.expiresAt)}` : ''}
                </p>
                {rival.espionageReport?.composition && (
                  <p className="text-sky-300">
                    Composición estimada: {Object.entries(rival.espionageReport.composition).map(([type, range]) => `${UNIT_LABELS[type] ?? type} ${range.min}–${range.max}`).join(', ')}
                  </p>
                )}
                {writable && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      className={primaryButton}
                      disabled={!hasParliament || !rival.canBeChallenged || action.busy !== null}
                      onClick={() => handleCreate(rival.kingdomId, rival.name)}
                      title={rival.canBeChallenged ? 'Enviar desafío de batalla' : 'El rival no tiene Parlamento'}
                    >
                      {action.busy === `challenge-${rival.kingdomId}` ? 'Enviando…' : 'Desafiar'}
                    </button>
                    <button type="button" className={primaryButton} disabled={action.busy !== null} onClick={() => handleSpy(rival.kingdomId, rival.name)} title="Requiere Espionaje I; cuesta oro">
                      {action.busy === `spy-${rival.kingdomId}` ? 'Espiando…' : 'Informe de espionaje'}
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </PanelSection>

      <PanelSection icon={<Trophy className="w-4 h-4 text-[#d4af37]" />} title="Clasificación Global de Reinos (Honor)">
        {!leaderboard ? (
          <p className="text-xs text-[#8e816d] italic">Consultando clasificación mundial…</p>
        ) : leaderboard.rankings.length === 0 ? (
          <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">No hay reinos registrados en la clasificación.</p>
        ) : (
          <div className="space-y-1.5 overflow-x-auto">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-[#2b2419] text-[#8e816d] font-serif uppercase tracking-wider text-[10px]">
                  <th className="py-2 px-3">Pos.</th>
                  <th className="py-2 px-3">Reino / Monarca</th>
                  <th className="py-2 px-3">Civilización</th>
                  <th className="py-2 px-3 text-right">Honor</th>
                  <th className="py-2 px-3 text-right">Gloria</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#2b2419]/50">
                {leaderboard.rankings.map((r) => (
                  <tr key={r.kingdomId ?? `rank-${r.rank}`} className={r.isPlayer ? 'bg-[#251e13] text-[#f0e8d4] font-semibold' : 'text-[#c7beac] hover:bg-[#18140f]'}>
                    <td className="py-2 px-3 font-serif text-[#d4af37]">
                      {r.rank === 1 ? '🥇 1º' : r.rank === 2 ? '🥈 2º' : r.rank === 3 ? '🥉 3º' : `${r.rank}º`}
                    </td>
                    <td className="py-2 px-3">
                      <span className="text-[#f0e8d4]">{r.name}</span>
                      <span className="block text-[10px] text-[#8e816d]">Monarca: {r.monarchName}{r.isPlayer ? ' (Tú)' : ''}</span>
                    </td>
                    <td className="py-2 px-3 text-[#8e816d]">{r.civilization ? CIVILIZATION_LABELS[r.civilization] ?? r.civilization : '—'}</td>
                    <td className="py-2 px-3 text-right font-bold text-amber-300">{r.honor.toLocaleString('es-ES')}</td>
                    <td className="py-2 px-3 text-right text-purple-300">{r.glory.toLocaleString('es-ES')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </PanelSection>

      <PanelSection icon={<Swords className="w-4 h-4 text-rose-400" />} title="Historial de batallas">
        {!battles ? (
          <p className="text-xs text-[#8e816d] italic">Consultando batallas…</p>
        ) : battles.length === 0 ? (
          <p className="text-xs text-[#8e816d] italic bg-[#18140f] p-3 rounded border border-[#2b2419]">Todavía no se ha librado ninguna batalla.</p>
        ) : (
          <div className="space-y-2">
            {battles.map(renderBattle)}
            {battlesState?.hasMoreBattles && (
              <div className="flex justify-center pt-1">
                <button type="button" className={primaryButton} onClick={() => setBattlesLimit((n) => n + 20)}>
                  Cargar más batallas anteriores
                </button>
              </div>
            )}
          </div>
        )}
      </PanelSection>
    </div>
  );
}

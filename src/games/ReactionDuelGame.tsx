import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw, Zap } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';

interface ReactionDuelGameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

const TOTAL_ROUNDS = 5;
type Phase = 'ready' | 'wait' | 'go' | 'round_end' | 'done';

export function ReactionDuelGame({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: ReactionDuelGameProps) {
  const [round, setRound] = useState(1);
  const [phase, setPhase] = useState<Phase>('ready');
  const [scores, setScores] = useState<[number, number]>([0, 0]);
  const [lastTimes, setLastTimes] = useState<[number | null, number | null]>([null, null]);
  const [statusMsg, setStatusMsg] = useState('Tap Start Round when both players are ready!');
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);
  const [falseStartMsg, setFalseStartMsg] = useState('');

  const goTimeRef = useRef<number>(0);
  const waitTimerRef = useRef<number | null>(null);
  const botTimerRef = useRef<number | null>(null);
  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);
  const roundTimesRef = useRef<[number | null, number | null]>([null, null]);

  const p0 = players.find((p) => p.seat === 0);
  const p1 = players.find((p) => p.seat === 1);
  const p0Name = p0?.name || 'Player 1';
  const p1Name = p1?.name || (mode === 'bot' ? 'Arena Bot' : 'Player 2');

  const clearTimers = useCallback(() => {
    if (waitTimerRef.current) {
      window.clearTimeout(waitTimerRef.current);
      waitTimerRef.current = null;
    }
    if (botTimerRef.current) {
      window.clearTimeout(botTimerRef.current);
      botTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    clearTimers();
    setRound(1);
    setPhase('ready');
    setScores([0, 0]);
    setLastTimes([null, null]);
    setStatusMsg('Tap Start Round to begin a 5-round reflex duel!');
    setWinnerSeat(null);
    setFalseStartMsg('');
    roundTimesRef.current = [null, null];
    lastSeqRef.current = 0;
    finishedRef.current = false;
    return clearTimers;
  }, [rematchKey, clearTimers]);

  const resolveRound = useCallback(
    (winner: number, note: string, nextScores: [number, number], currentRound: number) => {
      clearTimers();
      setScores(nextScores);
      setStatusMsg(note);
      if (currentRound >= TOTAL_ROUNDS) {
        setPhase('done');
        const finalWinner =
          nextScores[0] > nextScores[1] ? 0 : nextScores[1] > nextScores[0] ? 1 : -1;
        setWinnerSeat(finalWinner);
        if (!finishedRef.current) {
          finishedRef.current = true;
          onFinish(finalWinner);
          gameSound.win();
        }
      } else {
        setPhase('round_end');
        window.setTimeout(() => {
          setRound((r) => r + 1);
          setLastTimes([null, null]);
          roundTimesRef.current = [null, null];
          setFalseStartMsg('');
          setPhase('ready');
          setStatusMsg(`Round ${currentRound + 1} of ${TOTAL_ROUNDS} — Ready?`);
        }, 1250);
      }
    },
    [clearTimers, onFinish],
  );

  const triggerGoPhase = useCallback(
    (delayMs: number) => {
      clearTimers();
      setPhase('wait');
      setFalseStartMsg('');
      setLastTimes([null, null]);
      roundTimesRef.current = [null, null];
      setStatusMsg('Wait for GREEN...');

      waitTimerRef.current = window.setTimeout(() => {
        goTimeRef.current = performance.now();
        setPhase('go');
        setStatusMsg('TAP NOW!');
        gameSound.placeMark(true);

        if (mode === 'bot') {
          const botDelay = 240 + Math.floor(Math.random() * 260);
          botTimerRef.current = window.setTimeout(() => {
            if (roundTimesRef.current[0] === null) {
              roundTimesRef.current = [null, botDelay];
              setLastTimes([null, botDelay]);
              setScores((prev) => {
                const next: [number, number] = [prev[0], prev[1] + 1];
                resolveRound(1, `${p1Name} struck first in ${botDelay}ms!`, next, round);
                return next;
              });
            }
          }, botDelay);
        }
      }, delayMs);
    },
    [clearTimers, mode, p1Name, resolveRound, round],
  );

  const handleStartRound = () => {
    const delayMs = 1500 + Math.floor(Math.random() * 2400);
    if (mode === 'online') {
      onSendAction('rx:start', { delayMs, round });
    }
    triggerGoPhase(delayMs);
  };

  const applyTap = useCallback(
    (seat: number, elapsedMs: number | null, falseStart: boolean) => {
      if (phase === 'wait' && falseStart) {
        const opp = seat === 0 ? 1 : 0;
        setFalseStartMsg(`${seat === 0 ? p0Name : p1Name} jumped early!`);
        setScores((prev) => {
          const next: [number, number] = [...prev] as [number, number];
          next[opp] += 1;
          resolveRound(opp, `False start! Point to ${opp === 0 ? p0Name : p1Name}.`, next, round);
          return next;
        });
        return;
      }

      if (phase !== 'go' || elapsedMs === null) return;
      if (roundTimesRef.current[seat] !== null) return;
      const nextTimes: [number | null, number | null] = [...roundTimesRef.current] as [number | null, number | null];
      nextTimes[seat] = elapsedMs;
      roundTimesRef.current = nextTimes;
      setLastTimes(nextTimes);

      // First valid tap wins the round instantly
      if (nextTimes[seat === 0 ? 1 : 0] === null) {
        setScores((prev) => {
          const next: [number, number] = [...prev] as [number, number];
          next[seat] += 1;
          resolveRound(seat, `${seat === 0 ? p0Name : p1Name} won in ${elapsedMs}ms!`, next, round);
          return next;
        });
      }
    },
    [p0Name, p1Name, phase, resolveRound, round],
  );

  // Incoming WebSocket events
  useEffect(() => {
    if (!lastEvent || mode !== 'online' || lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;
    if (lastEvent.action === 'rx:start') {
      const delayMs = Number(lastEvent.payload?.delayMs) || 2200;
      triggerGoPhase(Math.max(1000, Math.min(4500, delayMs)));
    } else if (lastEvent.action === 'rx:tap') {
      const ms = typeof lastEvent.payload?.ms === 'number' ? lastEvent.payload.ms : null;
      const fs = Boolean(lastEvent.payload?.falseStart);
      applyTap(lastEvent.senderSeat, ms, fs);
    }
  }, [lastEvent, mode, triggerGoPhase, applyTap]);

  const handlePadPress = (seat: number) => {
    if (phase === 'wait') {
      if (mode === 'online') onSendAction('rx:tap', { falseStart: true, ms: null });
      applyTap(seat, null, true);
    } else if (phase === 'go') {
      const elapsed = Math.max(1, Math.round(performance.now() - goTimeRef.current));
      if (mode === 'online') onSendAction('rx:tap', { falseStart: false, ms: elapsed });
      applyTap(seat, elapsed, false);
    }
  };

  const bgClass =
    phase === 'go'
      ? 'bg-emerald-500 border-emerald-300 shadow-[0_0_40px_rgba(16,185,129,0.55)]'
      : phase === 'wait'
      ? 'bg-rose-600 border-rose-400'
      : 'bg-slate-800/90 border-slate-700';

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-3 sm:p-5">
      {/* Score Header */}
      <div className="grid grid-cols-3 items-center gap-2 rounded-2xl border border-slate-800 bg-slate-900/90 p-3">
        <div className="flex items-center gap-2">
          <PlayerAvatar name={p0Name} photoUrl={p0?.photoUrl} size="sm" />
          <div className="min-w-0">
            <div className="truncate text-xs font-bold text-white">{p0Name}</div>
            <div className="text-lg font-black text-amber-400">{scores[0]}</div>
          </div>
        </div>
        <div className="text-center">
          <div className="text-[11px] font-bold uppercase tracking-widest text-slate-400">
            Round {Math.min(round, TOTAL_ROUNDS)}/{TOTAL_ROUNDS}
          </div>
          <div className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-400">
            <Zap className="h-3.5 w-3.5" /> Reflex
          </div>
        </div>
        <div className="flex items-center justify-end gap-2">
          <div className="min-w-0 text-right">
            <div className="truncate text-xs font-bold text-white">{p1Name}</div>
            <div className="text-lg font-black text-cyan-400">{scores[1]}</div>
          </div>
          <PlayerAvatar name={p1Name} photoUrl={p1?.photoUrl} size="sm" />
        </div>
      </div>

      {/* Arena Tap Surface */}
      {mode === 'local' && (phase === 'wait' || phase === 'go') ? (
        <div className="grid grid-cols-2 gap-3">
          {[0, 1].map((seat) => (
            <button
              key={seat}
              type="button"
              onClick={() => handlePadPress(seat)}
              className={`flex h-64 flex-col items-center justify-center rounded-3xl border-4 text-white transition active:scale-95 ${bgClass}`}
            >
              <span className="text-xs font-bold uppercase tracking-widest opacity-80">
                {seat === 0 ? p0Name : p1Name}
              </span>
              <span className="mt-2 text-4xl font-black">
                {phase === 'go' ? 'TAP!' : 'WAIT'}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            if (phase === 'ready') handleStartRound();
            else if (phase === 'wait' || phase === 'go') handlePadPress(mode === 'online' ? mySeat : 0);
          }}
          disabled={phase === 'round_end' || phase === 'done'}
          className={`flex h-64 w-full flex-col items-center justify-center rounded-3xl border-4 px-4 text-center text-white transition active:scale-[0.98] disabled:opacity-90 ${bgClass}`}
        >
          <Zap className={`mb-2 h-12 w-12 ${phase === 'go' ? 'animate-bounce text-white' : 'text-amber-400'}`} />
          <div className="text-3xl font-black tracking-tight sm:text-4xl">
            {phase === 'ready'
              ? 'START ROUND'
              : phase === 'wait'
              ? 'WAIT...'
              : phase === 'go'
              ? 'TAP NOW!'
              : phase === 'done'
              ? winnerSeat === -1
                ? 'DRAW!'
                : `${winnerSeat === 0 ? p0Name : p1Name} WINS!`
              : 'NEXT ROUND...'}
          </div>
          <p className="mt-2 text-sm font-semibold text-white/90">{statusMsg}</p>
          {falseStartMsg && <p className="mt-1 text-xs font-bold text-amber-200">{falseStartMsg}</p>}
          {(lastTimes[0] !== null || lastTimes[1] !== null) && (
            <div className="mt-3 flex gap-4 text-xs font-bold text-white/85">
              <span>{p0Name}: {lastTimes[0] !== null ? `${lastTimes[0]}ms` : '—'}</span>
              <span>{p1Name}: {lastTimes[1] !== null ? `${lastTimes[1]}ms` : '—'}</span>
            </div>
          )}
        </button>
      )}

      {phase === 'done' && (
        <div className="flex justify-center">
          <button
            type="button"
            onClick={onRematch}
            className="inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400"
          >
            <RotateCcw className="h-4 w-4" /> Rematch
          </button>
        </div>
      )}
    </div>
  );
}

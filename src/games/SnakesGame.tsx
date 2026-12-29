import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { RealDice3D } from '../components/RealDice3D';

interface SnakesGameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

const LADDERS: Record<number, number> = {
  4: 25,
  13: 46,
  27: 55,
  42: 63,
  50: 69,
  62: 81,
  74: 92,
};

const SNAKES: Record<number, number> = {
  31: 9,
  47: 19,
  59: 38,
  71: 52,
  84: 61,
  95: 72,
  98: 79,
};

const TOKEN_COLORS = ['#DC2626', '#16A34A', '#CA8A04', '#2563EB'];

function squareToPercent(sq: number): { x: number; y: number } {
  const zero = sq - 1;
  const rowFromBottom = Math.floor(zero / 10);
  const colRaw = zero % 10;
  const col = rowFromBottom % 2 === 0 ? colRaw : 9 - colRaw;
  const rowFromTop = 9 - rowFromBottom;
  return { x: col * 10 + 5, y: rowFromTop * 10 + 5 };
}

export function SnakesGame({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: SnakesGameProps) {
  const activeSeats = useMemo(() => {
    const seats = players.map((p) => p.seat).sort((a, b) => a - b);
    return seats.length >= 2 ? seats : [0, 1];
  }, [players]);

  const [pos, setPos] = useState<number[]>([1, 1, 1, 1]);
  const posRef = useRef<number[]>([1, 1, 1, 1]);
  const [turnPtr, setTurnPtr] = useState(0);
  const [lastRoll, setLastRoll] = useState<number | null>(null);
  const [displayDice, setDisplayDice] = useState<number | null>(null);
  const [rolling, setRolling] = useState(false);
  const [animating, setAnimating] = useState(false);
  const [rollAnimKey, setRollAnimKey] = useState(0);
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);
  const [note, setNote] = useState('Roll the die to climb toward 100.');

  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);
  const timersRef = useRef<number[]>([]);

  const schedule = useCallback((fn: () => void, ms: number) => {
    const id = window.setTimeout(() => {
      timersRef.current = timersRef.current.filter((t) => t !== id);
      fn();
    }, ms);
    timersRef.current.push(id);
    return id;
  }, []);

  const clearTimers = useCallback(() => {
    timersRef.current.forEach((id) => window.clearTimeout(id));
    timersRef.current = [];
  }, []);

  useEffect(() => () => clearTimers(), [clearTimers]);

  const currentSeat = activeSeats[turnPtr % activeSeats.length];
  const currentPlayer = players.find((p) => p.seat === currentSeat);
  const isMyTurn =
    mode === 'local'
      ? !currentPlayer?.isBot
      : mode === 'bot'
        ? currentSeat === 0
        : currentSeat === mySeat;

  useEffect(() => {
    clearTimers();
    const fresh = [1, 1, 1, 1];
    posRef.current = fresh;
    setPos(fresh);
    setTurnPtr(0);
    setLastRoll(null);
    setDisplayDice(null);
    setRolling(false);
    setAnimating(false);
    setWinnerSeat(null);
    setNote('Roll the die to climb toward 100.');
    lastSeqRef.current = 0;
    finishedRef.current = false;
  }, [rematchKey, clearTimers]);

  const applyRoll = useCallback(
    (seat: number, rolled: number) => {
      gameSound.diceRoll();
      setRolling(true);
      setAnimating(true);
      setRollAnimKey((k) => k + 1);
      setDisplayDice(rolled);
      const actor = players.find((p) => p.seat === seat)?.name || `Player ${seat + 1}`;

      schedule(() => {
        setRolling(false);
        setLastRoll(rolled);
        setDisplayDice(rolled);
        if (rolled === 6) gameSound.sixBonus();

        const curr = posRef.current[seat];
        if (curr + rolled > 100) {
          setNote(`${actor} rolled ${rolled} — needs exact roll to reach 100.`);
          setAnimating(false);
          if (rolled !== 6) setTurnPtr((p) => (p + 1) % activeSeats.length);
          return;
        }

        const landing = curr + rolled;
        const stepDelay = 120;
        for (let stepSq = curr + 1; stepSq <= landing; stepSq++) {
          const idx = stepSq - curr - 1;
          schedule(() => {
            const next = [...posRef.current];
            next[seat] = stepSq;
            posRef.current = next;
            setPos(next);
            gameSound.step(idx);
          }, idx * stepDelay);
        }

        schedule(() => {
          let finalSq = landing;
          let extraPause = 0;

          if (LADDERS[landing]) {
            finalSq = LADDERS[landing];
            gameSound.ladder();
            setNote(`${actor} climbed a ladder (${landing} → ${finalSq})!`);
            const next = [...posRef.current];
            next[seat] = finalSq;
            posRef.current = next;
            setPos(next);
            extraPause = 420;
          } else if (SNAKES[landing]) {
            finalSq = SNAKES[landing];
            gameSound.snake();
            setNote(`${actor} hit a snake (${landing} → ${finalSq}).`);
            const next = [...posRef.current];
            next[seat] = finalSq;
            posRef.current = next;
            setPos(next);
            extraPause = 420;
          } else {
            setNote(`${actor} rolled ${rolled} → square ${landing}.${rolled === 6 ? ' Bonus roll!' : ''}`);
          }

          schedule(() => {
            setAnimating(false);
            if (finalSq === 100) {
              setWinnerSeat(seat);
              setNote(`${actor} reached 100 and wins!`);
              gameSound.win();
              if (!finishedRef.current) {
                finishedRef.current = true;
                onFinish(seat);
              }
              return;
            }
            if (rolled !== 6) {
              setTurnPtr((p) => (p + 1) % activeSeats.length);
            }
          }, extraPause);
        }, rolled * stepDelay + 110);
      }, 660);
    },
    [players, activeSeats.length, onFinish, schedule],
  );

  useEffect(() => {
    if (mode !== 'online' || !lastEvent) return;
    if (lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;
    if (lastEvent.action === 'roll_dice' && typeof lastEvent.serverDice === 'number') {
      applyRoll(lastEvent.senderSeat, lastEvent.serverDice);
    }
  }, [mode, lastEvent, applyRoll]);

  const handleRoll = () => {
    if (!isMyTurn || rolling || animating || winnerSeat !== null) return;
    if (mode === 'online') {
      onSendAction('roll_dice', {});
    } else {
      applyRoll(currentSeat, Math.floor(Math.random() * 6) + 1);
    }
  };

  useEffect(() => {
    if (winnerSeat !== null || rolling || animating) return;
    const isBotTurn =
      (mode === 'bot' && currentSeat !== 0) ||
      (mode === 'online' && Boolean(currentPlayer?.isBot) && mySeat === activeSeats[0]);
    if (!isBotTurn) return;

    const timer = window.setTimeout(() => {
      if (mode === 'online') {
        onSendAction('roll_dice', {});
      } else {
        applyRoll(currentSeat, Math.floor(Math.random() * 6) + 1);
      }
    }, 640);
    return () => window.clearTimeout(timer);
  }, [mode, currentSeat, currentPlayer, mySeat, activeSeats, winnerSeat, rolling, animating, applyRoll, onSendAction]);

  const gridSquares = useMemo(() => {
    const arr: number[] = [];
    for (let r = 9; r >= 0; r--) {
      for (let c = 0; c < 10; c++) {
        const col = r % 2 === 0 ? c : 9 - c;
        arr.push(r * 10 + col + 1);
      }
    }
    return arr;
  }, []);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
      <div className="bg-white border border-stone-200 rounded-3xl p-3 sm:p-5 flex justify-center shadow-sm">
        <div className="relative w-full max-w-[540px] aspect-square border-2 border-stone-800 rounded-xl overflow-hidden select-none shadow-md">
          <div className="grid grid-cols-10 grid-rows-10 w-full h-full">
            {gridSquares.map((sq) => {
              const row = Math.floor((sq - 1) / 10);
              const col = (sq - 1) % 10;
              const isDark = (row + col) % 2 === 0;
              const hasLadder = Boolean(LADDERS[sq]);
              const hasSnake = Boolean(SNAKES[sq]);
              return (
                <div
                  key={sq}
                  className={`relative border-[0.5px] border-stone-300/80 flex items-start justify-start p-1 text-[10px] sm:text-xs font-mono tabular-nums font-medium ${
                    isDark ? 'bg-amber-50/90 text-stone-700' : 'bg-emerald-50/80 text-emerald-950'
                  }`}
                >
                  <span>{sq}</span>
                  {hasLadder && (
                    <span className="absolute bottom-0.5 right-0.5 text-[9px] text-emerald-800 font-semibold">
                      ↑{LADDERS[sq]}
                    </span>
                  )}
                  {hasSnake && (
                    <span className="absolute bottom-0.5 right-0.5 text-[9px] text-red-700 font-semibold">
                      ↓{SNAKES[sq]}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          <svg viewBox="0 0 100 100" className="pointer-events-none absolute inset-0 w-full h-full">
            {Object.entries(LADDERS).map(([fromStr, to]) => {
              const a = squareToPercent(Number(fromStr));
              const b = squareToPercent(to);
              return (
                <g key={`L-${fromStr}`} opacity="0.72">
                  <line x1={a.x - 1.1} y1={a.y} x2={b.x - 1.1} y2={b.y} stroke="#0F5132" strokeWidth="1" strokeLinecap="round" />
                  <line x1={a.x + 1.1} y1={a.y} x2={b.x + 1.1} y2={b.y} stroke="#0F5132" strokeWidth="1" strokeLinecap="round" />
                </g>
              );
            })}
            {Object.entries(SNAKES).map(([fromStr, to]) => {
              const a = squareToPercent(Number(fromStr));
              const b = squareToPercent(to);
              const mx = (a.x + b.x) / 2 + (a.x < b.x ? -8 : 8);
              const my = (a.y + b.y) / 2;
              return (
                <path
                  key={`S-${fromStr}`}
                  d={`M ${a.x} ${a.y} Q ${mx} ${my} ${b.x} ${b.y}`}
                  fill="none"
                  stroke="#B91C1C"
                  strokeWidth="1.5"
                  strokeDasharray="2 1.2"
                  opacity="0.75"
                />
              );
            })}
          </svg>

          {/* Smooth GPU-Transitioned Pawn Layer */}
          <div className="pointer-events-none absolute inset-0">
            {activeSeats.map((seat) => {
              const pt = squareToPercent(pos[seat]);
              const offsetX = seat % 2 === 0 ? -1.8 : 1.8;
              const offsetY = seat < 2 ? -1.8 : 1.8;
              return (
                <span
                  key={`P-${seat}`}
                  className="absolute -translate-x-1/2 -translate-y-1/2 w-[5.5%] h-[5.5%] rounded-full border-2 border-white shadow-[0_3px_6px_rgba(0,0,0,0.38)] transition-all duration-300 ease-out"
                  style={{
                    left: `${pt.x + offsetX}%`,
                    top: `${pt.y + offsetY}%`,
                    backgroundColor: TOKEN_COLORS[seat],
                  }}
                />
              );
            })}
          </div>
        </div>
      </div>

      <aside className="bg-white border border-stone-200 rounded-2xl p-5 space-y-5">
        <div>
          <div className="text-xs text-stone-500">Current Turn</div>
          <div className="text-lg font-bold text-stone-900 flex items-center gap-2 mt-0.5">
            <span
              className="w-3.5 h-3.5 rounded-full inline-block"
              style={{ backgroundColor: TOKEN_COLORS[currentSeat] }}
            />
            {currentPlayer?.name || `Player ${currentSeat + 1}`}
          </div>
        </div>

        <p className="text-sm text-stone-600 leading-relaxed min-h-[42px]">{note}</p>

        <div className="flex items-center gap-3.5">
          <button
            type="button"
            onClick={handleRoll}
            disabled={!isMyTurn || rolling || animating || winnerSeat !== null}
            aria-label="Roll Die"
            className="w-16 h-16 rounded-2xl bg-stone-100 border-2 border-stone-200 flex items-center justify-center shrink-0 hover:bg-amber-50/70 transition-colors disabled:opacity-90"
          >
            <RealDice3D
              value={displayDice ?? 6}
              rolling={rolling}
              rollKey={rollAnimKey}
              size={40}
              pipColor={TOKEN_COLORS[currentSeat]}
            />
          </button>

          <button
            type="button"
            onClick={handleRoll}
            disabled={!isMyTurn || rolling || animating || winnerSeat !== null}
            className="flex-1 min-h-[52px] inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-bold rounded-xl bg-blue-700 text-white hover:bg-blue-800 active:scale-95 disabled:opacity-40 transition-all"
          >
            {winnerSeat !== null
              ? 'Match Over'
              : rolling
                ? 'Rolling...'
                : animating
                  ? 'Moving...'
                  : lastRoll
                    ? 'Roll Die'
                    : isMyTurn
                      ? 'Roll Die'
                      : 'Waiting...'}
          </button>
        </div>

        <div className="border-t border-stone-200 pt-4 space-y-2.5">
          {activeSeats.map((seat) => {
            const p = players.find((pl) => pl.seat === seat);
            return (
              <div key={seat} className="flex items-center justify-between text-sm py-1 gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <PlayerAvatar name={p?.name || `Player ${seat + 1}`} photoUrl={p?.photoUrl} size="xs" ringColor={TOKEN_COLORS[seat]} />
                  <span className="truncate font-medium text-stone-900">
                    {p?.name || `Player ${seat + 1}`}
                  </span>
                </div>
                <span className="font-mono tabular-nums text-stone-600 shrink-0">Sq {pos[seat]}</span>
              </div>
            );
          })}
        </div>

        {winnerSeat !== null && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="text-sm font-bold text-amber-950">
              {players.find((p) => p.seat === winnerSeat)?.name || `Player ${winnerSeat + 1}`} won!
            </div>
            <button
              type="button"
              onClick={onRematch}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold bg-blue-700 text-white rounded-lg hover:bg-blue-800"
            >
              <RotateCcw className="w-4 h-4" />
              Play Again
            </button>
          </div>
        )}
      </aside>
    </div>
  );
}

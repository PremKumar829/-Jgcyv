import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RotateCcw, Star, Trophy } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';
import { RealDice3D } from '../components/RealDice3D';

interface LudoGameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

const COLOR_STYLES = [
  {
    name: 'Red',
    hex: '#DC2626',
    light: '#EF4444',
    dark: '#991B1B',
    soft: '#FEE2E2',
    startIdx: 0,
  },
  {
    name: 'Green',
    hex: '#16A34A',
    light: '#22C55E',
    dark: '#166534',
    soft: '#DCFCE7',
    startIdx: 13,
  },
  {
    name: 'Yellow',
    hex: '#CA8A04',
    light: '#FACC15',
    dark: '#854D0E',
    soft: '#FEF9C3',
    startIdx: 26,
  },
  {
    name: 'Blue',
    hex: '#2563EB',
    light: '#3B82F6',
    dark: '#1E40AF',
    soft: '#DBEAFE',
    startIdx: 39,
  },
];

// 52 outer ring squares [row, col] in 0..14 grid clockwise starting at Red entry (6, 1)
const OUTER_PATH: Array<[number, number]> = [
  [6, 1], [6, 2], [6, 3], [6, 4], [6, 5],
  [5, 6], [4, 6], [3, 6], [2, 6], [1, 6], [0, 6],
  [0, 7],
  [0, 8], [1, 8], [2, 8], [3, 8], [4, 8], [5, 8],
  [6, 9], [6, 10], [6, 11], [6, 12], [6, 13], [6, 14],
  [7, 14],
  [8, 14], [8, 13], [8, 12], [8, 11], [8, 10], [8, 9],
  [9, 8], [10, 8], [11, 8], [12, 8], [13, 8], [14, 8],
  [14, 7],
  [14, 6], [13, 6], [12, 6], [11, 6], [10, 6], [9, 6],
  [8, 5], [8, 4], [8, 3], [8, 2], [8, 1], [8, 0],
  [7, 0],
  [6, 0],
];

const HOME_PATHS: Array<Array<[number, number]>> = [
  [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]], // Red
  [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]], // Green
  [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]], // Yellow
  [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]], // Blue
];

const YARD_WELL_PERCENT: Array<Array<{ x: number; y: number }>> = [
  [{ x: 13.3, y: 13.3 }, { x: 26.7, y: 13.3 }, { x: 13.3, y: 26.7 }, { x: 26.7, y: 26.7 }],
  [{ x: 73.3, y: 13.3 }, { x: 86.7, y: 13.3 }, { x: 73.3, y: 26.7 }, { x: 86.7, y: 26.7 }],
  [{ x: 73.3, y: 73.3 }, { x: 86.7, y: 73.3 }, { x: 73.3, y: 86.7 }, { x: 86.7, y: 86.7 }],
  [{ x: 13.3, y: 73.3 }, { x: 26.7, y: 73.3 }, { x: 13.3, y: 86.7 }, { x: 26.7, y: 86.7 }],
];

const YARD_BOX_POS = [
  { left: '0%', top: '0%', seat: 0 },
  { left: '60%', top: '0%', seat: 1 },
  { left: '0%', top: '60%', seat: 3 },
  { left: '60%', top: '60%', seat: 2 },
];

const SAFE_OUTER_INDICES = new Set([0, 8, 13, 21, 26, 34, 39, 47]);
const SAFE_COORDS = new Set(
  Array.from(SAFE_OUTER_INDICES).map((i) => `${OUTER_PATH[i][0]},${OUTER_PATH[i][1]}`),
);

const CONFETTI_PIECES = Array.from({ length: 24 }, (_, i) => ({
  id: i,
  left: `${(i * 4.3 + 2) % 98}%`,
  color: ['#FACC15', '#EF4444', '#22C55E', '#3B82F6', '#FFFFFF', '#F97316'][i % 6],
  drift: `${(i % 2 === 0 ? 1 : -1) * (14 + (i % 5) * 9)}px`,
  dur: `${2.1 + (i % 4) * 0.35}s`,
  delay: `${(i % 6) * 0.08}s`,
}));

function getCoordForProgress(seat: number, progress: number): [number, number] | null {
  if (progress < 0) return null;
  if (progress <= 50) {
    const outerIdx = (COLOR_STYLES[seat].startIdx + progress) % 52;
    return OUTER_PATH[outerIdx];
  }
  if (progress <= 55) {
    return HOME_PATHS[seat][progress - 51];
  }
  return [7, 7];
}

function getOuterIndex(seat: number, progress: number): number | null {
  if (progress < 0 || progress > 50) return null;
  return (COLOR_STYLES[seat].startIdx + progress) % 52;
}

function getLegalTokens(tokens: number[], dice: number): number[] {
  const legal: number[] = [];
  for (let i = 0; i < 4; i++) {
    const p = tokens[i];
    if (p === 56) continue;
    if (p === -1) {
      if (dice === 6) legal.push(i);
    } else if (p + dice <= 56) {
      legal.push(i);
    }
  }
  return legal;
}

function createInitialPositions(): number[][] {
  return [
    [-1, -1, -1, -1],
    [-1, -1, -1, -1],
    [-1, -1, -1, -1],
    [-1, -1, -1, -1],
  ];
}

interface RippleFx {
  id: number;
  xPct: number;
  yPct: number;
  color: string;
}

export function LudoGame({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: LudoGameProps) {
  const activeSeats = useMemo(() => {
    const seats = players.map((p) => p.seat).sort((a, b) => a - b);
    return seats.length >= 2 ? seats : [0, 1];
  }, [players]);

  const [positions, setPositions] = useState<number[][]>(createInitialPositions);
  const positionsRef = useRef<number[][]>(createInitialPositions());
  const [turnPtr, setTurnPtr] = useState(0);
  const [dice, setDice] = useState<number | null>(null);
  const [displayDice, setDisplayDice] = useState<number | null>(null);
  const [rolling, setRolling] = useState(false);
  const [rollAnimKey, setRollAnimKey] = useState(0);
  const [showCenterDie, setShowCenterDie] = useState(false);
  const [animatingMove, setAnimatingMove] = useState(false);
  const [hoppingToken, setHoppingToken] = useState<{ seat: number; tokenIdx: number; step: number } | null>(null);
  const [shakeKey, setShakeKey] = useState(0);
  const [ripples, setRipples] = useState<RippleFx[]>([]);
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);
  const [statusNote, setStatusNote] = useState('Tap the die to roll!');

  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);
  const timersRef = useRef<number[]>([]);
  const rippleIdRef = useRef(1);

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

  const spawnRipple = useCallback(
    (row: number, col: number, color: string) => {
      const id = rippleIdRef.current++;
      const xPct = ((col + 0.5) / 15) * 100;
      const yPct = ((row + 0.5) / 15) * 100;
      setRipples((prev) => [...prev, { id, xPct, yPct, color }]);
      schedule(() => {
        setRipples((prev) => prev.filter((r) => r.id !== id));
      }, 600);
    },
    [schedule],
  );

  const currentSeat = activeSeats[turnPtr % activeSeats.length];
  const currentPlayer = players.find((p) => p.seat === currentSeat);
  const isMyTurn =
    mode === 'local'
      ? !currentPlayer?.isBot
      : mode === 'bot'
        ? currentSeat === 0
        : currentSeat === mySeat;

  const legalMoves = useMemo(() => {
    if (dice === null || rolling || animatingMove || winnerSeat !== null) return [];
    return getLegalTokens(positions[currentSeat], dice);
  }, [dice, rolling, animatingMove, positions, currentSeat, winnerSeat]);

  useEffect(() => {
    clearTimers();
    const fresh = createInitialPositions();
    positionsRef.current = fresh;
    setPositions(fresh);
    setTurnPtr(0);
    setDice(null);
    setDisplayDice(null);
    setRolling(false);
    setShowCenterDie(false);
    setAnimatingMove(false);
    setHoppingToken(null);
    setRipples([]);
    setWinnerSeat(null);
    setStatusNote('Tap the die to roll!');
    lastSeqRef.current = 0;
    finishedRef.current = false;
  }, [rematchKey, clearTimers]);

  const advanceTurn = useCallback(
    (extraTurn: boolean) => {
      setDice(null);
      if (!extraTurn) {
        setTurnPtr((prev) => (prev + 1) % activeSeats.length);
      }
    },
    [activeSeats.length],
  );

  // True 3D multi-axis dice toss with plastic rattle audio & center stage showcase
  const applyRollResult = useCallback(
    (seat: number, value: number) => {
      gameSound.diceRoll();
      setRolling(true);
      setShowCenterDie(true);
      setRollAnimKey((k) => k + 1);
      setDisplayDice(value);

      schedule(() => {
        setRolling(false);
        setDice(value);
        setDisplayDice(value);
        if (value === 6) {
          gameSound.sixBonus();
        }
        const moves = getLegalTokens(positionsRef.current[seat], value);
        const name = players.find((p) => p.seat === seat)?.name || COLOR_STYLES[seat].name;
        if (moves.length === 0) {
          setStatusNote(`${name} rolled ${value} — no move.`);
          schedule(() => advanceTurn(false), 740);
        } else {
          setStatusNote(`${name} rolled ${value}! Tap a glowing pawn.`);
        }
      }, 660);

      schedule(() => {
        setShowCenterDie(false);
      }, 1020);
    },
    [players, advanceTurn, schedule],
  );

  // Square-by-square realistic pawn hopping animation + capture & home FX
  const applyMoveToken = useCallback(
    (seat: number, tokenIdx: number, rolledValue: number) => {
      const startPos = positionsRef.current[seat][tokenIdx];
      const finalTarget = startPos === -1 ? 0 : startPos + rolledValue;
      if (finalTarget > 56) return;

      setAnimatingMove(true);
      setDice(null);

      // Build exact square-by-square step sequence
      const steps: number[] = [];
      if (startPos === -1) {
        steps.push(0);
      } else {
        for (let p = startPos + 1; p <= finalTarget; p++) {
          steps.push(p);
        }
      }

      const stepDelay = steps.length === 1 ? 150 : 125;

      steps.forEach((stepPos, idx) => {
        schedule(() => {
          const next = positionsRef.current.map((arr) => [...arr]);
          next[seat][tokenIdx] = stepPos;
          positionsRef.current = next;
          setPositions(next);
          setHoppingToken({ seat, tokenIdx, step: idx + 1 });
          gameSound.step(idx);
        }, idx * stepDelay);
      });

      // Resolve landing effects (capture, home, win, bonus roll) after final hop lands
      schedule(() => {
        setHoppingToken(null);
        const next = positionsRef.current.map((arr) => [...arr]);
        let captured = false;

        const targetOuter = getOuterIndex(seat, finalTarget);
        if (targetOuter !== null && !SAFE_OUTER_INDICES.has(targetOuter)) {
          const [capRow, capCol] = OUTER_PATH[targetOuter];
          for (const otherSeat of activeSeats) {
            if (otherSeat === seat) continue;
            for (let j = 0; j < 4; j++) {
              const otherOuter = getOuterIndex(otherSeat, next[otherSeat][j]);
              if (otherOuter === targetOuter) {
                next[otherSeat][j] = -1;
                captured = true;
              }
            }
          }
          if (captured) {
            positionsRef.current = next;
            setPositions(next);
            gameSound.capture();
            setShakeKey((k) => k + 1);
            spawnRipple(capRow, capCol, '#FDE047');
          }
        }

        const reachedHome = finalTarget === 56;
        if (reachedHome) {
          gameSound.homeEntry();
          spawnRipple(7, 7, COLOR_STYLES[seat].light);
        }

        const allHome = next[seat].every((p) => p === 56);
        const actorName = players.find((p) => p.seat === seat)?.name || COLOR_STYLES[seat].name;
        setAnimatingMove(false);

        if (allHome) {
          setWinnerSeat(seat);
          setDice(null);
          setStatusNote(`${actorName} won the Ludo match!`);
          gameSound.win();
          if (!finishedRef.current) {
            finishedRef.current = true;
            onFinish(seat);
          }
          return;
        }

        const extraTurn = rolledValue === 6 || captured || reachedHome;
        if (captured) {
          setStatusNote(`${actorName} captured a token! Roll again.`);
        } else if (reachedHome) {
          setStatusNote(`${actorName} reached Home! Roll again.`);
        } else if (rolledValue === 6) {
          setStatusNote(`${actorName} rolled a 6! Bonus roll.`);
        } else {
          setStatusNote(`${actorName} moved.`);
        }
        advanceTurn(extraTurn);
      }, steps.length * stepDelay + 80);
    },
    [activeSeats, players, advanceTurn, onFinish, schedule, spawnRipple],
  );

  useEffect(() => {
    if (mode !== 'online' || !lastEvent) return;
    if (lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;

    if (lastEvent.action === 'roll_dice' && typeof lastEvent.serverDice === 'number') {
      applyRollResult(lastEvent.senderSeat, lastEvent.serverDice);
    } else if (lastEvent.action === 'move_token') {
      const tokenIdx = Number(lastEvent.payload.tokenIdx);
      const rolledVal = Number(lastEvent.payload.dice);
      if (Number.isInteger(tokenIdx) && Number.isInteger(rolledVal)) {
        applyMoveToken(lastEvent.senderSeat, tokenIdx, rolledVal);
      }
    }
  }, [mode, lastEvent, applyRollResult, applyMoveToken]);

  const handleRoll = useCallback(() => {
    if (!isMyTurn || dice !== null || rolling || animatingMove || winnerSeat !== null) return;
    if (mode === 'online') {
      onSendAction('roll_dice', {});
    } else {
      const val = Math.floor(Math.random() * 6) + 1;
      applyRollResult(currentSeat, val);
    }
  }, [isMyTurn, dice, rolling, animatingMove, winnerSeat, mode, onSendAction, applyRollResult, currentSeat]);

  const handleTokenClick = useCallback(
    (tokenIdx: number) => {
      if (!isMyTurn || dice === null || rolling || animatingMove || winnerSeat !== null) return;
      if (!legalMoves.includes(tokenIdx)) return;
      if (mode === 'online') {
        onSendAction('move_token', { tokenIdx, dice });
      } else {
        applyMoveToken(currentSeat, tokenIdx, dice);
      }
    },
    [isMyTurn, dice, rolling, animatingMove, winnerSeat, legalMoves, mode, onSendAction, applyMoveToken, currentSeat],
  );

  useEffect(() => {
    if (winnerSeat !== null || rolling || animatingMove) return;
    const isBotTurn =
      (mode === 'bot' && currentSeat !== 0) ||
      (mode === 'online' && Boolean(currentPlayer?.isBot) && mySeat === activeSeats[0]);
    if (!isBotTurn) return;

    if (dice === null) {
      const timer = window.setTimeout(() => {
        if (mode === 'online') {
          onSendAction('roll_dice', {});
        } else {
          const val = Math.floor(Math.random() * 6) + 1;
          applyRollResult(currentSeat, val);
        }
      }, 620);
      return () => window.clearTimeout(timer);
    }

    if (legalMoves.length > 0) {
      const timer = window.setTimeout(() => {
        let bestIdx = legalMoves[0];
        let bestScore = -1;
        for (const idx of legalMoves) {
          const p = positionsRef.current[currentSeat][idx];
          const target = p === -1 ? 0 : p + dice;
          let score = target;
          if (target === 56) score += 200;
          if (p === -1 && dice === 6) score += 80;
          const outer = getOuterIndex(currentSeat, target);
          if (outer !== null && !SAFE_OUTER_INDICES.has(outer)) {
            for (const otherSeat of activeSeats) {
              if (otherSeat === currentSeat) continue;
              if (positionsRef.current[otherSeat].some((op) => getOuterIndex(otherSeat, op) === outer)) {
                score += 150;
              }
            }
          }
          if (score > bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        }
        if (mode === 'online') {
          onSendAction('move_token', { tokenIdx: bestIdx, dice });
        } else {
          applyMoveToken(currentSeat, bestIdx, dice);
        }
      }, 540);
      return () => window.clearTimeout(timer);
    }
  }, [
    mode,
    currentSeat,
    currentPlayer,
    mySeat,
    activeSeats,
    dice,
    rolling,
    animatingMove,
    legalMoves,
    winnerSeat,
    applyRollResult,
    applyMoveToken,
    onSendAction,
  ]);

  const trackTokensByCell = useMemo(() => {
    const map = new Map<string, Array<{ seat: number; tokenIdx: number }>>();
    for (const seat of activeSeats) {
      for (let tokenIdx = 0; tokenIdx < 4; tokenIdx++) {
        const coord = getCoordForProgress(seat, positions[seat][tokenIdx]);
        if (!coord) continue;
        const key = `${coord[0]},${coord[1]}`;
        const existing = map.get(key) || [];
        existing.push({ seat, tokenIdx });
        map.set(key, existing);
      }
    }
    return map;
  }, [positions, activeSeats]);

  const getCellBg = (r: number, c: number): string => {
    if (r < 6 && c < 6) return COLOR_STYLES[0].hex;
    if (r < 6 && c > 8) return COLOR_STYLES[1].hex;
    if (r > 8 && c > 8) return COLOR_STYLES[2].light;
    if (r > 8 && c < 6) return COLOR_STYLES[3].hex;
    if (r === 7 && c >= 1 && c <= 5) return COLOR_STYLES[0].hex;
    if (c === 7 && r >= 1 && r <= 5) return COLOR_STYLES[1].hex;
    if (r === 7 && c >= 9 && c <= 13) return COLOR_STYLES[2].light;
    if (c === 7 && r >= 9 && r <= 13) return COLOR_STYLES[3].hex;
    if (r === 6 && c === 1) return COLOR_STYLES[0].hex;
    if (r === 1 && c === 8) return COLOR_STYLES[1].hex;
    if (r === 8 && c === 13) return COLOR_STYLES[2].light;
    if (r === 13 && c === 6) return COLOR_STYLES[3].hex;
    return '#FFFFFF';
  };

  const renderCornerPlayerCard = (seat: number, alignRight = false) => {
    const p = players.find((pl) => pl.seat === seat);
    const isPlayingSeat = activeSeats.includes(seat);
    const color = COLOR_STYLES[seat];
    const isActive = isPlayingSeat && currentSeat === seat && winnerSeat === null;
    const homeCount = positions[seat].filter((v) => v === 56).length;
    const dieToShow = isActive ? displayDice : null;

    return (
      <div
        key={seat}
        className={`flex items-center gap-2.5 rounded-xl px-2.5 py-2 border transition-all duration-300 min-w-0 ${
          alignRight ? 'flex-row-reverse text-right' : ''
        } ${
          isActive
            ? 'bg-amber-400/20 border-amber-300 shadow-[0_0_0_2px_rgba(251,191,36,0.7),0_8px_20px_rgba(251,191,36,0.2)] scale-[1.01]'
            : isPlayingSeat
              ? 'bg-white/10 border-white/20'
              : 'bg-white/5 border-white/10 opacity-50'
        }`}
      >
        <div className="relative shrink-0">
          <PlayerAvatar
            name={p?.name || color.name}
            photoUrl={p?.photoUrl}
            size="md"
            ringColor={isActive ? '#FACC15' : color.light}
          />
          <span
            className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full border-2 border-[#0F2A6D]"
            style={{ backgroundColor: color.light }}
            aria-hidden="true"
          />
        </div>

        <div className="min-w-0 flex-1">
          <div className="text-xs sm:text-sm font-bold text-white truncate">
            {p?.name || (isPlayingSeat ? color.name : 'Open')}
          </div>
          {p?.username ? (
            <div className="text-[11px] text-amber-200 truncate">@{p.username}</div>
          ) : p?.telegramId ? (
            <div className="text-[10px] font-mono text-blue-200 truncate">ID {p.telegramId}</div>
          ) : (
            <div className="text-[11px] text-blue-200/90 tabular-nums">
              {isPlayingSeat ? `${homeCount}/4 home` : color.name}
            </div>
          )}
          {p?.telegramId && (
            <div className="text-[10px] text-blue-200/90 tabular-nums">
              {p.username ? `ID ${p.telegramId} · ` : ''}
              {homeCount}/4 home
            </div>
          )}
        </div>

        {isActive && (
          <button
            type="button"
            onClick={handleRoll}
            disabled={!isMyTurn || dice !== null || rolling || animatingMove}
            aria-label="Roll Ludo Die"
            className={`w-12 h-12 rounded-xl bg-white/15 border-2 border-amber-300/90 shadow-[0_6px_16px_rgba(0,0,0,0.35)] flex items-center justify-center shrink-0 transition-transform active:scale-90 ${
              isMyTurn && dice === null && !rolling && !animatingMove
                ? 'cursor-pointer hover:scale-105 hover:bg-white/25'
                : 'cursor-default'
            }`}
          >
            <RealDice3D
              value={dieToShow ?? 6}
              rolling={rolling}
              rollKey={rollAnimKey}
              size={30}
              pipColor={color.hex}
              showShadow={false}
            />
          </button>
        )}
      </div>
    );
  };

  return (
    <div className="relative overflow-hidden rounded-3xl bg-gradient-to-b from-[#173B94] via-[#13327E] to-[#0B2058] p-3 sm:p-5 border-2 border-amber-300/60 shadow-2xl space-y-3 sm:space-y-4">
      {/* Victory Confetti Burst */}
      {winnerSeat !== null && (
        <div className="pointer-events-none absolute inset-0 overflow-hidden z-40">
          {CONFETTI_PIECES.map((c) => (
            <span
              key={c.id}
              className="anim-confetti absolute top-0 w-2.5 h-3.5 rounded-sm"
              style={
                {
                  left: c.left,
                  backgroundColor: c.color,
                  '--drift': c.drift,
                  '--dur': c.dur,
                  '--delay': c.delay,
                } as React.CSSProperties
              }
            />
          ))}
        </div>
      )}

      {/* Top Player Corner Cards (Red & Green) */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 max-w-[580px] mx-auto">
        {renderCornerPlayerCard(0, false)}
        {renderCornerPlayerCard(1, true)}
      </div>

      {/* Classic Glossy Ludo Board */}
      <div className="flex justify-center">
        <div
          key={shakeKey}
          className={`relative w-full max-w-[560px] aspect-square rounded-2xl p-1.5 sm:p-2 bg-gradient-to-br from-amber-300 via-yellow-200 to-amber-500 shadow-[0_14px_36px_rgba(0,0,0,0.45)] select-none ${
            shakeKey > 0 ? 'anim-board-shake' : ''
          }`}
        >
          <div
            className="relative w-full h-full grid rounded-xl overflow-hidden bg-white border-2 border-stone-900"
            style={{
              gridTemplateColumns: 'repeat(15, minmax(0, 1fr))',
              gridTemplateRows: 'repeat(15, minmax(0, 1fr))',
            }}
          >
            {Array.from({ length: 225 }).map((_, idx) => {
              const r = Math.floor(idx / 15);
              const c = idx % 15;
              const inYard = (r < 6 && c < 6) || (r < 6 && c > 8) || (r > 8 && c > 8) || (r > 8 && c < 6);
              const inCenter = r >= 6 && r <= 8 && c >= 6 && c <= 8;
              const isSafe = SAFE_COORDS.has(`${r},${c}`);
              const isColoredStart =
                (r === 6 && c === 1) ||
                (r === 1 && c === 8) ||
                (r === 8 && c === 13) ||
                (r === 13 && c === 6);
              const cellTokens = trackTokensByCell.get(`${r},${c}`) || [];

              return (
                <div
                  key={idx}
                  className={`relative flex items-center justify-center ${
                    inYard || inCenter ? '' : 'border-[0.5px] border-stone-400/70'
                  }`}
                  style={{ backgroundColor: inCenter ? '#FFFFFF' : getCellBg(r, c) }}
                >
                  {isSafe && cellTokens.length === 0 && (
                    <Star
                      className={`w-3 h-3 sm:w-4 sm:h-4 ${
                        isColoredStart ? 'text-white fill-white/85' : 'text-amber-500 fill-amber-400/40'
                      }`}
                    />
                  )}

                  {cellTokens.length > 0 && (
                    <div className="absolute inset-0 flex flex-wrap items-center justify-center gap-0.5 p-0.5 z-20">
                      {cellTokens.map(({ seat, tokenIdx }) => {
                        const canClick = isMyTurn && seat === currentSeat && legalMoves.includes(tokenIdx);
                        const isHopping =
                          hoppingToken?.seat === seat && hoppingToken?.tokenIdx === tokenIdx;
                        const color = COLOR_STYLES[seat];
                        const sizeClass =
                          cellTokens.length > 1
                            ? 'w-[44%] h-[44%]'
                            : 'w-[82%] h-[82%] max-w-[28px] max-h-[28px]';
                        return (
                          <button
                            key={isHopping ? `${seat}-${tokenIdx}-${hoppingToken.step}` : `${seat}-${tokenIdx}`}
                            type="button"
                            onClick={() => canClick && handleTokenClick(tokenIdx)}
                            aria-label={`${color.name} token ${tokenIdx + 1}`}
                            className={`${sizeClass} rounded-full border-2 border-white shadow-[0_3px_6px_rgba(0,0,0,0.45)] transition-transform ${
                              isHopping
                                ? 'anim-pawn-hop z-40'
                                : canClick
                                  ? 'cursor-pointer anim-pawn-ready-cell z-30'
                                  : 'cursor-default'
                            }`}
                            style={{
                              background: `radial-gradient(circle at 32% 30%, #FFFFFF 0%, ${color.light} 28%, ${color.hex} 72%, ${color.dark} 100%)`,
                            }}
                          />
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}

            {/* Raised White Inner Yard Boxes + 4 Circular Glossy Pawn Wells */}
            {YARD_BOX_POS.map(({ left, top, seat }) => {
              const color = COLOR_STYLES[seat];
              return (
                <div
                  key={`yard-${seat}`}
                  className="pointer-events-none absolute w-[40%] h-[40%] flex items-center justify-center p-[6%]"
                  style={{ left, top }}
                >
                  <div className="w-full h-full rounded-xl bg-white shadow-inner border-2 border-black/15 grid grid-cols-2 grid-rows-2 p-[14%] gap-[18%]">
                    {[0, 1, 2, 3].map((wellIdx) => (
                      <div
                        key={wellIdx}
                        className="rounded-full shadow-inner border-2"
                        style={{
                          backgroundColor: color.soft,
                          borderColor: color.hex,
                        }}
                      />
                    ))}
                  </div>
                </div>
              );
            })}

            {/* Clickable Yard Pawns overlaid accurately on the circular wells */}
            {activeSeats.map((seat) => {
              const color = COLOR_STYLES[seat];
              return [0, 1, 2, 3].map((tokenIdx) => {
                if (positions[seat][tokenIdx] !== -1) return null;
                const pos = YARD_WELL_PERCENT[seat][tokenIdx];
                const canClick = isMyTurn && seat === currentSeat && legalMoves.includes(tokenIdx);
                return (
                  <button
                    key={`yard-pawn-${seat}-${tokenIdx}`}
                    type="button"
                    onClick={() => canClick && handleTokenClick(tokenIdx)}
                    aria-label={`${color.name} yard token ${tokenIdx + 1}`}
                    className={`absolute -translate-x-1/2 -translate-y-1/2 w-[5.8%] h-[5.8%] rounded-full border-2 border-white shadow-[0_4px_8px_rgba(0,0,0,0.4)] z-20 transition-transform ${
                      canClick
                        ? 'cursor-pointer anim-pawn-ready z-30'
                        : 'cursor-default'
                    }`}
                    style={{
                      left: `${pos.x}%`,
                      top: `${pos.y}%`,
                      background: `radial-gradient(circle at 32% 30%, #FFFFFF 0%, ${color.light} 28%, ${color.hex} 72%, ${color.dark} 100%)`,
                    }}
                  />
                );
              });
            })}

            {/* Impact / Home Shockwave Ripples */}
            {ripples.map((rp) => (
              <span
                key={rp.id}
                className="pointer-events-none anim-ripple-pop absolute w-[12%] h-[12%] rounded-full border-4 z-40"
                style={{
                  left: `${rp.xPct}%`,
                  top: `${rp.yPct}%`,
                  borderColor: rp.color,
                }}
              />
            ))}

            {/* Vivid 4-Color Center Home Triangle */}
            <svg
              viewBox="0 0 100 100"
              className="pointer-events-none absolute left-[40%] top-[40%] w-[20%] h-[20%] z-10"
            >
              <polygon points="0,0 50,50 0,100" fill={COLOR_STYLES[0].hex} stroke="#FFFFFF" strokeWidth="1.5" />
              <polygon points="0,0 100,0 50,50" fill={COLOR_STYLES[1].hex} stroke="#FFFFFF" strokeWidth="1.5" />
              <polygon points="100,0 100,100 50,50" fill={COLOR_STYLES[2].light} stroke="#FFFFFF" strokeWidth="1.5" />
              <polygon points="0,100 100,100 50,50" fill={COLOR_STYLES[3].hex} stroke="#FFFFFF" strokeWidth="1.5" />
              <circle cx="50" cy="50" r="14" fill="#FFFFFF" stroke="#D97706" strokeWidth="2.5" />
              <polygon
                points="50,40 52.8,46.4 59.8,47 54.5,51.6 56.1,58.5 50,54.8 43.9,58.5 45.5,51.6 40.2,47 47.2,46.4"
                fill="#F59E0B"
              />
            </svg>

            {/* Center-Board 3D Dice Toss Showcase */}
            {showCenterDie && (
              <div
                key={`stage-${rollAnimKey}`}
                className="pointer-events-none absolute inset-0 z-50 flex items-center justify-center"
              >
                <div className="anim-dice3d-stage rounded-3xl bg-slate-950/35 backdrop-blur-[2px] border border-white/25 p-5 shadow-2xl">
                  <RealDice3D
                    value={displayDice ?? 6}
                    rolling={rolling}
                    rollKey={rollAnimKey}
                    size={68}
                    pipColor={COLOR_STYLES[currentSeat].hex}
                  />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bottom Player Corner Cards (Blue & Yellow) */}
      <div className="grid grid-cols-2 gap-2.5 sm:gap-4 max-w-[580px] mx-auto">
        {renderCornerPlayerCard(3, false)}
        {renderCornerPlayerCard(2, true)}
      </div>

      {/* Status & Primary Roll Action Bar */}
      <div className="max-w-[580px] mx-auto bg-white/10 border border-white/20 rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <div className="text-xs font-semibold text-amber-200 truncate">
            {currentPlayer?.name || COLOR_STYLES[currentSeat].name}&apos;s Turn ({COLOR_STYLES[currentSeat].name})
          </div>
          <div className="text-xs text-blue-100 truncate mt-0.5">{statusNote}</div>
        </div>

        <button
          type="button"
          onClick={handleRoll}
          disabled={!isMyTurn || dice !== null || rolling || animatingMove || winnerSeat !== null}
          className="min-h-[48px] inline-flex items-center justify-center gap-2.5 px-5 py-2 text-sm font-bold rounded-xl bg-gradient-to-b from-amber-300 to-amber-500 text-stone-950 shadow-lg hover:brightness-105 active:scale-95 disabled:opacity-75 whitespace-nowrap shrink-0 transition-all"
        >
          <RealDice3D
            value={displayDice ?? dice ?? 6}
            rolling={rolling}
            rollKey={rollAnimKey}
            size={28}
            pipColor={COLOR_STYLES[currentSeat].hex}
            showShadow={false}
          />
          <span>
            {winnerSeat !== null
              ? 'Match Over'
              : rolling
                ? 'Rolling...'
                : animatingMove
                  ? 'Moving...'
                  : dice !== null
                    ? `Rolled ${dice} · Pick Pawn`
                    : isMyTurn
                      ? 'Roll Die'
                      : 'Waiting...'}
          </span>
        </button>
      </div>

      {/* Winner Banner */}
      {winnerSeat !== null && (
        <div className="max-w-[580px] mx-auto bg-gradient-to-r from-amber-300 via-yellow-200 to-amber-400 rounded-2xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-xl relative z-50">
          <div className="flex items-center gap-3 min-w-0">
            <Trophy className="w-7 h-7 text-amber-900 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-bold text-stone-950 truncate">
                {players.find((p) => p.seat === winnerSeat)?.name || COLOR_STYLES[winnerSeat].name} Wins!
              </div>
              <div className="text-xs text-amber-950/80">All 4 tokens reached home.</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onRematch}
            className="min-h-[40px] inline-flex items-center gap-2 px-4 py-2 text-xs font-bold bg-blue-900 text-white rounded-xl hover:bg-blue-800 whitespace-nowrap"
          >
            <RotateCcw className="w-4 h-4" />
            Play Again
          </button>
        </div>
      )}
    </div>
  );
}

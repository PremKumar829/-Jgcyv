import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';

interface Connect4GameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

const ROWS = 6;
const COLS = 7;

function emptyGrid(): Array<Array<number | null>> {
  return Array.from({ length: ROWS }, () => Array.from({ length: COLS }, () => null));
}

function findWinner(grid: Array<Array<number | null>>): { winner: number; line: Array<[number, number]> } | null {
  const dirs = [
    [0, 1],
    [1, 0],
    [1, 1],
    [1, -1],
  ];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const p = grid[r][c];
      if (p === null) continue;
      for (const [dr, dc] of dirs) {
        const line: Array<[number, number]> = [[r, c]];
        for (let k = 1; k < 4; k++) {
          const nr = r + dr * k;
          const nc = c + dc * k;
          if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS || grid[nr][nc] !== p) break;
          line.push([nr, nc]);
        }
        if (line.length === 4) return { winner: p, line };
      }
    }
  }
  return null;
}

function findDropRow(grid: Array<Array<number | null>>, col: number): number {
  for (let r = ROWS - 1; r >= 0; r--) {
    if (grid[r][col] === null) return r;
  }
  return -1;
}

export function Connect4Game({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: Connect4GameProps) {
  const [grid, setGrid] = useState<Array<Array<number | null>>>(emptyGrid);
  const [turnSeat, setTurnSeat] = useState(0);
  const [lastDrop, setLastDrop] = useState<string | null>(null);
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);
  const [winLine, setWinLine] = useState<Array<[number, number]>>([]);
  const [isDraw, setIsDraw] = useState(false);
  const [hoverCol, setHoverCol] = useState<number | null>(null);
  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);

  const p0Obj = players.find((p) => p.seat === 0);
  const p1Obj = players.find((p) => p.seat === 1);
  const p0 = p0Obj?.name || 'Player 1';
  const p1 = p1Obj?.name || 'Player 2';
  const isMyTurn =
    mode === 'local' ? true : mode === 'bot' ? turnSeat === 0 : turnSeat === mySeat;

  useEffect(() => {
    setGrid(emptyGrid());
    setTurnSeat(0);
    setLastDrop(null);
    setWinnerSeat(null);
    setWinLine([]);
    setIsDraw(false);
    lastSeqRef.current = 0;
    finishedRef.current = false;
  }, [rematchKey]);

  const dropInCol = useCallback(
    (seat: number, col: number) => {
      if (col < 0 || col >= COLS) return;
      setGrid((prev) => {
        const row = findDropRow(prev, col);
        if (row === -1) return prev;
        const next = prev.map((r) => [...r]);
        next[row][col] = seat;
        setLastDrop(`${row},${col}`);
        window.setTimeout(() => gameSound.drop(), 240);

        const res = findWinner(next);
        if (res) {
          setWinnerSeat(res.winner);
          setWinLine(res.line);
          window.setTimeout(() => gameSound.win(), 420);
          if (!finishedRef.current) {
            finishedRef.current = true;
            onFinish(res.winner);
          }
        } else if (next.every((r) => r.every((cell) => cell !== null))) {
          setIsDraw(true);
          if (!finishedRef.current) {
            finishedRef.current = true;
            onFinish(-1);
          }
        } else {
          setTurnSeat(seat === 0 ? 1 : 0);
        }
        return next;
      });
    },
    [onFinish],
  );

  useEffect(() => {
    if (mode !== 'online' || !lastEvent) return;
    if (lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;
    if (lastEvent.action === 'drop_disc') {
      const col = Number(lastEvent.payload.col);
      if (Number.isInteger(col)) dropInCol(lastEvent.senderSeat, col);
    }
  }, [mode, lastEvent, dropInCol]);

  useEffect(() => {
    if (winnerSeat !== null || isDraw) return;
    const isBotTurn =
      (mode === 'bot' && turnSeat === 1) ||
      (mode === 'online' && Boolean(players.find((p) => p.seat === turnSeat)?.isBot) && mySeat === 0);
    if (!isBotTurn) return;

    const timer = window.setTimeout(() => {
      const openCols = Array.from({ length: COLS }, (_, i) => i).filter((c) => findDropRow(grid, c) !== -1);
      if (openCols.length === 0) return;

      let chosen = openCols.includes(3) ? 3 : openCols[0];
      for (const c of openCols) {
        const r = findDropRow(grid, c);
        const test = grid.map((row) => [...row]);
        test[r][c] = turnSeat;
        if (findWinner(test)) {
          chosen = c;
          break;
        }
      }
      if (!findWinner(grid)) {
        const opp = turnSeat === 0 ? 1 : 0;
        for (const c of openCols) {
          const r = findDropRow(grid, c);
          const test = grid.map((row) => [...row]);
          test[r][c] = opp;
          if (findWinner(test)) {
            chosen = c;
            break;
          }
        }
      }
      if (mode === 'online') {
        onSendAction('drop_disc', { col: chosen });
      } else {
        dropInCol(turnSeat, chosen);
      }
    }, 580);
    return () => window.clearTimeout(timer);
  }, [mode, turnSeat, grid, winnerSeat, isDraw, players, mySeat, dropInCol, onSendAction]);

  const handleColClick = (col: number) => {
    if (!isMyTurn || winnerSeat !== null || isDraw) return;
    if (findDropRow(grid, col) === -1) return;
    if (mode === 'online') {
      onSendAction('drop_disc', { col });
    } else {
      dropInCol(turnSeat, col);
    }
  };

  const winSet = new Set(winLine.map(([r, c]) => `${r},${c}`));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
      <div className="bg-white border border-stone-200 rounded-3xl p-4 sm:p-6 flex flex-col items-center gap-2 shadow-sm">
        {/* Column Ghost Preview */}
        <div className="w-full max-w-[540px] grid grid-cols-7 gap-2 px-3 sm:px-4 h-7">
          {Array.from({ length: COLS }).map((_, c) => (
            <div key={c} className="flex items-center justify-center">
              {hoverCol === c && isMyTurn && winnerSeat === null && !isDraw && findDropRow(grid, c) !== -1 && (
                <span
                  className={`w-6 h-6 rounded-full opacity-75 shadow-sm transition-transform ${
                    turnSeat === 0 ? 'bg-red-600' : 'bg-amber-400'
                  }`}
                />
              )}
            </div>
          ))}
        </div>

        <div className="w-full max-w-[540px] bg-gradient-to-b from-blue-800 to-blue-950 p-3 sm:p-4 rounded-2xl shadow-xl border-2 border-blue-900 overflow-hidden">
          <div className="grid grid-cols-7 gap-2">
            {grid.map((row, r) =>
              row.map((cell, c) => {
                const key = `${r},${c}`;
                const isWin = winSet.has(key);
                const isJustDropped = lastDrop === key;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => handleColClick(c)}
                    onMouseEnter={() => setHoverCol(c)}
                    onMouseLeave={() => setHoverCol(null)}
                    aria-label={`Drop in column ${c + 1}`}
                    className="relative aspect-square rounded-full bg-blue-950/60 shadow-inner flex items-center justify-center overflow-visible"
                  >
                    {cell !== null ? (
                      <span
                        className={`w-full h-full rounded-full border-2 border-white/40 shadow-md ${
                          isJustDropped ? 'anim-disc-drop' : ''
                        } ${isWin ? 'ring-4 ring-emerald-400 scale-105' : ''}`}
                        style={{
                          background:
                            cell === 0
                              ? 'radial-gradient(circle at 32% 30%, #FCA5A5 0%, #DC2626 42%, #991B1B 100%)'
                              : 'radial-gradient(circle at 32% 30%, #FEF08A 0%, #F59E0B 45%, #B45309 100%)',
                        }}
                      />
                    ) : (
                      <span
                        className={`w-full h-full rounded-full transition-colors ${
                          hoverCol === c && isMyTurn && winnerSeat === null && !isDraw
                            ? 'bg-stone-100/95'
                            : 'bg-white/95'
                        }`}
                      />
                    )}
                  </button>
                );
              }),
            )}
          </div>
        </div>
      </div>

      <aside className="bg-white border border-stone-200 rounded-2xl p-5 space-y-5">
        <div>
          <div className="text-xs text-stone-500">Current Turn</div>
          <div className="text-lg font-bold text-stone-900 mt-0.5 flex items-center gap-2">
            <span className={`w-3.5 h-3.5 rounded-full ${turnSeat === 0 ? 'bg-red-600' : 'bg-amber-400'}`} />
            {turnSeat === 0 ? p0 : p1}
          </div>
        </div>

        <div className="border-t border-stone-200 pt-4 space-y-2.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PlayerAvatar name={p0} photoUrl={p0Obj?.photoUrl} size="xs" ringColor="#DC2626" />
              <span className="text-stone-900 font-medium truncate">{p0}</span>
            </div>
            <span className="text-xs text-stone-500 shrink-0">Crimson</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PlayerAvatar name={p1} photoUrl={p1Obj?.photoUrl} size="xs" ringColor="#F59E0B" />
              <span className="text-stone-900 font-medium truncate">{p1}</span>
            </div>
            <span className="text-xs text-stone-500 shrink-0">Amber</span>
          </div>
        </div>

        {(winnerSeat !== null || isDraw) && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="text-sm font-bold text-amber-950">
              {isDraw ? 'Match ended in a draw.' : `${winnerSeat === 0 ? p0 : p1} connected four!`}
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

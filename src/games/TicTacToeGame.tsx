import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';

interface TicTacToeGameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

const WIN_LINES = [
  [0, 1, 2], [3, 4, 5], [6, 7, 8],
  [0, 3, 6], [1, 4, 7], [2, 5, 8],
  [0, 4, 8], [2, 4, 6],
];

function checkWinner(board: Array<number | null>): { winner: number; line: number[] } | null {
  for (const line of WIN_LINES) {
    const [a, b, c] = line;
    if (board[a] !== null && board[a] === board[b] && board[a] === board[c]) {
      return { winner: board[a]!, line };
    }
  }
  return null;
}

export function TicTacToeGame({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: TicTacToeGameProps) {
  const [board, setBoard] = useState<Array<number | null>>(Array(9).fill(null));
  const [turnSeat, setTurnSeat] = useState(0);
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);
  const [winLine, setWinLine] = useState<number[]>([]);
  const [isDraw, setIsDraw] = useState(false);
  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);

  const p0Obj = players.find((p) => p.seat === 0);
  const p1Obj = players.find((p) => p.seat === 1);
  const p0 = p0Obj?.name || 'Player 1';
  const p1 = p1Obj?.name || 'Player 2';
  const isMyTurn =
    mode === 'local' ? true : mode === 'bot' ? turnSeat === 0 : turnSeat === mySeat;

  useEffect(() => {
    setBoard(Array(9).fill(null));
    setTurnSeat(0);
    setWinnerSeat(null);
    setWinLine([]);
    setIsDraw(false);
    lastSeqRef.current = 0;
    finishedRef.current = false;
  }, [rematchKey]);

  const placeMark = useCallback(
    (seat: number, idx: number) => {
      if (idx < 0 || idx > 8) return;
      setBoard((prev) => {
        if (prev[idx] !== null) return prev;
        const next = [...prev];
        next[idx] = seat;
        gameSound.placeMark(seat === 0);

        const res = checkWinner(next);
        if (res) {
          setWinnerSeat(res.winner);
          setWinLine(res.line);
          window.setTimeout(() => gameSound.win(), 180);
          if (!finishedRef.current) {
            finishedRef.current = true;
            onFinish(res.winner);
          }
        } else if (next.every((c) => c !== null)) {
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
    if (lastEvent.action === 'place_mark') {
      const idx = Number(lastEvent.payload.idx);
      if (Number.isInteger(idx)) placeMark(lastEvent.senderSeat, idx);
    }
  }, [mode, lastEvent, placeMark]);

  useEffect(() => {
    if (winnerSeat !== null || isDraw) return;
    const isBotTurn =
      (mode === 'bot' && turnSeat === 1) ||
      (mode === 'online' && Boolean(players.find((p) => p.seat === turnSeat)?.isBot) && mySeat === 0);
    if (!isBotTurn) return;

    const timer = window.setTimeout(() => {
      const open = board.map((v, i) => (v === null ? i : -1)).filter((i) => i !== -1);
      if (open.length === 0) return;
      let move = open.includes(4) ? 4 : open[0];
      for (const i of open) {
        const test = [...board];
        test[i] = turnSeat;
        if (checkWinner(test)) {
          move = i;
          break;
        }
      }
      const opp = turnSeat === 0 ? 1 : 0;
      for (const i of open) {
        const test = [...board];
        test[i] = opp;
        if (checkWinner(test)) {
          move = i;
          break;
        }
      }
      if (mode === 'online') {
        onSendAction('place_mark', { idx: move });
      } else {
        placeMark(turnSeat, move);
      }
    }, 440);
    return () => window.clearTimeout(timer);
  }, [mode, turnSeat, board, winnerSeat, isDraw, players, mySeat, placeMark, onSendAction]);

  const handleClick = (idx: number) => {
    if (!isMyTurn || board[idx] !== null || winnerSeat !== null || isDraw) return;
    if (mode === 'online') {
      onSendAction('place_mark', { idx });
    } else {
      placeMark(turnSeat, idx);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
      <div className="bg-white border border-stone-200 rounded-3xl p-6 sm:p-10 flex justify-center shadow-sm">
        <div className="w-full max-w-[390px] aspect-square grid grid-cols-3 gap-3">
          {board.map((cell, idx) => {
            const isWin = winLine.includes(idx);
            return (
              <button
                key={idx}
                type="button"
                onClick={() => handleClick(idx)}
                aria-label={`Cell ${idx + 1}`}
                className={`rounded-2xl border-2 text-5xl font-bold flex items-center justify-center transition-all active:scale-95 ${
                  isWin
                    ? 'bg-amber-50 border-amber-400 shadow-lg scale-[1.03]'
                    : 'bg-stone-50 border-stone-200 hover:bg-stone-100 hover:border-blue-300'
                }`}
              >
                {cell !== null && (
                  <span
                    className={`anim-mark-pop ${
                      cell === 0 ? 'text-blue-700' : 'text-red-600'
                    }`}
                  >
                    {cell === 0 ? 'X' : 'O'}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <aside className="bg-white border border-stone-200 rounded-2xl p-5 space-y-5">
        <div>
          <div className="text-xs text-stone-500">Current Turn</div>
          <div className="text-lg font-bold text-stone-900 mt-0.5">
            {turnSeat === 0 ? `${p0} (X)` : `${p1} (O)`}
          </div>
        </div>

        <div className="border-t border-stone-200 pt-4 space-y-2.5 text-sm">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PlayerAvatar name={p0} photoUrl={p0Obj?.photoUrl} size="xs" ringColor="#1D4ED8" />
              <span className="truncate font-medium text-stone-900">{p0}</span>
            </div>
            <span className="font-bold text-blue-700">X</span>
          </div>
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PlayerAvatar name={p1} photoUrl={p1Obj?.photoUrl} size="xs" ringColor="#DC2626" />
              <span className="truncate font-medium text-stone-900">{p1}</span>
            </div>
            <span className="font-bold text-red-600">O</span>
          </div>
        </div>

        {(winnerSeat !== null || isDraw) && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="text-sm font-bold text-amber-950">
              {isDraw ? 'Draw game!' : `${winnerSeat === 0 ? p0 : p1} won!`}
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

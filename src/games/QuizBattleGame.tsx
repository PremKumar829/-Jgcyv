import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Brain, RotateCcw, Timer } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';

interface QuizBattleGameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

interface QuizQuestion {
  q: string;
  options: [string, string, string, string];
  ans: number;
}

const QUESTION_BANK: QuizQuestion[] = [
  { q: 'Which planet is known as the Red Planet?', options: ['Venus', 'Mars', 'Jupiter', 'Saturn'], ans: 1 },
  { q: 'How many squares are on a standard chessboard?', options: ['49', '56', '64', '72'], ans: 2 },
  { q: 'Which gas makes up most of Earth’s atmosphere?', options: ['Oxygen', 'Nitrogen', 'Carbon', 'Argon'], ans: 1 },
  { q: 'In Ludo, which roll lets a token leave home?', options: ['1', '3', '5', '6'], ans: 3 },
  { q: 'What is the capital of Japan?', options: ['Seoul', 'Tokyo', 'Kyoto', 'Osaka'], ans: 1 },
  { q: 'Who painted the Mona Lisa?', options: ['Van Gogh', 'Picasso', 'Da Vinci', 'Monet'], ans: 2 },
  { q: 'Which ocean is the largest on Earth?', options: ['Atlantic', 'Indian', 'Arctic', 'Pacific'], ans: 3 },
  { q: 'What is the hardest natural substance?', options: ['Gold', 'Iron', 'Diamond', 'Quartz'], ans: 2 },
  { q: 'How many players play on one football team?', options: ['9', '10', '11', '12'], ans: 2 },
  { q: 'What does CPU stand for?', options: ['Central Processing Unit', 'Core Power Unit', 'Computer Program Utility', 'Control Panel Unit'], ans: 0 },
  { q: 'Which country won the 2024 T20 Cricket World Cup?', options: ['Australia', 'India', 'England', 'South Africa'], ans: 1 },
  { q: 'How many continents are there on Earth?', options: ['5', '6', '7', '8'], ans: 2 },
  { q: 'What is the boiling point of water at sea level?', options: ['90°C', '95°C', '100°C', '110°C'], ans: 2 },
  { q: 'Which animal is the fastest on land?', options: ['Lion', 'Cheetah', 'Horse', 'Leopard'], ans: 1 },
  { q: 'What is the chemical symbol for Gold?', options: ['Go', 'Gd', 'Au', 'Ag'], ans: 2 },
  { q: 'How many bits are in a byte?', options: ['4', '8', '16', '32'], ans: 1 },
  { q: 'Which instrument measures earthquakes?', options: ['Barometer', 'Seismograph', 'Thermometer', 'Altimeter'], ans: 1 },
  { q: 'In Connect 4, how many discs in a row win?', options: ['3', '4', '5', '6'], ans: 1 },
];

const TOTAL_Q = 7;
const QUESTION_SEC = 12;

function pickQuestionIndices(seed: number): number[] {
  const arr = QUESTION_BANK.map((_, i) => i);
  let s = Math.abs(seed) || 1337;
  for (let i = arr.length - 1; i > 0; i--) {
    s = (s * 1664525 + 1013904223) % 4294967296;
    const j = s % (i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr.slice(0, TOTAL_Q);
}

export function QuizBattleGame({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: QuizBattleGameProps) {
  const [seed, setSeed] = useState(() => Math.floor(Math.random() * 100000) + 1);
  const [idx, setIdx] = useState(0);
  const [scores, setScores] = useState<[number, number]>([0, 0]);
  const [timeLeft, setTimeLeft] = useState(QUESTION_SEC);
  const [answered, setAnswered] = useState<[number | null, number | null]>([null, null]);
  const [done, setDone] = useState(false);
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);

  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);
  const advancingRef = useRef(false);

  const p0 = players.find((p) => p.seat === 0);
  const p1 = players.find((p) => p.seat === 1);
  const p0Name = p0?.name || 'Player 1';
  const p1Name = p1?.name || (mode === 'bot' ? 'Quiz Bot' : 'Player 2');

  const qIndices = useMemo(() => pickQuestionIndices(seed), [seed]);
  const current = QUESTION_BANK[qIndices[idx] ?? 0];

  useEffect(() => {
    const freshSeed = rematchKey > 0 ? 7919 + rematchKey * 997 : Math.floor(Math.random() * 100000) + 1;
    setSeed(freshSeed);
    setIdx(0);
    setScores([0, 0]);
    setTimeLeft(QUESTION_SEC);
    setAnswered([null, null]);
    setDone(false);
    setWinnerSeat(null);
    lastSeqRef.current = 0;
    finishedRef.current = false;
    advancingRef.current = false;
  }, [rematchKey]);

  const finishGame = useCallback(
    (finalScores: [number, number]) => {
      setDone(true);
      const w = finalScores[0] > finalScores[1] ? 0 : finalScores[1] > finalScores[0] ? 1 : -1;
      setWinnerSeat(w);
      if (!finishedRef.current) {
        finishedRef.current = true;
        onFinish(w);
        gameSound.win();
      }
    },
    [onFinish],
  );

  const advanceNext = useCallback(
    (latestScores: [number, number]) => {
      if (advancingRef.current) return;
      advancingRef.current = true;
      window.setTimeout(() => {
        advancingRef.current = false;
        if (idx + 1 >= TOTAL_Q) {
          finishGame(latestScores);
        } else {
          setIdx((i) => i + 1);
          setTimeLeft(QUESTION_SEC);
          setAnswered([null, null]);
        }
      }, 950);
    },
    [finishGame, idx],
  );

  // Countdown timer
  useEffect(() => {
    if (done) return;
    if (timeLeft <= 0) {
      advanceNext(scores);
      return;
    }
    const timer = window.setTimeout(() => setTimeLeft((t) => t - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [timeLeft, done, advanceNext, scores]);

  const recordAnswer = useCallback(
    (seat: number, choice: number, secsLeft: number) => {
      setAnswered((prev) => {
        if (prev[seat] !== null) return prev;
        const nextAns: [number | null, number | null] = [...prev] as [number | null, number | null];
        nextAns[seat] = choice;

        const isCorrect = choice === current.ans;
        const pts = isCorrect ? 10 + Math.max(0, secsLeft) : 0;
        if (isCorrect) gameSound.placeMark(seat === 0);

        setScores((prevScores) => {
          const nextScores: [number, number] = [...prevScores] as [number, number];
          nextScores[seat] += pts;
          if (mode !== 'local' && nextAns[0] !== null && nextAns[1] !== null) {
            advanceNext(nextScores);
          } else if (mode === 'local') {
            advanceNext(nextScores);
          }
          return nextScores;
        });
        return nextAns;
      });
    },
    [advanceNext, current.ans, mode],
  );

  // Bot auto-answers
  useEffect(() => {
    if (mode !== 'bot' || done || answered[1] !== null) return;
    const delay = 2200 + Math.floor(Math.random() * 4500);
    const t = window.setTimeout(() => {
      const smart = Math.random() < 0.72;
      const choice = smart ? current.ans : (current.ans + 1 + Math.floor(Math.random() * 3)) % 4;
      recordAnswer(1, choice, Math.max(1, timeLeft - 1));
    }, delay);
    return () => window.clearTimeout(t);
  }, [mode, idx, done, answered, current.ans, recordAnswer, timeLeft]);

  // Incoming online events
  useEffect(() => {
    if (!lastEvent || mode !== 'online' || lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;
    if (lastEvent.action === 'qz:ans') {
      const choice = Number(lastEvent.payload?.choice);
      const sec = Number(lastEvent.payload?.sec) || timeLeft;
      if (Number.isInteger(choice) && choice >= 0 && choice < 4) {
        recordAnswer(lastEvent.senderSeat, choice, sec);
      }
    }
  }, [lastEvent, mode, recordAnswer, timeLeft]);

  const myAnswer = answered[mode === 'online' ? mySeat : 0];

  const handleChoose = (optIdx: number) => {
    if (done || myAnswer !== null) return;
    const seat = mode === 'online' ? mySeat : 0;
    if (mode === 'online') {
      onSendAction('qz:ans', { choice: optIdx, sec: timeLeft, qIdx: idx });
    }
    recordAnswer(seat, optIdx, timeLeft);
  };

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 p-3 sm:p-5">
      {/* Scoreboard */}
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
            Q{Math.min(idx + 1, TOTAL_Q)}/{TOTAL_Q}
          </div>
          <div className={`inline-flex items-center gap-1 text-sm font-black ${timeLeft <= 4 ? 'text-rose-400' : 'text-cyan-400'}`}>
            <Timer className="h-3.5 w-3.5" /> {timeLeft}s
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

      {done ? (
        <div className="flex flex-col items-center justify-center gap-3 rounded-3xl border border-slate-700 bg-slate-900/90 p-8 text-center">
          <Brain className="h-12 w-12 text-amber-400" />
          <h3 className="text-2xl font-black text-white">
            {winnerSeat === -1 ? 'Quiz Draw!' : `${winnerSeat === 0 ? p0Name : p1Name} Wins!`}
          </h3>
          <p className="text-sm text-slate-300">
            {p0Name}: {scores[0]} pts · {p1Name}: {scores[1]} pts
          </p>
          <button
            type="button"
            onClick={onRematch}
            className="mt-2 inline-flex items-center gap-2 rounded-xl bg-amber-500 px-5 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400"
          >
            <RotateCcw className="h-4 w-4" /> Rematch
          </button>
        </div>
      ) : (
        <div className="rounded-3xl border border-slate-800 bg-slate-900/90 p-5">
          <div className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-indigo-400">
            <Brain className="h-4 w-4" /> Speed Trivia Duel
          </div>
          <h3 className="text-lg font-extrabold leading-snug text-white sm:text-xl">{current.q}</h3>

          <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
            {current.options.map((opt, optIdx) => {
              const showReveal = myAnswer !== null || timeLeft <= 0;
              const isCorrect = optIdx === current.ans;
              const isPicked = optIdx === myAnswer;
              let btnClass = 'border-slate-700 bg-slate-800/80 text-white hover:border-indigo-400 hover:bg-slate-800';
              if (showReveal) {
                if (isCorrect) btnClass = 'border-emerald-400 bg-emerald-600/30 text-emerald-100';
                else if (isPicked) btnClass = 'border-rose-400 bg-rose-600/30 text-rose-100';
                else btnClass = 'border-slate-800 bg-slate-900/60 text-slate-500';
              }
              return (
                <button
                  key={opt}
                  type="button"
                  disabled={showReveal}
                  onClick={() => handleChoose(optIdx)}
                  className={`rounded-2xl border px-4 py-3.5 text-left text-sm font-bold transition active:scale-[0.98] ${btnClass}`}
                >
                  <span className="mr-2 inline-block w-5 text-slate-400">{String.fromCharCode(65 + optIdx)}.</span>
                  {opt}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

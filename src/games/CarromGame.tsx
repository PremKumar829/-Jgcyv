import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import type { PlayMode, RoomActionEvent, RoomPlayer } from '../gameTypes';
import { gameSound } from '../lib/sound';
import { PlayerAvatar } from '../components/PlayerAvatar';

interface CarromGameProps {
  mode: PlayMode;
  players: RoomPlayer[];
  mySeat: number;
  lastEvent: RoomActionEvent | null;
  onSendAction: (action: string, payload: Record<string, unknown>) => void;
  onFinish: (winnerSeat: number) => void;
  onRematch: () => void;
  rematchKey: number;
}

type CoinKind = 'white' | 'black' | 'queen' | 'striker';

interface Coin {
  id: string;
  kind: CoinKind;
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  pocketed: boolean;
  sinking?: boolean;
  sinkProgress?: number;
  sinkTargetX?: number;
  sinkTargetY?: number;
}

interface SparkFx {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  radius: number;
  color: string;
}

const BOARD = 600;
const MARGIN = 44;
const POCKET_R = 23;
const COIN_R = 13.5;
const STRIKER_R = 17.5;
const FRICTION_PER_FRAME = 0.985;
const MIN_SPEED = 0.12;
const MAX_POWER = 20;

const POCKETS: Array<[number, number]> = [
  [MARGIN + 8, MARGIN + 8],
  [BOARD - MARGIN - 8, MARGIN + 8],
  [MARGIN + 8, BOARD - MARGIN - 8],
  [BOARD - MARGIN - 8, BOARD - MARGIN - 8],
];

function createInitialCoins(): Coin[] {
  const cx = BOARD / 2;
  const cy = BOARD / 2;
  const coins: Coin[] = [
    { id: 'Q', kind: 'queen', x: cx, y: cy, vx: 0, vy: 0, r: COIN_R, pocketed: false },
  ];

  for (let i = 0; i < 6; i++) {
    const a = (i * Math.PI) / 3;
    coins.push({
      id: `I${i}`,
      kind: i % 2 === 0 ? 'white' : 'black',
      x: cx + Math.cos(a) * (COIN_R * 2.15),
      y: cy + Math.sin(a) * (COIN_R * 2.15),
      vx: 0,
      vy: 0,
      r: COIN_R,
      pocketed: false,
    });
  }

  const outerKinds: CoinKind[] = [
    'white', 'black', 'black', 'white', 'white', 'black',
    'white', 'black', 'black', 'white', 'white', 'black',
  ];
  for (let i = 0; i < 12; i++) {
    const a = (i * Math.PI) / 6;
    coins.push({
      id: `O${i}`,
      kind: outerKinds[i],
      x: cx + Math.cos(a) * (COIN_R * 4.25),
      y: cy + Math.sin(a) * (COIN_R * 4.25),
      vx: 0,
      vy: 0,
      r: COIN_R,
      pocketed: false,
    });
  }

  coins.push({
    id: 'S',
    kind: 'striker',
    x: cx,
    y: BOARD - 118,
    vx: 0,
    vy: 0,
    r: STRIKER_R,
    pocketed: false,
  });

  return coins;
}

export function CarromGame({
  mode,
  players,
  mySeat,
  lastEvent,
  onSendAction,
  onFinish,
  onRematch,
  rematchKey,
}: CarromGameProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const coinsRef = useRef<Coin[]>(createInitialCoins());
  const sparksRef = useRef<SparkFx[]>([]);
  const shotPocketedRef = useRef<CoinKind[]>([]);
  const draggingRef = useRef<{ active: boolean; currX: number; currY: number }>({
    active: false,
    currX: 300,
    currY: 482,
  });
  const animatingRef = useRef(false);
  const rafRef = useRef<number | null>(null);
  const lastSeqRef = useRef(0);
  const finishedRef = useRef(false);

  const [turnSeat, setTurnSeat] = useState(0);
  const [strikerX, setStrikerX] = useState(BOARD / 2);
  const [whitePocketed, setWhitePocketed] = useState(0);
  const [blackPocketed, setBlackPocketed] = useState(0);
  const [queenOwner, setQueenOwner] = useState<number | null>(null);
  const [queenPendingSeat, setQueenPendingSeat] = useState<number | null>(null);
  const [winnerSeat, setWinnerSeat] = useState<number | null>(null);
  const [isMoving, setIsMoving] = useState(false);
  const [shakeKey, setShakeKey] = useState(0);
  const [note, setNote] = useState('Slide striker, drag back to aim, and release to shoot.');

  const isMyTurn =
    mode === 'local' ? true : mode === 'bot' ? turnSeat === 0 : turnSeat === mySeat;

  const p0Obj = players.find((p) => p.seat === 0);
  const p1Obj = players.find((p) => p.seat === 1);
  const p0 = p0Obj?.name || 'Player 1';
  const p1 = p1Obj?.name || 'Player 2';

  const getBaselineY = (seat: number) => (seat === 0 ? BOARD - 118 : 118);

  const resetStriker = useCallback((seat: number, xVal = BOARD / 2) => {
    const s = coinsRef.current.find((c) => c.kind === 'striker');
    if (s) {
      s.pocketed = false;
      s.sinking = false;
      s.sinkProgress = 0;
      s.vx = 0;
      s.vy = 0;
      s.x = Math.max(122, Math.min(BOARD - 122, xVal));
      s.y = getBaselineY(seat);
    }
    setStrikerX(Math.max(122, Math.min(BOARD - 122, xVal)));
  }, []);

  const drawBoard = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.clearRect(0, 0, BOARD, BOARD);

    // Rich teakwood frame with subtle bevel gradient
    const frameGrad = ctx.createLinearGradient(0, 0, BOARD, BOARD);
    frameGrad.addColorStop(0, '#5B341E');
    frameGrad.addColorStop(0.5, '#3D2212');
    frameGrad.addColorStop(1, '#2B160B');
    ctx.fillStyle = frameGrad;
    ctx.fillRect(0, 0, BOARD, BOARD);

    // Handcrafted birch plywood surface with soft radial spotlight
    const inner = BOARD - MARGIN * 2;
    const plyGrad = ctx.createRadialGradient(BOARD / 2, BOARD / 2, 40, BOARD / 2, BOARD / 2, inner * 0.72);
    plyGrad.addColorStop(0, '#F5E7C9');
    plyGrad.addColorStop(1, '#DEC69E');
    ctx.fillStyle = plyGrad;
    ctx.fillRect(MARGIN, MARGIN, inner, inner);

    // Subtle wood grain lines
    ctx.save();
    ctx.strokeStyle = 'rgba(130, 96, 58, 0.065)';
    ctx.lineWidth = 1;
    for (let y = MARGIN + 8; y < BOARD - MARGIN; y += 11) {
      ctx.beginPath();
      ctx.moveTo(MARGIN, y);
      ctx.lineTo(BOARD - MARGIN, y + Math.sin(y * 0.06) * 2);
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = '#8C6A46';
    ctx.lineWidth = 2.5;
    ctx.strokeRect(MARGIN, MARGIN, inner, inner);

    // Deep glossy corner pockets
    for (const [px, py] of POCKETS) {
      const pGrad = ctx.createRadialGradient(px - 3, py - 3, 2, px, py, POCKET_R);
      pGrad.addColorStop(0, '#0A0908');
      pGrad.addColorStop(0.75, '#1C1917');
      pGrad.addColorStop(1, '#44403C');
      ctx.beginPath();
      ctx.arc(px, py, POCKET_R, 0, Math.PI * 2);
      ctx.fillStyle = pGrad;
      ctx.fill();
      ctx.strokeStyle = '#78573B';
      ctx.lineWidth = 2;
      ctx.stroke();
    }

    // Center compass rose
    const cx = BOARD / 2;
    const cy = BOARD / 2;
    ctx.beginPath();
    ctx.arc(cx, cy, 74, 0, Math.PI * 2);
    ctx.strokeStyle = '#573D28';
    ctx.lineWidth = 1.6;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 67, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(87, 61, 40, 0.35)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 16, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(185, 28, 28, 0.25)';
    ctx.fill();
    ctx.strokeStyle = '#8C1D18';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // Baselines
    ctx.strokeStyle = '#573D28';
    ctx.lineWidth = 1.7;
    const drawBaseline = (y: number) => {
      ctx.beginPath();
      ctx.moveTo(122, y - 12);
      ctx.lineTo(BOARD - 122, y - 12);
      ctx.moveTo(122, y + 12);
      ctx.lineTo(BOARD - 122, y + 12);
      ctx.stroke();
      for (const bx of [122, BOARD - 122]) {
        ctx.beginPath();
        ctx.arc(bx, y, 12, 0, Math.PI * 2);
        ctx.fillStyle = '#B91C1C';
        ctx.fill();
        ctx.stroke();
      }
    };
    drawBaseline(118);
    drawBaseline(BOARD - 118);

    // Subtle diagonal arrows
    ctx.strokeStyle = 'rgba(87, 61, 40, 0.42)';
    ctx.lineWidth = 1.25;
    const diag: Array<[number, number, number, number]> = [
      [105, 105, 195, 195],
      [BOARD - 105, 105, BOARD - 195, 195],
      [105, BOARD - 105, 195, BOARD - 195],
      [BOARD - 105, BOARD - 105, BOARD - 195, BOARD - 195],
    ];
    for (const [x1, y1, x2, y2] of diag) {
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }

    // Impact ripple / spark particles
    for (const s of sparksRef.current) {
      const progress = 1 - s.life / s.maxLife;
      ctx.save();
      ctx.beginPath();
      ctx.arc(s.x, s.y, 4 + progress * s.radius, 0, Math.PI * 2);
      ctx.strokeStyle = s.color;
      ctx.globalAlpha = Math.max(0, 1 - progress) * 0.7;
      ctx.lineWidth = 2.5 * (1 - progress * 0.6);
      ctx.stroke();
      ctx.restore();
    }

    // Aim trajectory + power ring if dragging
    const striker = coinsRef.current.find((c) => c.kind === 'striker');
    if (draggingRef.current.active && striker && !animatingRef.current) {
      const dx = striker.x - draggingRef.current.currX;
      const dy = striker.y - draggingRef.current.currY;
      const dist = Math.hypot(dx, dy);
      if (dist > 8) {
        const clamped = Math.min(130, dist);
        const pct = clamped / 130;
        const angle = Math.atan2(dy, dx);
        const aimColor = pct > 0.75 ? '#DC2626' : pct > 0.42 ? '#D97706' : '#0F5132';

        // Dotted aim guide
        ctx.save();
        for (let i = 1; i <= 11; i++) {
          const stepDist = i * (clamped * 0.2);
          ctx.beginPath();
          ctx.arc(
            striker.x + Math.cos(angle) * stepDist,
            striker.y + Math.sin(angle) * stepDist,
            Math.max(1.8, 4.2 - i * 0.22),
            0,
            Math.PI * 2,
          );
          ctx.fillStyle = aimColor;
          ctx.globalAlpha = 0.85 - i * 0.055;
          ctx.fill();
        }
        ctx.restore();

        // Pull-back power ring
        ctx.beginPath();
        ctx.arc(striker.x, striker.y, 20 + pct * 38, 0, Math.PI * 2);
        ctx.strokeStyle = aimColor;
        ctx.globalAlpha = 0.5;
        ctx.lineWidth = 3;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }
    }

    // Draw glossy 3D-shaded coins (including smooth shrinking pocket fall-in)
    for (const c of coinsRef.current) {
      if (c.pocketed) continue;
      const scale = c.sinking ? Math.max(0.15, 1 - (c.sinkProgress || 0) * 0.85) : 1;
      const alpha = c.sinking ? Math.max(0, 1 - (c.sinkProgress || 0)) : 1;
      const drawR = c.r * scale;

      ctx.save();
      ctx.globalAlpha = alpha;

      // Grounded shadow
      ctx.beginPath();
      ctx.arc(c.x + 2 * scale, c.y + 3 * scale, drawR, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(28, 25, 23, 0.28)';
      ctx.fill();

      // Coin radial gradient
      const cg = ctx.createRadialGradient(
        c.x - drawR * 0.35,
        c.y - drawR * 0.35,
        drawR * 0.1,
        c.x,
        c.y,
        drawR,
      );
      if (c.kind === 'white') {
        cg.addColorStop(0, '#FFFFFF');
        cg.addColorStop(0.65, '#F3E9D2');
        cg.addColorStop(1, '#BFA982');
        ctx.strokeStyle = '#927853';
      } else if (c.kind === 'black') {
        cg.addColorStop(0, '#78716C');
        cg.addColorStop(0.45, '#292524');
        cg.addColorStop(1, '#0C0A09');
        ctx.strokeStyle = '#44403C';
      } else if (c.kind === 'queen') {
        cg.addColorStop(0, '#FCA5A5');
        cg.addColorStop(0.45, '#DC2626');
        cg.addColorStop(1, '#7F1D1D');
        ctx.strokeStyle = '#601111';
      } else {
        cg.addColorStop(0, '#FFFFFF');
        cg.addColorStop(0.65, '#F1F5F9');
        cg.addColorStop(1, '#CBD5E1');
        ctx.strokeStyle = '#0F5132';
      }

      ctx.beginPath();
      ctx.arc(c.x, c.y, drawR, 0, Math.PI * 2);
      ctx.fillStyle = cg;
      ctx.fill();
      ctx.lineWidth = c.kind === 'striker' ? 2.8 : 1.7;
      ctx.stroke();

      // Turned inner groove
      ctx.beginPath();
      ctx.arc(c.x, c.y, drawR * 0.56, 0, Math.PI * 2);
      ctx.strokeStyle =
        c.kind === 'black'
          ? 'rgba(168, 162, 158, 0.55)'
          : c.kind === 'queen'
            ? 'rgba(254, 202, 202, 0.7)'
            : c.kind === 'striker'
              ? 'rgba(15, 81, 50, 0.55)'
              : 'rgba(146, 120, 83, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.restore();
    }
  }, []);

  const evaluateShotEnd = useCallback(
    (activeSeat: number) => {
      const pocketed = shotPocketedRef.current;
      shotPocketedRef.current = [];
      const ownKind: CoinKind = activeSeat === 0 ? 'white' : 'black';
      const ownPocketed = pocketed.includes(ownKind);
      const queenIn = pocketed.includes('queen');
      const strikerFoul = pocketed.includes('striker');

      let nextWhite = coinsRef.current.filter((c) => c.kind === 'white' && c.pocketed).length;
      let nextBlack = coinsRef.current.filter((c) => c.kind === 'black' && c.pocketed).length;
      let nextQueenOwner = queenOwner;
      let nextQueenPending = queenPendingSeat;

      if (queenIn && queenOwner === null) {
        nextQueenPending = activeSeat;
        setNote('Red Queen pocketed! Pocket one of your own coins to cover it.');
      }

      if (nextQueenPending === activeSeat && ownPocketed && !strikerFoul) {
        nextQueenOwner = activeSeat;
        nextQueenPending = null;
        setNote(`Queen covered by ${activeSeat === 0 ? p0 : p1}!`);
      } else if (nextQueenPending === activeSeat && !queenIn && !ownPocketed) {
        const q = coinsRef.current.find((c) => c.kind === 'queen');
        if (q) {
          q.pocketed = false;
          q.sinking = false;
          q.x = BOARD / 2;
          q.y = BOARD / 2;
          q.vx = 0;
          q.vy = 0;
        }
        nextQueenPending = null;
        setNote('Queen was not covered — returned to the center.');
      }

      if (strikerFoul) {
        const penalty = coinsRef.current.find((c) => c.kind === ownKind && c.pocketed);
        if (penalty) {
          penalty.pocketed = false;
          penalty.sinking = false;
          penalty.x = BOARD / 2;
          penalty.y = BOARD / 2;
          penalty.vx = 0;
          penalty.vy = 0;
        }
        nextWhite = coinsRef.current.filter((c) => c.kind === 'white' && c.pocketed).length;
        nextBlack = coinsRef.current.filter((c) => c.kind === 'black' && c.pocketed).length;
        setNote('Foul! Striker pocketed — turn switches.');
      }

      setWhitePocketed(nextWhite);
      setBlackPocketed(nextBlack);
      setQueenOwner(nextQueenOwner);
      setQueenPendingSeat(nextQueenPending);

      if (nextWhite >= 9 || nextBlack >= 9) {
        const winner = nextWhite >= 9 ? 0 : 1;
        setWinnerSeat(winner);
        setNote(`${winner === 0 ? p0 : p1} cleared all coins and won!`);
        gameSound.win();
        if (!finishedRef.current) {
          finishedRef.current = true;
          onFinish(winner);
        }
        return;
      }

      const keepsTurn = (ownPocketed || queenIn) && !strikerFoul;
      const nextSeat = keepsTurn ? activeSeat : activeSeat === 0 ? 1 : 0;
      setTurnSeat(nextSeat);
      resetStriker(nextSeat, BOARD / 2);
      if (keepsTurn && !queenIn) {
        setNote(`Nice shot! ${activeSeat === 0 ? p0 : p1} shoots again.`);
      } else if (!strikerFoul && !queenIn) {
        setNote(`${nextSeat === 0 ? p0 : p1}'s turn (${nextSeat === 0 ? 'White' : 'Black'} coins).`);
      }
    },
    [queenOwner, queenPendingSeat, p0, p1, resetStriker, onFinish],
  );

  const launchShot = useCallback(
    (activeSeat: number, sx: number, angle: number, power: number) => {
      const striker = coinsRef.current.find((c) => c.kind === 'striker');
      if (!striker || animatingRef.current) return;
      striker.pocketed = false;
      striker.sinking = false;
      striker.sinkProgress = 0;
      striker.x = Math.max(122, Math.min(BOARD - 122, sx));
      striker.y = getBaselineY(activeSeat);
      const speed = Math.min(MAX_POWER, Math.max(2, power));
      striker.vx = Math.cos(angle) * speed;
      striker.vy = Math.sin(angle) * speed;
      shotPocketedRef.current = [];
      animatingRef.current = true;
      setIsMoving(true);
      const normalizedPower = speed / MAX_POWER;
      gameSound.carromHit(normalizedPower);
      if (normalizedPower > 0.72) setShakeKey((k) => k + 1);

      let lastTime = performance.now();

      const step = (now: number) => {
        const dtMs = Math.min(32, Math.max(4, now - lastTime));
        lastTime = now;
        const dtFactor = dtMs / 16.667;
        const subSteps = 2;
        const subDt = dtFactor / subSteps;

        const coins = coinsRef.current;
        let activeMotionCount = 0;

        for (let s = 0; s < subSteps; s++) {
          for (const c of coins) {
            if (c.pocketed || c.sinking) continue;
            c.x += c.vx * subDt;
            c.y += c.vy * subDt;

            const damp = Math.pow(FRICTION_PER_FRAME, subDt);
            c.vx *= damp;
            c.vy *= damp;

            if (Math.hypot(c.vx, c.vy) < MIN_SPEED) {
              c.vx = 0;
              c.vy = 0;
            }

            // Rebound off wood rails with realistic hollow thud
            if (c.x - c.r < MARGIN) {
              c.x = MARGIN + c.r;
              const impact = Math.abs(c.vx);
              c.vx = impact * 0.84;
              if (impact > 1.2) gameSound.railBounce(impact / MAX_POWER);
            } else if (c.x + c.r > BOARD - MARGIN) {
              c.x = BOARD - MARGIN - c.r;
              const impact = Math.abs(c.vx);
              c.vx = -impact * 0.84;
              if (impact > 1.2) gameSound.railBounce(impact / MAX_POWER);
            }
            if (c.y - c.r < MARGIN) {
              c.y = MARGIN + c.r;
              const impact = Math.abs(c.vy);
              c.vy = impact * 0.84;
              if (impact > 1.2) gameSound.railBounce(impact / MAX_POWER);
            } else if (c.y + c.r > BOARD - MARGIN) {
              c.y = BOARD - MARGIN - c.r;
              const impact = Math.abs(c.vy);
              c.vy = -impact * 0.84;
              if (impact > 1.2) gameSound.railBounce(impact / MAX_POWER);
            }

            // Pocket capture -> trigger smooth shrink-into-hole animation
            for (const [px, py] of POCKETS) {
              if (Math.hypot(c.x - px, c.y - py) < POCKET_R - 2) {
                c.sinking = true;
                c.sinkProgress = 0;
                c.sinkTargetX = px;
                c.sinkTargetY = py;
                c.vx = 0;
                c.vy = 0;
                shotPocketedRef.current.push(c.kind);
                sparksRef.current.push({
                  x: px,
                  y: py,
                  life: 0.42,
                  maxLife: 0.42,
                  radius: 26,
                  color: c.kind === 'queen' ? '#EF4444' : '#FACC15',
                });
                gameSound.pocket();
                break;
              }
            }
          }

          // Elastic circle-circle collisions with velocity-scaled wooden clacks & spark rings
          for (let i = 0; i < coins.length; i++) {
            const a = coins[i];
            if (a.pocketed || a.sinking) continue;
            for (let j = i + 1; j < coins.length; j++) {
              const b = coins[j];
              if (b.pocketed || b.sinking) continue;
              const dx = b.x - a.x;
              const dy = b.y - a.y;
              const dist = Math.hypot(dx, dy);
              const minDist = a.r + b.r;
              if (dist > 0 && dist < minDist) {
                const nx = dx / dist;
                const ny = dy / dist;
                const overlap = (minDist - dist) * 0.5;
                a.x -= nx * overlap;
                a.y -= ny * overlap;
                b.x += nx * overlap;
                b.y += ny * overlap;

                const dvx = a.vx - b.vx;
                const dvy = a.vy - b.vy;
                const rel = dvx * nx + dvy * ny;
                if (rel > 0) {
                  const restitution = 0.89;
                  const massA = a.kind === 'striker' ? 1.5 : 1;
                  const massB = b.kind === 'striker' ? 1.5 : 1;
                  const impulse = (-(1 + restitution) * rel) / (1 / massA + 1 / massB);
                  a.vx += (impulse / massA) * nx;
                  a.vy += (impulse / massA) * ny;
                  b.vx -= (impulse / massB) * nx;
                  b.vy -= (impulse / massB) * ny;

                  if (rel > 0.8) {
                    const intensity = Math.min(1, rel / (MAX_POWER * 0.85));
                    gameSound.carromClack(intensity);
                    if (intensity > 0.35) {
                      sparksRef.current.push({
                        x: (a.x + b.x) * 0.5,
                        y: (a.y + b.y) * 0.5,
                        life: 0.24,
                        maxLife: 0.24,
                        radius: 14 + intensity * 14,
                        color: '#FFFFFF',
                      });
                    }
                  }
                }
              }
            }
          }
        }

        // Advance sinking pocket animations & spark lifetimes
        for (const c of coins) {
          if (c.sinking && !c.pocketed) {
            c.sinkProgress = (c.sinkProgress || 0) + (dtMs / 240);
            if (c.sinkTargetX !== undefined && c.sinkTargetY !== undefined) {
              c.x += (c.sinkTargetX - c.x) * 0.28;
              c.y += (c.sinkTargetY - c.y) * 0.28;
            }
            if (c.sinkProgress >= 1) {
              c.sinking = false;
              c.pocketed = true;
            } else {
              activeMotionCount++;
            }
          } else if (!c.pocketed && (Math.abs(c.vx) > 0 || Math.abs(c.vy) > 0)) {
            activeMotionCount++;
          }
        }

        for (let i = sparksRef.current.length - 1; i >= 0; i--) {
          sparksRef.current[i].life -= dtMs / 1000;
          if (sparksRef.current[i].life <= 0) {
            sparksRef.current.splice(i, 1);
          } else {
            activeMotionCount++;
          }
        }

        drawBoard();

        if (activeMotionCount > 0) {
          rafRef.current = requestAnimationFrame(step);
        } else {
          rafRef.current = null;
          animatingRef.current = false;
          setIsMoving(false);
          evaluateShotEnd(activeSeat);
          drawBoard();
        }
      };

      rafRef.current = requestAnimationFrame(step);
    },
    [drawBoard, evaluateShotEnd],
  );

  useEffect(() => () => {
    if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
  }, []);

  useEffect(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    coinsRef.current = createInitialCoins();
    sparksRef.current = [];
    shotPocketedRef.current = [];
    animatingRef.current = false;
    finishedRef.current = false;
    lastSeqRef.current = 0;
    setTurnSeat(0);
    setStrikerX(BOARD / 2);
    setWhitePocketed(0);
    setBlackPocketed(0);
    setQueenOwner(null);
    setQueenPendingSeat(null);
    setWinnerSeat(null);
    setIsMoving(false);
    setNote('Slide striker, drag back to aim, and release to shoot.');
    drawBoard();
  }, [rematchKey, drawBoard]);

  useEffect(() => {
    drawBoard();
  }, [drawBoard, turnSeat]);

  useEffect(() => {
    if (mode !== 'online' || !lastEvent) return;
    if (lastEvent.seq <= lastSeqRef.current) return;
    lastSeqRef.current = lastEvent.seq;
    if (lastEvent.action === 'carrom_shot') {
      const sx = Number(lastEvent.payload.strikerX);
      const angle = Number(lastEvent.payload.angle);
      const power = Number(lastEvent.payload.power);
      if (Number.isFinite(sx) && Number.isFinite(angle) && Number.isFinite(power)) {
        launchShot(lastEvent.senderSeat, sx, angle, power);
      }
    }
  }, [mode, lastEvent, launchShot]);

  useEffect(() => {
    if (winnerSeat !== null || isMoving || animatingRef.current) return;
    const isBotTurn =
      (mode === 'bot' && turnSeat === 1) ||
      (mode === 'online' && Boolean(players.find((p) => p.seat === turnSeat)?.isBot) && mySeat === 0);
    if (!isBotTurn) return;

    const timer = window.setTimeout(() => {
      const targetKind: CoinKind = turnSeat === 0 ? 'white' : 'black';
      const targets = coinsRef.current.filter((c) => !c.pocketed && c.kind === targetKind);
      const target = targets[0] || coinsRef.current.find((c) => !c.pocketed && c.kind === 'queen');
      if (!target) return;
      const sx = Math.max(135, Math.min(BOARD - 135, target.x + (Math.random() - 0.5) * 32));
      const sy = getBaselineY(turnSeat);
      const angle = Math.atan2(target.y - sy, target.x - sx) + (Math.random() - 0.5) * 0.06;
      const power = 13 + Math.random() * 4.5;
      if (mode === 'online') {
        onSendAction('carrom_shot', { strikerX: sx, angle, power });
      } else {
        launchShot(turnSeat, sx, angle, power);
      }
    }, 780);
    return () => window.clearTimeout(timer);
  }, [mode, turnSeat, winnerSeat, isMoving, players, mySeat, launchShot, onSendAction]);

  const toCanvasCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: BOARD / 2, y: BOARD / 2 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((clientX - rect.left) / rect.width) * BOARD,
      y: ((clientY - rect.top) / rect.height) * BOARD,
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isMyTurn || isMoving || winnerSeat !== null) return;
    const { x, y } = toCanvasCoords(e.clientX, e.clientY);
    const striker = coinsRef.current.find((c) => c.kind === 'striker');
    if (!striker) return;
    if (Math.hypot(x - striker.x, y - striker.y) <= 70) {
      e.currentTarget.setPointerCapture(e.pointerId);
      draggingRef.current = { active: true, currX: x, currY: y };
      drawBoard();
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!draggingRef.current.active) return;
    const { x, y } = toCanvasCoords(e.clientX, e.clientY);
    draggingRef.current.currX = x;
    draggingRef.current.currY = y;
    drawBoard();
  };

  const handlePointerUp = () => {
    if (!draggingRef.current.active) return;
    const striker = coinsRef.current.find((c) => c.kind === 'striker');
    const { currX, currY } = draggingRef.current;
    draggingRef.current.active = false;
    if (!striker) return;
    const dx = striker.x - currX;
    const dy = striker.y - currY;
    const dist = Math.hypot(dx, dy);
    if (dist < 10) {
      drawBoard();
      return;
    }
    const angle = Math.atan2(dy, dx);
    const power = Math.min(MAX_POWER, Math.max(3, dist * 0.175));
    if (mode === 'online') {
      onSendAction('carrom_shot', { strikerX: striker.x, angle, power });
    } else {
      launchShot(turnSeat, striker.x, angle, power);
    }
  };

  const handleSliderChange = (val: number) => {
    if (!isMyTurn || isMoving || winnerSeat !== null) return;
    resetStriker(turnSeat, val);
    drawBoard();
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_320px] gap-6 items-start">
      <div className="bg-gradient-to-b from-[#2E1A0E] to-[#1D1008] border-2 border-amber-700/50 rounded-3xl p-3 sm:p-5 flex flex-col items-center gap-3 shadow-2xl">
        <canvas
          ref={canvasRef}
          key={shakeKey}
          width={BOARD}
          height={BOARD}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={`w-full max-w-[540px] aspect-square rounded-2xl touch-none cursor-crosshair shadow-[0_14px_34px_rgba(0,0,0,0.55)] ${
            shakeKey > 0 ? 'anim-board-shake' : ''
          }`}
        />

        <div className="w-full max-w-[540px] flex items-center gap-3 px-2 pt-1">
          <span className="text-xs font-semibold text-amber-200 whitespace-nowrap shrink-0">
            Striker
          </span>
          <input
            type="range"
            min={122}
            max={BOARD - 122}
            value={strikerX}
            onChange={(e) => handleSliderChange(Number(e.target.value))}
            disabled={!isMyTurn || isMoving || winnerSeat !== null}
            className="w-full accent-amber-400"
          />
        </div>
      </div>

      <aside className="bg-white border border-stone-200 rounded-2xl p-5 space-y-5">
        <div>
          <div className="text-xs text-stone-500">Current Striker</div>
          <div className="text-lg font-bold text-stone-900 mt-0.5">
            {turnSeat === 0 ? `${p0} (White)` : `${p1} (Black)`}
          </div>
        </div>

        <p className="text-sm text-stone-600 leading-relaxed min-h-[42px]">{note}</p>

        <div className="border-t border-stone-200 pt-4 space-y-3">
          <div className="flex items-center justify-between text-sm gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PlayerAvatar name={p0} photoUrl={p0Obj?.photoUrl} size="sm" ringColor={turnSeat === 0 ? '#D97706' : undefined} />
              <span className="text-stone-900 font-medium truncate">{p0}</span>
            </div>
            <span className="font-mono tabular-nums font-bold text-stone-900 shrink-0">{whitePocketed}/9</span>
          </div>
          <div className="flex items-center justify-between text-sm gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <PlayerAvatar name={p1} photoUrl={p1Obj?.photoUrl} size="sm" ringColor={turnSeat === 1 ? '#D97706' : undefined} />
              <span className="text-stone-900 font-medium truncate">{p1}</span>
            </div>
            <span className="font-mono tabular-nums font-bold text-stone-900 shrink-0">{blackPocketed}/9</span>
          </div>
          <div className="flex items-center justify-between text-sm">
            <span className="text-stone-700 font-medium">Red Queen</span>
            <span className="text-xs font-semibold text-red-700">
              {queenOwner !== null
                ? `Covered by ${queenOwner === 0 ? p0 : p1}`
                : queenPendingSeat !== null
                  ? 'Pending cover'
                  : 'On board'}
            </span>
          </div>
        </div>

        {winnerSeat !== null && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 space-y-3">
            <div className="text-sm font-bold text-amber-950">
              {winnerSeat === 0 ? p0 : p1} won the board!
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

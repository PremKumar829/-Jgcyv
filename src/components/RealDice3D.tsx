import React from 'react';

interface RealDice3DProps {
  /** Final face value 1–6 (defaults to 1 when idle/unrolled) */
  value: number | null;
  /** True while actively tossing/tumbling */
  rolling: boolean;
  /** Incremented on every roll to restart 3D toss animation even for repeat values */
  rollKey?: number;
  /** Edge size in px (default 44) */
  size?: number;
  /** Accent color for pips 2–6 (face 1 is always classic ruby red) */
  pipColor?: string;
  /** Show soft ground shadow underneath */
  showShadow?: boolean;
  /** Optional extra wrapper class */
  className?: string;
}

// Authentic die pip coordinates (%) inside a square face
const FACE_PIPS: Record<number, Array<[number, number]>> = {
  1: [[50, 50]],
  2: [
    [27, 27],
    [73, 73],
  ],
  3: [
    [25, 25],
    [50, 50],
    [75, 75],
  ],
  4: [
    [27, 27],
    [73, 27],
    [27, 73],
    [73, 73],
  ],
  5: [
    [26, 26],
    [74, 26],
    [50, 50],
    [26, 74],
    [74, 74],
  ],
  6: [
    [27, 22],
    [73, 22],
    [27, 50],
    [73, 50],
    [27, 78],
    [73, 78],
  ],
};

// Cube rotations bringing the matching face squarely forward (+Z)
// Slight 3/4 tilt on idle makes all edges & depth pop like a real physical die.
const FACE_REST_ROTATION: Record<number, { x: number; y: number; z: number }> = {
  1: { x: 0, y: 0, z: 0 },
  2: { x: -90, y: 0, z: 0 },
  3: { x: 0, y: -90, z: 0 },
  4: { x: 0, y: 90, z: 0 },
  5: { x: 90, y: 0, z: 0 },
  6: { x: 0, y: 180, z: 0 },
};

const FACE_TRANSFORMS = (half: number): Array<{ face: number; transform: string }> => [
  { face: 1, transform: `translateZ(${half}px)` },
  { face: 6, transform: `rotateY(180deg) translateZ(${half}px)` },
  { face: 3, transform: `rotateY(90deg) translateZ(${half}px)` },
  { face: 4, transform: `rotateY(-90deg) translateZ(${half}px)` },
  { face: 2, transform: `rotateX(90deg) translateZ(${half}px)` },
  { face: 5, transform: `rotateX(-90deg) translateZ(${half}px)` },
];

export function RealDice3D({
  value,
  rolling,
  rollKey = 0,
  size = 44,
  pipColor = '#1E293B',
  showShadow = true,
  className = '',
}: RealDice3DProps) {
  const safeVal = value && value >= 1 && value <= 6 ? Math.round(value) : 1;
  const half = size / 2;
  const borderRadius = Math.max(5, Math.round(size * 0.2));
  const pipSize = Math.max(4, Math.round(size * (safeVal === 1 ? 0.22 : 0.18)));
  const rest = FACE_REST_ROTATION[safeVal];

  // Add subtle angle so edges catch specular light when resting
  const tiltX = rest.x - 10;
  const tiltY = rest.y + 12;

  return (
    <div
      className={`relative inline-flex items-center justify-center select-none shrink-0 ${className}`}
      style={{
        width: size,
        height: size,
        perspective: `${size * 4.5}px`,
      }}
      aria-hidden="true"
    >
      {/* Dynamic floor shadow */}
      {showShadow && (
        <span
          key={`sh-${rollKey}-${rolling ? 'r' : 's'}`}
          className={`pointer-events-none absolute left-1/2 -translate-x-1/2 rounded-full ${
            rolling ? 'anim-dice3d-shadow' : ''
          }`}
          style={{
            bottom: -Math.max(3, Math.round(size * 0.11)),
            width: Math.round(size * 0.86),
            height: Math.max(5, Math.round(size * 0.2)),
            background: 'radial-gradient(ellipse at center, rgba(15,23,42,0.52) 0%, rgba(15,23,42,0) 72%)',
          }}
        />
      )}

      {/* 3D Cube */}
      <div
        key={`cube-${rollKey}-${rolling ? 'r' : 's'}`}
        className={`relative w-full h-full ${rolling ? 'anim-dice3d-toss' : 'transition-transform duration-300'}`}
        style={{
          transformStyle: 'preserve-3d',
          transform: rolling
            ? undefined
            : `rotateX(${tiltX}deg) rotateY(${tiltY}deg) rotateZ(${rest.z}deg)`,
          transitionTimingFunction: 'cubic-bezier(0.2, 1.35, 0.35, 1)',
        }}
      >
        {FACE_TRANSFORMS(half).map(({ face, transform }) => {
          const isOne = face === 1;
          const dotPx = isOne ? Math.max(5, Math.round(size * 0.25)) : Math.max(4, Math.round(size * 0.175));
          const dotColor = isOne ? '#DC2626' : pipColor;
          const dotDark = isOne ? '#7F1D1D' : '#020617';
          return (
            <div
              key={face}
              className="absolute inset-0 overflow-hidden"
              style={{
                borderRadius,
                transform,
                backfaceVisibility: 'hidden',
                background:
                  'linear-gradient(145deg, #FFFFFF 0%, #FBF8F1 42%, #ECE3D2 78%, #D8CCB5 100%)',
                border: '1px solid rgba(168, 152, 124, 0.65)',
                boxShadow:
                  'inset 0 2px 3px rgba(255,255,255,0.95), inset 0 -2px 5px rgba(100,82,52,0.22)',
              }}
            >
              {/* Glossy top-left glass reflection */}
              <span
                className="pointer-events-none absolute -top-[25%] -left-[25%] w-[90%] h-[70%] rounded-full"
                style={{
                  background:
                    'linear-gradient(135deg, rgba(255,255,255,0.85) 0%, rgba(255,255,255,0) 70%)',
                }}
              />

              {/* Recessed concave pips */}
              {FACE_PIPS[face].map(([px, py], i) => (
                <span
                  key={i}
                  className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full"
                  style={{
                    left: `${px}%`,
                    top: `${py}%`,
                    width: face === 1 ? dotPx : Math.min(dotPx, pipSize + 1),
                    height: face === 1 ? dotPx : Math.min(dotPx, pipSize + 1),
                    background: `radial-gradient(circle at 38% 36%, ${dotColor} 0%, ${dotDark} 95%)`,
                    boxShadow:
                      'inset 0 1.5px 2.5px rgba(0,0,0,0.68), 0 0.8px 0.8px rgba(255,255,255,0.85)',
                  }}
                />
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default RealDice3D;

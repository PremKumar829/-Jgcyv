import { useEffect, useState } from 'react';

interface PlayerAvatarProps {
  name: string;
  photoUrl?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  ringColor?: string;
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<PlayerAvatarProps['size']>, string> = {
  xs: 'w-6 h-6 text-[10px]',
  sm: 'w-8 h-8 text-xs',
  md: 'w-10 h-10 text-sm',
  lg: 'w-12 h-12 text-base',
  xl: 'w-16 h-16 text-xl',
};

const BG_PALETTE = [
  'bg-blue-700',
  'bg-emerald-700',
  'bg-amber-600',
  'bg-rose-700',
  'bg-indigo-700',
  'bg-teal-700',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'P';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
}

function getBgClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return BG_PALETTE[hash % BG_PALETTE.length];
}

export function PlayerAvatar({
  name,
  photoUrl,
  size = 'md',
  ringColor,
  className = '',
}: PlayerAvatarProps) {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [photoUrl]);

  const showImg = Boolean(photoUrl) && !imgFailed;
  const ringStyle = ringColor ? { boxShadow: `0 0 0 2.5px ${ringColor}` } : undefined;

  return (
    <div
      className={`relative rounded-full overflow-hidden shrink-0 inline-flex items-center justify-center font-bold text-white select-none ${
        SIZE_CLASSES[size]
      } ${showImg ? 'bg-stone-200' : getBgClass(name)} ${className}`}
      style={ringStyle}
      title={name}
    >
      {showImg ? (
        <img
          src={photoUrl}
          alt={name}
          referrerPolicy="no-referrer"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span>{getInitials(name)}</span>
      )}
    </div>
  );
}

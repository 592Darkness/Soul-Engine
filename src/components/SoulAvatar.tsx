import React, { useEffect, useState } from 'react';

interface SoulAvatarProps {
  name: string;
  src?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<SoulAvatarProps['size']>, string> = {
  xs: 'h-7 w-7 text-xs',
  sm: 'h-9 w-9 text-xs',
  md: 'h-11 w-11 text-sm',
  lg: 'h-16 w-16 text-lg',
  xl: 'h-24 w-24 text-2xl',
};

const FALLBACK_TONES = [
  'from-[#3B2A26] to-[#1D1614]',
  'from-[#263238] to-[#141A1D]',
  'from-[#2F3629] to-[#181C15]',
  'from-[#382C34] to-[#1C161A]',
];

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'S';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function pickTone(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = (hash * 31 + name.charCodeAt(i)) | 0;
  }
  return FALLBACK_TONES[Math.abs(hash) % FALLBACK_TONES.length];
}

export const SoulAvatar: React.FC<SoulAvatarProps> = ({
  name,
  src,
  size = 'md',
  className = '',
}) => {
  const [imgError, setImgError] = useState(false);

  useEffect(() => {
    setImgError(false);
  }, [src]);

  if (!src || imgError) {
    return (
      <div
        aria-label={`${name} avatar`}
        className={`shrink-0 rounded-2xl bg-gradient-to-br ${pickTone(name)} text-[#F4EFEA] font-display font-semibold flex items-center justify-center select-none border border-black/10 dark:border-white/10 ${SIZE_CLASSES[size]} ${className}`}
      >
        {getInitials(name)}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={`${name} portrait`}
      referrerPolicy="no-referrer"
      onError={() => setImgError(true)}
      className={`shrink-0 rounded-2xl object-cover border border-[#E1E6F0] dark:border-white/10 bg-[#F1F4FA] dark:bg-[#221F1D] ${SIZE_CLASSES[size]} ${className}`}
    />
  );
};

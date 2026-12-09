import React, { useState } from 'react';

export interface LivingPortraitStageProps {
  name: string;
  portraitSrc: string;
  fallbackSrc?: string;
  accentColor?: string;
  eyeY?: number;
  mouthY?: number;
  interactive?: boolean;
  showGuides?: boolean;
  speakingLevelRef?: React.MutableRefObject<number>;
  speakingLevel?: number;
  compact?: boolean;
  className?: string;
}

export const LivingPortraitStage: React.FC<LivingPortraitStageProps> = ({
  name,
  portraitSrc,
  fallbackSrc,
  accentColor = '#D94A56',
  compact = false,
  className = '',
}) => {
  const [imgSrc, setImgSrc] = useState(portraitSrc || fallbackSrc || '');
  const [hasError, setHasError] = useState(false);

  const activeSrc = hasError && fallbackSrc && fallbackSrc !== imgSrc ? fallbackSrc : imgSrc || portraitSrc;

  return (
    <div
      role="img"
      aria-label={`${name} static portrait profile`}
      className={`relative overflow-hidden bg-[#0B0B0F] select-none ${className}`}
    >
      <img
        src={activeSrc}
        alt={name}
        onError={() => {
          if (!hasError && fallbackSrc) {
            setHasError(true);
            setImgSrc(fallbackSrc);
          }
        }}
        className="h-full w-full object-cover transition-transform duration-300 hover:scale-[1.02]"
      />
      <div
        className="pointer-events-none absolute inset-0 border border-white/10"
        style={{ borderColor: accentColor ? `${accentColor}44` : 'rgba(217,74,86,0.3)' }}
      />
      {!compact && (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/75 to-transparent" />
      )}
    </div>
  );
};

export default LivingPortraitStage;

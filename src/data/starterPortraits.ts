import type { Soul } from '../types/soul';

export const DEFAULT_EYE_Y = 0.38;
export const DEFAULT_MOUTH_Y = 0.56;

export interface StarterPortraitPreset {
  id: string;
  label: string;
  vibe: string;
  accentColor: string;
  eyeY: number;
  mouthY: number;
  imageSrc: string;
  matchHints: string[];
}

interface PainterlyPortraitSpec {
  id: string;
  bgTop: string;
  bgMid: string;
  bgBottom: string;
  rimLeft: string;
  rimRight: string;
  bokehColor: string;
  skinLight: string;
  skinMid: string;
  skinShadow: string;
  skinDeep: string;
  blush: string;
  hairBase: string;
  hairMid: string;
  hairHighlight: string;
  browColor: string;
  irisOuter: string;
  irisInner: string;
  lipUpper: string;
  lipLower: string;
  garmentBase: string;
  garmentHighlight: string;
  garmentShadow: string;
  collarType: 'turtleneck' | 'lapel' | 'scoop' | 'highcollar';
  hairStyle: 'waves' | 'tousled' | 'slick' | 'bob';
  eyeY: number;
  mouthY: number;
  jawWidth?: number;
  browTilt?: number;
  freckles?: boolean;
}

function buildPainterlyPortraitSvg(spec: PainterlyPortraitSpec): string {
  const w = 600;
  const h = 750;
  const cx = 300;
  const eyeCenterY = Math.round(spec.eyeY * h);
  const mouthCenterY = Math.round(spec.mouthY * h);
  const browY = eyeCenterY - 26;
  const noseBaseY = eyeCenterY + 62;
  const chinY = mouthCenterY + 58;
  const jawW = spec.jawWidth ?? 94;
  const browTilt = spec.browTilt ?? 0;

  const uid = spec.id.replace(/[^a-z0-9]/gi, '');

  const collarMarkup =
    spec.collarType === 'lapel'
      ? `
      <path d="M 92 750 C 102 588 158 530 236 512 L 266 640 L 300 662 L 334 640 L 364 512 C 442 530 498 588 508 750 Z" fill="url(#${uid}_garment)" />
      <path d="M 232 512 L 204 590 L 246 610 L 236 654 L 296 710 L 300 660 L 262 528 Z" fill="${spec.garmentHighlight}" opacity="0.88" />
      <path d="M 368 512 L 396 590 L 354 610 L 364 654 L 304 710 L 300 660 L 338 528 Z" fill="${spec.garmentShadow}" opacity="0.92" />
      <path d="M 262 528 L 300 658 L 338 528" fill="none" stroke="${spec.rimRight}" stroke-opacity="0.22" stroke-width="2" />
    `
      : spec.collarType === 'highcollar'
      ? `
      <path d="M 86 750 C 98 582 152 524 236 504 L 364 504 C 448 524 502 582 514 750 Z" fill="url(#${uid}_garment)" />
      <path d="M 218 504 C 228 456 238 446 250 448 L 266 534 L 300 548 L 334 534 L 350 448 C 362 446 372 456 382 504 Z" fill="${spec.garmentShadow}" />
      <path d="M 222 504 C 232 458 242 450 250 452 L 266 534" fill="none" stroke="${spec.rimLeft}" stroke-width="2.5" stroke-opacity="0.65" />
      <path d="M 378 504 C 368 458 358 450 350 452 L 334 534" fill="none" stroke="${spec.rimRight}" stroke-width="2.5" stroke-opacity="0.7" />
      <line x1="300" y1="548" x2="300" y2="750" stroke="${spec.rimLeft}" stroke-opacity="0.22" stroke-width="2" />
    `
      : spec.collarType === 'turtleneck'
      ? `
      <path d="M 94 750 C 108 594 156 544 236 526 L 364 526 C 444 544 492 594 506 750 Z" fill="url(#${uid}_garment)" />
      <path d="M 232 478 C 232 466 368 466 368 478 L 374 536 C 350 554 250 554 226 536 Z" fill="${spec.garmentHighlight}" />
      <path d="M 232 496 Q 300 512 368 496" fill="none" stroke="${spec.garmentShadow}" stroke-width="3" opacity="0.6" />
      <path d="M 228 518 Q 300 536 372 518" fill="none" stroke="${spec.garmentShadow}" stroke-width="3" opacity="0.55" />
    `
      : `
      <path d="M 96 750 C 110 598 164 542 238 524 C 266 566 334 566 362 524 C 436 542 490 598 504 750 Z" fill="url(#${uid}_garment)" />
      <path d="M 238 524 C 266 568 334 568 362 524" fill="none" stroke="${spec.garmentHighlight}" stroke-width="4" opacity="0.75" />
    `;

  const hairBackMarkup =
    spec.hairStyle === 'waves'
      ? `
      <path d="M 164 290 C 154 150 220 96 300 96 C 380 96 446 150 436 290 C 446 370 436 468 408 528 C 382 544 218 544 192 528 C 164 468 154 370 164 290 Z" fill="url(#${uid}_hairBack)" />
    `
      : spec.hairStyle === 'bob'
      ? `
      <path d="M 168 286 C 164 150 224 98 300 98 C 376 98 436 150 432 286 C 438 358 424 416 392 436 L 208 436 C 176 416 162 358 168 286 Z" fill="url(#${uid}_hairBack)" />
    `
      : spec.hairStyle === 'tousled'
      ? `
      <path d="M 176 266 C 166 150 226 100 300 100 C 374 100 434 150 424 266 C 426 320 408 370 392 396 L 208 396 C 192 370 174 320 176 266 Z" fill="url(#${uid}_hairBack)" />
    `
      : `
      <path d="M 186 254 C 182 148 232 106 300 106 C 368 106 418 148 414 254 L 392 332 L 208 332 Z" fill="url(#${uid}_hairBack)" />
    `;

  const hairFrontMarkup =
    spec.hairStyle === 'waves'
      ? `
      <path d="M 188 264 C 186 150 242 104 300 106 C 364 104 414 154 412 268 C 402 204 366 172 316 168 C 282 192 238 206 188 264 Z" fill="url(#${uid}_hairFront)" />
      <path d="M 186 254 C 170 326 174 410 198 492 C 206 436 202 368 210 296 Z" fill="${spec.hairBase}" opacity="0.85" />
      <path d="M 414 254 C 430 326 426 410 402 492 C 394 436 398 368 390 296 Z" fill="${spec.hairBase}" opacity="0.85" />
      <path d="M 224 146 C 266 122 330 124 374 152" fill="none" stroke="${spec.hairHighlight}" stroke-width="10" stroke-linecap="round" opacity="0.32" filter="url(#${uid}_soft)" />
      <path d="M 294 146 C 270 182 234 214 198 242" fill="none" stroke="${spec.hairHighlight}" stroke-width="3.5" stroke-linecap="round" opacity="0.45" />
      <path d="M 318 148 C 344 176 376 202 400 236" fill="none" stroke="${spec.hairHighlight}" stroke-width="3" stroke-linecap="round" opacity="0.35" />
    `
      : spec.hairStyle === 'bob'
      ? `
      <path d="M 188 262 C 188 152 240 108 300 108 C 360 108 412 152 412 262 C 392 200 356 176 300 174 C 244 176 208 200 188 262 Z" fill="url(#${uid}_hairFront)" />
      <path d="M 186 248 C 176 314 180 374 202 424 C 206 368 206 312 212 266 Z" fill="${spec.hairBase}" opacity="0.9" />
      <path d="M 414 248 C 424 314 420 374 398 424 C 394 368 394 312 388 266 Z" fill="${spec.hairBase}" opacity="0.9" />
      <path d="M 232 146 C 276 126 328 128 368 150" fill="none" stroke="${spec.hairHighlight}" stroke-width="8" stroke-linecap="round" opacity="0.36" filter="url(#${uid}_soft)" />
    `
      : spec.hairStyle === 'tousled'
      ? `
      <path d="M 186 262 C 184 152 238 102 302 102 C 366 102 416 152 414 256 C 394 196 362 172 326 172 C 304 196 286 204 268 184 C 244 208 214 218 186 262 Z" fill="url(#${uid}_hairFront)" />
      <path d="M 218 164 C 254 134 328 130 376 164" fill="none" stroke="${spec.hairHighlight}" stroke-width="7" stroke-linecap="round" opacity="0.34" filter="url(#${uid}_soft)" />
      <path d="M 274 176 C 266 204 252 222 234 234" fill="none" stroke="${spec.hairHighlight}" stroke-width="2.5" stroke-linecap="round" opacity="0.48" />
    `
      : `
      <path d="M 192 248 C 194 146 244 106 300 106 C 356 106 406 146 408 248 C 392 184 352 158 300 158 C 248 158 208 184 192 248 Z" fill="url(#${uid}_hairFront)" />
      <path d="M 236 138 C 280 120 326 122 366 142" fill="none" stroke="${spec.hairHighlight}" stroke-width="6" stroke-linecap="round" opacity="0.38" filter="url(#${uid}_soft)" />
    `;

  const frecklesMarkup = spec.freckles
    ? `
    <g fill="${spec.skinDeep}" opacity="0.28">
      <circle cx="236" cy="${eyeCenterY + 34}" r="1.4" />
      <circle cx="248" cy="${eyeCenterY + 38}" r="1.1" />
      <circle cx="258" cy="${eyeCenterY + 32}" r="1.3" />
      <circle cx="244" cy="${eyeCenterY + 45}" r="1.0" />
      <circle cx="364" cy="${eyeCenterY + 34}" r="1.4" />
      <circle cx="352" cy="${eyeCenterY + 38}" r="1.1" />
      <circle cx="342" cy="${eyeCenterY + 32}" r="1.3" />
      <circle cx="356" cy="${eyeCenterY + 45}" r="1.0" />
    </g>
  `
    : '';

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">
  <defs>
    <linearGradient id="${uid}_bg" x1="0" y1="0" x2="0.2" y2="1">
      <stop offset="0%" stop-color="${spec.bgTop}" />
      <stop offset="52%" stop-color="${spec.bgMid}" />
      <stop offset="100%" stop-color="${spec.bgBottom}" />
    </linearGradient>
    <radialGradient id="${uid}_auraL" cx="0.18" cy="0.32" r="0.62">
      <stop offset="0%" stop-color="${spec.rimLeft}" stop-opacity="0.34" />
      <stop offset="100%" stop-color="${spec.rimLeft}" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="${uid}_auraR" cx="0.86" cy="0.36" r="0.58">
      <stop offset="0%" stop-color="${spec.rimRight}" stop-opacity="0.36" />
      <stop offset="100%" stop-color="${spec.rimRight}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="${uid}_skin" x1="0.28" y1="0.1" x2="0.82" y2="0.95">
      <stop offset="0%" stop-color="${spec.skinLight}" />
      <stop offset="52%" stop-color="${spec.skinMid}" />
      <stop offset="100%" stop-color="${spec.skinShadow}" />
    </linearGradient>
    <linearGradient id="${uid}_neck" x1="0.5" y1="0" x2="0.5" y2="1">
      <stop offset="0%" stop-color="${spec.skinDeep}" />
      <stop offset="48%" stop-color="${spec.skinShadow}" />
      <stop offset="100%" stop-color="${spec.skinMid}" />
    </linearGradient>
    <radialGradient id="${uid}_forehead" cx="0.46" cy="0.26" r="0.45">
      <stop offset="0%" stop-color="${spec.skinLight}" stop-opacity="0.72" />
      <stop offset="100%" stop-color="${spec.skinLight}" stop-opacity="0" />
    </radialGradient>
    <radialGradient id="${uid}_cheek" cx="0.5" cy="0.5" r="0.5">
      <stop offset="0%" stop-color="${spec.blush}" stop-opacity="0.34" />
      <stop offset="100%" stop-color="${spec.blush}" stop-opacity="0" />
    </radialGradient>
    <linearGradient id="${uid}_hairBack" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${spec.hairMid}" />
      <stop offset="65%" stop-color="${spec.hairBase}" />
      <stop offset="100%" stop-color="#0A0A0D" />
    </linearGradient>
    <linearGradient id="${uid}_hairFront" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="${spec.hairHighlight}" stop-opacity="0.92" />
      <stop offset="32%" stop-color="${spec.hairMid}" />
      <stop offset="100%" stop-color="${spec.hairBase}" />
    </linearGradient>
    <linearGradient id="${uid}_garment" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="${spec.garmentHighlight}" />
      <stop offset="48%" stop-color="${spec.garmentBase}" />
      <stop offset="100%" stop-color="${spec.garmentShadow}" />
    </linearGradient>
    <radialGradient id="${uid}_iris" cx="0.48" cy="0.46" r="0.52">
      <stop offset="0%" stop-color="${spec.irisInner}" />
      <stop offset="68%" stop-color="${spec.irisOuter}" />
      <stop offset="100%" stop-color="#111015" />
    </radialGradient>
    <linearGradient id="${uid}_lipU" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${spec.lipUpper}" />
      <stop offset="100%" stop-color="${spec.skinDeep}" />
    </linearGradient>
    <linearGradient id="${uid}_lipL" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="${spec.lipLower}" />
      <stop offset="100%" stop-color="${spec.lipUpper}" />
    </linearGradient>
    <filter id="${uid}_soft" x="-25%" y="-25%" width="150%" height="150%">
      <feGaussianBlur stdDeviation="6" />
    </filter>
    <filter id="${uid}_softLg" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="14" />
    </filter>
  </defs>

  <!-- Painterly Atmospheric Studio Backdrop -->
  <rect width="${w}" height="${h}" fill="url(#${uid}_bg)" />
  <rect width="${w}" height="${h}" fill="url(#${uid}_auraL)" />
  <rect width="${w}" height="${h}" fill="url(#${uid}_auraR)" />
  <circle cx="132" cy="190" r="88" fill="${spec.bokehColor}" opacity="0.16" filter="url(#${uid}_softLg)" />
  <circle cx="486" cy="248" r="110" fill="${spec.rimRight}" opacity="0.14" filter="url(#${uid}_softLg)" />
  <ellipse cx="300" cy="360" rx="220" ry="280" fill="${spec.rimLeft}" opacity="0.08" filter="url(#${uid}_softLg)" />

  <!-- Back Hair Volume -->
  ${hairBackMarkup}

  <!-- Neck & Collarbone Modeling -->
  <path d="M 244 410 L 244 548 C 266 574 334 574 356 548 L 356 410 Z" fill="url(#${uid}_neck)" />
  <path d="M 248 430 Q 300 472 352 430 L 352 456 Q 300 492 248 456 Z" fill="${spec.skinDeep}" opacity="0.48" filter="url(#${uid}_soft)" />
  <path d="M 222 528 Q 272 544 294 558" fill="none" stroke="${spec.skinDeep}" stroke-width="3" opacity="0.35" filter="url(#${uid}_soft)" />
  <path d="M 378 528 Q 328 544 306 558" fill="none" stroke="${spec.skinDeep}" stroke-width="3" opacity="0.35" filter="url(#${uid}_soft)" />

  <!-- Garment / Shoulders -->
  ${collarMarkup}

  <!-- Ears with Rim Light -->
  <ellipse cx="196" cy="${eyeCenterY + 26}" rx="13" ry="26" fill="${spec.skinShadow}" />
  <ellipse cx="197" cy="${eyeCenterY + 26}" rx="7" ry="16" fill="${spec.skinDeep}" opacity="0.48" />
  <ellipse cx="404" cy="${eyeCenterY + 26}" rx="13" ry="26" fill="${spec.skinShadow}" />
  <ellipse cx="403" cy="${eyeCenterY + 26}" rx="7" ry="16" fill="${spec.skinDeep}" opacity="0.48" />

  <!-- Sculpted Face Contour -->
  <path d="M ${cx - 102} ${eyeCenterY - 40} C ${cx - 104} ${eyeCenterY - 128} ${cx - 64} 142 ${cx} 142 C ${cx + 64} 142 ${cx + 104} ${eyeCenterY - 128} ${cx + 102} ${eyeCenterY - 40} C ${cx + 102} ${eyeCenterY + 24} ${cx + jawW} ${mouthCenterY + 12} ${cx + 52} ${chinY - 16} C ${cx + 28} ${chinY + 8} ${cx - 28} ${chinY + 8} ${cx - 52} ${chinY - 16} C ${cx - jawW} ${mouthCenterY + 12} ${cx - 102} ${eyeCenterY + 24} ${cx - 102} ${eyeCenterY - 40} Z" fill="url(#${uid}_skin)" />

  <!-- Subsurface Forehead & Cheekbone Highlights -->
  <ellipse cx="${cx - 10}" cy="${eyeCenterY - 62}" rx="68" ry="44" fill="url(#${uid}_forehead)" />
  <ellipse cx="${cx - 56}" cy="${eyeCenterY + 34}" rx="34" ry="22" fill="url(#${uid}_cheek)" />
  <ellipse cx="${cx + 56}" cy="${eyeCenterY + 34}" rx="34" ry="22" fill="url(#${uid}_cheek)" />

  <!-- Rim Highlight Along Face Edge -->
  <path d="M ${cx + 88} ${eyeCenterY - 62} C ${cx + 101} ${eyeCenterY - 4} ${cx + jawW - 2} ${mouthCenterY + 8} ${cx + 46} ${chinY - 14}" fill="none" stroke="${spec.rimRight}" stroke-width="4" stroke-opacity="0.48" filter="url(#${uid}_soft)" />
  <path d="M ${cx - 88} ${eyeCenterY - 62} C ${cx - 101} ${eyeCenterY - 4} ${cx - jawW + 2} ${mouthCenterY + 8} ${cx - 46} ${chinY - 14}" fill="none" stroke="${spec.rimLeft}" stroke-width="3.5" stroke-opacity="0.34" filter="url(#${uid}_soft)" />

  <!-- Orbital Socket & Temple Shading -->
  <ellipse cx="${cx - 42}" cy="${eyeCenterY + 2}" rx="30" ry="18" fill="${spec.skinDeep}" opacity="0.22" filter="url(#${uid}_soft)" />
  <ellipse cx="${cx + 42}" cy="${eyeCenterY + 2}" rx="30" ry="18" fill="${spec.skinDeep}" opacity="0.22" filter="url(#${uid}_soft)" />

  <!-- Eyebrows -->
  <path d="M ${cx - 72} ${browY + 4 + browTilt} Q ${cx - 44} ${browY - 6} ${cx - 18} ${browY + 2 - browTilt}" fill="none" stroke="${spec.browColor}" stroke-width="6.5" stroke-linecap="round" opacity="0.88" />
  <path d="M ${cx + 18} ${browY + 2 - browTilt} Q ${cx + 44} ${browY - 6} ${cx + 72} ${browY + 4 + browTilt}" fill="none" stroke="${spec.browColor}" stroke-width="6.5" stroke-linecap="round" opacity="0.88" />

  <!-- Left & Right Anatomical Eyes -->
  <g>
    <!-- Upper eyelid crease -->
    <path d="M ${cx - 64} ${eyeCenterY - 8} Q ${cx - 42} ${eyeCenterY - 19} ${cx - 20} ${eyeCenterY - 6}" fill="none" stroke="${spec.skinDeep}" stroke-width="2" opacity="0.52" />
    <path d="M ${cx + 20} ${eyeCenterY - 6} Q ${cx + 42} ${eyeCenterY - 19} ${cx + 64} ${eyeCenterY - 8}" fill="none" stroke="${spec.skinDeep}" stroke-width="2" opacity="0.52" />

    <!-- Sclera (soft off-white shaded) -->
    <path d="M ${cx - 63} ${eyeCenterY + 1} Q ${cx - 42} ${eyeCenterY - 13} ${cx - 21} ${eyeCenterY + 2} Q ${cx - 42} ${eyeCenterY + 12} ${cx - 63} ${eyeCenterY + 1} Z" fill="#EAE6E3" />
    <path d="M ${cx + 21} ${eyeCenterY + 2} Q ${cx + 42} ${eyeCenterY - 13} ${cx + 63} ${eyeCenterY + 1} Q ${cx + 42} ${eyeCenterY + 12} ${cx + 21} ${eyeCenterY + 2} Z" fill="#EAE6E3" />

    <!-- Iris + Pupil + Limbal Ring -->
    <circle cx="${cx - 42}" cy="${eyeCenterY + 1}" r="10.5" fill="url(#${uid}_iris)" />
    <circle cx="${cx - 42}" cy="${eyeCenterY + 1}" r="5.2" fill="#0D0C10" />
    <circle cx="${cx - 45}" cy="${eyeCenterY - 3}" r="2.6" fill="#FFFFFF" opacity="0.82" />

    <circle cx="${cx + 42}" cy="${eyeCenterY + 1}" r="10.5" fill="url(#${uid}_iris)" />
    <circle cx="${cx + 42}" cy="${eyeCenterY + 1}" r="5.2" fill="#0D0C10" />
    <circle cx="${cx + 39}" cy="${eyeCenterY - 3}" r="2.6" fill="#FFFFFF" opacity="0.82" />

    <!-- Upper Lash Line -->
    <path d="M ${cx - 65} ${eyeCenterY + 1} Q ${cx - 42} ${eyeCenterY - 14} ${cx - 20} ${eyeCenterY + 2}" fill="none" stroke="#161216" stroke-width="3.4" stroke-linecap="round" />
    <path d="M ${cx + 20} ${eyeCenterY + 2} Q ${cx + 42} ${eyeCenterY - 14} ${cx + 65} ${eyeCenterY + 1}" fill="none" stroke="#161216" stroke-width="3.4" stroke-linecap="round" />
    <!-- Lower Lash Soft Shadow -->
    <path d="M ${cx - 60} ${eyeCenterY + 4} Q ${cx - 42} ${eyeCenterY + 11} ${cx - 23} ${eyeCenterY + 4}" fill="none" stroke="${spec.skinDeep}" stroke-width="1.6" opacity="0.55" />
    <path d="M ${cx + 23} ${eyeCenterY + 4} Q ${cx + 42} ${eyeCenterY + 11} ${cx + 60} ${eyeCenterY + 4}" fill="none" stroke="${spec.skinDeep}" stroke-width="1.6" opacity="0.55" />
  </g>

  ${frecklesMarkup}

  <!-- Sculpted Nose Bridge, Tip Highlight & Alar Shadows -->
  <path d="M ${cx - 3} ${eyeCenterY + 8} L ${cx - 2} ${noseBaseY - 10}" fill="none" stroke="${spec.skinLight}" stroke-width="6" stroke-linecap="round" opacity="0.55" filter="url(#${uid}_soft)" />
  <path d="M ${cx + 11} ${eyeCenterY + 10} C ${cx + 14} ${eyeCenterY + 36} ${cx + 17} ${noseBaseY - 8} ${cx + 16} ${noseBaseY - 2}" fill="none" stroke="${spec.skinDeep}" stroke-width="4" opacity="0.34" filter="url(#${uid}_soft)" />
  <ellipse cx="${cx}" cy="${noseBaseY - 8}" rx="8" ry="5" fill="${spec.skinLight}" opacity="0.52" filter="url(#${uid}_soft)" />
  <path d="M ${cx - 17} ${noseBaseY - 3} Q ${cx - 10} ${noseBaseY + 3} ${cx - 4} ${noseBaseY} Q ${cx} ${noseBaseY + 3} ${cx + 4} ${noseBaseY} Q ${cx + 10} ${noseBaseY + 3} ${cx + 17} ${noseBaseY - 3}" fill="none" stroke="${spec.skinDeep}" stroke-width="2.6" stroke-linecap="round" opacity="0.65" />

  <!-- Philtrum & Lips -->
  <path d="M ${cx - 5} ${noseBaseY + 5} L ${cx - 4} ${mouthCenterY - 8} M ${cx + 5} ${noseBaseY + 5} L ${cx + 4} ${mouthCenterY - 8}" stroke="${spec.skinDeep}" stroke-width="1.8" opacity="0.22" />
  <path d="M ${cx - 30} ${mouthCenterY} Q ${cx - 14} ${mouthCenterY - 9} ${cx} ${mouthCenterY - 5} Q ${cx + 14} ${mouthCenterY - 9} ${cx + 30} ${mouthCenterY} Q ${cx + 14} ${mouthCenterY + 2} ${cx} ${mouthCenterY + 1} Q ${cx - 14} ${mouthCenterY + 2} ${cx - 30} ${mouthCenterY} Z" fill="url(#${uid}_lipU)" />
  <path d="M ${cx - 28} ${mouthCenterY} Q ${cx} ${mouthCenterY + 17} ${cx + 28} ${mouthCenterY} Q ${cx + 14} ${mouthCenterY + 2} ${cx} ${mouthCenterY + 1} Q ${cx - 14} ${mouthCenterY + 2} ${cx - 28} ${mouthCenterY} Z" fill="url(#${uid}_lipL)" />
  <path d="M ${cx - 29} ${mouthCenterY} Q ${cx} ${mouthCenterY + 2} ${cx + 29} ${mouthCenterY}" fill="none" stroke="#240D10" stroke-width="1.8" stroke-linecap="round" opacity="0.65" />
  <ellipse cx="${cx}" cy="${mouthCenterY + 7}" rx="12" ry="3.2" fill="#FFFFFF" opacity="0.24" filter="url(#${uid}_soft)" />
  <path d="M ${cx - 14} ${mouthCenterY + 17} Q ${cx} ${mouthCenterY + 23} ${cx + 14} ${mouthCenterY + 17}" fill="none" stroke="${spec.skinDeep}" stroke-width="4" opacity="0.34" filter="url(#${uid}_soft)" />

  <!-- Chin Highlight -->
  <ellipse cx="${cx}" cy="${chinY - 12}" rx="18" ry="9" fill="${spec.skinLight}" opacity="0.34" filter="url(#${uid}_soft)" />

  <!-- Front Hair Framing & Painterly Rim -->
  ${hairFrontMarkup}

  <!-- Soft Painterly Vignette -->
  <rect width="${w}" height="${h}" fill="none" stroke="#000000" stroke-opacity="0.35" stroke-width="24" filter="url(#${uid}_softLg)" />
</svg>`;

  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export const STARTER_PORTRAITS: StarterPortraitPreset[] = [
  {
    id: 'obsidian-gothic',
    label: 'Obsidian Gothic',
    vibe: 'Velvet & Shadow',
    accentColor: '#8E44AD',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['gothic', 'obsidian', 'dark', 'vampire', 'witch', 'occult', 'mystery', 'shadow', 'midnight', 'fantasy'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'obsidian-gothic',
      bgTop: '#0E0B14',
      bgMid: '#1A1326',
      bgBottom: '#07050B',
      rimLeft: '#9B5DE5',
      rimRight: '#D94A56',
      bokehColor: '#7B2CBF',
      skinLight: '#EDE0DE',
      skinMid: '#D8C2C0',
      skinShadow: '#9F8388',
      skinDeep: '#6B4E56',
      blush: '#A24B64',
      hairBase: '#12101A',
      hairMid: '#241E33',
      hairHighlight: '#7B5EA7',
      browColor: '#191422',
      irisOuter: '#6D3B8E',
      irisInner: '#B185DB',
      lipUpper: '#6A2334',
      lipLower: '#8C3349',
      garmentBase: '#1D1528',
      garmentHighlight: '#352548',
      garmentShadow: '#0C0812',
      collarType: 'highcollar',
      hairStyle: 'waves',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 88,
      browTilt: -2,
    }),
  },
  {
    id: 'midnight-noir',
    label: 'Midnight Noir',
    vibe: 'Rain & Neon Slate',
    accentColor: '#3B82F6',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['noir', 'detective', 'confidant', 'late-night', 'night', 'slate', 'rain', 'thriller', 'coding', 'productivity'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'midnight-noir',
      bgTop: '#0B121D',
      bgMid: '#142033',
      bgBottom: '#060A11',
      rimLeft: '#38BDF8',
      rimRight: '#6366F1',
      bokehColor: '#2563EB',
      skinLight: '#E8D0C0',
      skinMid: '#CFAF9B',
      skinShadow: '#967668',
      skinDeep: '#64493F',
      blush: '#A6625A',
      hairBase: '#13161E',
      hairMid: '#222836',
      hairHighlight: '#5E7699',
      browColor: '#1B1F2A',
      irisOuter: '#2F557D',
      irisInner: '#78A6D4',
      lipUpper: '#8D524E',
      lipLower: '#AE6B66',
      garmentBase: '#1C222D',
      garmentHighlight: '#303B4E',
      garmentShadow: '#0E1118',
      collarType: 'lapel',
      hairStyle: 'tousled',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 98,
      browTilt: -1,
    }),
  },
  {
    id: 'warm-editorial',
    label: 'Warm Editorial',
    vibe: 'Amber Studio',
    accentColor: '#D97706',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['editorial', 'writer', 'creative', 'mentor', 'studio', 'warm', 'art', 'philosophy', 'teacher', 'journal'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'warm-editorial',
      bgTop: '#1E1510',
      bgMid: '#302119',
      bgBottom: '#100B08',
      rimLeft: '#F59E0B',
      rimRight: '#EA580C',
      bokehColor: '#D97706',
      skinLight: '#EAC3A3',
      skinMid: '#D4A17E',
      skinShadow: '#9E6D50',
      skinDeep: '#6B442E',
      blush: '#C26A54',
      hairBase: '#2C1B14',
      hairMid: '#4A2E22',
      hairHighlight: '#9A6345',
      browColor: '#2F1D15',
      irisOuter: '#5D3A22',
      irisInner: '#A87449',
      lipUpper: '#9D5346',
      lipLower: '#C47061',
      garmentBase: '#2A221D',
      garmentHighlight: '#453830',
      garmentShadow: '#16110E',
      collarType: 'turtleneck',
      hairStyle: 'bob',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 91,
      browTilt: 1,
    }),
  },
  {
    id: 'velvet-crimson',
    label: 'Velvet Crimson',
    vibe: 'Candlelit Silk',
    accentColor: '#D94A56',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['romance', 'velvet', 'crimson', 'passion', 'companionship', 'lover', 'musician', 'poetry', 'drama'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'velvet-crimson',
      bgTop: '#1B0B10',
      bgMid: '#33121C',
      bgBottom: '#0C0407',
      rimLeft: '#E11D48',
      rimRight: '#FB7185',
      bokehColor: '#D94A56',
      skinLight: '#F3D6CC',
      skinMid: '#DFB5AA',
      skinShadow: '#A87B75',
      skinDeep: '#744D49',
      blush: '#C95664',
      hairBase: '#2B1115',
      hairMid: '#4D1F25',
      hairHighlight: '#9B484F',
      browColor: '#2D1418',
      irisOuter: '#613430',
      irisInner: '#AD695E',
      lipUpper: '#942838',
      lipLower: '#BE3B4E',
      garmentBase: '#3A111B',
      garmentHighlight: '#5F1E2E',
      garmentShadow: '#1A070B',
      collarType: 'scoop',
      hairStyle: 'waves',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 89,
      browTilt: 0,
    }),
  },
  {
    id: 'soft-daylight',
    label: 'Soft Daylight',
    vibe: 'Linen & Morning',
    accentColor: '#6B8E6E',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['friends', 'wellness', 'daylight', 'morning', 'calm', 'garden', 'cozy', 'coffee', 'habit', 'support'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'soft-daylight',
      bgTop: '#242A24',
      bgMid: '#343D33',
      bgBottom: '#161A16',
      rimLeft: '#D6E5D3',
      rimRight: '#A3B89E',
      bokehColor: '#84A98C',
      skinLight: '#F2D4BF',
      skinMid: '#DFB69D',
      skinShadow: '#AE836C',
      skinDeep: '#7A5442',
      blush: '#CD7B6A',
      hairBase: '#3E2B1E',
      hairMid: '#634632',
      hairHighlight: '#B0845F',
      browColor: '#412D20',
      irisOuter: '#3F6349',
      irisInner: '#84AD88',
      lipUpper: '#AD645B',
      lipLower: '#CE8277',
      garmentBase: '#D4CEC3',
      garmentHighlight: '#EAE4DA',
      garmentShadow: '#9B9488',
      collarType: 'scoop',
      hairStyle: 'bob',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 92,
      browTilt: 2,
      freckles: true,
    }),
  },
  {
    id: 'cyber-neon',
    label: 'Cyber Neon',
    vibe: 'Chrome & Magenta',
    accentColor: '#EC4899',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['cyber', 'sci-fi', 'scifi', 'neon', 'tech', 'ai', 'hacker', 'future', 'synth', 'game', 'gaming'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'cyber-neon',
      bgTop: '#0E0A1E',
      bgMid: '#1C1338',
      bgBottom: '#070610',
      rimLeft: '#06B6D4',
      rimRight: '#EC4899',
      bokehColor: '#EC4899',
      skinLight: '#E6D6DE',
      skinMid: '#C7B0C0',
      skinShadow: '#8B718A',
      skinDeep: '#59425B',
      blush: '#C8568C',
      hairBase: '#181A2E',
      hairMid: '#2D345C',
      hairHighlight: '#67E8F9',
      browColor: '#1E2238',
      irisOuter: '#0891B2',
      irisInner: '#67E8F9',
      lipUpper: '#8C3B66',
      lipLower: '#B85489',
      garmentBase: '#161926',
      garmentHighlight: '#293048',
      garmentShadow: '#0A0B12',
      collarType: 'highcollar',
      hairStyle: 'tousled',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 92,
      browTilt: -2,
    }),
  },
  {
    id: 'golden-hour',
    label: 'Golden Hour',
    vibe: 'Sunlit Amber',
    accentColor: '#F59E0B',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['golden', 'sun', 'travel', 'language', 'summer', 'fitness', 'coach', 'energy', 'adventure', 'warmth'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'golden-hour',
      bgTop: '#26180B',
      bgMid: '#432912',
      bgBottom: '#150D06',
      rimLeft: '#FBBF24',
      rimRight: '#F97316',
      bokehColor: '#F59E0B',
      skinLight: '#DCA880',
      skinMid: '#BA7E57',
      skinShadow: '#825033',
      skinDeep: '#54301D',
      blush: '#BD5D42',
      hairBase: '#1A110C',
      hairMid: '#332016',
      hairHighlight: '#C08344',
      browColor: '#21150F',
      irisOuter: '#613E1E',
      irisInner: '#C68A47',
      lipUpper: '#8A4435',
      lipLower: '#AF5E4B',
      garmentBase: '#784820',
      garmentHighlight: '#A36630',
      garmentShadow: '#42260E',
      collarType: 'turtleneck',
      hairStyle: 'waves',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 94,
      browTilt: 1,
    }),
  },
  {
    id: 'studio-minimal',
    label: 'Studio Minimal',
    vibe: 'Monochrome Matte',
    accentColor: '#94A3B8',
    eyeY: 0.38,
    mouthY: 0.56,
    matchHints: ['minimal', 'architect', 'strategy', 'research', 'learning', 'executive', 'custom', 'clean', 'calm'],
    imageSrc: buildPainterlyPortraitSvg({
      id: 'studio-minimal',
      bgTop: '#16171B',
      bgMid: '#23252C',
      bgBottom: '#0C0D10',
      rimLeft: '#CBD5E1',
      rimRight: '#94A3B8',
      bokehColor: '#64748B',
      skinLight: '#E9DCD3',
      skinMid: '#CFBCAE',
      skinShadow: '#988478',
      skinDeep: '#67554B',
      blush: '#AC766D',
      hairBase: '#191A1F',
      hairMid: '#2D2F38',
      hairHighlight: '#737888',
      browColor: '#1E2026',
      irisOuter: '#475569',
      irisInner: '#94A3B8',
      lipUpper: '#8D5B56',
      lipLower: '#AE7670',
      garmentBase: '#202228',
      garmentHighlight: '#353842',
      garmentShadow: '#101115',
      collarType: 'turtleneck',
      hairStyle: 'slick',
      eyeY: 0.38,
      mouthY: 0.56,
      jawWidth: 95,
      browTilt: 0,
    }),
  },
];

export function getStarterPortraitById(id?: string | null): StarterPortraitPreset | undefined {
  if (!id) return undefined;
  return STARTER_PORTRAITS.find((p) => p.id === id);
}

/**
 * Automatically maps any Soul without a custom portraitUrl to the best-matching
 * built-in starter portrait using its category, tagline, appearance, and avatarConfig.
 */
export function matchStarterPortraitForSoul(
  soul?: Pick<Soul, 'category' | 'tagline' | 'appearance' | 'avatarConfig'> | null
): StarterPortraitPreset {
  if (!soul) return STARTER_PORTRAITS[2]; // Warm Editorial default

  const explicit = getStarterPortraitById(soul.avatarConfig?.starterPortraitId);
  if (explicit) return explicit;

  const haystack = [
    soul.category || '',
    soul.tagline || '',
    soul.appearance || '',
    soul.avatarConfig?.room || '',
    soul.avatarConfig?.outfit || '',
    soul.avatarConfig?.expression || '',
  ]
    .join(' ')
    .toLowerCase();

  let bestPreset = STARTER_PORTRAITS[0];
  let bestScore = -1;

  for (const preset of STARTER_PORTRAITS) {
    let score = 0;
    for (const kw of preset.matchHints) {
      if (haystack.includes(kw)) {
        score += 4;
      }
    }

    // Room & outfit affinity boosts
    const room = soul.avatarConfig?.room;
    const outfit = soul.avatarConfig?.outfit;
    if (preset.id === 'warm-editorial' && (room === 'cafe' || outfit === 'knit')) score += 2;
    if (preset.id === 'soft-daylight' && (room === 'conservatory' || outfit === 'linen')) score += 3;
    if (preset.id === 'midnight-noir' && (room === 'loft' || outfit === 'blazer')) score += 2;
    if (preset.id === 'studio-minimal' && (room === 'studio' || outfit === 'blazer')) score += 2;
    if (preset.id === 'cyber-neon' && soul.avatarConfig?.accessory === 'headphones') score += 2;

    if (score > bestScore) {
      bestScore = score;
      bestPreset = preset;
    }
  }

  // Deterministic tie-breaker when no semantic hints match
  if (bestScore <= 0) {
    let hash = 0;
    for (let i = 0; i < haystack.length; i += 1) {
      hash = (hash * 31 + haystack.charCodeAt(i)) | 0;
    }
    return STARTER_PORTRAITS[Math.abs(hash) % STARTER_PORTRAITS.length];
  }

  return bestPreset;
}

export function clampPortraitCoord(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, value));
}

export interface ResolvedSoulPortraitStage {
  portraitSrc: string;
  isCustomPortrait: boolean;
  starterPreset: StarterPortraitPreset;
  accentColor: string;
  eyeY: number;
  mouthY: number;
}

export function resolveSoulPortraitStage(
  soul?: Soul | null
): ResolvedSoulPortraitStage {
  const starterPreset = matchStarterPortraitForSoul(soul);
  const customUrl =
    (soul?.avatarConfig?.portraitUrl || '').trim() ||
    (soul?.avatarUrl || '').trim();
  const isCustomPortrait = Boolean(customUrl);
  const portraitSrc = customUrl || starterPreset.imageSrc;
  const eyeY = clampPortraitCoord(
    soul?.avatarConfig?.eyeY,
    starterPreset.eyeY ?? DEFAULT_EYE_Y,
    0.18,
    0.62
  );
  const mouthY = clampPortraitCoord(
    soul?.avatarConfig?.mouthY,
    starterPreset.mouthY ?? DEFAULT_MOUTH_Y,
    0.38,
    0.8
  );

  return {
    portraitSrc,
    isCustomPortrait,
    starterPreset,
    accentColor: starterPreset.accentColor,
    eyeY,
    mouthY,
  };
}

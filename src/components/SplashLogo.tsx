import React, { useEffect } from 'react';
import { motion, useReducedMotion } from 'motion/react';

interface SplashLogoProps {
  shopName: string;
  onFinish: () => void;
}

export const SPLASH_DUROOD_TEXT = 'صَلَّى اللَّهُ عَلَيْهِ وَآلِهِ وَسَلَّمَ';

const LogoGlossDefs: React.FC<{ idPrefix: string }> = ({ idPrefix }) => (
  <defs>
    <linearGradient id={`${idPrefix}-grad`} x1="0" y1="0" x2="64" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0%" style={{ stopColor: 'var(--khata-mark-start, #10b981)' }} />
      <stop offset="100%" style={{ stopColor: 'var(--khata-mark-end, #047857)' }} />
    </linearGradient>
    <clipPath id={`${idPrefix}-clip`}>
      <rect width="64" height="64" rx="16" />
    </clipPath>
    <radialGradient
      id={`${idPrefix}-dome`}
      cx="32"
      cy="10"
      r="42"
      gradientTransform="matrix(1.05 0 0 0.72 -1.6 2.8)"
      gradientUnits="userSpaceOnUse"
    >
      <stop offset="0%" style={{ stopColor: '#ffffff', stopOpacity: 'var(--khata-logo-gloss-top-opacity, 0.44)' }} />
      <stop offset="48%" style={{ stopColor: '#ffffff', stopOpacity: 'var(--khata-logo-gloss-mid-opacity, 0.16)' }} />
      <stop offset="100%" style={{ stopColor: '#ffffff', stopOpacity: 0 }} />
    </radialGradient>
    <linearGradient id={`${idPrefix}-horizon`} x1="32" y1="0" x2="32" y2="34" gradientUnits="userSpaceOnUse">
      <stop offset="0%" style={{ stopColor: '#ffffff', stopOpacity: 'var(--khata-logo-gloss-horizon-opacity, 0.22)' }} />
      <stop offset="58%" style={{ stopColor: '#ffffff', stopOpacity: 'var(--khata-logo-gloss-sheen-opacity, 0.1)' }} />
      <stop offset="100%" style={{ stopColor: '#ffffff', stopOpacity: 0 }} />
    </linearGradient>
    <linearGradient id={`${idPrefix}-depth`} x1="32" y1="34" x2="32" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stopColor="#000000" stopOpacity="0" />
      <stop offset="100%" style={{ stopColor: '#000000', stopOpacity: 'var(--khata-logo-gloss-depth-opacity, 0.18)' }} />
    </linearGradient>
    <linearGradient id={`${idPrefix}-rim`} x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
      <stop offset="0%" style={{ stopColor: '#ffffff', stopOpacity: 'var(--khata-logo-gloss-rim-top, 0.52)' }} />
      <stop offset="32%" stopColor="#ffffff" stopOpacity="0.1" />
      <stop offset="68%" stopColor="#ffffff" stopOpacity="0" />
      <stop offset="100%" style={{ stopColor: '#000000', stopOpacity: 'var(--khata-logo-gloss-rim-bottom, 0.16)' }} />
    </linearGradient>
  </defs>
);

const LogoGlossSurface: React.FC<{ idPrefix: string }> = ({ idPrefix }) => (
  <g clipPath={`url(#${idPrefix}-clip)`}>
    <rect width="64" height="64" rx="16" fill={`url(#${idPrefix}-grad)`} />
    <ellipse cx="32" cy="10" rx="42" ry="26" fill={`url(#${idPrefix}-dome)`} />
    <path d="M-2 -2H66V25C52 34 12 34 -2 25Z" fill={`url(#${idPrefix}-horizon)`} />
    <rect y="34" width="64" height="30" fill={`url(#${idPrefix}-depth)`} />
    <rect
      x="0.75"
      y="0.75"
      width="62.5"
      height="62.5"
      rx="15.25"
      stroke={`url(#${idPrefix}-rim)`}
      strokeWidth="1.25"
      fill="none"
    />
  </g>
);

export const BrandMark: React.FC<{ className?: string }> = ({ className = 'w-8 h-8' }) => {
  const idPrefix = `khata-logo-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <LogoGlossDefs idPrefix={idPrefix} />
      <LogoGlossSurface idPrefix={idPrefix} />
      <path
        d="M16 23c5.5 0 11 1.3 16 4 5-2.7 10.5-4 16-4v22c-5.5 0-11 1.2-16 3.5C27 46.2 21.5 45 16 45V23z"
        stroke="#ffffff"
        strokeWidth="2.8"
        strokeLinejoin="round"
      />
      <path d="M32 27v21.5" stroke="#ffffff" strokeWidth="2.4" strokeLinecap="round" />
      <path
        d="M24 14h16a2.5 2.5 0 0 1 2.5 2.5V33l-2.6-2-2.6 2-2.6-2-2.7 2-2.6-2-2.6 2-2.8-2V16.5A2.5 2.5 0 0 1 24 14z"
        fill="#ffffff"
      />
      <rect x="27" y="18.5" width="10" height="2.2" rx="1.1" style={{ fill: 'var(--khata-accent, #059669)' }} />
      <rect x="27" y="23" width="7.5" height="2" rx="1" style={{ fill: 'var(--khata-mark-start, #6ee7b7)' }} />
      <circle cx="44" cy="44" r="6.5" fill="#0f172a" />
      <path
        d="M41.2 44l1.9 1.9 3.7-3.7"
        style={{ stroke: 'var(--khata-mark-start, #34d399)' }}
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
};

export const SplashLogo: React.FC<SplashLogoProps> = ({ shopName, onFinish }) => {
  const prefersReducedMotion = useReducedMotion();
  const idPrefix = `khata-splash-logo-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const onFinishRef = React.useRef(onFinish);
  onFinishRef.current = onFinish;

  useEffect(() => {
    const timer = window.setTimeout(() => {
      onFinishRef.current();
    }, prefersReducedMotion ? 450 : 1500);
    return () => window.clearTimeout(timer);
  }, [prefersReducedMotion]);

  return (
    <motion.div
      initial={{ opacity: 1 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}
      onClick={onFinish}
      className="fixed inset-0 z-[100] khata-splash-surface bg-emerald-700 flex flex-col items-center justify-center p-6 select-none cursor-pointer"
      role="status"
      aria-label="Opening KhataPOS"
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 bottom-[calc(50%+86px)] flex items-center justify-center px-3 pt-[max(env(safe-area-inset-top),0.75rem)] overflow-visible">
        <p
          dir="rtl"
          lang="ar"
          className="font-arabic-durood text-white/95 text-[clamp(1.0625rem,4.9vw,1.5rem)] font-medium leading-[2.1] py-2 text-center whitespace-nowrap tracking-normal drop-shadow-[0_1px_2px_rgba(0,0,0,0.18)] overflow-visible"
        >
          {SPLASH_DUROOD_TEXT}
        </p>
      </div>

      <motion.div
        initial={prefersReducedMotion ? { opacity: 1 } : { scale: 0.72, opacity: 0 }}
        animate={{ scale: 1, opacity: 1 }}
        transition={{ duration: 0.5, ease: [0.16, 1, 0.3, 1] }}
        className="w-24 h-24 rounded-3xl bg-white/15 backdrop-blur-sm border border-white/25 p-2.5 shadow-2xl flex items-center justify-center"
      >
        <svg viewBox="0 0 64 64" fill="none" className="w-full h-full">
          <LogoGlossDefs idPrefix={idPrefix} />
          <LogoGlossSurface idPrefix={idPrefix} />
          {/* Animated Open Khata Book */}
          <motion.path
            d="M16 23c5.5 0 11 1.3 16 4 5-2.7 10.5-4 16-4v22c-5.5 0-11 1.2-16 3.5C27 46.2 21.5 45 16 45V23z"
            stroke="#ffffff"
            strokeWidth="2.8"
            strokeLinejoin="round"
            initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.65, ease: 'easeOut' }}
          />
          <motion.path
            d="M32 27v21.5"
            stroke="#ffffff"
            strokeWidth="2.4"
            strokeLinecap="round"
            initial={prefersReducedMotion ? { pathLength: 1 } : { pathLength: 0 }}
            animate={{ pathLength: 1 }}
            transition={{ duration: 0.4, delay: 0.2 }}
          />
          {/* Animated Receipt Strip */}
          <motion.g
            initial={prefersReducedMotion ? { y: 0, opacity: 1 } : { y: 8, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ duration: 0.45, delay: 0.35, ease: [0.16, 1, 0.3, 1] }}
          >
            <path
              d="M24 14h16a2.5 2.5 0 0 1 2.5 2.5V33l-2.6-2-2.6 2-2.6-2-2.7 2-2.6-2-2.6 2-2.8-2V16.5A2.5 2.5 0 0 1 24 14z"
              fill="#ffffff"
            />
            <rect x="27" y="18.5" width="10" height="2.2" rx="1.1" style={{ fill: 'var(--khata-accent, #059669)' }} />
            <rect x="27" y="23" width="7.5" height="2" rx="1" style={{ fill: 'var(--khata-mark-start, #6ee7b7)' }} />
          </motion.g>
          {/* Animated Check Badge */}
          <motion.g
            initial={prefersReducedMotion ? { scale: 1, opacity: 1 } : { scale: 0, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: 'spring', stiffness: 420, damping: 22, delay: 0.55 }}
            style={{ transformOrigin: '44px 44px' }}
          >
            <circle cx="44" cy="44" r="6.5" fill="#0f172a" />
            <path
              d="M41.2 44l1.9 1.9 3.7-3.7"
              style={{ stroke: 'var(--khata-mark-start, #34d399)' }}
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </motion.g>
        </svg>
      </motion.div>

      <motion.div
        initial={prefersReducedMotion ? { opacity: 1 } : { y: 12, opacity: 0 }}
        animate={{ y: 0, opacity: 1 }}
        transition={{ duration: 0.45, delay: 0.4, ease: [0.16, 1, 0.3, 1] }}
        className="mt-5 text-center"
      >
        <h1 className="text-3xl font-extrabold tracking-tight text-white">KhataPOS</h1>
        <p className="text-xs font-medium khata-splash-subtext mt-1 tracking-wide">
          {shopName.trim() ? shopName.trim() : 'Smart Shop Billing & Digital Khata'}
        </p>
      </motion.div>
    </motion.div>
  );
};

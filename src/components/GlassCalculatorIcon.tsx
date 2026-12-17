import React, { useId } from 'react';

interface GlassCalculatorIconProps {
  className?: string;
  active?: boolean;
}

/**
 * Custom translucent glassmorphic calculator icon for the top toolbar.
 * Dynamically adapts to the active theme's CSS accent tokens in both Light and Dark modes.
 */
export const GlassCalculatorIcon: React.FC<GlassCalculatorIconProps> = ({
  className = 'w-5 h-5',
  active = false,
}) => {
  const uid = useId().replace(/:/g, '');
  const glassFillId = `calc-glass-fill-${uid}`;
  const glossId = `calc-glass-gloss-${uid}`;

  const strokePrimary = active ? '#ffffff' : 'var(--khata-accent-text, var(--khata-accent, #047857))';
  const accentFill = active ? '#ffffff' : 'var(--khata-accent, #059669)';

  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={glassFillId} x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse">
          <stop
            offset="0%"
            stopColor={active ? '#ffffff' : accentFill}
            stopOpacity={active ? 0.34 : 0.24}
          />
          <stop
            offset="55%"
            stopColor={active ? '#ffffff' : accentFill}
            stopOpacity={active ? 0.16 : 0.10}
          />
          <stop
            offset="100%"
            stopColor={active ? '#ffffff' : accentFill}
            stopOpacity={active ? 0.24 : 0.18}
          />
        </linearGradient>
        <linearGradient id={glossId} x1="12" y1="2.5" x2="12" y2="11" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#ffffff" stopOpacity={active ? 0.55 : 0.72} />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </linearGradient>
      </defs>

      {/* Rounded-square frosted glass housing */}
      <rect
        x="2.25"
        y="2.25"
        width="19.5"
        height="19.5"
        rx="5.5"
        fill={`url(#${glassFillId})`}
        stroke={active ? 'rgba(255,255,255,0.72)' : 'var(--khata-accent, #059669)'}
        strokeOpacity={active ? 1 : 0.52}
        strokeWidth="1.2"
      />

      {/* Specular top glass highlight */}
      <path
        d="M7.5 3.1H16.5C18.9 3.1 20.6 4.4 20.9 6.6C17.2 7.7 7.1 7.8 3.1 6.6C3.4 4.4 5.1 3.1 7.5 3.1Z"
        fill={`url(#${glossId})`}
      />

      {/* Mini glass display bar */}
      <rect
        x="5.6"
        y="5.2"
        width="12.8"
        height="3.4"
        rx="1.2"
        fill={accentFill}
        fillOpacity={active ? 0.92 : 0.85}
      />

      {/* Bottom-right soft accent quadrant */}
      <rect
        x="13.2"
        y="14.5"
        width="5.2"
        height="4.4"
        rx="1.3"
        fill={accentFill}
        fillOpacity={active ? 0.28 : 0.20}
      />

      {/* Top-left: Plus (+) */}
      <path
        d="M6.4 11.7H10.0M8.2 9.9V13.5"
        stroke={strokePrimary}
        strokeWidth="1.55"
        strokeLinecap="round"
      />

      {/* Top-right: Minus (−) */}
      <path
        d="M14.1 11.7H17.5"
        stroke={strokePrimary}
        strokeWidth="1.55"
        strokeLinecap="round"
      />

      {/* Bottom-left: Multiply (×) */}
      <path
        d="M6.8 15.4L9.6 18.2M9.6 15.4L6.8 18.2"
        stroke={strokePrimary}
        strokeWidth="1.5"
        strokeLinecap="round"
      />

      {/* Bottom-right: Divide (÷) */}
      <path
        d="M14.3 16.7H17.3"
        stroke={strokePrimary}
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <circle cx="15.8" cy="15.25" r="0.72" fill={strokePrimary} />
      <circle cx="15.8" cy="18.15" r="0.72" fill={strokePrimary} />
    </svg>
  );
};

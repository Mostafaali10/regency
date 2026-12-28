/**
 * The Regency mark: a solid tile with the R cut out of it.
 *
 * Each instance needs its own `id`, because the mask is addressed by id and two
 * instances sharing one id is a duplicate-id document.
 */
type SealMarkProps = {
  id: string;
  size?: number;
  tone?: 'accent' | 'ink' | 'light';
  className?: string;
};

const TONES: Record<NonNullable<SealMarkProps['tone']>, string> = {
  accent: '#2dd4bf',
  ink: '#0f172a',
  light: '#f1f5f9',
};

export function SealMark({ id, size = 32, tone = 'accent', className }: SealMarkProps) {
  const maskId = `regency-seal-${id}`;
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 512 512"
      role="img"
      aria-label="Regency"
      className={className}
      focusable="false"
    >
      <defs>
        <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="512" height="512">
          <rect width="512" height="512" fill="#ffffff" />
          <g
            transform="translate(256 250) scale(0.64) translate(-261.5 -263.5)"
            fill="none"
            stroke="#000000"
            strokeWidth={130}
            strokeLinejoin="miter"
            strokeLinecap="butt"
          >
            <path d="M134 460 V102 H296 A88 88 0 0 1 296 278 H134" />
            <path d="M296 278 L400 436" />
          </g>
        </mask>
      </defs>
      <rect
        x={28}
        y={28}
        width={456}
        height={456}
        rx={120}
        fill={TONES[tone]}
        mask={`url(#${maskId})`}
      />
    </svg>
  );
}

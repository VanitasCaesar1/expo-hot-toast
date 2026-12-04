import * as React from 'react';
import { lightAccents } from '../core/defaults';
import type { IconAccents } from '../core/types';

/** The built-in glyphs: the native paths and timing, drawn in with CSS (see `styles.ts`). */

export type WebIconKind = 'success' | 'error' | 'loading' | 'info' | 'warning' | 'blank';

/** Default glyph colours, for light surfaces; pass the theme's `accents` for the rest. */
export const ACCENTS = lightAccents;

const CHECK_PATH = 'M4 12l5 5L20 6';
const CHECK_LENGTH = Math.hypot(5, 5) + Math.hypot(11, 11);

export function ToastGlyph({ kind, size, color, accents = ACCENTS }: { kind: WebIconKind; size: number; color?: string; accents?: IconAccents }) {
  const accent = color ?? (kind === 'loading' || kind === 'blank' ? 'currentColor' : accents[kind]);
  const svg = { width: size, height: size, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': true } as const;

  if (kind === 'blank') return null;
  if (kind === 'loading') {
    return (
      <svg {...svg} className="eht-spinner">
        <circle cx="12" cy="12" r="9" stroke={accent} strokeOpacity={0.25} strokeWidth={2.4} />
        <path d="M21 12a9 9 0 0 0-9-9" stroke={accent} strokeWidth={2.4} strokeLinecap="round" />
      </svg>
    );
  }
  if (kind === 'success') {
    return (
      <svg {...svg}>
        <path
          className="eht-draw eht-check"
          d={CHECK_PATH}
          stroke={accent}
          strokeWidth={2.4}
          strokeLinecap="round"
          strokeLinejoin="round"
          // The gap is wider than the path, so a round cap cannot paint a dot at its end.
          strokeDasharray={`${CHECK_LENGTH} ${CHECK_LENGTH * 2}`}
          style={{ '--eht-length': CHECK_LENGTH } as React.CSSProperties}
        />
      </svg>
    );
  }
  if (kind === 'warning') {
    return (
      <svg {...svg}>
        <path
          d="M10.3 4.3a2 2 0 0 1 3.4 0l7.6 13.2a2 2 0 0 1-1.7 3H4.4a2 2 0 0 1-1.7-3Z"
          stroke={accent}
          strokeWidth={2.1}
          strokeLinejoin="round"
        />
        <path className="eht-mark" d="M12 9.4v4.4M12 16.9h.01" stroke={accent} strokeWidth={2.4} strokeLinecap="round" />
      </svg>
    );
  }
  // Error and info: a ring with a mark that pops in after it.
  return (
    <svg {...svg}>
      <circle cx="12" cy="12" r="9.2" stroke={accent} strokeWidth={2.2} />
      <path
        className="eht-mark"
        d={kind === 'info' ? 'M12 11.2v5.2M12 7.9h.01' : 'M12 7.6v5.2M12 16.1h.01'}
        stroke={accent}
        strokeWidth={2.4}
        strokeLinecap="round"
      />
    </svg>
  );
}

export function CloseGlyph({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden>
      <path d="M6 6L18 18M18 6L6 18" stroke={color} strokeWidth={2.2} strokeLinecap="round" />
    </svg>
  );
}

export function ChevronGlyph({ open, color, size = 16 }: { open: boolean; color: string; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden
      className="eht-chevron"
      style={{ transform: open ? 'rotate(180deg)' : undefined }}
    >
      <path d="M6 9l6 6 6-6" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

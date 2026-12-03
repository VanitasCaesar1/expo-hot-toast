import * as React from 'react';
import { useToaster } from '../core/use-toaster';
import { resolveValue, toastSlot } from '../core/store';
import { toast as toastApi } from '../core/toast';
import { applyOwnProgress, dropProgress, progressValue } from '../core/progress';
import { reducedMotion } from '../core/defaults';
import { STACK_PEEK, stackDirection, stackItem } from '../core/stack-math';
import type { StackAnchor } from '../core/stack-math';
import { animationMotion, materialTheme, presetVisibleToasts, resolvePreset, resolveVariant, variantMotion, variantTheme } from '../core/presets';
import type { ToastAnimation, ToasterPreset } from '../core/presets';
import { mergeTheme, useToastTheme } from '../theme/tokens';
import { withAlpha } from '../utils/color';
import type {
  DefaultToastOptions,
  DismissReason,
  SwipeDirection,
  Toast,
  ToastPosition,
  ToastSlot,
  ToastTheme,
  ToastThemeOverride,
  ToastType,
} from '../core/types';
import { cssEasing } from './shims/reanimated';
import type { Mutable } from './shims/reanimated';
import { css, STYLE_ID } from './styles';
import { ACCENTS, ChevronGlyph, CloseGlyph, ToastGlyph } from './icons';
import type { WebIconKind } from './icons';
import { Avatar, CountdownRing, ProgressBar, ProgressPercent, ProgressRing, cx, flatten } from './parts';

/** Icons for each type, and the close button, in place of the built-in glyphs. */
export type ToastIcons = Partial<Record<Exclude<ToastType, 'custom'> | 'close', React.ReactNode>>;

export interface WebGlassConfig {
  /** A tint laid over the frosted glass. */
  tintColor?: string;
  /** `'none'` draws the opaque surface. */
  style?: 'regular' | 'clear' | 'none';
}

export interface ToasterProps {
  /** For toasts that name no position. Default `'top-center'` (`'bottom-center'` with the Material preset). */
  position?: ToastPosition;
  /** The oldest toast in front instead of the newest. */
  reverseOrder?: boolean;
  /** Space between toasts, in px. Default 14. */
  gap?: number;
  /** Distance from the edge of the viewport, in px. Default 16. */
  offset?: number;
  toastOptions?: DefaultToastOptions;
  theme?: ToastThemeOverride;
  /** Forces light or dark tokens. Default: the system appearance. */
  colorScheme?: 'light' | 'dark';
  /** Frosted glass where the browser can blur a backdrop. `false` draws the opaque surface. Default true. */
  glass?: boolean | WebGlassConfig;
  /** `'auto'` and `'glass'` draw the frosted pill; `'material'` a Material 3 snackbar. */
  preset?: ToasterPreset;
  animation?: ToastAnimation;
  icons?: ToastIcons;
  visibleToasts?: number;
  /** Deprecated alias for `visibleToasts`. */
  toastLimit?: number;
  maxPending?: number;
  dropPolicy?: 'oldest' | 'newest';
  /**
   * What happens to a toast pushed off screen by a newer one. `'queue'` (the
   * default here): it waits its turn and gets its full time. `'dismiss'`: a
   * plain toast leaves; loading toasts and ones with an action still wait.
   */
  overflow?: 'dismiss' | 'queue';
  toasterId?: string;
  /** Drag distance that dismisses, in px. 0 turns swiping off. Default 72. */
  panThreshold?: number;
  /** Pause every timer, for example while a dialog is open. */
  paused?: boolean;
  /** Pause every timer while the pointer is over a toast, as react-hot-toast does. Default true. */
  pauseOnHover?: boolean;
  /**
   * Announce toasts to screen readers. Default true. `false` makes a quiet
   * Toaster, for a preview or a demo that plays on its own, whose toasts
   * would otherwise be read out over and over.
   */
  announce?: boolean;
  /**
   * Collapse each stack: older toasts tuck behind the newest, showing only
   * their edges, and the stack fans out under the pointer or on a tap. `false`
   * lists every toast. With `reverseOrder` the oldest toast is in front. Default true.
   */
  stacked?: boolean;
  containerStyle?: React.CSSProperties;
  containerClassName?: string;
  /** Draw each toast yourself. Receives the toast; return any element. */
  children?: (toast: Toast) => React.ReactNode;
}

type Bucket = ToastPosition | 'center' | 'island' | 'banner-top' | 'banner-bottom';
const BUCKETS: Bucket[] = ['top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right', 'center', 'island', 'banner-top', 'banner-bottom'];

// The queue's own slot, so a stack holds exactly the toasts queued in it.
const bucketOf = (t: Toast, position: ToastPosition): Bucket => toastSlot(t, position) as Bucket;

const SAFE = {
  top: 'env(safe-area-inset-top, 0px)',
  bottom: 'env(safe-area-inset-bottom, 0px)',
  left: 'env(safe-area-inset-left, 0px)',
  right: 'env(safe-area-inset-right, 0px)',
};

/**
 * Where a stack sits, and how its toasts line up inside it. Stacks span the
 * width between their side offsets, so a filling toast (a snackbar, a banner)
 * can take it all; the rest align left, centre or right within it. A stack has
 * no height of its own: its toasts are absolute at its anchor.
 */
function stackLayout(bucket: Bucket, offset: number): { style: React.CSSProperties; justify: string; anchor: StackAnchor } {
  const sides = { left: `calc(${SAFE.left} + ${offset}px)`, right: `calc(${SAFE.right} + ${offset}px)` };
  const avail = { '--eht-avail': `calc(100vw - ${offset * 2}px)` } as React.CSSProperties;
  switch (bucket) {
    case 'banner-top':
      return { style: { top: 0, left: 0, right: 0 }, justify: 'stretch', anchor: 'top' };
    case 'banner-bottom':
      return { style: { bottom: 0, left: 0, right: 0 }, justify: 'stretch', anchor: 'bottom' };
    case 'center':
      return { style: { ...sides, ...avail, top: 0, bottom: 0 }, justify: 'center', anchor: 'center' };
    case 'island':
      return { style: { ...sides, ...avail, top: `calc(${SAFE.top} + 8px)` }, justify: 'center', anchor: 'top' };
    default: {
      const top = bucket.startsWith('top');
      const vertical = top ? { top: `calc(${SAFE.top} + ${offset}px)` } : { bottom: `calc(${SAFE.bottom} + ${offset}px)` };
      const justify = bucket.endsWith('left') ? 'flex-start' : bucket.endsWith('right') ? 'flex-end' : 'center';
      return { style: { ...sides, ...avail, ...vertical }, justify, anchor: top ? 'top' : 'bottom' };
    }
  }
}

/** How long a fanned-out stack stays open after the last touch or pointer leave, in ms. */
const STACK_COLLAPSE_DELAY = 2500;

/** The curve stack moves ride: ease-in-out, for something already on screen. */
const STACK_EASE = 'cubic-bezier(0.65, 0, 0.35, 1)';

/** A toast is live while it holds a place in its stack. */
const isLive = (t: Toast): boolean => t.visible && !t.dismissed && !t.queued;

// --- Platform facts ----------------------------------------------------------

const FROST =
  typeof CSS !== 'undefined' &&
  typeof CSS.supports === 'function' &&
  (CSS.supports('backdrop-filter', 'blur(1px)') || CSS.supports('-webkit-backdrop-filter', 'blur(1px)'));

function useMediaQuery(query: string): boolean {
  return React.useSyncExternalStore(
    (callback) => {
      if (typeof window === 'undefined' || !window.matchMedia) return () => {};
      const list = window.matchMedia(query);
      list.addEventListener('change', callback);
      return () => list.removeEventListener('change', callback);
    },
    () => (typeof window !== 'undefined' && window.matchMedia ? window.matchMedia(query).matches : false),
    () => false,
  );
}

// --- Surfaces ----------------------------------------------------------------

function fade(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${Math.round(percent)}%, transparent)`;
}

/** Frosted glass: a hairline rim, one soft highlight along the top edge, one shadow. */
function frostStyle(theme: ToastTheme, tint: string | undefined): React.CSSProperties {
  const filter = `blur(${theme.frostBlur}px) saturate(${theme.frostSaturation}%)`;
  return {
    background: tint ? `linear-gradient(${tint}, ${tint}), ${theme.background}` : theme.background,
    backdropFilter: filter,
    WebkitBackdropFilter: filter,
    boxShadow: [`inset 0 0 0 1px ${theme.border}`, `inset 0 1px 0 0 ${fade(theme.frostHighlight, 60)}`, lift(theme)].join(', '),
  };
}

/** The shadow under a toast; the theme's shadow tokens scale it. */
function lift(theme: ToastTheme): string {
  return `0 ${theme.shadowOffsetY}px ${theme.shadowRadius * 1.5}px ${fade(theme.shadowColor, theme.shadowOpacity * 100)}`;
}

function opaqueStyle(theme: ToastTheme): React.CSSProperties {
  const rim = theme.borderWidth > 0 || theme.border !== 'transparent' ? `inset 0 0 0 ${Math.max(theme.borderWidth, 1)}px ${theme.border}` : '';
  return { background: theme.fallbackBackground, boxShadow: [rim, lift(theme)].filter(Boolean).join(', ') };
}

// --- The bar -----------------------------------------------------------------

export interface ToastBarProps {
  toast: Toast;
  /** Default: from the Toaster. */
  theme?: ToastTheme;
  preset?: 'glass' | 'material';
  /** Tokens for the material card and HUD. Default: the system appearance. */
  scheme?: 'light' | 'dark';
  icons?: ToastIcons;
  glass?: boolean | WebGlassConfig;
  /** Fired with the reason when the toast should leave. Default: dismisses it. */
  onDismiss?: (id: string, reason: DismissReason) => void;
  onPauseStart?: () => void;
  onPauseEnd?: () => void;
  atTop?: boolean;
  paused?: boolean;
  /** When the toast times out, and the whole time it was given, for the Undo countdown. */
  countdownEndsAt?: number;
  countdownTotal?: number;
  panThreshold?: number;
  pauseOnHover?: boolean;
  /** Announce the toast to screen readers. Default true. */
  announce?: boolean;
  /** Set by a Toaster, whose root is the live region the toast is read from. */
  inRegion?: boolean;
  /** Surface height while tucked behind the front toast; set by a Toaster. */
  stackHeight?: number;
  /** Called on a tap; returns true when the tap was used to fan a stack out. Set by a Toaster. */
  onStackTap?: () => boolean;
  /** Replace the contents, keeping the surface, gestures and motion. */
  children?: (parts: { icon: React.ReactNode; message: React.ReactNode; description?: React.ReactNode }) => React.ReactNode;
  style?: React.CSSProperties;
  className?: string;
}

/** An event's time in ms. React reports a zero `timeStamp` as missing, so fall back to the clock. */
function now(e: { timeStamp: number }): number {
  return e.timeStamp > 0 ? e.timeStamp : typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Velocity at release, in px/s, over the last ~100ms of movement, as gesture
 * handlers on a phone measure it: a slow drag that ends in a flick is a flick.
 */
function releaseVelocity(samples: Array<{ t: number; x: number; y: number }>, end: { t: number; x: number; y: number }): { vx: number; vy: number } {
  let start = samples[0] ?? end;
  for (const sample of samples) if (end.t - sample.t <= 100) {
    start = sample;
    break;
  }
  const seconds = Math.max((end.t - start.t) / 1000, 0.016);
  return { vx: (end.x - start.x) / seconds, vy: (end.y - start.y) / seconds };
}

function resist(raw: number, allowPositive: boolean, allowNegative: boolean): number {
  const allowed = raw >= 0 ? allowPositive : allowNegative;
  return allowed ? raw : raw * 0.35 * (1 / (1 + Math.abs(raw) * 0.02));
}

const ToastBarContext = React.createContext<Partial<ToastBarProps> | null>(null);

export const ToastBar = React.memo(function ToastBar(props: ToastBarProps) {
  const ctx = React.useContext(ToastBarContext) ?? {};
  // Inside a Toaster, its root is the live region; see the Toaster.
  const inToaster = props.inRegion ?? ctx.inRegion ?? false;
  const { toast } = props;
  const fallbackTheme = useToastTheme();
  const toasterTheme = props.theme ?? ctx.theme ?? fallbackTheme;
  const preset = props.preset ?? ctx.preset ?? 'glass';
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)');
  const scheme = props.scheme ?? ctx.scheme ?? (systemDark ? 'dark' : 'light');
  const icons = props.icons ?? ctx.icons;
  const glassSetting = toast.glass ?? props.glass ?? ctx.glass ?? true;
  const onDismiss = props.onDismiss ?? ctx.onDismiss ?? ((id: string, reason: DismissReason) => toastApi.dismiss(id, undefined, reason));
  const onPauseStart = props.onPauseStart ?? ctx.onPauseStart;
  const onPauseEnd = props.onPauseEnd ?? ctx.onPauseEnd;
  const atTop = props.atTop ?? ctx.atTop ?? (toast.position ?? 'top-center').startsWith('top');
  const paused = props.paused ?? ctx.paused ?? false;
  const countdownEndsAt = props.countdownEndsAt ?? ctx.countdownEndsAt;
  const countdownTotal = props.countdownTotal ?? ctx.countdownTotal;
  const panThreshold = props.panThreshold ?? ctx.panThreshold ?? 72;
  const pauseOnHover = props.pauseOnHover ?? ctx.pauseOnHover ?? true;
  const announce = props.announce ?? ctx.announce ?? true;
  const onStackTap = props.onStackTap ?? ctx.onStackTap;
  const stackHeight = props.stackHeight ?? ctx.stackHeight;

  const variant = resolveVariant(toast.variant, preset);
  const theme = React.useMemo(() => {
    const tokens = variantTheme(variant, preset, scheme);
    return tokens ? mergeTheme(toasterTheme, tokens) : toasterTheme;
  }, [toasterTheme, variant, preset, scheme]);

  const reduceTransparency = useMediaQuery('(prefers-reduced-transparency: reduce)');
  const glassConfig: WebGlassConfig = typeof glassSetting === 'object' ? (glassSetting as WebGlassConfig) : {};
  const wantsGlass = glassSetting !== false && glassConfig.style !== 'none' && variant !== 'island';
  const frosted = wantsGlass && FROST && !reduceTransparency;

  const type = toast.type;
  const rich = toast.richColors && (type === 'success' || type === 'error' || type === 'info' || type === 'warning') ? theme.rich[type] : undefined;
  const color = rich?.color ?? theme.color;
  const descriptionColor = rich ? withAlpha(rich.color, 0.82) : theme.descriptionColor;
  const unstyled = toast.unstyled === true;
  const hud = variant === 'hud';
  const fill = theme.fill;

  const slot = (part: ToastSlot) => flatten(toast.styles?.[part]);
  const slotClass = (part: ToastSlot) => toast.classNames?.[part];

  // Progress
  const progress = toast.progress !== undefined ? (progressValue(toast.id) as unknown as Mutable<number>) : undefined;
  React.useEffect(() => {
    if (toast.progress !== undefined) applyOwnProgress(toast.id, toast.progress);
  }, [toast.id, toast.progress]);
  const ring = !!progress && toast.progressStyle === 'ring';
  const accent = toast.iconTheme?.primary ?? (rich ? rich.color : theme.actionColor);

  // Icon
  const message = resolveValue(toast.message, toast);
  const description = toast.description;
  const customIcon = typeof toast.icon === 'function' ? (toast.icon as (t: Toast) => React.ReactNode)(toast) : toast.icon;
  const iconKind: WebIconKind | null = type === 'custom' ? null : (type as WebIconKind);
  const setIcon = iconKind ? icons?.[iconKind as keyof ToastIcons] : undefined;
  const hideSpinner = !!progress && !ring && type === 'loading';
  let icon: React.ReactNode = null;
  if (toast.avatar !== undefined) {
    icon = <Avatar avatar={toast.avatar} size={variant === 'card' ? 40 : 28} style={slot('avatar')} />;
  } else if (ring && progress) {
    icon = <ProgressRing progress={progress} size={theme.iconSize + 4} color={accent} trackColor={withAlpha(theme.color, 0.16)} />;
  } else if (toast.icon !== null) {
    // Without status glyphs only a loading spinner or the toast's own icon shows.
    const status = iconKind && !hideSpinner && iconKind !== 'blank' && (theme.statusGlyphs || iconKind === 'loading');
    const glyph =
      customIcon ?? setIcon ?? (status && iconKind ? (
        <ToastGlyph kind={iconKind} size={theme.iconSize} accents={theme.accents} color={toast.iconTheme?.primary ?? (rich && iconKind !== 'loading' ? rich.color : undefined)} />
      ) : null);
    if (glyph != null) {
      icon = (
        <span
          key={type}
          className={cx('eht-icon', slotClass('icon'))}
          data-pop={typeof customIcon === 'string' || (!customIcon && !setIcon) ? '' : undefined}
          style={{ width: theme.iconSize, height: theme.iconSize, fontSize: theme.iconSize * 0.9, ...flatten(toast.iconStyle), ...slot('icon') }}
        >
          {glyph}
        </span>
      );
    }
  }

  // Expandable: an open toast holds the queue while it is read.
  const expandable = toast.expandable;
  const [expanded, setExpanded] = React.useState(expandable?.defaultExpanded ?? false);
  const pauseRef = React.useRef({ onPauseStart, onPauseEnd });
  pauseRef.current = { onPauseStart, onPauseEnd };
  React.useEffect(() => {
    if (!expanded) return undefined;
    pauseRef.current.onPauseStart?.();
    return () => pauseRef.current.onPauseEnd?.();
  }, [expanded]);
  // A press and the pointer over the toast each hold the queue once, and let go on unmount.
  const held = React.useRef({ hover: false, press: false });
  const hold = (kind: 'hover' | 'press') => {
    if (held.current[kind]) return;
    held.current[kind] = true;
    pauseRef.current.onPauseStart?.();
  };
  const letGo = (kind: 'hover' | 'press') => {
    if (!held.current[kind]) return;
    held.current[kind] = false;
    pauseRef.current.onPauseEnd?.();
  };
  const letGoRef = React.useRef(letGo);
  letGoRef.current = letGo;
  React.useEffect(
    () => () => {
      letGoRef.current('hover');
      letGoRef.current('press');
    },
    [],
  );

  const textBase: React.CSSProperties = {
    color,
    fontSize: theme.fontSize,
    lineHeight: `${theme.lineHeight}px`,
    fontWeight: theme.fontWeight as React.CSSProperties['fontWeight'],
    fontFamily: theme.fontFamily,
  };
  const titleLine = (
    <div className="eht-title-line" style={progress && !ring && !hud ? { alignSelf: 'stretch' } : undefined}>
      <p
        className={cx('eht-title', slotClass('title'))}
        style={{ ...(toast.classNames?.title ? null : textBase), WebkitLineClamp: theme.maxLines || undefined, textAlign: hud ? 'center' : undefined, ...flatten(toast.textStyle), ...slot('title') }}
      >
        {message}
      </p>
      {toast.count && toast.count > 1 ? (
        <span className={cx('eht-badge', slotClass('badge'))} style={{ color, background: withAlpha(color, 0.12), ...slot('badge') }} aria-label={`${toast.count} times`}>
          ×{toast.count}
        </span>
      ) : null}
      {toast.timestamp ? (
        <span className={cx('eht-timestamp', slotClass('timestamp'))} style={{ color: descriptionColor, ...slot('timestamp') }}>
          {toast.timestamp}
        </span>
      ) : null}
      {progress && !ring && !hud && toast.progressSegments === undefined ? <ProgressPercent progress={progress} style={{ color: descriptionColor, marginLeft: 'auto' }} /> : null}
    </div>
  );
  const texts =
    message == null && description == null ? null : (
      <div
        className="eht-texts"
        style={{
          ...(hud ? { alignItems: 'center', alignSelf: 'stretch' } : null),
          // A full-width toast gives its text the free space, so the buttons
          // sit at the trailing edge; a bar needs some length to read.
          ...(fill && !hud ? { flexGrow: 1 } : null),
          ...(progress && !ring && !hud ? { minWidth: 180 } : null),
        }}
      >
        {titleLine}
        {description != null ? (
          <p
            className={cx('eht-description', slotClass('description'))}
            style={{
              ...(toast.classNames?.description
                ? null
                : {
                    color: descriptionColor,
                    fontSize: theme.descriptionFontSize,
                    lineHeight: `${theme.descriptionLineHeight}px`,
                    fontFamily: theme.descriptionFontFamily ?? theme.fontFamily,
                  }),
              WebkitLineClamp: theme.descriptionMaxLines || undefined,
              textAlign: hud ? 'center' : undefined,
              ...slot('description'),
            }}
          >
            {description}
          </p>
        ) : null}
        {progress && !ring ? (
          <ProgressBar
            progress={progress}
            color={accent}
            trackColor={withAlpha(theme.color, 0.14)}
            segments={toast.progressSegments}
            style={slot('progressTrack')}
            barStyle={slot('progressBar')}
            className={slotClass('progressTrack')}
            barClassName={slotClass('progressBar')}
          />
        ) : null}
      </div>
    );

  const button = (kind: 'action' | 'cancel', spec: NonNullable<Toast['action']>) => (
    <button
      key={kind}
      type="button"
      className={cx('eht-button', slotClass(kind))}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        spec.onPress();
        onDismiss(toast.id, 'action');
      }}
      style={{
        color: kind === 'cancel' ? color : (spec.color ?? theme.actionColor),
        paddingLeft: theme.actionPaddingHorizontal,
        paddingRight: theme.actionPaddingHorizontal,
        fontSize: theme.fontSize,
        fontFamily: theme.actionFontFamily ?? theme.fontFamily,
        fontWeight: kind === 'cancel' ? (theme.fontWeight as React.CSSProperties['fontWeight']) : 600,
        // A soft tonal pill, so the action reads as a button at a glance. The
        // Material snackbar keeps Material's text button.
        background:
          kind === 'cancel'
            ? withAlpha(theme.color, 0.08)
            : variant !== 'snackbar'
              ? withAlpha(spec.color ?? theme.actionColor, 0.14)
              : undefined,
        paddingTop: variant !== 'snackbar' ? 6 : undefined,
        paddingBottom: variant !== 'snackbar' ? 6 : undefined,
        ...slot(kind),
      }}
    >
      {kind === 'action' && spec.countdown && Number.isFinite(toast.duration) ? (
        <CountdownRing
          key={toast.duration}
          // From the Toaster's timers, so a toast that waited in the queue starts full.
          remaining={Math.max(
            countdownEndsAt !== undefined
              ? countdownEndsAt - Date.now()
              : (toast.duration ?? 0) + toast.pauseDuration - (Date.now() - toast.createdAt),
            0,
          )}
          total={countdownTotal ?? toast.duration ?? 0}
          paused={paused}
          size={16}
          color={spec.color ?? theme.actionColor}
        />
      ) : null}
      <span className={slotClass(kind === 'action' ? 'actionLabel' : 'cancelLabel')} style={slot(kind === 'action' ? 'actionLabel' : 'cancelLabel')}>
        {spec.label}
      </span>
    </button>
  );

  const closeable = toast.closeButton ?? (toast as { closeable?: boolean }).closeable ?? false;
  const toggle = expandable ? (
    <button
      key="expand"
      type="button"
      className="eht-close"
      aria-expanded={expanded}
      aria-label={expandable.label ?? (expanded ? 'Hide details' : 'Show details')}
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        setExpanded((open) => !open);
      }}
      style={{ background: theme.closeButtonBackground }}
    >
      <ChevronGlyph open={expanded} color={theme.color} />
    </button>
  ) : null;
  const close = closeable ? (
    <button
      key="close"
      type="button"
      className={cx('eht-close', slotClass('closeButton'))}
      aria-label="Dismiss"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => {
        e.stopPropagation();
        onDismiss(toast.id, 'close');
      }}
      style={{ background: theme.closeButtonBackground, ...slot('closeButton') }}
    >
      {icons?.close ?? <CloseGlyph size={15} color={toast.closeButtonColor ?? theme.color} />}
    </button>
  ) : null;
  const buttons = [toggle, toast.cancel ? button('cancel', toast.cancel) : null, toast.action ? button('action', toast.action) : null, close].filter(Boolean);

  const row = hud ? (
    <div className={cx('eht-hud', slotClass('content'))} style={{ minWidth: 176 - theme.paddingHorizontal * 2, ...slot('content') }}>
      {icon}
      {texts}
      {buttons.length ? <div className="eht-hud-buttons">{buttons}</div> : null}
    </div>
  ) : (
    <div className={cx('eht-row', slotClass('content'))} style={{ gap: theme.gap, ...slot('content') }}>
      {icon}
      {texts}
      {buttons}
    </div>
  );
  const built = expandable ? (
    <div className="eht-column">
      {row}
      {expanded ? (
        <div className={cx('eht-expanded', slotClass('expanded'))} style={{ borderTopColor: withAlpha(theme.color, 0.12), ...slot('expanded') }}>
          {typeof expandable.content === 'string' ? (
            <p style={{ margin: 0, color: descriptionColor, fontSize: theme.descriptionFontSize, lineHeight: `${theme.descriptionLineHeight}px`, fontFamily: theme.descriptionFontFamily ?? theme.fontFamily }}>
              {expandable.content}
            </p>
          ) : (
            (expandable.content as React.ReactNode)
          )}
        </div>
      ) : null}
    </div>
  ) : (
    row
  );
  const content = props.children ? props.children({ icon, message, description }) : built;

  // The surface follows its content's size, so a toast whose message or state
  // changes grows and shrinks smoothly instead of jumping.
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(null);
  React.useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.borderBoxSize?.[0];
      const width = box ? box.inlineSize : el.offsetWidth;
      const height = box ? box.blockSize : el.offsetHeight;
      setSize((prev) => (prev && Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5 ? prev : { width, height }));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const tint = rich ? rich.tint : glassConfig.tintColor;
  const surface: React.CSSProperties = unstyled
    ? {}
    : frosted
      ? frostStyle(rich ? { ...theme, background: rich.background ? withAlpha(rich.background, 0.78) : theme.background } : theme, tint)
      : opaqueStyle(rich ? { ...theme, fallbackBackground: rich.background, border: rich.border } : theme);

  // Swipe, tap and pause.
  const toastRef = React.useRef<HTMLDivElement>(null);
  const drag = React.useRef<{
    id: number;
    x: number;
    y: number;
    axis: 0 | 1 | 2;
    dx: number;
    dy: number;
    /** Recent positions, for the release velocity. */
    samples: Array<{ t: number; x: number; y: number }>;
  } | null>(null);
  // Set once a press becomes a drag, so the click that follows the release is
  // not also taken as a tap.
  const dragged = React.useRef(false);
  const dismissible = toast.dismissible !== false;
  const directions: SwipeDirection[] =
    toast.swipeDirections ?? (variant === 'snackbar' ? ['left', 'right'] : [typeof document !== 'undefined' && document.documentElement.dir === 'rtl' ? 'left' : 'right', atTop ? 'up' : 'down']);
  const allow = { right: directions.includes('right'), left: directions.includes('left'), up: directions.includes('up'), down: directions.includes('down') };
  const tapToDismiss = dismissible && (toast.dismissOnTap ?? false);

  const writeDrag = (dx: number, dy: number) => {
    const el = toastRef.current?.parentElement;
    if (el) el.style.transform = `translate3d(${dx}px, ${dy}px, 0) rotate(${(dx / 40) * 4}deg)`;
  };
  const release = (dismiss: boolean, dx: number, dy: number, axis: 1 | 2) => {
    const el = toastRef.current?.parentElement;
    if (!el) return;
    if (dismiss) {
      const sign = Math.sign(axis === 1 ? dx : dy) || 1;
      const height = toastRef.current?.offsetHeight ?? 60;
      el.style.transition = `transform ${theme.motion.exit}ms ${cssEasing(theme.motion.exitEasing)}, opacity ${theme.motion.exit}ms ${cssEasing(theme.motion.exitEasing)}`;
      el.style.transform = axis === 1 ? `translate3d(${dx + sign * 500}px, 0, 0) rotate(${((dx + sign * 500) / 40) * 4}deg)` : `translate3d(0, ${dy + sign * (height + 160)}px, 0)`;
      el.style.opacity = '0';
      onDismiss(toast.id, 'swipe');
    } else {
      el.style.transition = `transform 200ms ${cssEasing(theme.motion.enterEasing)}`;
      el.style.transform = '';
      window.setTimeout(() => {
        if (el.style.transform === '') el.style.transition = '';
      }, 220);
    }
  };

  const handlers: React.HTMLAttributes<HTMLDivElement> = {
    onPointerDown: (e) => {
      if (e.button !== 0) return;
      dragged.current = false;
      toastRef.current?.setAttribute('data-pressed', '');
      if (e.pointerType !== 'mouse' || !pauseOnHover) hold('press');
      if (!dismissible || panThreshold <= 0) return;
      drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, axis: 0, dx: 0, dy: 0, samples: [{ t: now(e), x: e.clientX, y: e.clientY }] };
    },
    onPointerMove: (e) => {
      const d = drag.current;
      if (!d || d.id !== e.pointerId) return;
      const rawX = e.clientX - d.x;
      const rawY = e.clientY - d.y;
      d.samples.push({ t: now(e), x: e.clientX, y: e.clientY });
      if (d.samples.length > 8) d.samples.shift();
      if (d.axis === 0) {
        if (Math.abs(rawX) < 12 && Math.abs(rawY) < 12) return;
        d.axis = Math.abs(rawX) >= Math.abs(rawY) ? 1 : 2;
        dragged.current = true;
        toastRef.current?.setPointerCapture(e.pointerId);
        toastRef.current?.setAttribute('data-dragging', '');
        const el = toastRef.current?.parentElement;
        if (el) el.style.transition = 'none';
      }
      if (d.axis === 1) d.dx = resist(rawX, allow.right, allow.left);
      else d.dy = resist(rawY, allow.down, allow.up);
      writeDrag(d.dx, d.dy);
    },
    onPointerUp: (e) => {
      toastRef.current?.removeAttribute('data-pressed');
      if (e.pointerType !== 'mouse' || !pauseOnHover) letGo('press');
      const d = drag.current;
      drag.current = null;
      toastRef.current?.removeAttribute('data-dragging');
      if (!d) return;
      // A flick whose moves all fell under the slop still counts if the
      // release went far enough: choose its axis from the release.
      if (d.axis === 0) {
        const rawX = e.clientX - d.x;
        const rawY = e.clientY - d.y;
        if (Math.abs(rawX) < 12 && Math.abs(rawY) < 12) return;
        d.axis = Math.abs(rawX) >= Math.abs(rawY) ? 1 : 2;
        dragged.current = true;
        if (d.axis === 1) d.dx = resist(rawX, allow.right, allow.left);
        else d.dy = resist(rawY, allow.down, allow.up);
      }
      const { vx, vy } = releaseVelocity(d.samples, { t: now(e), x: e.clientX, y: e.clientY });
      if (d.axis === 1) {
        const velocity = vx;
        const sign = Math.sign(d.dx);
        const allowed = sign > 0 ? allow.right : allow.left;
        release(allowed && (Math.abs(d.dx) > panThreshold || Math.abs(velocity) > 900), d.dx, d.dy, 1);
      } else {
        const velocity = vy;
        const sign = Math.sign(d.dy);
        const allowed = sign > 0 ? allow.down : allow.up;
        release(allowed && (Math.abs(d.dy) > Math.min(panThreshold, 44) || Math.abs(velocity) > 600), d.dx, d.dy, 2);
      }
    },
    onPointerCancel: () => {
      toastRef.current?.removeAttribute('data-pressed');
      letGo('press');
      const d = drag.current;
      drag.current = null;
      toastRef.current?.removeAttribute('data-dragging');
      if (d && d.axis !== 0) release(false, 0, 0, d.axis);
    },
    onPointerEnter: (e) => {
      if (e.pointerType === 'mouse' && pauseOnHover) hold('hover');
    },
    onPointerLeave: (e) => {
      toastRef.current?.removeAttribute('data-pressed');
      if (e.pointerType === 'mouse' && pauseOnHover) letGo('hover');
    },
    onClick: () => {
      if (dragged.current || onStackTap?.()) return;
      if (toast.onPress) {
        toast.onPress();
        onDismiss(toast.id, 'tap');
      } else if (tapToDismiss) {
        onDismiss(toast.id, 'tap');
      }
    },
  };

  const assertive = toast.important ?? type === 'error';
  const hasButtons = buttons.length > 0;
  return (
    <div
      ref={toastRef}
      className={cx('eht-toast', props.className ?? (toast as { className?: string }).className, slotClass('toast'))}
      data-type={type}
      data-variant={variant}
      data-pressable={toast.onPress || tapToDismiss ? '' : undefined}
      // Inside a Toaster the root is the polite live region; errors are alerts of their own.
      role={!announce ? undefined : assertive ? 'alert' : inToaster ? undefined : 'status'}
      aria-live={!announce ? 'off' : assertive ? 'assertive' : inToaster ? undefined : 'polite'}
      aria-atomic={!hasButtons}
      aria-label={!hasButtons ? (toast.accessibilityLabel ?? (toast.count && toast.count > 1 && typeof message === 'string' ? `${message}. ${toast.count} times` : undefined)) : undefined}
      {...handlers}
      style={{
        ...surface,
        borderRadius: unstyled ? undefined : theme.radius,
        // An unstyled toast is sized by its own CSS (padding and all), so it
        // does not follow the measured content.
        width: fill ? '100%' : size && !unstyled ? size.width : undefined,
        height: stackHeight ?? (size && !unstyled ? size.height : undefined),
        maxWidth: fill ? theme.maxWidth : undefined,
        '--eht-font': theme.fontFamily,
        '--eht-morph': size ? undefined : '0ms',
        '--eht-press-scale': theme.motion.pressScale,
        '--eht-press-in': `${theme.motion.pressIn}ms`,
        '--eht-press-up': `${theme.motion.stackSpring.duration}ms`,
        ...flatten(toast.style),
        ...props.style,
        ...slot('toast'),
      } as React.CSSProperties}
    >
      <div
        ref={contentRef}
        className="eht-content"
        data-fill={fill ? '' : undefined}
        style={{
          paddingTop: unstyled ? undefined : theme.paddingVertical,
          paddingBottom: unstyled ? undefined : theme.paddingVertical,
          paddingLeft: unstyled ? undefined : theme.paddingHorizontal,
          paddingRight: unstyled ? undefined : theme.paddingHorizontal,
          maxWidth: fill ? undefined : `min(${theme.maxWidth}px, var(--eht-avail, 100vw))`,
        }}
      >
        {content}
      </div>
    </div>
  );
});

// --- One toast's place in a stack ----------------------------------------------

/** Where a toast was last placed, kept so a leaving toast exits from there. */
interface Placed {
  /** Distance inward from the anchored edge, in px. */
  y: number;
  scale: number;
  /** Surface height while tucked behind the front toast. */
  height?: number;
  z: number;
  tucked: boolean;
}

const ORIGIN_X: Record<string, string> = { 'flex-start': 'left', 'flex-end': 'right' };

function ToastItem({
  toast,
  anchor,
  motion,
  justify,
  render,
  placed,
  measured,
  onMeasure,
  onHover,
  onTouch,
}: {
  toast: Toast;
  anchor: StackAnchor;
  motion: ToastTheme['motion'];
  justify: string;
  render: React.ReactNode;
  placed: Placed;
  /** Whether its height is known; a new toast waits, invisible, until it is. */
  measured: boolean;
  onMeasure: (id: string, height: number) => void;
  onHover?: (over: boolean) => void;
  onTouch?: () => void;
}) {
  const motionRef = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    const wrap = motionRef.current;
    // The content is never clamped, so its height is the natural one.
    const el = (wrap?.querySelector('.eht-content') ?? wrap?.firstElementChild) as HTMLElement | null;
    if (!el) return undefined;
    onMeasure(toast.id, el.offsetHeight);
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => onMeasure(toast.id, entry?.borderBoxSize?.[0]?.blockSize ?? el.offsetHeight));
    observer.observe(el);
    return () => observer.disconnect();
  }, [onMeasure, toast.id]);

  const [entered, setEntered] = React.useState(false);
  React.useEffect(() => {
    if (!measured) return undefined;
    // Two frames: the first paints the start state, the second starts the move.
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [measured]);

  const state = !isLive(toast) ? 'leaving' : entered ? 'visible' : 'entering';
  const direction = anchor === 'bottom' ? 1 : -1;
  const y = placed.y * stackDirection(anchor);
  const vars = {
    '--eht-enter': `${motion.enter}ms`,
    '--eht-exit': `${motion.exit}ms`,
    '--eht-stack-dur': `${motion.stackSpring.duration}ms`,
    '--eht-stack-ease': STACK_EASE,
    '--eht-morph': `${motion.stackSpring.duration}ms`,
    '--eht-morph-ease': STACK_EASE,
    '--eht-enter-ease': cssEasing(motion.enterEasing),
    '--eht-exit-ease': cssEasing(motion.exitEasing),
    '--eht-icon-pop': `${motion.iconPop}ms`,
    '--eht-icon-delay': `${motion.iconPopDelay}ms`,
    '--eht-icon-ease': cssEasing(motion.iconEasing),
    '--eht-from-y': `${direction * motion.enterTranslate * 100}%`,
    '--eht-to-y': `${direction * motion.exitTranslate * 100}%`,
    '--eht-from-scale': motion.enterScale,
    '--eht-to-scale': motion.exitScale,
  } as React.CSSProperties;
  const move = `translateY(${anchor === 'center' ? `calc(-50% + ${y}px)` : `${y}px`}) scale(${placed.scale})`;
  return (
    <div
      className="eht-item"
      data-state={state}
      data-tucked={placed.tucked ? '' : undefined}
      aria-hidden={placed.tucked || undefined}
      style={{
        ...vars,
        zIndex: placed.z,
        // Scaled about the far edge, which is the edge that shows.
        top: anchor === 'top' ? 0 : anchor === 'center' ? '50%' : undefined,
        bottom: anchor === 'bottom' ? 0 : undefined,
        transform: move,
        transformOrigin: `${ORIGIN_X[justify] ?? 'center'} ${anchor === 'top' ? 'bottom' : anchor === 'bottom' ? 'top' : 'center'}`,
      }}
      onPointerEnter={onHover ? (e) => e.pointerType !== 'touch' && onHover(true) : undefined}
      onPointerLeave={onHover ? (e) => e.pointerType !== 'touch' && onHover(false) : undefined}
      onPointerDown={onTouch ? (e) => e.pointerType !== 'mouse' && onTouch() : undefined}
    >
      <div ref={motionRef} className="eht-motion" style={{ justifyContent: justify }}>
        {render}
      </div>
    </div>
  );
}

// --- The Toaster ---------------------------------------------------------------

export function Toaster({
  position: positionProp,
  reverseOrder = false,
  gap = 14,
  offset = 16,
  toastOptions,
  theme: themeOverride,
  colorScheme,
  glass = true,
  preset: presetProp = 'auto',
  animation,
  icons,
  visibleToasts,
  toastLimit,
  maxPending,
  dropPolicy,
  overflow = 'queue',
  toasterId,
  panThreshold = 72,
  paused: pausedProp,
  pauseOnHover = true,
  announce = true,
  stacked = true,
  containerStyle,
  containerClassName,
  children,
}: ToasterProps) {
  const collapsible = stacked;
  const [expanded, setExpanded] = React.useState(false);
  const [heights, setHeights] = React.useState<ReadonlyMap<string, number>>(new Map());
  const onMeasure = React.useCallback((id: string, height: number) => {
    setHeights((prev) => {
      if (prev.get(id) === height) return prev;
      const next = new Map(prev);
      next.set(id, height);
      return next;
    });
  }, []);
  const preset = resolvePreset(presetProp);
  const position: ToastPosition = positionProp ?? (preset === 'material' ? 'bottom-center' : 'top-center');
  const system = useMediaQuery('(prefers-color-scheme: dark)') ? 'dark' : 'light';
  const scheme = colorScheme ?? system;
  const reduceMotion = useMediaQuery('(prefers-reduced-motion: reduce)');
  const layered = React.useMemo(() => {
    const base = preset === 'material' ? materialTheme(scheme) : undefined;
    const motion = animationMotion(animation);
    if (!base && !motion) return themeOverride;
    return { ...base, ...themeOverride, motion: { ...motion, ...themeOverride?.motion } } as ToastThemeOverride;
  }, [preset, scheme, animation, themeOverride]);
  const baseTheme = useToastTheme(layered, scheme);
  const theme = React.useMemo(() => (reduceMotion ? { ...baseTheme, motion: reducedMotion(baseTheme.motion) } : baseTheme), [baseTheme, reduceMotion]);

  const { toasts, pending, startPause, endPause, paused, countdownOf } = useToaster({
    toastOptions,
    toasterId,
    visibleToasts: visibleToasts ?? presetVisibleToasts(preset),
    toastLimit,
    maxPending,
    dropPolicy,
    overflow,
    defaultPosition: position,
    paused: pausedProp,
    exitDuration: theme.motion.exit,
    motion: theme.motion,
  });

  // Progress values are forgotten once their toast has gone.
  const seen = React.useRef(new Set<string>());
  React.useEffect(() => {
    // One waiting in the queue keeps its progress for when it comes back.
    const live = new Set([...toasts, ...pending].map((t) => t.id));
    seen.current.forEach((id) => {
      if (!live.has(id)) {
        dropProgress(id);
        seen.current.delete(id);
      }
    });
    live.forEach((id) => seen.current.add(id));
  }, [toasts, pending]);

  const onDismiss = React.useCallback((id: string, reason: DismissReason) => toastApi.dismiss(id, toasterId, reason), [toasterId]);

  // A tap fans a collapsed stack out and holds the timers; it folds back a
  // moment after the last touch or pointer leave, or when fewer than two live
  // toasts remain.
  const collapseTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const holding = React.useRef(false);
  const pauseRef = React.useRef({ startPause, endPause });
  pauseRef.current = { startPause, endPause };
  const release = React.useCallback(() => {
    if (!holding.current) return;
    holding.current = false;
    pauseRef.current.endPause();
  }, []);
  const collapse = React.useCallback(() => {
    clearTimeout(collapseTimer.current);
    setExpanded(false);
    release();
  }, [release]);
  const scheduleCollapse = React.useCallback(() => {
    clearTimeout(collapseTimer.current);
    collapseTimer.current = setTimeout(collapse, STACK_COLLAPSE_DELAY);
  }, [collapse]);
  React.useEffect(
    () => () => {
      clearTimeout(collapseTimer.current);
      release();
    },
    [release],
  );
  const onHover = React.useCallback(
    (over: boolean) => {
      if (over) {
        clearTimeout(collapseTimer.current);
        setExpanded(true);
      } else scheduleCollapse();
    },
    [scheduleCollapse],
  );
  const onStackTap = React.useCallback(() => {
    setExpanded(true);
    if (!holding.current) {
      holding.current = true;
      pauseRef.current.startPause();
    }
    scheduleCollapse();
    return true;
  }, [scheduleCollapse]);
  const expandedRef = React.useRef(expanded);
  expandedRef.current = expanded;
  const onTouch = React.useCallback(() => {
    if (expandedRef.current) scheduleCollapse();
  }, [scheduleCollapse]);

  const themes = React.useRef(new Map<string, ToastTheme>());
  const themeFor = (t: Toast): { theme: ToastTheme; motion: ToastTheme['motion'] } => {
    const variant = resolveVariant(t.variant, preset);
    // Reduce Motion has already flattened the flight; a shape must not bring it back.
    const vm = reduceMotion ? undefined : variantMotion(variant);
    if (!t.theme && !vm) return { theme, motion: theme.motion };
    const key = JSON.stringify([t.theme ?? null, variant]);
    let resolved = themes.current.get(key);
    if (!resolved) {
      const merged = mergeTheme(theme, { ...(t.theme ?? {}), motion: { ...vm, ...t.theme?.motion } });
      resolved = reduceMotion ? { ...merged, motion: reducedMotion(merged.motion) } : merged;
      themes.current.set(key, resolved);
    }
    return { theme: resolved, motion: resolved.motion };
  };
  React.useEffect(() => themes.current.clear(), [theme, reduceMotion]);

  const grouped = new Map<Bucket, Toast[]>();
  let mostLive = 0;
  for (const t of toasts) {
    const b = bucketOf(t, position);
    const list = grouped.get(b);
    if (list) list.push(t);
    else grouped.set(b, [t]);
  }
  grouped.forEach((list) => {
    mostLive = Math.max(mostLive, list.filter(isLive).length);
  });
  React.useEffect(() => {
    if (expanded && mostLive < 2) collapse();
  }, [expanded, mostLive, collapse]);

  // Each toast's last place, so a leaving one exits from where it stood.
  const placedRef = React.useRef(new Map<string, Placed>());
  const placed = placedRef.current;
  const ids = new Set(toasts.map((t) => t.id));
  placed.forEach((_, id) => {
    if (!ids.has(id)) placed.delete(id);
  });

  return (
    <>
      <style href={STYLE_ID} precedence="default">
        {css}
      </style>
      <div
        className={cx('eht-root', containerClassName)}
        style={containerStyle}
        data-expo-hot-toast=""
        role={announce ? 'region' : undefined}
        aria-label={announce ? 'Notifications' : undefined}
        aria-live={announce ? 'polite' : 'off'}
      >
        {BUCKETS.map((bucket) => {
          const list = grouped.get(bucket);
          if (!list?.length) return null;
          const layout = stackLayout(bucket, offset);
          const anchoredTop = layout.anchor !== 'bottom';
          const stackGap = bucket.startsWith('banner') ? 0 : gap;
          // Front first: the newest toast, or the oldest with `reverseOrder`.
          const ordered = reverseOrder ? [...list].reverse() : list;
          const live = ordered.filter(isLive);
          const liveHeights = live.map((t) => heights.get(t.id) ?? 0);
          const collapsed = collapsible && !expanded;
          const expand = collapsed ? 0 : 1;
          live.forEach((t, index) => {
            const at = stackItem(index, liveHeights, stackGap, STACK_PEEK, expand);
            const tucked = collapsed && index > 0;
            placed.set(t.id, { y: at.y, scale: at.scale, height: tucked ? at.height : undefined, z: 200 - index * 2, tucked });
          });
          const tapToExpand = collapsed && live.length > 1 ? onStackTap : undefined;
          return (
            <div key={bucket} className="eht-stack" data-position={bucket} style={layout.style}>
              {ordered.map((t) => {
                const { theme: toastTheme, motion } = themeFor(t);
                // A leaving toast stays over the one that takes its place.
                const spot = placed.get(t.id) ?? { y: 0, scale: 1, z: 1, tucked: false };
                const at: Placed = isLive(t) ? spot : { ...spot, z: spot.z + 1 };
                const bar =
                  t.type === 'custom' ? (
                    <div style={{ pointerEvents: 'auto' }}>{resolveValue(t.message, t)}</div>
                  ) : children ? (
                    children(t)
                  ) : (
                    <ToastBar
                      toast={t}
                      theme={toastTheme}
                      preset={preset}
                      scheme={scheme}
                      icons={icons}
                      glass={glass}
                      onDismiss={onDismiss}
                      onPauseStart={startPause}
                      onPauseEnd={endPause}
                      atTop={anchoredTop}
                      paused={t.action?.countdown ? paused : false}
                      countdownEndsAt={t.action?.countdown ? countdownOf(t)?.endsAt : undefined}
                      countdownTotal={t.action?.countdown ? countdownOf(t)?.total : undefined}
                      panThreshold={panThreshold}
                      pauseOnHover={pauseOnHover}
                      announce={announce}
                      stackHeight={at.height}
                      onStackTap={tapToExpand}
                      inRegion
                    />
                  );
                const item = (
                  <ToastItem
                    key={t.id}
                    toast={t}
                    anchor={layout.anchor}
                    motion={motion}
                    justify={layout.justify}
                    render={bar}
                    placed={at}
                    measured={heights.has(t.id)}
                    onMeasure={onMeasure}
                    onHover={collapsible ? onHover : undefined}
                    onTouch={collapsible ? onTouch : undefined}
                  />
                );
                // The context is for a <ToastBar> drawn by a render prop; the built-in bar takes props.
                return children ? (
                  <ToastBarContext.Provider
                    key={t.id}
                    value={{ theme: toastTheme, preset, scheme, icons, glass, onDismiss, onPauseStart: startPause, onPauseEnd: endPause, atTop: anchoredTop, panThreshold, pauseOnHover, announce, stackHeight: at.height, onStackTap: tapToExpand, inRegion: true }}
                  >
                    {item}
                  </ToastBarContext.Provider>
                ) : (
                  item
                );
              })}
            </div>
          );
        })}
      </div>
    </>
  );
}

export { ACCENTS };

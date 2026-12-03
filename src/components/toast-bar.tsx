import * as React from 'react';
import { I18nManager, PixelRatio, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import Animated, { useSharedValue } from 'react-native-reanimated';
import type { SharedValue } from 'react-native-reanimated';
import { GestureDetector } from 'react-native-gesture-handler';
import type { DismissReason, SwipeDirection, Toast, ToastBlur, ToastSlot, ToastTheme, ToastType } from '../core/types';
import { resolveValue } from '../core/store';
import { defaultTheme, mergeTheme } from '../core/defaults';
import { resolvePreset, resolveVariant, variantMotion, variantTheme } from '../core/presets';
import type { ToasterPreset } from '../core/presets';
import { applyOwnProgress, progressValue } from '../core/progress';
import { STACK_PEEK } from '../core/stack-math';
import type { StackAnchor } from '../core/stack-math';
import { bolder, useBoldText } from '../utils/a11y';
import { withAlpha } from '../utils/color';
import { Avatar, Chevron, CountBadge, CountdownRing, ProgressBar, ProgressPercent, ProgressRing } from './parts';
import { toast as toastApi } from '../core/toast';
import { GlassSurface, GLASS_SUPPORTED } from './glass-surface';
import { ToastIcon, CloseIcon } from './icons';
import type { ToastIconKind } from './icons';
import { exitDurationFor, useToastMotion } from './toast-motion';
import { triggerSelectionHaptic } from '../utils/haptics';
import type { HeightsValue } from './toast-motion';

export { exitDurationFor };

/**
 * What the Toaster resolves for one toast, beyond the toast itself.
 *
 * One shape for both paths: the Toaster spreads it into the built-in bar and
 * provides it through `ToastBarContext` to a bar rendered by the `<Toaster>`
 * render prop, so the two cannot drift apart.
 */
export interface ToastBarContextValue {
  /** The Toaster theme with the toast's own `theme` already merged in. */
  theme: ToastTheme;
  reduceTransparency: boolean;
  reduceMotion: boolean;
  colorScheme?: 'light' | 'dark';
  atTop: boolean;
  reverseOrder: boolean;
  panThreshold: number;
  onDismiss: (id: string, reason: DismissReason) => void;
  onPressIn: () => void;
  onPressOut: () => void;
  /** Which edge the toast's stack hangs from. Default: from `atTop`. */
  anchor?: StackAnchor;
  /** Place among the live toasts of its stack, 0 at the front; -1 while it leaves. Default 0. */
  index?: number;
  /** Ids of the live toasts in front of this one, front first. */
  aheadIds?: readonly string[];
  /** False for a toast tucked behind the front of a collapsed stack. Default true. */
  expanded?: boolean;
  /** Natural heights of the Toaster's toasts, by id; written by each bar. */
  heights?: HeightsValue;
  /** 0 for a collapsed stack, 1 for a fanned-out one. */
  expand?: SharedValue<number>;
  /** Gap between fanned-out toasts, and how far tucked ones peek, in px. */
  gap?: number;
  peek?: number;
  /** Absolute placement at the anchor inset. Absent: the bar lays out in place. */
  frame?: StyleProp<ViewStyle>;
  zIndex?: number;
  /**
   * A tap on the toast. Returns true when it fanned a collapsed stack out, in
   * which case the tap does nothing else.
   */
  onStackPress?: () => boolean;
  /** Whether dragging past the dismiss threshold ticks a haptic. */
  selectionHaptics?: boolean;
  /** The Toaster's preset, which picks the shape of `variant: 'auto'` toasts. */
  preset?: Exclude<ToasterPreset, 'auto'>;
  /** The Toaster's icon set, used for any type whose toast names no icon. */
  icons?: ToastIcons;
  /** True while the Toaster's timers are paused, for the Undo countdown. */
  paused?: boolean;
  /** Whether screen readers hear the toast; the Toaster's `announce`. */
  announce?: boolean;
  /**
   * When the toast's timer runs out, and the whole time it was given, as the
   * Toaster's timers measure them, for the Undo countdown.
   */
  countdownEndsAt?: number;
  countdownTotal?: number;
  /** Extra top or bottom padding for a banner against the screen edge: the safe-area inset. */
  edgeInset?: number;
  /** The Toaster's blur view, for platforms without glass or frost. */
  blur?: ToastBlur;
}

/** Icons for each type, and the close button, replacing the built-in glyphs. */
export type ToastIcons = Partial<Record<Exclude<ToastType, 'custom'> | 'close', React.ReactNode>>;

/**
 * Provided per toast by the Toaster. Lets `<ToastBar toast={t} />` inside the
 * Toaster's render prop work with no other props, as in react-hot-toast.
 */
export const ToastBarContext = React.createContext<ToastBarContextValue | null>(null);

/**
 * Every prop except `toast` is optional. An explicit prop wins over the
 * Toaster's value from context, which wins over the standalone default.
 */
export interface ToastBarProps {
  toast: Toast;
  /** Default: the Toaster's theme for this toast, else `defaultTheme`. */
  theme?: ToastTheme;
  /** True when the user has Reduce Transparency on. Forces the opaque surface. */
  reduceTransparency?: boolean;
  /** Forces the glass appearance to match tokens forced by the Toaster. */
  colorScheme?: 'light' | 'dark';
  /**
   * True when the user has Reduce Motion on. The built-in icon then renders in
   * its final state: no pop, no draw-in.
   */
  reduceMotion?: boolean;
  /**
   * True when the stack is anchored to the top; flips the travel direction.
   * Default: from `toast.resolvedPosition`.
   */
  atTop?: boolean;
  /** Default false. */
  reverseOrder?: boolean;
  /**
   * Fired with the reason whenever the toast is dismissed. Default: dismisses
   * this toast in its Toaster.
   */
  onDismiss?: (id: string, reason: DismissReason) => void;
  /** Press handlers pause and resume the Toaster's timers. Default: no-ops. */
  onPressIn?: () => void;
  onPressOut?: () => void;
  /** Drag-to-dismiss threshold in px. 0 disables the gesture. Default 72. */
  panThreshold?: number;
  /** Set by the Toaster: see `ToastBarContextValue`. */
  anchor?: StackAnchor;
  index?: number;
  aheadIds?: readonly string[];
  expanded?: boolean;
  heights?: HeightsValue;
  expand?: SharedValue<number>;
  gap?: number;
  peek?: number;
  frame?: StyleProp<ViewStyle>;
  zIndex?: number;
  onStackPress?: () => boolean;
  selectionHaptics?: boolean;
  /** Default: the Toaster's, else the platform's (`material` on Android, `glass` elsewhere). */
  preset?: Exclude<ToasterPreset, 'auto'>;
  /** Default: the Toaster's icon set. */
  icons?: ToastIcons;
  /** Default: the Toaster's blur view. */
  blur?: ToastBlur;
  /** True while the Toaster's timers are paused. Default: the Toaster's. */
  paused?: boolean;
  /** Whether screen readers hear the toast. Default: the Toaster's, else true. */
  announce?: boolean;
  /** When the toast times out, for the Undo countdown. Default: the Toaster's. */
  countdownEndsAt?: number;
  /** The whole time the toast was given, for the Undo countdown. Default: the Toaster's. */
  countdownTotal?: number;
  /** Extra padding against the screen edge, for a banner. Default: the Toaster's. */
  edgeInset?: number;
  children?: (props: {
    icon: React.ReactNode;
    message: React.ReactNode;
    /** The `description` option, or undefined. */
    description?: React.ReactNode;
  }) => React.ReactNode;
}

const noop = () => {};

/** A HUD is at least this wide, as a system HUD is, whatever its label. */
const HUD_MIN_WIDTH = 176;

const NO_AHEAD: readonly string[] = [];

export const ToastBar = React.memo(function ToastBar({
  toast,
  theme: themeProp,
  reduceTransparency: reduceTransparencyProp,
  colorScheme: colorSchemeProp,
  reduceMotion: reduceMotionProp,
  atTop: atTopProp,
  reverseOrder: reverseOrderProp,
  onDismiss: onDismissProp,
  onPressIn: onPressInProp,
  onPressOut: onPressOutProp,
  panThreshold: panThresholdProp,
  anchor: anchorProp,
  index: indexProp,
  aheadIds: aheadIdsProp,
  expanded: expandedProp,
  heights: heightsProp,
  expand: expandProp,
  gap: gapProp,
  peek: peekProp,
  frame: frameProp,
  zIndex: zIndexProp,
  onStackPress: onStackPressProp,
  selectionHaptics: selectionHapticsProp,
  preset: presetProp,
  icons: iconsProp,
  blur: blurProp,
  paused: pausedProp,
  announce: announceProp,
  countdownEndsAt: countdownEndsAtProp,
  countdownTotal: countdownTotalProp,
  edgeInset: edgeInsetProp,
  children,
}: ToastBarProps) {
  const slot = React.useContext(ToastBarContext);

  // The shape: a toast asking for 'auto' takes the preset's (a pill, or a
  // Material snackbar), and each shape lays its own tokens and motion over the
  // Toaster's theme.
  const preset = presetProp ?? slot?.preset ?? resolvePreset('auto');
  const variant = resolveVariant(toast.variant, preset);
  const toasterTheme = themeProp ?? slot?.theme ?? defaultTheme;
  const reduceMotion = reduceMotionProp ?? slot?.reduceMotion ?? false;
  const baseTheme = React.useMemo(() => {
    const tokens = variantTheme(variant);
    // Reduce Motion has already zeroed travel and scale; a shape must not
    // bring them back.
    const motion = reduceMotion ? undefined : variantMotion(variant);
    return tokens || motion ? mergeTheme(toasterTheme, { ...tokens, motion }) : toasterTheme;
  }, [toasterTheme, variant, reduceMotion]);
  const icons = iconsProp ?? slot?.icons;
  const blur = blurProp ?? slot?.blur;
  const paused = pausedProp ?? slot?.paused ?? false;
  const announce = announceProp ?? slot?.announce ?? true;
  const countdownEndsAt = countdownEndsAtProp ?? slot?.countdownEndsAt;
  const countdownTotal = countdownTotalProp ?? slot?.countdownTotal;
  const edgeInset = edgeInsetProp ?? slot?.edgeInset ?? 0;
  const unstyled = toast.unstyled === true;
  const boldText = useBoldText();
  // At large text sizes three lines hold about 45 characters before the
  // ellipsis; the message gets room to say what it says, as iOS's own alerts do.
  const fontScale = typeof PixelRatio.getFontScale === 'function' ? PixelRatio.getFontScale() : 1;
  const roomy = fontScale > 1.3;
  // `richColors` recolours success and error toasts by outcome: the surface,
  // its border and the text take the outcome palette, and glass takes a tint.
  const rich =
    toast.richColors &&
    (toast.type === 'success' || toast.type === 'error' || toast.type === 'info' || toast.type === 'warning')
      ? baseTheme.rich[toast.type]
      : undefined;
  const theme = React.useMemo(
    () =>
      rich
        ? {
            ...baseTheme,
            fallbackBackground: rich.background,
            border: rich.border,
            color: rich.color,
            descriptionColor: rich.color,
          }
        : baseTheme,
    [baseTheme, rich],
  );
  const glassConfig = typeof toast.glass === 'object' ? toast.glass : undefined;
  // The island is black in either appearance, like the Dynamic Island, so it
  // never draws glass.
  const glass =
    variant === 'island'
      ? false
      : rich && toast.glass !== false
        ? { ...glassConfig, tintColor: glassConfig?.tintColor ?? rich.tint }
        : toast.glass;
  const reduceTransparency = reduceTransparencyProp ?? slot?.reduceTransparency ?? false;
  // Liquid Glass cannot fade: UIKit drops the effect at an opacity near zero
  // and never puts it back, so it dematerializes instead. Every other surface,
  // frosted on the web or opaque, fades with the content. Without that, the
  // text left first and an empty pill shrank away for the rest of the exit.
  const onLiquidGlass =
    GLASS_SUPPORTED &&
    glass !== false &&
    !(typeof glass === 'object' && glass.style === 'none') &&
    !reduceTransparency;
  const colorScheme = colorSchemeProp ?? slot?.colorScheme;
  const atTop = atTopProp ?? slot?.atTop ?? toast.resolvedPosition.startsWith('top');
  const reverseOrder = reverseOrderProp ?? slot?.reverseOrder ?? false;
  const panThreshold = panThresholdProp ?? slot?.panThreshold ?? 72;
  const onPressIn = onPressInProp ?? slot?.onPressIn ?? noop;
  const onPressOut = onPressOutProp ?? slot?.onPressOut ?? noop;
  const anchor: StackAnchor = anchorProp ?? slot?.anchor ?? (atTop ? 'top' : 'bottom');
  const index = indexProp ?? slot?.index ?? 0;
  const aheadIds = aheadIdsProp ?? slot?.aheadIds ?? NO_AHEAD;
  const stackExpanded = expandedProp ?? slot?.expanded ?? true;
  const gap = gapProp ?? slot?.gap ?? 14;
  const peek = peekProp ?? slot?.peek ?? STACK_PEEK;
  const frame = frameProp ?? slot?.frame;
  const zIndex = zIndexProp ?? slot?.zIndex;
  const onStackPress = onStackPressProp ?? slot?.onStackPress;
  const selectionHaptics = (selectionHapticsProp ?? slot?.selectionHaptics ?? false) && toast.haptics !== false;
  // A bar rendered outside a Toaster has no stack: it keeps its own record and
  // stays fanned out.
  const ownHeights = useSharedValue<Record<string, number>>({});
  const ownExpand = useSharedValue(1);
  const heights = heightsProp ?? slot?.heights ?? ownHeights;
  const expand = expandProp ?? slot?.expand ?? ownExpand;
  const onDismiss =
    onDismissProp ??
    slot?.onDismiss ??
    ((id: string, reason: DismissReason) => toastApi.dismiss(id, toast.toasterId, reason));

  const { motion } = theme;

  // Toward the anchored edge: up for a top toast, down for a bottom one.
  const edgeSign = atTop ? -1 : 1;
  // Which way a swipe may dismiss. By default: sideways toward the reading
  // end (right, or left in a right-to-left layout), and toward the toast's own
  // edge.
  const dismissible = toast.dismissible !== false;
  // A Material snackbar is swiped sideways, either way, as Material 3 has it;
  // everything else toward its edge, and toward the end of the line.
  const directions: SwipeDirection[] =
    toast.swipeDirections ??
    (variant === 'snackbar' ? ['left', 'right'] : [I18nManager.isRTL ? 'left' : 'right', atTop ? 'up' : 'down']);
  const allowRight = directions.includes('right');
  const allowLeft = directions.includes('left');
  const allowEdge = directions.includes(atTop ? 'up' : 'down');
  const allowAway = directions.includes(atTop ? 'down' : 'up');

  // A toast pushed out of the visible slots by newer ones leaves like a
  // dismissed one, and enters again when it returns.
  const isVisible = toast.visible && !toast.queued;

  // Each wrapper is full width, so the toast's own horizontal alignment has to
  // follow its position. Always centring it put top-left and top-right toasts in
  // the middle of the screen.
  const placement = toast.position ?? toast.resolvedPosition;
  const align = placement.endsWith('left')
    ? 'flex-start'
    : placement.endsWith('right')
      ? 'flex-end'
      : 'center';

  const originX = align === 'flex-start' ? 'left' : align === 'flex-end' ? 'right' : 'center';

  // The dismissal goes through a ref because the Toaster passes a new
  // `onDismiss` on every render.
  const onDismissRef = React.useRef(onDismiss);
  React.useLayoutEffect(() => {
    onDismissRef.current = onDismiss;
  });
  const toastId = toast.id;
  const swipeAway = React.useCallback(() => {
    onDismissRef.current(toastId, 'swipe');
  }, [toastId]);
  const tick = React.useCallback(() => {
    triggerSelectionHaptic();
  }, []);

  const hidden = index > 0 && !stackExpanded;
  const motionState = useToastMotion({
    id: toastId,
    isVisible,
    motion,
    anchor,
    reverseOrder,
    reduceMotion,
    index,
    aheadIds,
    heights,
    expand,
    gap,
    peek,
    hidden,
    panThreshold,
    dismissible,
    allowRight,
    allowLeft,
    allowEdge,
    allowAway,
    edgeSign,
    onSwipe: swipeAway,
    onThreshold: selectionHaptics ? tick : undefined,
  });
  const { contentSettled, tuckSettled, popIcon } = motionState;

  const toastType = toast.type;
  React.useEffect(() => popIcon(toastType), [popIcon, toastType]);

  // A per-toast `style.borderRadius` wins over the token, same as for the
  // wrapper it is applied to.
  const surfaceRadius =
    (StyleSheet.flatten(toast.style)?.borderRadius as number | undefined) ??
    // Grown down out of the Dynamic Island, the island takes the expanded
    // island's corners rather than a pill's.
    (variant === 'island' && edgeInset > 0 ? 36 : theme.radius);

  const message = resolveValue(toast.message, toast);
  const description = toast.description;
  // What a grouped toast reads aloud: the message, then the description.
  const spokenText =
    [
      extractText(message),
      description == null ? undefined : extractText(description),
      // The ×3 badge is for the eye; the grouped toast reads the count.
      toast.count && toast.count > 1 ? `${toast.count} times` : undefined,
    ]
      .filter(Boolean)
      .join('. ') || undefined;
  const iconKind = toast.type as ToastIconKind;

  // Per-part styles and class names. A class name rides on `className`, which
  // NativeWind and Uniwind read on React Native components; without one of
  // them it is ignored.
  const slotStyle = (part: ToastSlot): StyleProp<ViewStyle & TextStyle> => toast.styles?.[part];
  const slotClass = (part: ToastSlot): object | null => {
    const className = toast.classNames?.[part];
    return className ? { className } : null;
  };

  // Text weight follows Bold Text, as system text does.
  const titleWeight = boldText ? bolder(theme.fontWeight) : theme.fontWeight;
  const actionWeight = boldText ? '800' : '600';

  // A function icon receives the resolved toast, same as a function message.
  // Resolving only the message and passing the raw icon through would render
  // an invalid element type the moment anyone passed a function.
  const resolvedIcon =
    toast.icon === undefined ? undefined : resolveValue(toast.icon, toast);
  // The Toaster's icon set stands in for the built-in glyph of its type.
  const setIcon = toast.type === 'custom' ? undefined : icons?.[toast.type];

  // Progress: the toast's own value is written to the shared value the bar and
  // ring read; `toast.progress()` writes to it directly and skips React.
  const hasProgress = toast.progress !== undefined;
  const progress = hasProgress ? progressValue(toast.id) : undefined;
  const ownProgress = toast.progress;
  React.useEffect(() => {
    if (ownProgress !== undefined) applyOwnProgress(toastId, ownProgress);
  }, [ownProgress, toastId]);
  const ring = hasProgress && toast.progressStyle === 'ring';
  const steps = toast.progressSegments !== undefined;

  // A blank toast with no icon draws no icon slot at all. An empty slot still
  // took the row gap, so plain toasts sat off-centre in their pill.
  const hasGlyph =
    iconKind === 'success' ||
    iconKind === 'error' ||
    iconKind === 'loading' ||
    iconKind === 'info' ||
    iconKind === 'warning';
  // A progress bar says "working" already; a spinner beside it would repeat it.
  const hideSpinner = hasProgress && !ring && iconKind === 'loading';
  const iconSize = theme.iconSize;
  const glyph =
    resolvedIcon ??
    setIcon ??
    (hideSpinner ? null : (
      <ToastIcon
        kind={iconKind}
        size={iconSize}
        theme={theme}
        iconTheme={toast.iconTheme}
        reduceMotion={reduceMotion}
      />
    ));
  const accent = toast.iconTheme?.primary ?? (rich ? rich.color : theme.actionColor);
  // `icon: null` hides the icon, glyph included, as in react-hot-toast.
  const showIcon = !(toast.icon === null || (resolvedIcon == null && setIcon == null && (!hasGlyph || hideSpinner)));
  const defaultIcon = toast.avatar !== undefined ? (
    <Avatar avatar={toast.avatar} size={variant === 'card' ? 40 : 28} style={slotStyle('avatar') as StyleProp<ViewStyle>} />
  ) : ring ? (
    <ProgressRing
      progress={progress!}
      size={iconSize + 4}
      color={accent}
      trackColor={withAlpha(theme.color, 0.16)}
      reduceMotion={reduceMotion}
    />
  ) : !showIcon ? null : (
    <Animated.View
      style={[styles.icon, toast.iconStyle, slotStyle('icon') as StyleProp<ViewStyle>, motionState.iconStyle]}
      {...slotClass('icon')}
    >
      {glyph}
    </Animated.View>
  );

  // Android's default tap dismisses a toast, except one still in progress: a
  // stray tap would hide an upload that is still running.
  const tapToDismiss = dismissible && (toast.dismissOnTap ?? (Platform.OS === 'android' && !hasProgress));
  const closeable = dismissible && (toast.closeButton ?? toast.closeable ?? false);
  const expandable = toast.expandable;
  const [expanded, setExpanded] = React.useState(expandable?.defaultExpanded ?? false);
  // An open toast holds the queue, so the details stay as long as they are
  // being read. Closing it, or the toast leaving while open, lets the timers
  // run again.
  const pauseRef = React.useRef({ onPressIn, onPressOut });
  pauseRef.current = { onPressIn, onPressOut };
  React.useEffect(() => {
    if (!expanded) return undefined;
    pauseRef.current.onPressIn();
    return () => pauseRef.current.onPressOut();
  }, [expanded]);
  // A press holds the queue once, and lets go if the toast unmounts before
  // the finger lifts; otherwise the hold would outlive the toast.
  const pressed = React.useRef(false);
  const handlePressIn = React.useCallback(() => {
    if (pressed.current) return;
    pressed.current = true;
    motionState.pressIn();
    pauseRef.current.onPressIn();
  }, [motionState.pressIn]);
  const handlePressOut = React.useCallback(() => {
    if (!pressed.current) return;
    pressed.current = false;
    motionState.pressOut();
    pauseRef.current.onPressOut();
  }, [motionState.pressOut]);
  React.useEffect(() => handlePressOut, [handlePressOut]);
  const hasButtons = closeable || toast.action !== undefined || toast.cancel !== undefined || expandable !== undefined;
  // Errors interrupt; everything else queues politely. This is the one place
  // the flag actually reaches Android, which has real live regions.
  const assertive = toast.important ?? toast.type === 'error';
  const hud = variant === 'hud';

  const messageText = (
    <Text
      style={[
        styles.message,
        // A class on the title takes the place of the token text styles: in
        // React Native an inline style beats a class, so keeping them would
        // silently override text-xl or font-bold. `style` still wins.
        toast.classNames?.title
          ? null
          : {
              color: theme.color,
              fontSize: theme.fontSize,
              lineHeight: theme.lineHeight,
              fontWeight: titleWeight,
              fontFamily: theme.fontFamily,
            },
        hud && styles.centered,
        // In a HUD the text spans the HUD rather than hugging its own measured
        // width: on Android the measurement came out a few dp narrower than the
        // drawn line (117 for a 120dp line), so "Added to Library" broke onto
        // a second line the box had no room for and showed "Added to".
        hud && styles.hudText,
        toast.textStyle,
        slotStyle('title') as StyleProp<TextStyle>,
      ]}
      {...slotClass('title')}
      numberOfLines={roomy ? Math.max(theme.maxLines, 6) : theme.maxLines}
      // Android's default "highQuality" break strategy can measure a line a
      // fraction narrower than it draws it, so the last word wraps onto a line
      // the measured height has no room for (a HUD showed "Added to").
      textBreakStrategy="simple"
      // Ungrouped toasts read the message on its own, so a custom label
      // belongs here instead of on the container.
      accessibilityLabel={hasButtons ? toast.accessibilityLabel : undefined}
      maxFontSizeMultiplier={theme.maxFontSizeMultiplier ?? undefined}
    >
      {message}
    </Text>
  );

  const muted = withAlpha(theme.color, 0.55);
  // The title line: the message, a repeat count, and a time or step label.
  const titleLine =
    (toast.count ?? 1) > 1 || toast.timestamp !== undefined || hasProgress ? (
      <View style={[styles.titleLine, hud && styles.centeredRow, hasProgress && !hud && styles.stretch]}>
        {messageText}
        {(toast.count ?? 1) > 1 ? (
          <CountBadge
            count={toast.count!}
            color={theme.color}
            background={withAlpha(theme.color, 0.12)}
            style={slotStyle('badge') as StyleProp<ViewStyle>}
          />
        ) : null}
        {toast.timestamp !== undefined ? (
          <Text
            style={[styles.timestamp, { color: muted, fontFamily: theme.descriptionFontFamily ?? theme.fontFamily }, slotStyle('timestamp') as StyleProp<TextStyle>]}
            {...slotClass('timestamp')}
            maxFontSizeMultiplier={theme.maxFontSizeMultiplier ?? undefined}
          >
            {toast.timestamp}
          </Text>
        ) : null}
        {hasProgress && !hud && !steps ? (
          // At the line's trailing edge, so the number never jostles the title.
          // Steps have their own label, and no percentage to give.
          <ProgressPercent progress={progress!} style={[styles.timestamp, styles.trailing, { color: muted, fontSize: theme.descriptionFontSize }]} />
        ) : null}
      </View>
    ) : (
      messageText
    );

  const descriptionNode =
    description == null ? null : typeof description === 'string' || typeof description === 'number' ? (
      <Text
        style={[
          toast.classNames?.description
            ? null
            : {
                color: theme.descriptionColor,
                fontSize: theme.descriptionFontSize,
                lineHeight: theme.descriptionLineHeight,
                fontFamily: theme.descriptionFontFamily ?? theme.fontFamily,
              },
          hud && styles.centered,
          slotStyle('description') as StyleProp<TextStyle>,
        ]}
        {...slotClass('description')}
        numberOfLines={roomy ? Math.max(theme.descriptionMaxLines, 6) : theme.descriptionMaxLines}
        textBreakStrategy="simple"
        maxFontSizeMultiplier={theme.maxFontSizeMultiplier ?? undefined}
      >
        {description}
      </Text>
    ) : (
      description
    );

  // The progress bar sits under the text as a rounded inset track, inside the
  // toast's shape, rather than as a strip pinned to its bottom edge.
  const inlineBar =
    hasProgress && !ring ? (
      <ProgressBar
        inline
        progress={progress!}
        color={accent}
        trackColor={withAlpha(theme.color, 0.14)}
        segments={toast.progressSegments}
        reduceMotion={reduceMotion}
        style={[styles.inlineBar, slotStyle('progressTrack') as StyleProp<ViewStyle>]}
        barStyle={slotStyle('progressBar') as StyleProp<ViewStyle>}
      />
    ) : null;

  const texts =
    descriptionNode == null && titleLine === messageText && inlineBar == null ? (
      // A message alone still takes the free space of a full-width toast, so
      // "Conversation deleted … Undo" puts Undo at the trailing edge.
      theme.fill && !hud ? <View style={[styles.texts, styles.grow]}>{messageText}</View> : messageText
    ) : (
      <View
        style={[
          styles.texts,
          hud && styles.centeredColumn,
          hud && styles.stretch,
          // A full-width toast (a snackbar, a banner, a card) gives its text
          // the free space, so the buttons sit at the trailing edge.
          theme.fill && !hud && styles.grow,
          // A bar needs some length to read as progress.
          inlineBar != null && !hud && styles.withBar,
        ]}
      >
        {titleLine}
        {descriptionNode}
        {inlineBar}
      </View>
    );

  const button = (
    kind: 'action' | 'cancel',
    spec: NonNullable<Toast['action']>,
  ) => (
    <Pressable
      key={kind}
      onPress={() => {
        spec.onPress();
        // Dismiss after the handler, not before: an Undo that reverses state
        // should leave before the toast does, so the queue never shows a
        // message describing something that no longer happened.
        onDismiss(toast.id, 'action' as DismissReason);
      }}
      // With the pill's 32pt, a 44pt target or more, as Apple asks.
      hitSlop={8}
      accessibilityRole="button"
      accessibilityLabel={spec.label}
      style={({ pressed }) => [
        styles.action,
        { paddingHorizontal: theme.actionPaddingHorizontal },
        // A soft tonal pill, so the action reads as a button at a glance. The
        // Material snackbar keeps Material's text button.
        variant !== 'snackbar' && styles.actionTonal,
        variant !== 'snackbar' && {
          backgroundColor: kind === 'cancel' ? withAlpha(theme.color, 0.08) : withAlpha(spec.color ?? theme.actionColor, 0.14),
        },
        variant === 'snackbar' && kind === 'cancel' && { backgroundColor: withAlpha(theme.color, 0.08) },
        pressed && styles.actionPressed,
        slotStyle(kind) as StyleProp<ViewStyle>,
      ]}
      {...slotClass(kind)}
    >
      <View style={styles.actionInner}>
        {kind === 'action' && spec.countdown && Number.isFinite(toast.duration) ? (
          <CountdownRing
            // From the Toaster's own timers: measured from when the toast was
            // created, a toast that waited in the queue started half drained.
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
        <Text
          maxFontSizeMultiplier={theme.maxFontSizeMultiplier ?? undefined}
          style={[
            styles.actionLabel as TextStyle,
            {
              color: kind === 'cancel' ? theme.color : (spec.color ?? theme.actionColor),
              fontSize: theme.fontSize,
              fontWeight: kind === 'cancel' ? titleWeight : actionWeight,
              fontFamily: theme.actionFontFamily ?? theme.fontFamily,
            },
            slotStyle(kind === 'cancel' ? 'cancelLabel' : 'actionLabel') as StyleProp<TextStyle>,
          ]}
          {...slotClass(kind === 'cancel' ? 'cancelLabel' : 'actionLabel')}
        >
          {spec.label}
        </Text>
      </View>
    </Pressable>
  );

  const toggle = expandable ? (
    <Pressable
      key="expand"
      onPress={() => setExpanded((open) => !open)}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityState={{ expanded }}
      accessibilityLabel={expandable.label ?? (expanded ? 'Hide details' : 'Show details')}
      style={({ pressed }) => [styles.close, { backgroundColor: theme.closeButtonBackground }, pressed && styles.closePressed]}
    >
      <Chevron open={expanded} color={theme.color} />
    </Pressable>
  ) : null;

  const close = closeable ? (
    <Pressable
      key="close"
      onPress={() => onDismiss(toast.id, 'close')}
      // 28pt is the smallest comfortable target; below that the button is
      // technically hittable and practically unusable.
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel="Dismiss"
      style={({ pressed }) => [
        styles.close,
        // A backdrop is what makes a 14pt glyph legible on a moving,
        // translucent material; without it the cross reads as a smudge.
        { backgroundColor: theme.closeButtonBackground },
        pressed && styles.closePressed,
        slotStyle('closeButton') as StyleProp<ViewStyle>,
      ]}
      {...slotClass('closeButton')}
    >
      {icons?.close ?? <CloseIcon size={15} color={toast.closeButtonColor ?? theme.color} />}
    </Pressable>
  ) : null;

  const buttons = [
    toggle,
    toast.cancel ? button('cancel', toast.cancel) : null,
    toast.action ? button('action', toast.action) : null,
    close,
  ];

  const row = hud ? (
    // A HUD stacks: the icon above the text, and any buttons under both.
    <View style={[styles.hud, { minWidth: HUD_MIN_WIDTH - theme.paddingHorizontal * 2 }, slotStyle('content') as StyleProp<ViewStyle>]} {...slotClass('content')}>
      {defaultIcon}
      {texts}
      {buttons.some(Boolean) ? <View style={styles.hudButtons}>{buttons}</View> : null}
    </View>
  ) : (
    <View style={[styles.row, slotStyle('content') as StyleProp<ViewStyle>]} {...slotClass('content')}>
      {defaultIcon}
      {texts}
      {buttons}
    </View>
  );

  const expandedContent =
    expandable && expanded ? (
      <View
        style={[styles.expanded, { borderTopColor: withAlpha(theme.color, 0.12) }, slotStyle('expanded') as StyleProp<ViewStyle>]}
        {...slotClass('expanded')}
      >
        {typeof expandable.content === 'string' ? (
          <Text
            style={{ color: theme.descriptionColor, fontSize: theme.descriptionFontSize, lineHeight: theme.descriptionLineHeight, fontFamily: theme.descriptionFontFamily ?? theme.fontFamily }}
            maxFontSizeMultiplier={theme.maxFontSizeMultiplier ?? undefined}
          >
            {expandable.content}
          </Text>
        ) : (
          expandable.content
        )}
      </View>
    ) : null;

  const builtIn = expandable ? (
    <View style={styles.column}>
      {row}
      {expandedContent}
    </View>
  ) : (
    row
  );

  const content = children ? children({ icon: defaultIcon, message, description }) : builtIn;


  // A tap on a collapsed stack fans it out and does nothing else.
  const onPress =
    toast.onPress || tapToDismiss || onStackPress
      ? () => {
          if (onStackPress?.()) return;
          if (toast.onPress) {
            // A notification that opens something leaves once it has.
            toast.onPress();
            onDismiss(toast.id, 'tap');
          } else if (tapToDismiss) {
            onDismiss(toast.id, 'tap');
          }
        }
      : undefined;

  const surface = (
    <GlassSurface
      theme={theme}
      glass={glass}
      blur={blur}
      // The material carries its own corner radius. expo-glass-effect
      // reads `borderRadius` off the GlassView itself to configure
      // UIKit's corner shape; clipping a square glass view with a
      // rounded `overflow: hidden` parent instead cuts off the rim
      // highlight at every corner and stops neighbouring toasts in a
      // GlassContainer from merging.
      radius={surfaceRadius}
      // Must be threaded down from the Toaster. Without it the
      // Reduce Transparency rung is unreachable through the public
      // API, and a user who asked for no transparency still gets
      // glass — which is the exact failure the ladder exists to
      // prevent.
      reduceTransparency={reduceTransparency}
      // Glass cannot fade, so it materializes and dematerializes on
      // the same clock as everything else.
      visible={isVisible}
      colorScheme={colorScheme}
      enterDuration={motion.enter}
      exitDuration={motionState.exitMsFor()}
      style={StyleSheet.absoluteFill}
    />
  );

  // The surface hangs from the anchored edge at the stack's height for this
  // toast, which may be taller or shorter than the toast itself.
  const layer = (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.layer,
        anchor === 'bottom' ? styles.layerBottom : styles.layerTop,
        motionState.layerStyle,
        // Off Liquid Glass, the surface takes the content's fade, handed back
        // once settled for the same reason as the content's.
        onLiquidGlass || contentSettled ? null : motionState.contentStyle,
      ]}
    >
      {surface}
    </Animated.View>
  );

  return (
    <GestureDetector gesture={motionState.pan}>
      <Animated.View
        style={[
          frame ?? styles.wrapper,
          { alignItems: align, transformOrigin: `${originX} ${anchor === 'bottom' ? 'bottom' : 'top'}` },
          // The front toast draws over the ones tucked behind it.
          zIndex === undefined ? null : { zIndex },
          motionState.transformStyle,
        ]}
      >
        <Pressable
          onPressIn={handlePressIn}
          onPressOut={handlePressOut}
          onPress={onPress}
          accessibilityLiveRegion={!announce ? 'none' : assertive ? 'assertive' : 'polite'}
          // One accessibility element reads the toast as a single alert, but
          // on iOS it also hides everything inside it: VoiceOver could not
          // reach an Undo or close button. Toasts with buttons stay
          // ungrouped, so the message and each button are reachable.
          accessible={!hasButtons}
          accessibilityRole={hasButtons ? undefined : 'alert'}
          accessibilityLabel={hasButtons ? undefined : (toast.accessibilityLabel ?? spokenText)}
          accessibilityHint={
            // What happens, not how: VoiceOver already says how to activate.
            toast.onPress ? 'Opens the message' : tapToDismiss && !hasButtons ? 'Dismisses the message' : undefined
          }
          style={[styles.pressable, { alignItems: align }]}
          // The natural height: nothing above this view clamps it.
          onLayout={(event) => motionState.measure(event.nativeEvent.layout.height)}
        >
          <View
            style={[
              styles.surfaceWrap,
              // Unstyled leaves the padding and corners out altogether rather
              // than zeroing them, so classes on the toast can set them.
              unstyled
                ? { maxWidth: theme.maxWidth, gap: theme.gap }
                : {
                    borderRadius: surfaceRadius,
                    // iOS renders a continuous corner curve as one smooth arc
                    // across adjoining corners; a plain borderRadius leaves a
                    // visible crease where they meet.
                    borderCurve: 'continuous',
                    paddingVertical: theme.paddingVertical,
                    paddingHorizontal: theme.paddingHorizontal,
                    maxWidth: theme.maxWidth,
                    gap: theme.gap,
                  },
              // A snackbar, banner or card stretches to the stack's width.
              theme.fill && styles.fill,
              // A banner reaches under the status bar or home indicator.
              !unstyled && edgeInset > 0 && (atTop ? { paddingTop: theme.paddingVertical + edgeInset } : { paddingBottom: theme.paddingVertical + edgeInset }),
              // Applied last so a consumer's `style` can override any token,
              // which is the precedence the store's merge already assumes.
              toast.style,
              slotStyle('toast') as StyleProp<ViewStyle>,
            ]}
            {...slotClass('toast')}
          >
            {unstyled ? null : layer}
            <Animated.View
              style={[styles.content, contentSettled ? null : motionState.contentStyle, tuckSettled && styles.tucked]}
              importantForAccessibility={hidden ? 'no-hide-descendants' : undefined}
              accessibilityElementsHidden={hidden}
            >
              {content}
            </Animated.View>
          </View>
        </Pressable>
      </Animated.View>
    </GestureDetector>
  );
});

/** Best-effort label extraction so iOS has something to announce. */
function extractText(node: React.ReactNode): string | undefined {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) {
    const parts = node.map(extractText).filter(Boolean);
    return parts.length > 0 ? parts.join(' ') : undefined;
  }
  return undefined;
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
    alignItems: 'center',
  },
  pressable: {
    width: '100%',
    alignItems: 'center',
  },
  surfaceWrap: {
    // Hugs its content, up to `maxWidth`, like react-hot-toast's pill. At full
    // width a two-word toast was a 340pt bar with the text pushed to one end.
    flexShrink: 1,
    // No `overflow: hidden`. Both rungs of GlassSurface round themselves, and
    // clipping here would cut the glass rim and any GlassContainer merge.
    flexDirection: 'row',
    alignItems: 'center',
  },
  // The surface hangs from the anchored edge; its height is animated.
  layer: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  layerTop: {
    top: 0,
  },
  layerBottom: {
    bottom: 0,
  },
  content: {
    flexShrink: 1,
    flexDirection: 'row',
    alignItems: 'center',
  },
  fill: {
    width: '100%',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    // Lets a long message wrap at the surface's maxWidth instead of pushing
    // the close and action buttons out of the toast.
    flexShrink: 1,
  },
  // Exists so `iconStyle` has something to attach to. Without this wrapper the
  // resolved style had nowhere to land and was silently discarded.
  icon: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Behind the front toast of a collapsed stack: the surface's edge shows, its
  // content does not.
  tucked: {
    opacity: 0,
  },
  // Message and description, stacked. Shrinks like the message does.
  texts: {
    flexShrink: 1,
    gap: 2,
  },
  message: {
    // Shrinks (wraps) rather than grows. A `flexGrow` here makes Yoga fill the
    // whole available width in an at-most layout, which defeated the hugging
    // surface and turned every toast into a full-width bar.
    flexShrink: 1,
  },
  close: {
    width: 30,
    height: 30,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 15,
    // Never allow the row to squeeze the target away.
    flexShrink: 0,
    marginLeft: 2,
  },
  closePressed: {
    opacity: 0.5,
  },
  action: {
    flexShrink: 0,
    justifyContent: 'center',
    minHeight: 32,
    paddingVertical: 4,
    // A pill rather than a rectangle: an Undo button in the corner of a
    // translucent bar should read as part of the material, not as chrome on it.
    borderRadius: 999,
    borderCurve: 'continuous',
    marginLeft: 2,
  },
  actionPressed: {
    opacity: 0.55,
  },
  actionLabel: {
    fontWeight: '600',
  },
  actionInner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  // The message with its count, time or percentage on one line.
  titleLine: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 1,
    gap: 6,
  },
  timestamp: {
    fontSize: 13,
    flexShrink: 0,
  },
  centered: {
    textAlign: 'center',
  },
  centeredRow: {
    justifyContent: 'center',
  },
  centeredColumn: {
    alignItems: 'center',
  },
  // The HUD's column: icon, text, buttons, centred.
  actionTonal: {
    paddingVertical: 6,
  },
  trailing: {
    marginLeft: 'auto',
  },
  grow: {
    flexGrow: 1,
  },
  withBar: {
    minWidth: 180,
  },
  inlineBar: {
    marginTop: 8,
  },
  hudText: {
    alignSelf: 'stretch',
  },
  stretch: {
    alignSelf: 'stretch',
  },
  hud: {
    alignItems: 'center',
    gap: 10,
    flexShrink: 1,
  },
  hudButtons: {
    flexDirection: 'row',
    gap: 8,
    marginTop: 4,
  },
  column: {
    flexShrink: 1,
  },
  // The expandable toast's details, under a hairline.
  expanded: {
    marginTop: 10,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
});
import * as React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import type { SharedValue } from 'react-native-reanimated';
import type { DismissReason, Toast, ToastBlur, ToastTheme, ToastType } from '../core/types';
import type { ToasterPreset } from '../core/presets';
import type { StackAnchor } from '../core/stack-math';
import type { HeightsValue } from './toast-motion';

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

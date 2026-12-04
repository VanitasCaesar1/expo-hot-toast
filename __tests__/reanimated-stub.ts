import * as Reanimated from 'react-native-reanimated';

/**
 * The test hooks of the Reanimated stub in jest.setup.js, typed.
 *
 * - `__setLiveStyles(true)`: animated styles re-evaluate when read, so a test
 *   sees what the UI-thread reactions have written.
 * - `__react()`: runs every mounted reaction, as the UI thread does when a
 *   shared value they read changes.
 * - `__flush()`: completes the pending animation callbacks, as if every
 *   animation had just finished.
 */
export const stub = Reanimated as unknown as {
  __setLiveStyles: (on: boolean) => void;
  __react: () => void;
  __flush: () => void;
};

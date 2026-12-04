import { Platform } from 'react-native';
import { describe, expect, it } from 'vitest';
import { darkAccents, defaultTheme, lightAccents, mergeTheme } from '../src/core/defaults';
import { materialTheme, presetVisibleToasts, resolveVariant, variantTheme } from '../src/core/presets';
import { darkTheme } from '../src/theme/tokens';
import { contrastRatio } from '../src/utils/color';
import type { IconAccents } from '../src/core/types';

const kinds = ['success', 'error', 'info', 'warning'] as const;

// Every opaque surface a glyph can sit on, with the accents it resolves to.
const surfaces: [string, string, IconAccents][] = [
  ['light', defaultTheme.fallbackBackground, defaultTheme.accents],
  ['dark', darkTheme.fallbackBackground, darkTheme.accents],
  ['material light (inverse)', materialTheme('light').fallbackBackground!, materialTheme('light').accents as IconAccents],
  ['material dark (inverse)', materialTheme('dark').fallbackBackground!, materialTheme('dark').accents as IconAccents],
  ['material light card', variantTheme('card', 'material', 'light')!.fallbackBackground!, variantTheme('card', 'material', 'light')!.accents as IconAccents],
  ['material dark card', variantTheme('card', 'material', 'dark')!.fallbackBackground!, variantTheme('card', 'material', 'dark')!.accents as IconAccents],
  ['island', variantTheme('island')!.fallbackBackground!, variantTheme('island')!.accents as IconAccents],
];

describe('icon accents', () => {
  for (const [name, surface, accents] of surfaces) {
    it(`reach 3:1 on the ${name} surface`, () => {
      for (const kind of kinds) {
        expect(contrastRatio(accents[kind], surface), `${kind} on ${name}`).toBeGreaterThanOrEqual(3);
      }
    });
  }

  it('use the light table on light surfaces and the dark table on dark ones', () => {
    expect(defaultTheme.accents).toEqual(lightAccents);
    expect(darkTheme.accents).toEqual(darkAccents);
  });

  it('merge one key at a time', () => {
    const merged = mergeTheme(defaultTheme, { accents: { error: '#AA0000' } });
    expect(merged.accents.error).toBe('#AA0000');
    expect(merged.accents.success).toBe(lightAccents.success);
  });
});

describe('metrics', () => {
  it('make a one-line pill a capsule', () => {
    const height = defaultTheme.lineHeight + 2 * defaultTheme.paddingVertical;
    expect(defaultTheme.radius).toBe(height / 2);
    expect(defaultTheme.iconSize).toBeLessThanOrEqual(defaultTheme.lineHeight);
  });
});

describe('material preset', () => {
  it('shows one snackbar at a time, other presets keep the Toaster limit', () => {
    expect(presetVisibleToasts('material')).toBe(1);
    expect(presetVisibleToasts('glass')).toBeUndefined();
    expect(presetVisibleToasts('auto')).toBeUndefined();
    expect(presetVisibleToasts(undefined)).toBeUndefined();
  });

  it('keeps status glyphs off the snackbar but on cards and HUDs', () => {
    expect(materialTheme('light').statusGlyphs).toBe(false);
    expect(variantTheme('card', 'material')!.statusGlyphs).toBe(true);
    expect(variantTheme('hud', 'material')!.statusGlyphs).toBe(true);
  });

  it('puts cards and HUDs on surface-container tones, not the inverse surface', () => {
    for (const scheme of ['light', 'dark'] as const) {
      const snackbar = materialTheme(scheme).fallbackBackground;
      expect(variantTheme('card', 'material', scheme)!.fallbackBackground).not.toBe(snackbar);
      expect(variantTheme('hud', 'material', scheme)!.fallbackBackground).not.toBe(snackbar);
    }
    expect(variantTheme('card', 'material')!.radius).toBe(16);
  });

  it('leaves the glass card alone', () => {
    expect(variantTheme('card')!.fallbackBackground).toBeUndefined();
  });
});

describe('island', () => {
  it('has a hairline rim so it shows on a dark screen', () => {
    const island = variantTheme('island')!;
    expect(island.borderWidth).toBe(1);
    expect(island.border).not.toBe('transparent');
  });

  it('is a pill on Android and an island elsewhere', () => {
    const platform = Platform as { OS: string };
    expect(resolveVariant('island', 'glass')).toBe('island');
    platform.OS = 'android';
    try {
      expect(resolveVariant('island', 'glass')).toBe('pill');
    } finally {
      platform.OS = 'ios';
    }
  });
});

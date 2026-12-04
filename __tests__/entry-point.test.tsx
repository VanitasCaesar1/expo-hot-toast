/**
 * The package's entry point is a list of re-exports, so a file emptied by
 * mistake still typechecks and every other test (which imports modules
 * directly) still passes. This test is the only thing between that and a
 * release that exports nothing.
 */
import * as api from '../src';

describe('entry point', () => {
  it('exports the components, the toast API and the headless hooks', () => {
    for (const name of [
      'Toaster',
      'ToastBar',
      'ToastIcon',
      'CloseIcon',
      'GlassSurface',
      'GLASS_SUPPORTED',
      'FROST_SUPPORTED',
      'NATIVE_GLASS',
      'toast',
      'default',
      'themeFromColors',
      'fromNavigationTheme',
      'materialTheme',
      'resolvePreset',
      'useToaster',
      'useToasterStore',
    ]) {
      expect(api).toHaveProperty(name);
    }
    expect(api.default).toBe(api.toast);
    expect(typeof api.toast.success).toBe('function');
  });
});

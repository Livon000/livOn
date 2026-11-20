/**
 * Compatibility barrel.
 *
 * The theme implementation lives in `src/theme/` now. This file stays so the
 * existing `from '../theme'` imports keep resolving; new code can import from
 * either path.
 */
export * from './theme/index';

/**
 * The curated symbols and colours a dynamic's owners can choose as its icon (owner decision,
 * 3 December 2026). The database checks only the shape of the names (migration 0092), so adding a
 * symbol here and drawing it in apps/instance/web/household-icon.tsx needs no migration. Never remove
 * or rename one: stored icons would then fall back to the initial.
 */
export const householdIcons = [
  'key',
  'lock',
  'collar',
  'crown',
  'heart',
  'flame',
  'star',
  'moon',
  'sun',
  'leaf',
  'flower',
  'gem',
  'chain',
  'feather',
  'mask',
  'house',
  'butterfly',
  'paw',
  'anchor',
  'candle',
  'sparkle',
  'compass',
] as const;
export type HouseholdIcon = (typeof householdIcons)[number];
/** Light tones that keep a dark symbol readable on top (contrast at least 4.5:1 with #1a1230). */
export const householdColors = {
  lilac: '#c4b0ff',
  rose: '#ffb3c8',
  peach: '#ffc4a3',
  amber: '#f5c97a',
  mint: '#9fe3c1',
  sky: '#9cc8ff',
  silver: '#d6d0e2',
} as const;
export type HouseholdColor = keyof typeof householdColors;
export const isHouseholdIcon = (v: unknown): v is HouseholdIcon =>
  typeof v === 'string' && (householdIcons as readonly string[]).includes(v);
export const isHouseholdColor = (v: unknown): v is HouseholdColor =>
  typeof v === 'string' && Object.hasOwn(householdColors, v);
/** Both set to a curated value, or both null (back to the initial). */
export function validIconChoice(icon: unknown, color: unknown) {
  return (icon === null && color === null) || (isHouseholdIcon(icon) && isHouseholdColor(color));
}

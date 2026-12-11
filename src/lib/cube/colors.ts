/** The six standard sticker colours of a 3×3 cube. */
export type StickerColor = 'W' | 'Y' | 'R' | 'O' | 'B' | 'G';

export const STICKER_COLORS: readonly StickerColor[] = ['W', 'Y', 'R', 'O', 'B', 'G'];

export const STICKER_COLOR_NAMES: Record<StickerColor, string> = {
  W: 'White',
  Y: 'Yellow',
  R: 'Red',
  O: 'Orange',
  B: 'Blue',
  G: 'Green',
};

/** Display swatches used by the UI (not used for classification). */
export const STICKER_DISPLAY_HEX: Record<StickerColor, string> = {
  W: '#f4f4f5',
  Y: '#facc15',
  R: '#dc2626',
  O: '#f97316',
  B: '#2563eb',
  G: '#16a34a',
};

/**
 * How a repeated character looks: the nth repeat (core paletteUtils `repeat`)
 * wears every piece of clothing colorized to the nth REPEAT_CLOTHES_HUES
 * colour, so the outfit changes colour in sync while skin, hair, eyes and
 * accessories stay the character's own. A role's character keeps its outfit
 * and changes only the piece worn on top (withRepeatTop), so the role still
 * reads at a glance. An external char_N.png has no clothes the office can tell
 * apart, so its repeat is hue-turned whole instead.
 */

import type { CharacterColor, CharacterProfile } from '../../../core/src/characterProfiles.js';
import {
  REPEAT_CLOTHES_HUES,
  REPEAT_CLOTHES_SATURATION,
  ROLE_COPY_ACHROMATIC_SATURATION,
  ROLE_COPY_MIN_HUE_GAP,
  ROLE_COPY_SWATCH,
  ROLE_COPY_TONE_RANGE,
} from '../constants.js';
import { hsl01ToRgb, rgbHex, rgbToHsl } from './color.js';
import type { CharacterRenderer } from './renderer.js';
import { isOpaque } from './sheet.js';
import { type ColorKey, layerOf, shownArt } from './slots.js';

/** The colours that dress a character: clothes, underwear and hat. */
export const CLOTHES_COLOR_KEYS = [
  'under',
  'utop',
  'pants',
  'top',
  'full',
  'jacket',
  'shoes',
  'hat',
] as const satisfies readonly ColorKey[];

/** Where the nth repeat (n ≥ 1) is in the colour list; past its end, it cycles. */
function colourIndex(repeat: number): number {
  return (repeat - 1) % REPEAT_CLOTHES_HUES.length;
}

/**
 * The profile with its clothes in its repeat's colour (repeat 0 = unchanged).
 * A piece keeps its colourway swap, brightness and contrast, so its shading (a
 * dark suit stays dark) survives; only its hue and saturation are set.
 */
export function withRepeatClothes(p: CharacterProfile, repeat: number): CharacterProfile {
  if (repeat <= 0) return p;
  const hue = REPEAT_CLOTHES_HUES[colourIndex(repeat)];
  const colors: CharacterProfile['colors'] = { ...p.colors };
  for (const key of CLOTHES_COLOR_KEYS) {
    const own: CharacterColor | undefined = p.colors?.[key];
    colors[key] = {
      ...own,
      h: hue,
      s: REPEAT_CLOTHES_SATURATION,
      b: own?.b ?? 0,
      c: own?.c ?? 0,
      colorize: true,
    };
  }
  return { ...p, colors };
}

/** The pieces a role's copy can be told apart by, outermost first. Their
 *  piece ids are their colour keys. */
const TOP_PIECES = ['jacket', 'full', 'top', 'utop'] as const;
type TopPiece = (typeof TOP_PIECES)[number];

/** The upper-body piece seen first: the jacket, else the outfit, else the top,
 *  else the underwear top; null when nothing covers the chest. */
export function topPieceOf(p: CharacterProfile): TopPiece | null {
  return TOP_PIECES.find((pix) => shownArt(p, layerOf(pix))) ?? null;
}

/** Whether two hues (degrees) are at least `gap` apart on the wheel. */
const hueApart = (a: number, b: number, gap: number) => {
  const d = Math.abs((((a - b) % 360) + 360) % 360);
  return Math.min(d, 360 - d) >= gap;
};

/**
 * The hue a piece is worn in as drawn and coloured on this profile (degrees), or
 * null when it reads as no colour at all (white, gray, black): the hue of its
 * pixels, each weighted by its saturation, leaving out the near-black outline
 * and near-white glints, which carry no colour of their own.
 */
export function wornHue(
  renderer: CharacterRenderer,
  p: CharacterProfile,
  piece: string,
): number | null {
  const px = renderer.buildSheet(p, { only: piece });
  let x = 0;
  let y = 0;
  let sat = 0;
  let n = 0;
  for (let i = 0; i < px.length; i += 4) {
    if (!isOpaque(px[i + 3])) continue;
    const [h, s, l] = rgbToHsl(px[i], px[i + 1], px[i + 2]);
    if (l < ROLE_COPY_TONE_RANGE[0] || l > ROLE_COPY_TONE_RANGE[1]) continue;
    x += Math.cos(h * 2 * Math.PI) * s;
    y += Math.sin(h * 2 * Math.PI) * s;
    sat += s;
    n++;
  }
  if (!n || sat / n < ROLE_COPY_ACHROMATIC_SATURATION) return null;
  return Math.round(((((Math.atan2(y, x) * 180) / Math.PI) % 360) + 360) % 360);
}

/** The copy hues for a piece worn in `own` (null = no colour): REPEAT_CLOTHES_HUES
 *  without those within ROLE_COPY_MIN_HUE_GAP of it, so no copy looks like the
 *  original; the list keeps its order, whose first colours are far apart. */
export function copyHues(own: number | null): number[] {
  if (own === null) return [...REPEAT_CLOTHES_HUES];
  return REPEAT_CLOTHES_HUES.filter((h) => hueApart(h, own, ROLE_COPY_MIN_HUE_GAP));
}

/**
 * A role's copy (repeat ≥ 1): the character as designed but for the piece worn
 * on top (topPieceOf), which takes the repeat's colour from copyHues, fitted to
 * the piece's own shading (renderer.swatchValue), so a dark coat comes out as
 * plainly coloured as a white shirt. A character with nothing on top is left as
 * it is (its copies then look alike).
 */
export function withRepeatTop(
  renderer: CharacterRenderer,
  p: CharacterProfile,
  repeat: number,
): CharacterProfile {
  if (repeat <= 0) return p;
  const piece = topPieceOf(p);
  if (!piece) return p;
  const hues = copyHues(wornHue(renderer, p, piece));
  const hue = hues[(repeat - 1) % hues.length];
  const hex = rgbHex(...hsl01ToRgb(hue / 360, ROLE_COPY_SWATCH.s, ROLE_COPY_SWATCH.l));
  // A colourway swap would act on the art before the colour; the swatch is fitted to the art.
  const color = renderer.swatchValue(shownArt(p, layerOf(piece)), hex, piece);
  return { ...p, colors: { ...p.colors, [piece]: color } };
}

/** How far an external sprite's repeat turns its hue, in degrees: the nth
 *  colour turns it n/(colours+1) of the wheel, so every copy differs. */
export function repeatHueTurn(repeat: number): number {
  if (repeat <= 0) return 0;
  return Math.round(((colourIndex(repeat) + 1) * 360) / (REPEAT_CLOTHES_HUES.length + 1));
}

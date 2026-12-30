// The small pictures the pages may ask for, by their long side. No Node here: the pages use it too.
// Only these, so that a page cannot fill the disk with every size there is.

export const IMAGE_SIZES = [384, 768] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];

/** For pictures shown at up to about 190 px, on a screen with two pixels to each. */
export const THUMB: ImageSize = 384;
/** For pictures shown at up to about 380 px. */
export const CARD: ImageSize = 768;

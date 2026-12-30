// Where an enlarged picture lies in its window. Only arithmetic, so that it can be tested without a
// browser. Points are measured from the middle of the window, in CSS pixels.

export interface Size {
  width: number;
  height: number;
}
export interface Point {
  x: number;
  y: number;
}
/** How much larger than the whole picture in the window, and how far its middle is from the window's. */
export interface View extends Point {
  scale: number;
}

export const WHOLE: View = { scale: 1, x: 0, y: 0 };
const LARGEST = 8;

/** The picture as large as it fits in the window. */
export function fitted(picture: Size, box: Size): Size {
  const k = Math.min(box.width / picture.width, box.height / picture.height);
  return { width: picture.width * k, height: picture.height * k };
}

/** Moves the picture, but never away from an edge of the window it could reach. */
export function moved(v: View, by: Point, picture: Size, box: Size): View {
  const fit = fitted(picture, box);
  const within = (at: number, length: number, room: number) => {
    const most = Math.max(0, (length * v.scale - room) / 2);
    // + 0, because -0 is not 0 to everyone who compares.
    return Math.min(most, Math.max(-most, at)) + 0;
  };
  return {
    scale: v.scale,
    x: within(v.x + by.x, fit.width, box.width),
    y: within(v.y + by.y, fit.height, box.height),
  };
}

/** Enlarges by `factor`, so that what is at `at` stays there. */
export function zoomed(v: View, factor: number, at: Point, picture: Size, box: Size): View {
  const scale = Math.min(LARGEST, Math.max(1, v.scale * factor));
  const k = scale / v.scale;
  const to = { scale, x: at.x - (at.x - v.x) * k, y: at.y - (at.y - v.y) * k };
  return moved(to, { x: 0, y: 0 }, picture, box);
}

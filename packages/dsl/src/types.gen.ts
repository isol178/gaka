/* Generated from schema/gaka-dsl.schema.json by scripts/gen-types.ts. Do not edit by hand; run `pnpm gen`. */

/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Region".
 */
export type Region = RectRegion | PolygonRegion | EllipseRegion;
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Ratio".
 */
export type Ratio = number;
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Identifier".
 */
export type Identifier = string;
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Op".
 */
export type Op = FillOp | StrokeOp | GlazeOp | NoiseOp | ScatterOp | TextOp | ScriptOp;
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Color".
 */
export type Color = string;
/**
 * Soft edge: within this distance of the region's outline (ratio of the canvas's shorter side), fills and glazes fade out, and strokes and scattered shapes get sparser instead of being cut off. Sides along the canvas edge stay full. 0 is a hard edge.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Feather".
 */
export type Feather = number;
/**
 * How the op mixes with what is already painted, which keeps showing through. multiply darkens (shadows), screen lightens (light, glow), overlay raises contrast, soft-light tints gently. The op is mixed in once as a whole, so marks of one op that overlap do not add up.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Blend".
 */
export type Blend = "normal" | "multiply" | "screen" | "overlay" | "soft-light";
/**
 * Name of a region declared in `regions`. Omit to target the whole canvas.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "RegionRef".
 */
export type RegionRef = string;

/**
 * Gaka brush-stroke DSL (MVP subset: stroke / fill / glaze / noise / text). Coordinates and sizes are ratios in [0, 1]. Regions are rectangles, polygons or ellipses.
 */
export interface Painting {
  version: "0.1";
  canvas: Canvas;
  regions?: {
    [k: string]: Region;
  };
  /**
   * @minItems 1
   */
  layers: [Layer, ...Layer[]];
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Canvas".
 */
export interface Canvas {
  width: number;
  height: number;
  seed: number;
}
/**
 * Axis-aligned rectangle: top-left corner (x, y) and size (w, h).
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "RectRegion".
 */
export interface RectRegion {
  x: Ratio;
  y: Ratio;
  w: Ratio;
  h: Ratio;
}
/**
 * Closed polygon for shapes a rectangle cannot follow, such as a mountain ridge or a shoreline. Points are joined in order and the last joins the first. Ops are clipped to the polygon.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "PolygonRegion".
 */
export interface PolygonRegion {
  /**
   * @minItems 3
   */
  points: [Point, Point, Point, ...Point[]];
  /**
   * Rounds the outline into a curve through the same points: 0 straight sides, 1 fully curved. For round or soft things such as fruit, clouds, hills, faces and limbs. Every corner is rounded, so leave it out for things with sharp ones. Sides along the canvas edge stay straight.
   */
  smooth?: number;
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Point".
 */
export interface Point {
  x: Ratio;
  y: Ratio;
}
/**
 * Ellipse: center (cx, cy) and radii, for a sun, a moon, fruit, a bowl, a head. It may reach past the canvas edge. Ops are clipped to it.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "EllipseRegion".
 */
export interface EllipseRegion {
  cx: Ratio;
  cy: Ratio;
  /**
   * Horizontal radius as a ratio of the canvas's shorter side, so equal rx and ry make a circle on any canvas.
   */
  rx: number;
  /**
   * Vertical radius, also a ratio of the canvas's shorter side.
   */
  ry: number;
  /**
   * Degrees the ellipse is turned, clockwise.
   */
  angle?: number;
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Layer".
 */
export interface Layer {
  id: Identifier;
  ops: Op[];
}
/**
 * Needs either color or gradient.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "FillOp".
 */
export interface FillOp {
  op: "fill";
  /**
   * Name of a region declared in `regions`. Omit to target the whole canvas.
   */
  region?: string;
  color?: Color;
  /**
   * Optional second color for a plain vertical gradient from color.
   */
  colorTo?: string;
  gradient?: Gradient;
  opacity?: number;
  feather?: Feather;
  blend?: Blend;
}
/**
 * Colors that change across the region: along a straight line, or outwards from a center. Before the first stop and past the last one, their colors go on.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Gradient".
 */
export interface Gradient {
  type: "linear" | "radial";
  /**
   * @minItems 2
   * @maxItems 8
   */
  stops: [GradientStop, GradientStop, ...GradientStop[]];
  /**
   * linear only. Direction from the first stop to the last, in degrees clockwise: 0 left to right, 90 top to bottom.
   */
  angle?: number;
  /**
   * radial only. Center, as canvas coordinates like a region's. Default: the middle of the region.
   */
  cx?: number;
  cy?: Ratio;
  /**
   * radial only. Horizontal distance from the center to the last stop, as a ratio of the canvas's shorter side. Default: half the region's width.
   */
  rx?: number;
  /**
   * Vertical distance, also a ratio of the canvas's shorter side. Default: half the region's height.
   */
  ry?: number;
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "GradientStop".
 */
export interface GradientStop {
  /**
   * Place along the gradient: 0 start or center, 1 end or rim.
   */
  at: number;
  color: Color;
  opacity?: number;
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "StrokeOp".
 */
export interface StrokeOp {
  op: "stroke";
  /**
   * Name of a region declared in `regions`. Omit to target the whole canvas.
   */
  region?: string;
  /**
   * outline: strokes run along the region's outline and bend with it, around a round region and lengthwise in a narrow one. Sides along the canvas edge are not followed.
   */
  dir?: "horizontal" | "vertical" | "diagonal" | "random" | "outline";
  length?: "short" | "medium" | "long";
  width?: "fine" | "medium" | "broad";
  density?: "low" | "medium" | "high";
  /**
   * @minItems 1
   * @maxItems 8
   */
  palette: [Color, ...Color[]];
  jitter?: number;
  opacity?: number;
  feather?: Feather;
  blend?: Blend;
}
/**
 * Needs either color or gradient.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "GlazeOp".
 */
export interface GlazeOp {
  op: "glaze";
  /**
   * Name of a region declared in `regions`. Omit to target the whole canvas.
   */
  region?: string;
  color?: Color;
  gradient?: Gradient;
  opacity: Ratio;
  feather?: Feather;
  blend?: Blend;
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "NoiseOp".
 */
export interface NoiseOp {
  op: "noise";
  /**
   * Name of a region declared in `regions`. Omit to target the whole canvas.
   */
  region?: string;
  strength: number;
}
/**
 * Many copies of one small shape (leaves, petals, birds, stars) at random places in the region. Whole shapes are drawn, even across the region's edge.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "ScatterOp".
 */
export interface ScatterOp {
  op: "scatter";
  /**
   * Name of a region declared in `regions`. Omit to target the whole canvas.
   */
  region?: string;
  /**
   * Outline of the shape in a square box of its own: x and y from 0 to 1, y down, centered on (0.5, 0.5).
   *
   * @minItems 3
   * @maxItems 32
   */
  shape: [Point, Point, Point, ...Point[]];
  /**
   * Side of the shape's box as a ratio of the canvas's shorter side.
   */
  size: number;
  count: number;
  /**
   * @minItems 1
   * @maxItems 8
   */
  palette: [Color, ...Color[]];
  /**
   * How much sizes differ: 0 all the same, 0.5 from half to one and a half times the size.
   */
  sizeJitter?: number;
  /**
   * Degrees every shape is turned, clockwise.
   */
  angle?: number;
  /**
   * How much angles differ: 0 all the same, 1 any direction.
   */
  angleJitter?: number;
  opacity?: number;
  feather?: Feather;
  blend?: Blend;
}
/**
 * Words set in a font. Lines are broken to fit the region, which must be a rectangle large enough for the text.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "TextOp".
 */
export interface TextOp {
  op: "text";
  /**
   * Frame for the text: the name of a rectangular region.
   */
  region: string;
  /**
   * Use \n only where a line must end.
   */
  text: string;
  /**
   * sans and serif are plain and readable at any size; heavy (very thick, retro) and hand (felt-pen handwriting) are for titles.
   */
  font: "sans" | "serif" | "heavy" | "hand";
  /**
   * Height of a character as a ratio of the canvas's shorter side.
   */
  size: number;
  color: Color;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
  opacity?: number;
  /**
   * Ops painted on top of `color`, only inside the letter shapes: strokes, gradients or grain that give a title the look of the painting. Without a region they cover the whole text.
   */
  paint?: (FillOp | StrokeOp | GlazeOp | NoiseOp | ScatterOp)[];
  /**
   * Hand-lettered variation for a title: how each character (spaces not counted) differs, in order. A shorter list starts over.
   *
   * @minItems 1
   */
  letters?: [Letter, ...Letter[]];
}
/**
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "Letter".
 */
export interface Letter {
  scale?: number;
  /**
   * Degrees, clockwise.
   */
  rotate?: number;
  /**
   * Moves the character down (negative: up) by this many times the size.
   */
  shift?: number;
}
/**
 * Lines computed by JavaScript, for shapes that are easier to compute than to list: many similar lines, waves, branches. The code only returns geometry; colors come from the palette. Plain JavaScript, no DOM and no canvas drawing.
 *
 * This interface was referenced by `Painting`'s JSON-Schema
 * via the `definition` "ScriptOp".
 */
export interface ScriptOp {
  op: "script";
  /**
   * Named points that fix the composition, as canvas ratios like a region's. The code gets them as anchors.<name>.x and .y, already converted to its own units.
   */
  anchors?: {
    [k: string]: Point;
  };
  /**
   * Body of function(anchors, canvas), one string per line of code. It returns an array of { points: [[x, y, width], ...], color }: each a line through at least 2 points with its width at each point (0 is a tip), and color the index of its palette color. Units inside the code: the canvas's shorter side is 1, so x runs from 0 to canvas.w, y down from 0 to canvas.h, and angles are true. Available: Math, random() from 0 to 1, noise(x, y) smooth from -1 to 1. At most 5000 lines.
   *
   * @minItems 1
   */
  code: [string, ...string[]];
  /**
   * @minItems 1
   * @maxItems 8
   */
  palette: [Color, ...Color[]];
  /**
   * Of the op as a whole: lines that overlap do not add up.
   */
  opacity?: number;
  /**
   * Written by the harness, never by a model: the lines the code returned, each as [color, x, y, width, x, y, width, ...] in the code's units. Renderers draw these and do not run the code.
   *
   * @minItems 1
   */
  drawn?: [
    [number, number, number, number, number, number, number, ...number[]],
    ...[number, number, number, number, number, number, number, ...number[]][]
  ];
}

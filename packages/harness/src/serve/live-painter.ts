// Paints a run's newest render on a canvas while it is being painted, op by op, like streamed text,
// with the same renderer the harness uses. When the Painter streams, the render grows while it
// arrives and the painter keeps on. No Preact and no Node imports, so that it can be tested alone.
import type { Painting } from "@gaka/dsl";
import { BrushReplay, type Ctx2D, type Stroke } from "@gaka/renderer";
import type { LatestRender } from "../progress.ts";
import { FRAME_MS } from "./painting-in-page.ts";

/** What of a canvas is needed here. */
export interface Sheet {
  width: number;
  height: number;
  getContext(type: "2d", options?: { willReadFrequently: boolean }): unknown;
}

/** What is on the canvas. */
export interface OnCanvas {
  iteration: number;
  /** How many ops of the layers that changed are painted, and how many there are so far. */
  painted: number;
  of: number;
  /** The one painted last; absent before the first and after a jump. */
  stroke?: Stroke;
  /** Whether more is being painted right now. */
  moving: boolean;
}

export class LivePainter {
  private readonly sheet: Sheet;
  private readonly onChange: (now: OnCanvas) => void;
  private replay: { iteration: number; painting: Painting; brush: BrushReplay } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(sheet: Sheet, onChange: (now: OnCanvas) => void) {
    this.sheet = sheet;
    this.onChange = onChange;
  }

  /** Takes the newest render. With `atOnce` all of it is on the canvas at once, with no strokes. */
  show({ iteration, painting, changed, partial }: LatestRender, atOnce = false): void {
    const ctx = this.sheet.getContext("2d", { willReadFrequently: true }) as Ctx2D | null;
    if (ctx === null) return;
    const { width, height } = painting.canvas;
    const fits = this.sheet.width === width && this.sheet.height === height;
    const options = { partial: partial === true };
    // The same iteration again, with more ops of a reply that is arriving or in the words of a
    // second try: what is painted and still holds stays.
    if (this.replay?.iteration === iteration && fits) {
      this.replay.brush.update(painting, changed, options);
      this.replay.painting = painting;
    } else {
      this.stop();
      // Setting the size also clears a canvas, so not when it is right.
      if (!fits) Object.assign(this.sheet, { width, height });
      const brush = new BrushReplay(ctx, painting, changed, options);
      this.replay = { iteration, painting, brush };
    }
    if (atOnce) {
      this.stop();
      this.replay.brush.seek(Number.POSITIVE_INFINITY);
      this.tell();
    } else this.go();
  }

  /** Paints the changed layers of the same render once more. */
  again(): void {
    if (this.replay === undefined) return;
    this.stop();
    this.replay.brush.seek(0);
    this.go();
  }

  stop(): void {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private go(): void {
    if (this.timer !== undefined) return;
    this.timer = setTimeout(this.tick, FRAME_MS);
    this.tell();
  }

  private readonly tick = () => {
    this.timer = undefined;
    const brush = this.replay?.brush;
    if (brush === undefined) return;
    const from = performance.now();
    const stroke = brush.next();
    // Nothing left for now: a reply that is still arriving starts it again.
    if (stroke === undefined) return this.tell();
    this.timer = setTimeout(this.tick, Math.max(0, from + FRAME_MS - performance.now()));
    this.tell(stroke);
  };

  private tell(stroke?: Stroke): void {
    if (this.replay === undefined) return;
    this.onChange({
      iteration: this.replay.iteration,
      ...this.replay.brush.progress,
      ...(stroke !== undefined ? { stroke } : {}),
      moving: this.timer !== undefined,
    });
  }
}

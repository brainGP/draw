import type { PenObservation } from "../caps/types";

/**
 * Pen capability observation (Engine §4.2). Pen facts are only knowable from real pen input,
 * so they start "unknown" and are learned per session:
 *
 * - **Pressure:** the distinct pressure values in the first 16 samples of each pen stroke. If
 *   every value is in {0, 0.5, 1} the pen is `binary` (the browser isn't reporting pressure);
 *   ≥ 3 distinct values strictly inside (0, 1) make it `real`. Otherwise it stays as it was.
 *   `real` is never downgraded; `binary` can become `real` (e.g. the driver started reporting).
 * - **Tilt:** any non-zero tiltX/tiltY → `real`; 16 samples of zeros with no tilt ever → `none`.
 * - **Twist:** any non-zero twist → true. **Hover:** a pen move with no buttons → true.
 *
 * Never inferred from the user agent, and never simulated.
 */
export const CLASSIFY_SAMPLES = 16;

export type PenEvent = "pressure-binary" | "pressure-real";

export class PenClassifier {
  readonly pen: PenObservation = {
    seen: false,
    pressure: "unknown",
    tilt: "unknown",
    twist: "unknown",
    hover: "unknown",
  };
  private count = 0;
  private allBinary = true;
  private readonly values = new Float64Array(CLASSIFY_SAMPLES);
  private nValues = 0;
  private tiltZeros = 0;
  private notified = new Set<PenEvent>();

  constructor(private readonly onEvent?: (e: PenEvent) => void) {}

  /** Call at the start of every pen stroke. */
  beginStroke() {
    this.pen.seen = true;
    this.count = 0;
    this.allBinary = true;
    this.nValues = 0;
  }

  /** One pen sample while the pen is down. Allocation-free. */
  observe(pressure: number, tiltX: number, tiltY: number, twist: number) {
    if (tiltX !== 0 || tiltY !== 0) this.pen.tilt = "real";
    else if (this.pen.tilt !== "real" && ++this.tiltZeros >= CLASSIFY_SAMPLES)
      this.pen.tilt = "none";
    if (twist !== 0) this.pen.twist = true;
    if (this.count >= CLASSIFY_SAMPLES) return;
    this.count++;
    if (!(pressure === 0 || pressure === 0.5 || pressure === 1)) this.allBinary = false;
    if (pressure > 0 && pressure < 1) {
      let seen = false;
      for (let i = 0; i < this.nValues; i++) if (this.values[i] === pressure) seen = true;
      if (!seen && this.nValues < CLASSIFY_SAMPLES) {
        this.values[this.nValues++] = pressure;
      }
    }
    if (this.nValues >= 3 && !this.allBinary) this.set("real");
    else if (this.count === CLASSIFY_SAMPLES && this.allBinary && this.pen.pressure !== "real")
      this.set("binary");
  }

  /** A pen move with no buttons pressed (hover). */
  observeHover() {
    this.pen.seen = true;
    this.pen.hover = true;
  }

  private set(p: "real" | "binary") {
    if (this.pen.pressure === p) return;
    this.pen.pressure = p;
    const e: PenEvent = p === "real" ? "pressure-real" : "pressure-binary";
    if (!this.notified.has(e)) {
      this.notified.add(e);
      this.onEvent?.(e);
    }
  }
}

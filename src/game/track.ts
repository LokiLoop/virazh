import { ROAD_WIDTH, SEG_LEN } from './config';
import { clamp, lerp, mulberry32 } from './rng';

export interface TrackSample {
  index: number;
  frac: number;
  x: number;
  y: number;
  /** World Z (Euclidean forward axis) for perspective projection. */
  wz: number;
  heading: number;
  curve: number;
  slope: number;
}

/**
 * Endless road built from nodes spaced SEG_LEN apart.
 * Node i stores its absolute world position, heading, and the curve/slope
 * applied on the segment from node i to node i+1.
 */
export class Track {
  readonly seed: number;
  readonly x: number[] = [];
  readonly y: number[] = [];
  /** Euclidean forward coordinate — path z is arc length, wz bends with the road. */
  readonly wz: number[] = [];
  readonly heading: number[] = [];
  readonly curve: number[] = [];
  readonly slope: number[] = [];

  private readonly rng: () => number;
  private curveActive = 0;
  private curveTarget = 0;
  private curveLeft = 18;
  private slopeActive = 0;
  private slopeTarget = 0;
  private slopeLeft = 18;
  private lastCurveSign = 1;
  private lastSlopeSign = 1;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.rng = mulberry32(this.seed);
    this.x.push(0);
    this.y.push(0);
    this.wz.push(0);
    this.heading.push(0);
    this.curve.push(0);
    this.slope.push(0);
    this.ensure(240);
  }

  get nodeCount(): number {
    return this.x.length;
  }

  /** Makes sure nodes up to lastIndex (+1 for segment ends) exist. */
  ensure(lastIndex: number): void {
    while (this.x.length <= lastIndex + 1) {
      this.appendSegment();
    }
  }

  sample(z: number): TrackSample {
    const maxZ = (this.x.length - 1) * SEG_LEN;
    const zz = clamp(z, 0, maxZ);
    const index = Math.min(this.x.length - 2, Math.floor(zz / SEG_LEN));
    const frac = clamp((zz - index * SEG_LEN) / SEG_LEN, 0, 1);
    const next = index + 1;
    return {
      index,
      frac,
      x: lerp(this.x[index], this.x[next], frac),
      y: lerp(this.y[index], this.y[next], frac),
      wz: lerp(this.wz[index], this.wz[next], frac),
      heading: lerp(this.heading[index], this.heading[next], frac),
      curve: lerp(this.curve[index], this.curve[next], frac),
      slope: lerp(this.slope[index], this.slope[next], frac),
    };
  }

  private appendSegment(): void {
    const i = this.x.length - 1;

    if (this.curveLeft <= 0) this.pickCurve();
    if (this.slopeLeft <= 0) this.pickSlope();

    const curveStep = 0.00055;
    const slopeStep = 0.0032;
    this.curveActive += clamp(this.curveTarget - this.curveActive, -curveStep, curveStep);
    this.slopeActive += clamp(this.slopeTarget - this.slopeActive, -slopeStep, slopeStep);

    this.curve[i] = this.curveActive;
    this.slope[i] = this.slopeActive;
    this.curveLeft--;
    this.slopeLeft--;

    const headingNext = this.heading[i] + this.curveActive;
    this.x.push(this.x[i] + Math.sin(headingNext) * SEG_LEN);
    this.wz.push(this.wz[i] + Math.cos(headingNext) * SEG_LEN);
    this.y.push(this.y[i] + this.slopeActive * SEG_LEN);
    this.heading.push(headingNext);
    this.curve.push(0);
    this.slope.push(0);
  }

  private pickCurve(): void {
    const r = this.rng();
    let mag = 0;
    if (r < 0.26) mag = 0;
    else if (r < 0.6) mag = 0.0035 + this.rng() * 0.003;
    else if (r < 0.86) mag = 0.006 + this.rng() * 0.0035;
    else mag = 0.0095 + this.rng() * 0.0035;

    let sign = this.rng() < 0.5 ? -1 : 1;
    if (mag > 0 && this.rng() < 0.72) sign = -this.lastCurveSign;
    if (mag > 0) this.lastCurveSign = sign;

    this.curveTarget = sign * mag;
    this.curveLeft = mag === 0 ? 18 + Math.floor(this.rng() * 22) : 34 + Math.floor(this.rng() * 44);
  }

  private pickSlope(): void {
    const r = this.rng();
    let mag = 0;
    if (r < 0.38) mag = 0;
    else if (r < 0.72) mag = 0.022 + this.rng() * 0.018;
    else mag = 0.04 + this.rng() * 0.026;

    let sign = this.rng() < 0.5 ? -1 : 1;
    if (mag > 0 && this.rng() < 0.7) sign = -this.lastSlopeSign;
    if (mag > 0) this.lastSlopeSign = sign;

    this.slopeTarget = sign * mag;
    this.slopeLeft = mag === 0 ? 22 + Math.floor(this.rng() * 22) : 42 + Math.floor(this.rng() * 46);
  }
}

/** World x of a lane offset in road widths from the center line. */
export function laneOffset(lane: number): number {
  return lane * ROAD_WIDTH;
}

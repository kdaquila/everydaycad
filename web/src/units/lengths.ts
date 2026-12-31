import type { EcadFile } from "@/format";

/*
 * How sizes are written for a person. Every number in a file, and all that the engine says, is in mm.
 * The unit of the file only decides what is shown, and what a plain number means that someone types.
 */

export type LengthUnit = NonNullable<EcadFile["unit"]>;

export const INCH = 25.4;
/** The smallest fraction is 1/64. */
const FINEST = 64;
/** In inches. This is how exact a decimal is, so a fraction never says more than that would. */
const CLOSE = 0.00005;
const DECIMALS = { mm: 3, in: 4 };

const inDecimals = (value: number, decimals: number, isGrouped: boolean) =>
  (Number(value.toFixed(decimals)) + 0).toLocaleString("en-US", {
    maximumFractionDigits: decimals,
    useGrouping: isGrouped,
  });

/** Such as "1 1/2", or nothing if no fraction is close enough. */
function asFraction(inches: number, isGrouped: boolean) {
  const size = Math.abs(inches);
  const parts = Math.round(size * FINEST);
  if (!parts || Math.abs(size - parts / FINEST) >= CLOSE) return undefined;
  const whole = Math.floor(parts / FINEST);
  let [top, below] = [parts % FINEST, FINEST];
  while (top && top % 2 === 0) [top, below] = [top / 2, below / 2];
  const words = [
    ...(whole ? [inDecimals(whole, 0, isGrouped)] : []),
    ...(top ? [`${top}/${below}`] : []),
  ];
  return `${inches < 0 ? "-" : ""}${words.join(" ")}`;
}

/** What tools start with, in inches: a round size near so many mm. */
const USUAL: Record<number, [fraction: number, decimal: number]> = {
  1: [1 / 16, 0.05],
  2: [1 / 8, 0.1],
  3: [1 / 8, 0.1],
  5: [1 / 4, 0.25],
  10: [1 / 2, 0.5],
  20: [1, 1],
  25: [1, 1],
};
/** The squares of the grid, in inches, and how many there are from one strong line to the next. */
const SQUARES = [
  [1 / 64, 16],
  [1 / 16, 16],
  [1 / 4, 4],
  [1, 12],
] as const;
const FOOT = 12;

const powers = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => Number(`1e${from + index}`));
/** Round sizes for the strong lines of a grid that someone chose, in the unit of the file. */
const TENS = powers(-3, 8);
const IN_FRACTIONS = [1 / 4, 1, ...powers(0, 6).map((ten) => ten * FOOT)];
/** The most squares from one strong line to the next. */
const MOST_SQUARES = 16;
/** What the menu offers, in the unit of the file. */
const CHOICES = {
  mm: [0.1, 0.5, 1, 2, 5, 10, 20, 50, 100],
  fractions: [1 / 32, 1 / 16, 1 / 8, 1 / 4, 1 / 2, 1, 6, 12],
  decimals: [0.01, 0.05, 0.1, 0.25, 0.5, 1, 5, 10],
};
/** In mm. Smaller ones can't be drawn or shown, and larger ones are never in sight. */
const [SMALLEST_SQUARE, LARGEST_SQUARE] = [0.01, 100_000];
export const isGridSize = (mm: unknown): mm is number =>
  typeof mm === "number" && mm >= SMALLEST_SQUARE && mm <= LARGEST_SQUARE;

/** The power of ten nearest to this, going by how many times as big it is. */
const nearestTen = (size: number) => 10 ** Math.round(Math.log10(size));

/** How often `small` fits in `large`, or nothing if it leaves a rest. */
function times(large: number, small: number) {
  const count = Math.round(large / small);
  return Math.abs(large / small - count) < 1e-6 * count ? count : undefined;
}

/** Without rounding error. A 64th of an inch has six decimals in mm. */
const exact = (mm: number) => Number(mm.toFixed(6)) + 0;

function make(unit: LengthUnit, hasFractions: boolean) {
  const isInches = unit === "in";
  const factor = isInches ? INCH : 1;

  /** Only the number. */
  function size(mm: number, isGrouped = false) {
    const value = mm / factor;
    return (
      (isInches && hasFractions && asFraction(value, isGrouped)) ||
      inDecimals(value, DECIMALS[unit], isGrouped)
    );
  }
  const step = isInches ? (hasFractions ? 1 / 16 : 0.05) * INCH : 1;
  const fineStep = isInches ? 0.001 * INCH : 0.01;
  const isFractions = isInches && hasFractions;
  const marks = (isFractions ? IN_FRACTIONS : TENS).map((mark) => mark * factor);

  return {
    unit,
    /** For what screen readers say. */
    name: isInches ? "inches" : "mm",
    isInches,
    size,
    /** With the unit. */
    full: (mm: number, isGrouped = false) => `${size(mm, isGrouped)} ${unit}`,
    /** How far something was moved, which nobody needs more exactly. */
    shortly: (mm: number) => (isInches ? size(mm) : String(Math.round(mm * 100) / 100 + 0)),
    /** The same for a message, where a tiny size isn't 0. */
    said: (mm: number) => {
      const text = size(mm);
      return text === "0" && mm ? String(Number((mm / factor).toPrecision(2))) : text;
    },
    /** An area in square mm, without the unit. */
    area: (value: number, isGrouped = true) =>
      inDecimals(value / factor ** 2, isInches ? 3 : 2, isGrouped),
    /** A volume in cubic mm, without the unit. */
    volume: (value: number, isGrouped = true) =>
      inDecimals(value / (isInches ? INCH ** 3 : 1000), 3, isGrouped),
    volumeUnit: isInches ? "in³" : "cm³",
    /** A size in mm that was measured, as a field of a panel starts with it. */
    asTyped: (mm: number, decimals = 3) =>
      String(isInches ? exact(mm) : Number(mm.toFixed(decimals)) + 0),
    /** Where the mouse dragged something to, in mm: in whole steps, or as fine as makes sense. */
    dragged: (mm: number, isSnapping: boolean) => {
      const by = isSnapping ? step : fineStep;
      return exact(Math.round(mm / by) * by);
    },
    /** What a tool starts with instead of so many mm, as it is written in a file. */
    usual: (mm: number) => {
      if (!isInches) return String(mm);
      const inches = USUAL[mm]?.[hasFractions ? 0 : 1] ?? (Math.round((mm / INCH) * 8) || 1) / 8;
      return `${size(inches * INCH)} in`;
    },
    /** The small squares of the grid in mm, and how many there are to a strong line. */
    grid: (distance: number): { step: number; strong: number } => {
      const about = distance / 25 / factor;
      if (!isInches || !hasFractions) return { step: nearestTen(about) * factor, strong: 10 };
      const feet = nearestTen(about / FOOT);
      const isFar = about > Math.sqrt(FOOT);
      if (isFar) return { step: Math.max(feet, 1) * FOOT * INCH, strong: 10 };
      const off = (square: number) => Math.abs(Math.log(about / square));
      const [square, strong] = SQUARES.reduce((best, each) =>
        off(each[0]) < off(best[0]) ? each : best,
      );
      return { step: square * INCH, strong };
    },
    /**
     * The squares to draw for a size in mm that someone chose. Far away they are larger, or they
     * would run together, but each of their lines is one of the chosen grid.
     */
    gridOf: (chosen: number, distance: number): { square: number; strong: number } => {
      // Six pixels or more in most windows. Someone who chose a size wants to see it, so that is
      // closer together than the lines ever get when the size follows the zoom.
      const finest = distance / 200;
      let square = chosen;
      if (chosen < finest) {
        const round = marks.find((mark) => mark >= finest && times(mark, chosen));
        square =
          round && round <= finest * MOST_SQUARES
            ? round
            : chosen * 10 ** Math.ceil(Math.log10(finest / chosen));
      }
      const counts = marks.map((mark) => times(mark, square) ?? 0);
      const strong = counts.findLast((count) => count > 1 && count <= MOST_SQUARES);
      return { square, strong: strong ?? 10 };
    },
    /** Common sizes for the grid, in mm. */
    gridChoices: CHOICES[isInches ? (hasFractions ? "fractions" : "decimals") : "mm"].map((each) =>
      exact(each * factor),
    ),
    /** What is wrong with a size for the grid, in mm. */
    whyNotGrid: (mm: number) => {
      if (mm <= 0) return "This has to be more than 0.";
      if (isGridSize(mm)) return undefined;
      const isSmall = mm < SMALLEST_SQUARE;
      const limit = isSmall ? SMALLEST_SQUARE : LARGEST_SQUARE;
      return `This can be ${isSmall ? "no less" : "no more"} than ${size(limit, true)} ${unit}.`;
    },
  };
}

export type Lengths = ReturnType<typeof make>;

const made = new Map<string, Lengths>();
/** Always the same one for the same choices. */
export function lengthsIn(unit: LengthUnit, hasFractions: boolean) {
  const key = `${unit} ${hasFractions}`;
  const lengths = made.get(key) ?? make(unit, hasFractions);
  made.set(key, lengths);
  return lengths;
}

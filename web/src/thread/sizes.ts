import type { ThreadSize } from "@/format";
import type { Face } from "@/server/shapes";

import numbers from "../../../engine/src/everydaycad/threads.json";

/* The common sizes. `threads.py` reads the same numbers, and has the same rules for what fits. */

interface Common {
  name: ThreadSize;
  /** How wide the rod is, over the crests. */
  width: number;
  pitch: number;
}

const NAMES = Object.keys(numbers).filter((name): name is ThreadSize => name in numbers);
const COMMON = NAMES.map((name): Common => ({ name, ...numbers[name] }));
const NEAR = 1e-5;

/** A rod is about as wide as the thread. A hole is anything from the drill for it to its full width. */
function fits({ width, pitch }: Common, diameter: number, isHole: boolean) {
  const [least, most] = [width - (isHole ? 1.25 : 0.35) * pitch, width + 0.1 * pitch];
  return least - NEAR <= diameter && diameter <= most + NEAR;
}

/** The common sizes that fit a round face, the most likely one first. */
export function sizesFor({ radius = 0, hollow = false }: Pick<Face, "radius" | "hollow">) {
  const far = ({ width, pitch }: Common) => Math.abs(width - (hollow ? pitch : 0) - 2 * radius);
  return COMMON.filter((each) => fits(each, 2 * radius, hollow))
    .toSorted((a, b) => far(a) - far(b))
    .map(({ name }) => name);
}

export const pitchOf = (size: ThreadSize) => numbers[size].pitch;

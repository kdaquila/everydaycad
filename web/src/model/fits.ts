import type { Face } from "@/server/shapes";

/** What names are checked against. The numbers are places in the part's list of faces. */
interface Named {
  /** Names of its own. */
  names?: string[];
  /** The faces that meet there. */
  faces?: number[];
  /** The faces next to it. */
  beside: number[];
  /** The same for each piece of an edge that a seam splits. */
  pieces?: number[][];
}

/**
 * Whether a name is true for something, even if it goes by another one now. `fits` in `shapes.py`
 * follows the same rule for scripts.
 */
export function fits(name: string, thing: Named, faces: Face[]) {
  const [, base = name, near] = /^(.+)\[near (.+)\]$/.exec(name) ?? [];
  const namesOf = (place: number) => faces[place]?.names ?? [];
  const isNear = (places: number[]) => {
    const beside = new Set(places.flatMap(namesOf));
    return near!.split(", ").every((each) => beside.has(each));
  };
  if (near && !(thing.pieces ?? [thing.beside]).some(isNear)) return false;
  if (thing.names?.includes(base)) return true;
  const meeting = base.split(" & ");
  const sides = (thing.faces ?? []).map(namesOf);
  return (
    meeting.length === sides.length &&
    meeting.every((each) => sides.some((names) => names.includes(each))) &&
    sides.every((names) => meeting.some((each) => names.includes(each)))
  );
}

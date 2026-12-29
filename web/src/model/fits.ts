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

/** `plate/top[near plate/l4]` is `plate/top`, near `plate/l4`, which can be a piece in the same way. */
function split(name: string) {
  const [, base = name, near] = /^(.+?)\[near (.+)\]$/.exec(name) ?? [];
  // Not at a comma inside the brackets of a piece.
  return { base, near: near?.split(/, (?![^[]*\])/) ?? [] };
}

/** The things on a copy that a name on the original stands for. `on_copy` in `shapes.py` follows the same
 * rule: something can split them there, or what tells them apart can be missing. */
export function fitting<Thing extends Named>(name: string, things: Thing[], faces: Face[]) {
  const found = things.filter((each) => fits(name, each, faces));
  const { base, near } = split(name);
  if (found.length || !near.length) return found;
  const whole = things.filter((each) => fits(base, each, faces));
  return whole.length === 1 ? whole : [];
}

/**
 * Whether a name is true for something, even if it goes by another one now. `_fits` in `shapes.py`
 * follows the same rule for scripts.
 */
export function fits(name: string, thing: Named, faces: Face[]) {
  const { base, near } = split(name);
  const namesOf = (place: number) => faces[place]?.names ?? [];
  /** Itself, if it is a face. */
  const lyingOn: Named[] = thing.faces?.flatMap((place) => faces[place] ?? []) ?? [thing];
  const isNear = (places: number[]) => {
    const beside = new Set(places.flatMap(namesOf));
    return near.every((each) => {
      if (!each.includes("[")) return beside.has(each);
      const piece = split(each);
      const isIt = ({ names }: Named) => names?.includes(piece.base);
      // A face that it lies on has to be that very piece. It can touch another one as well.
      const own = lyingOn.filter(isIt);
      const there = own.length ? own : places.flatMap((place) => faces[place] ?? []).filter(isIt);
      return there.some((face) => {
        const touched = new Set(face.beside.flatMap(namesOf));
        return piece.near.every((it) => touched.has(it));
      });
    });
  };
  if (near.length && !(thing.pieces ?? [thing.beside]).some(isNear)) return false;
  if (thing.names?.includes(base)) return true;
  const meeting = base.split(" & ");
  const sides = (thing.faces ?? []).map(namesOf);
  return (
    meeting.length === sides.length &&
    meeting.every((each) => sides.some((names) => names.includes(each))) &&
    sides.every((names) => meeting.some((each) => names.includes(each)))
  );
}

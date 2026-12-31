import type { EdgeRun } from "@/server/messages";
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
  /** Where an edge starts and ends, with the first of its faces on the left. */
  run?: EdgeRun;
}

/** What `bar/o1 & bar/top[from cut/l1, to cut/l5, along y]` says about where an edge goes. */
interface Told {
  base: string;
  start: string;
  end: string;
  along: string;
}

const TOLD = /^(.+?)\[from ([^,[\]]+), to ([^,[\]]+), along (-?[xyz](?: and -?[xyz])*)\]$/;

function read(name: string): Told | undefined {
  const [, base, start, end, along] = TOLD.exec(name) ?? [];
  return base && start && end && along ? { base, start, end, along } : undefined;
}

const isOnly = (name: string, on: string[], off: string[]) =>
  on.includes(name) && !off.includes(name);

/** The names at the start and end of an edge, with the first face of the base on the left. */
function endsOf({ base }: Told, { run, faces: own = [] }: Named, faces: Face[]) {
  const [first, second, ...others] = base.split(" & ");
  const [a, b] = own.map((place) => faces[place]?.names ?? []);
  if (!run || !first || !second || others.length || !a || !b) return undefined;
  const isTurned = isOnly(first, b, a) && isOnly(second, a, b);
  if (!isTurned && !(isOnly(first, a, b) && isOnly(second, b, a))) return undefined;
  const namesOf = (places: number[]) => new Set(places.flatMap((at) => faces[at]?.names ?? []));
  const [start, end] = [namesOf(run.start), namesOf(run.end)];
  const way = isTurned ? run.way.map((size) => -size) : run.way;
  return isTurned ? { start: end, end: start, way } : { start, end, way };
}

/** Whether it starts and ends there. A face that is at both ends says nothing about that. */
const isBetween = (told: Told, start: Set<string>, end: Set<string>) =>
  start.has(told.start) && !end.has(told.start) && end.has(told.end) && !start.has(told.end);

/** `runs.py` follows the same rule: within 60 degrees of what the name says. */
function goes(told: Told, thing: Named, faces: Face[]) {
  const found = endsOf(told, thing, faces);
  if (!found || !isBetween(told, found.start, found.end)) return false;
  const said = [0, 0, 0];
  for (const each of told.along.split(" and "))
    said["xyz".indexOf(each.at(-1)!)] = each.startsWith("-") ? -1 : 1;
  const dot = said.reduce((sum, size, at) => sum + size * found.way[at]!, 0);
  return dot > 0.5 * Math.hypot(...said);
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
  if (read(name)) return things.filter((each) => fits(name, each, faces));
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
  const told = read(name);
  if (told) return goes(told, thing, faces);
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

/** Whether a name has this start of one in it. `flip/2(` isn't in `my-flip/2(peg/top)`. */
function isIn(start: string, name: string) {
  for (let at = name.indexOf(start); at >= 0; at = name.indexOf(start, at + 1))
    if (!/[\w-]/.test(name[at - 1] ?? "")) return true;
  return false;
}

/**
 * The same as `fitting`, for a name that says where the edge goes on the original. If both faces at its
 * ends are on the copy too, they are enough. Otherwise only the engine knows which one it is, so then
 * this finds none. `flips` are the mirrors, by how the names of what they made start.
 */
export function fittingOnCopy<Thing extends Named>(
  name: string,
  original: string,
  things: Thing[],
  faces: Face[],
  flips: string[],
) {
  const [told, was] = [read(name), read(original)];
  if (!told || !was) return fitting(name, things, faces);
  if (told.start === was.start || told.end === was.end) return [];
  // The other way round in a mirror, and back again in the mirror of that.
  const isFlipped = flips.filter((start) => isIn(start, told.start)).length % 2 === 1;
  const seen = isFlipped ? { ...told, start: told.end, end: told.start } : told;
  const found = things.filter((each) => {
    const ends = endsOf(seen, each, faces);
    return ends && isBetween(seen, ends.start, ends.end);
  });
  return found.length === 1 ? found : [];
}

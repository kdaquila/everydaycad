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

/** Whether a face is only at this end. One that is at both says nothing about which way it goes. */
const isOnlyIn = (name: string, here: Set<string>, there: Set<string>) =>
  here.has(name) && !there.has(name);

/** Whether it goes within 60 degrees of what the name says, as in `told.py`. */
export function isWay(words: string, way: number[], least = 0.5) {
  return saidWay(words).reduce((sum, size, at) => sum + size * way[at]!, 0) > least;
}

/** The way that words such as `x and -y` say, with a length of 1. */
export function saidWay(words: string): [number, number, number] {
  const said: [number, number, number] = [0, 0, 0];
  for (const each of words.split(" and "))
    said["xyz".indexOf(each.at(-1)!)] = each.startsWith("-") ? -1 : 1;
  const [x, y, z] = said;
  const size = Math.hypot(x, y, z);
  return [x / size, y / size, z / size];
}

/**
 * The axes that something goes along, the way that names say it, as in `told.py`. That is one axis, or
 * halfway between two or three: whichever is closest.
 */
export function wordsFor(way: number[]) {
  const order = [0, 1, 2].toSorted((a, b) => Math.abs(way[b]!) - Math.abs(way[a]!));
  // A bit less for more of them, so that those halfway don't go back and forth.
  const fit = (count: number) =>
    order.slice(0, count).reduce((sum, at) => sum + Math.abs(way[at]!), 0) / Math.sqrt(count) -
    count * 1e-6;
  const count = [1, 2, 3].reduce((best, each) => (fit(each) > fit(best) ? each : best));
  return order
    .slice(0, count)
    .toSorted((a, b) => a - b)
    .map((at) => `${way[at]! < 0 ? "-" : ""}${"xyz"[at]}`)
    .join(" and ");
}

/** `runs.py` follows the same rule. */
function goes(told: Told, thing: Named, faces: Face[]) {
  const ends = endsOf(told, thing, faces);
  return (
    ends !== undefined &&
    isOnlyIn(told.start, ends.start, ends.end) &&
    isOnlyIn(told.end, ends.end, ends.start) &&
    isWay(told.along, ends.way)
  );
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

/** What says its side of the axis of a revolve, such as `knob/l1(start)`. As in `format.py`. */
const WITH_SIDE =
  /((?:[a-z0-9-]+\/)+(?:[a-z]+[0-9]+|start|end))\((?:start|middle|end|left|right|above|below)\)/g;

/** What says its side of an axis in the names of these faces. */
const withSide = new WeakMap<Face[], Set<string>>();

/** Without the sides that no face says any more, as a line that no longer crosses the axis has only one.
 * `without_sides` in `format.py` follows the same rule. */
function withoutSides(name: string, faces: Face[]) {
  return name.replace(WITH_SIDE, (all: string, plain: string) => {
    let known = withSide.get(faces);
    if (!known) {
      const found = faces.flatMap(({ names }) =>
        names.flatMap((it) => [...it.matchAll(WITH_SIDE)]),
      );
      known = new Set(found.map((it) => it[1] ?? ""));
      withSide.set(faces, known);
    }
    return known.has(plain) ? all : plain;
  });
}

/**
 * Whether a name is true for something, even if it goes by another one now. `_fits` in `shapes.py`
 * follows the same rule for scripts.
 */
export function fits(called: string, thing: Named, faces: Face[]) {
  const name = withoutSides(called, faces);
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

/**
 * The things on a copy that a name on it stands for, given what that is on the original. `_going` in
 * `shapes.py` follows the same rule: something can split an edge there, or it can end at another face.
 */
export function fittingOnCopy<Thing extends Named>(
  name: string,
  original: string,
  things: Thing[],
  faces: Face[],
) {
  const [told, was] = [read(name), read(original)];
  if (!told || !was) return fitting(name, things, faces);
  const going = things.flatMap((thing) => {
    const ends = endsOf(told, thing, faces);
    if (!ends || !isWay(told.along, ends.way)) return [];
    const isFrom = isOnlyIn(told.start, ends.start, ends.end);
    const isTo = isOnlyIn(told.end, ends.end, ends.start);
    return [{ thing, count: Number(isFrom) + Number(isTo) }];
  });
  const having = (least: number) =>
    going.flatMap(({ thing, count }) => (count === least ? [thing] : []));
  const only = (found: Thing[]) => (found.length === 1 ? found : []);
  if (having(2).length) return only(having(2));
  if (having(1).length) return having(1);
  // A face that isn't copied can be another one there, but not one that is.
  return told.start === was.start && told.end === was.end ? only(having(0)) : [];
}

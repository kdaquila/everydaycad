import type { Variable } from "@/format";

import { INCH, type LengthUnit } from "./lengths";

/*
 * What someone types in a file that is in inches is written into the file with its unit, as a plain
 * number there is in mm. For that, this reads a formula just like `formulas.py` does, and finds the
 * numbers that stand for a length: `2` is kept as `2 in`, and `width + 2` as `width + 2 in`.
 */

/** The powers of length and angle, or nothing if nobody can tell. */
type Units = readonly [length: number, angle: number] | undefined;

const PLAIN: Units = [0, 0];
const isPlain = (units: Units) => units !== undefined && !units[0] && !units[1];
const isLength = (units: Units) => units !== undefined && units[0] === 1 && !units[1];

type Node = { end: number; units: Units } & (
  | { kind: "number"; isWhole: boolean; isBare: boolean; value: number }
  | { kind: "variable"; name: string }
  | { kind: "pi" }
  | { kind: "brackets" | "sign"; inside: Node; isMinus?: boolean }
  | { kind: "call"; name: string; values: Node[] }
  | { kind: "power"; base: Node; by: Node }
  | { kind: "sum"; a: Node; b: Node }
  | { kind: "times" | "over"; a: Node; b: Node }
);

const IN_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: INCH };
const TOKEN =
  /\s*(?:(?<number>(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*(?<unit>mm|cm|m|in|deg)(?![\p{L}\p{N}_]))?|(?<name>[A-Za-z_][\p{L}\p{N}_]*)|(?<sign>\S))/gu;
const SAME = new Set(["abs", "round", "floor", "ceil"]);
const FROM_ANGLE = new Set(["sin", "cos", "tan"]);
const TO_ANGLE = new Set(["asin", "acos", "atan"]);
const MOST = new Set(["min", "max"]);

interface Token {
  number?: string;
  unit?: string;
  name?: string;
  sign?: string;
  end: number;
}

class NotRead extends Error {}

/** The units of something that is made of these, where a plain number goes along with the others. */
const together = (all: Units[]): Units =>
  all.includes(undefined) ? undefined : (all.find((each) => !isPlain(each)) ?? PLAIN);

function parse(text: string, unitsOf: (name: string) => Units, hasFractions: boolean): Node {
  const tokens: Token[] = [...text.matchAll(TOKEN)].map((found) => ({
    ...found.groups,
    end: found.index + found[0].length,
  }));
  let at = 0;
  const take = (signs: string) => {
    const sign = tokens[at]?.sign;
    if (!sign || !signs.includes(sign)) return undefined;
    at++;
    return sign;
  };
  const lastEnd = () => tokens[at - 1]!.end;

  const isWhole = (token?: Token) => /^\d+$/.test(token?.number ?? "");
  /** `3/4 in`, `1 1/2 in` or `1 1/2`. A plain `3/4` is an ordinary division. */
  function fraction(first: Token): Node | undefined {
    if (!isWhole(first) || first.unit) return undefined;
    const second = tokens[at];
    const isMixed = isWhole(second) && !second?.unit && tokens[at + 1]?.sign === "/";
    const from = isMixed ? at + 1 : at;
    const below = tokens[from + 1];
    if (tokens[from]?.sign !== "/" || !isWhole(below)) return undefined;
    if (!isMixed && !below!.unit) return undefined;
    at = from + 2;
    const [whole, top] = isMixed ? [first.number, second!.number] : ["0", first.number];
    return number(below!, Number(whole) + Number(top) / Number(below!.number), false);
  }
  const number = ({ unit, end }: Token, value: number, whole: boolean): Node => ({
    kind: "number",
    end,
    units: unit ? (unit === "deg" ? [0, 1] : [1, 0]) : PLAIN,
    isWhole: whole,
    isBare: !unit,
    value: value * (IN_MM[unit ?? ""] ?? 1),
  });

  function atom(): Node {
    const token = tokens[at++];
    if (token?.number)
      return (
        (hasFractions && fraction(token)) || number(token, Number(token.number), isWhole(token))
      );
    if (token?.name === "pi") return { kind: "pi", end: token.end, units: PLAIN };
    if (token?.name) {
      const { name } = token;
      const isCall = SAME.has(name) || FROM_ANGLE.has(name) || TO_ANGLE.has(name);
      if (!isCall && !MOST.has(name) && name !== "sqrt")
        return { kind: "variable", name, end: token.end, units: unitsOf(name) };
      if (!take("(")) throw new NotRead();
      const values = [sum()];
      while (take(",")) values.push(sum());
      if (!take(")") || (values.length > 1 && !MOST.has(name))) throw new NotRead();
      const inside = together(values.map(({ units }) => units));
      const units: Units =
        name === "sqrt"
          ? inside && [inside[0] / 2, inside[1] / 2]
          : FROM_ANGLE.has(name)
            ? PLAIN
            : TO_ANGLE.has(name)
              ? [0, 1]
              : inside;
      return { kind: "call", name, values, end: lastEnd(), units };
    }
    if (token?.sign !== "(") throw new NotRead();
    const inside = sum();
    if (!take(")")) throw new NotRead();
    return { kind: "brackets", inside, end: lastEnd(), units: inside.units };
  }
  function power(): Node {
    const base = atom();
    if (!take("^")) return base;
    const by = signed();
    const exponent = numberIn(by);
    const units: Units = isPlain(base.units)
      ? PLAIN
      : base.units && exponent !== undefined
        ? [base.units[0] * exponent, base.units[1] * exponent]
        : undefined;
    return { kind: "power", base, by, end: lastEnd(), units };
  }
  function signed(): Node {
    const sign = take("+-");
    if (!sign) return power();
    const inside = signed();
    return { kind: "sign", inside, isMinus: sign === "-", end: inside.end, units: inside.units };
  }
  function product(): Node {
    let a = signed();
    for (let sign = take("*/"); sign; sign = take("*/")) {
      const b = signed();
      const by = sign === "*" ? 1 : -1;
      const units: Units = a.units &&
        b.units && [a.units[0] + by * b.units[0], a.units[1] + by * b.units[1]];
      a = { kind: by > 0 ? "times" : "over", a, b, end: b.end, units };
    }
    return a;
  }
  function sum(): Node {
    let a = product();
    while (take("+-")) {
      const b = product();
      a = { kind: "sum", a, b, end: b.end, units: together([a.units, b.units]) };
    }
    return a;
  }

  const all = sum();
  if (at < tokens.length) throw new NotRead();
  return all;
}

/** The value of only a number, with or without a unit, and nothing for any more than that. */
function numberIn(node: Node): number | undefined {
  if (node.kind === "number") return node.value;
  if (node.kind !== "sign") return undefined;
  const value = numberIn(node.inside);
  return value === undefined || !node.isMinus ? value : -value;
}

const isSize = (units: Units) =>
  units !== undefined && [units[0], units[1]].every((each) => each === 0 || each === 1);

/** As the engine reads it: with fractions only if it comes to no size without them. */
function reading(text: string, unitsOf: (name: string) => Units): Node | undefined {
  for (const hasFractions of [false, true])
    try {
      const node = parse(text, unitsOf, hasFractions);
      if (hasFractions || (isSize(node.units) && isSound(node))) return node;
    } catch (error) {
      if (!(error instanceof NotRead)) throw error;
    }
  return undefined;
}

/** Whether nothing in it is added up that doesn't go together, such as a length and an area. */
function isSound(node: Node): boolean {
  const parts = partsOf(node);
  if (!parts.every(isSound)) return false;
  if (node.kind !== "sum" && !(node.kind === "call" && MOST.has(node.name))) return true;
  const sizes = parts.map(({ units }) => units).filter((units) => units && !isPlain(units));
  return new Set(sizes.map(String)).size < 2;
}

function partsOf(node: Node): Node[] {
  if ("inside" in node) return [node.inside];
  if ("values" in node) return node.values;
  if ("base" in node) return [node.base, node.by];
  return "a" in node ? [node.a, node.b] : [];
}

/** What the units of each variable are, worked out once. */
function unitsIn(variables: readonly Variable[]) {
  const known = new Map<string, Units>();
  const unitsOf = (name: string): Units => {
    if (known.has(name)) return known.get(name);
    known.set(name, undefined); // One that goes around in circles has none.
    const value = variables.find((variable) => variable.name === name)?.value;
    const units =
      typeof value === "number"
        ? PLAIN
        : value === undefined
          ? undefined
          : reading(value, unitsOf)?.units;
    known.set(name, units);
    return units;
  };
  return unitsOf;
}

const hasVariable = (node: Node): boolean =>
  node.kind === "variable" || partsOf(node).some(hasVariable);

/** A length is made this many times as big at most. By more, it is a number of things so far apart. */
const SCALE = 5;

/**
 * The variables that a formula for a length shows to be one, such as `width` in `width / 2 + 3`, and
 * all that it uses. In `width * 2` it is one, and in `count * 25` it more likely isn't.
 */
export function wantedAsLength(text: string, variables: readonly Variable[]) {
  const [wanted, used] = [new Set<string>(), new Set<string>()];
  const node = reading(text, unitsIn(variables));
  function want(each: Node): void {
    if (each.kind === "variable") wanted.add(each.name);
    else if (each.kind === "over") {
      // Not in `60 / count`, or in `area / width`.
      if (isPlain(each.b.units)) want(each.a);
    } else if (each.kind === "times") {
      const factors = factorsOf(each);
      const [one, ...more] = factors.filter(hasVariable);
      const numbers = factors.map((factor) => numberIn(factor) ?? 1);
      if (one && !more.length && Math.abs(numbers.reduce((a, b) => a * b)) < SCALE) want(one);
    } else if (each.kind === "call" ? SAME.has(each.name) || MOST.has(each.name) : true)
      if (each.kind !== "power") partsOf(each).forEach(want);
  }
  function note(each: Node): void {
    if (each.kind === "variable") used.add(each.name);
    partsOf(each).forEach(note);
  }
  if (node) {
    want(node);
    note(node);
  }
  return { wanted, used };
}

/** What is multiplied in this, without what it is divided by. */
function factorsOf(node: Node): Node[] {
  if (node.kind === "brackets" || node.kind === "sign") return factorsOf(node.inside);
  if (node.kind === "times") return [...factorsOf(node.a), ...factorsOf(node.b)];
  return node.kind === "over" ? factorsOf(node.a) : [node];
}

const isAdded = (node: Node) =>
  node.kind === "sum" || (node.kind === "call" && MOST.has(node.name));

/** Whether it is `3/4`, which reads best as `3/4 in`. */
const isFraction = (node: Node) =>
  node.kind === "over" &&
  [node.a, node.b].every((each) => each.kind === "number" && each.isWhole && each.isBare);

/** A formula where a plain number could be the size or how many of them there are. */
class Unclear extends Error {}

/** Puts the unit behind the plain numbers in this that stand for a length. */
function withUnit(text: string, all: Node, unit: LengthUnit) {
  const places = new Map<number, string>();

  /** Makes a length of something without a unit, as `count * 1 in` of a variable. */
  function give(node: Node): void {
    if (isFraction(node)) {
      places.set(node.end, ` ${unit}`);
      return;
    }
    if (node.kind === "brackets" || node.kind === "sign") {
      give(node.inside);
      return;
    }
    if (isAdded(node)) {
      partsOf(node).forEach(give);
      return;
    }
    if (node.kind === "number") {
      if (node.value) places.set(node.end, ` ${unit}`);
      return;
    }
    if (node.kind === "times" || node.kind === "over") {
      const factors = factorsOf(node);
      const added = factors.find((each) => isAdded(each) && hasVariable(each));
      const own = factors.filter((each) => !hasVariable(each));
      if (added) give(added);
      else if (own.length < factors.length) {
        if (own.length) throw new Unclear();
        give(factors[0]!);
      } else if (node.kind === "over" && isFraction(node.a)) give(node.a);
      else give(factors.find((each) => each.kind === "number") ?? factors[0]!);
      return;
    }
    if (node.kind !== "variable" && hasVariable(node)) throw new Unclear();
    places.set(node.end, ` * 1 ${unit}`);
  }

  /** A plain number that is added to a length is one too, however deep that is. */
  function look(node: Node): void {
    partsOf(node).forEach(look);
    if (!isAdded(node) || !isLength(node.units)) return;
    for (const each of partsOf(node)) if (isPlain(each.units)) give(each);
  }

  look(all);
  if (isPlain(all.units)) give(all);
  return [...places]
    .toSorted(([a], [b]) => b - a)
    .reduce((now, [at, added]) => now.slice(0, at) + added + now.slice(at), text);
}

/** At the end of what was typed, where nobody can tell what it means. The engine refuses that. */
export const UNCLEAR = " ?";
export const WHY_UNCLEAR = "Give the numbers in this a unit, such as 2 in.";

/** What goes into the file for a length that was typed. A plain number in it is in this unit. */
export function toFile(typed: string, unit: LengthUnit, variables: readonly Variable[]): string {
  const text = typed.trim();
  const node = unit === "mm" ? undefined : reading(text, unitsIn(variables));
  if (!node) return typed;
  try {
    return withUnit(text, node, unit);
  } catch (error) {
    if (error instanceof Unclear) return text + UNCLEAR;
    throw error;
  }
}

/**
 * A formula of the file as it is shown where a plain number is in inches: one that was typed as
 * `width + 2` with millimeters says `width + 2 mm`.
 */
export function clearly(formula: string, variables: readonly Variable[]): string {
  const node = reading(formula, unitsIn(variables));
  if (!node) return formula;
  try {
    return withUnit(formula, node, "mm");
  } catch (error) {
    if (error instanceof Unclear) return formula;
    throw error;
  }
}

/** How big this is in mm if it is only a number, such as 18, "2 in" or "3/4 in". */
export function plainSize(size: number | string): number | undefined {
  if (typeof size === "number") return size;
  const node = reading(size.trim(), () => undefined);
  return node && (isPlain(node.units) || isLength(node.units)) ? numberIn(node) : undefined;
}

/** Whether a value of the file has no unit, such as how many there are of something. */
export function hasNoUnit(value: number | string, variables: readonly Variable[]) {
  return (
    typeof value === "number" || isPlain(reading(value, unitsIn(variables))?.units ?? undefined)
  );
}

/** A plain fraction such as "3/4 in" or "2 in" without its unit, or nothing for any other formula. */
export const inchesIn = (formula: string) =>
  /^\s*([-+]?\s*(?:(?:\d+\s+)?\d+\s*\/\s*\d+|(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?))\s*in\s*$/.exec(
    formula,
  )?.[1];

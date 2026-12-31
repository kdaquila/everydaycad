import { create } from "zustand";

import type { Sketch } from "@/format";

import { type Dimension, spanOf } from "./dimensions/geometry";
import { useSizing } from "./dimensions/sizing";
import { lostIn } from "./lost";
import { isSameEdge, quartersCalled } from "./outside";
import { pairQuarters, readQuarter } from "./quarters";
import { type Rule, rulesOf } from "./rules";
import { openSketch, useSketch } from "./state";
import type { Pick } from "./tools/constraints/pairing";
import { selectItems } from "./tools/editing/editing";
import { solvedIn } from "./built";
import { type Find, finder } from "./where";
import { withSides } from "./whichSide";

/* Tying a constraint or dimension to something else, once what it was tied to is gone. */

export const usePickAgain = create<{ rule?: string; hovered?: Pick }>(() => ({}));

export const ruleIn = (sketch: Sketch | undefined, id: string | undefined) =>
  sketch && rulesOf(sketch).find((rule) => rule.id === id);

/** Whether something else can be picked for this one. */
export const canPickAgain = (sketch: Sketch, rule: Rule) => lostIn(sketch, rule) !== undefined;

/** Asks what a constraint or dimension of the open sketch should be tied to instead. A tool that
 * is drawing has to be put away first. */
export function pickRuleAgain(id: string) {
  if (!ruleIn(openSketch(), id)) return;
  useSizing.setState({ picks: [], mouse: undefined });
  useSketch.setState({ tool: "pickAgain" });
  usePickAgain.setState({ rule: id });
  selectItems([id]);
}

/** The projected quarters of the same tilted circle as this one, with itself, or nothing if it isn't one. */
export function quartersWith(sketch: Sketch, rule: Rule | undefined) {
  const mine = rule?.kind === "projected" ? readQuarter(rule.items[1]) : undefined;
  if (!mine) return undefined;
  return sketch.constraints.flatMap((each) =>
    each.kind === "projected" && isSameEdge(readQuarter(each.items[1])?.edge ?? "", mine.edge)
      ? [{ id: each.id, shape: each.items[0], name: each.items[1] }]
      : [],
  );
}

/**
 * The sketch with quarters of this tilted circle in place of all those that come from the same one as this
 * constraint. They came in together, so one click is for all of them. Nothing if it isn't tilted here.
 */
export function withQuartersOf(sketch: Sketch, id: string, picked: string): Sketch | undefined {
  const old = quartersWith(sketch, ruleIn(sketch, id));
  const four = quartersCalled(sketch, picked);
  if (!old || !four) return undefined;
  const { names } = pairQuarters(
    old.slice(0, four.length).map(({ name }) => name),
    four,
  );
  const next = new Map(names.map((name, index) => [old[index]!.id, name]));
  return {
    ...sketch,
    constraints: sketch.constraints.map((each) => {
      const name = next.get(each.id);
      return each.kind === "projected" && name !== undefined
        ? { ...each, items: [each.items[0], name] }
        : each;
    }),
  };
}

/** The same angle can be named in four ways. This is the one that is nearest to its size. */
function nearestAngle(rule: Dimension, find: Find, size: number | undefined): Dimension {
  const [a, b] = rule.items;
  if (rule.kind !== "angle" || b === undefined || size === undefined) return rule;
  const { reverse: _, ...rest } = rule;
  const options: Dimension[] = [
    { ...rest, items: [a, b] },
    { ...rest, items: [b, a] },
    { ...rest, items: [a, b], reverse: true },
    { ...rest, items: [b, a], reverse: true },
  ];
  const off = (each: Dimension) => Math.abs((spanOf(each, find)?.size ?? Infinity) - size);
  return options.toSorted((x, y) => off(x) - off(y))[0] ?? rule;
}

/** Its side was that of what is gone. */
function withoutSide<Each extends Rule>(rule: Each): Each {
  const next = { ...rule };
  if ("side" in next) delete next.side;
  if ("toward" in next) delete next.toward;
  if ("touches" in next) delete next.touches;
  return next;
}

/** The sketch with this in place of what is gone. `size` is what a formula for an angle comes to. */
export function withInstead(sketch: Sketch, id: string, picked: string, size?: number): Sketch {
  const rule = ruleIn(sketch, id);
  const lost = rule && lostIn(sketch, rule);
  if (!rule || lost === undefined) return sketch;
  // Between two things, circles and arcs count from their centers.
  const isBetween = sketch.dimensions.some((each) => each.id === id && each.items.length === 2);
  const name = (isBetween && finder(sketch)(picked)?.center) || picked;
  const swap = (each: string) => (each === lost ? name : each);
  const change = <Each extends Rule>(each: Each): Each =>
    each.id === id
      ? {
          ...each,
          // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- There are as many as before.
          items: each.items.map(swap) as Each["items"],
          ...("about" in each && { about: swap(each.about) }),
        }
      : each;
  const next = {
    ...sketch,
    constraints: sketch.constraints.map((each) =>
      each.id === id ? withoutSide(change(each)) : each,
    ),
    dimensions: sketch.dimensions.map((each) =>
      each.id === id ? withoutSide(change(each)) : each,
    ),
  };
  const find = finder(next);
  const instead = {
    ...next,
    dimensions: next.dimensions.map((each) =>
      each.id === id
        ? nearestAngle(each, find, typeof each.value === "number" ? each.value : size)
        : each,
    ),
  };
  // It goes to the side of that where it is shown now.
  return withSides(instead, solvedIn(sketch), [id]);
}

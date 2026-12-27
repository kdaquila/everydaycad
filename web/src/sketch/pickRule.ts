import { create } from "zustand";

import type { Sketch } from "@/format";

import { type Dimension, spanOf } from "./dimensions/geometry";
import { lostIn } from "./lost";
import { editSketch, startTool } from "./mode";
import { type Rule, rulesOf } from "./rules";
import { openSketch } from "./state";
import type { Pick } from "./tools/constraints/pairing";
import { selectItems } from "./tools/editing/editing";
import { type Find, finder } from "./where";

/* Tying a constraint or dimension to something else, once what it was tied to is gone. */

export const usePickAgain = create<{ rule?: string; hovered?: Pick }>(() => ({}));

export const ruleIn = (sketch: Sketch | undefined, id: string | undefined) =>
  sketch && rulesOf(sketch).find((rule) => rule.id === id);

/** Whether something else can be picked for this one. */
export const canPickAgain = (sketch: Sketch, rule: Rule) => lostIn(sketch, rule) !== undefined;

/** Asks what a constraint or dimension should be tied to instead. Opens the sketch if it isn't. */
export function pickRuleAgain(sketchId: string, id: string) {
  if (openSketch()?.id !== sketchId) editSketch(sketchId);
  const sketch = openSketch();
  const rule = ruleIn(sketch, id);
  if (!sketch || sketch.id !== sketchId || !rule) return;
  startTool("pickAgain");
  usePickAgain.setState({ rule: id });
  selectItems([id]);
}

/** The same angle can be named in four ways. This is the one that is nearest to what it was. */
function nearestAngle(rule: Dimension, find: Find): Dimension {
  const [a, b] = rule.items;
  if (rule.kind !== "angle" || b === undefined || typeof rule.value !== "number") return rule;
  const wanted = rule.value;
  const { reverse: _, ...rest } = rule;
  const options: Dimension[] = [
    { ...rest, items: [a, b] },
    { ...rest, items: [b, a] },
    { ...rest, items: [a, b], reverse: true },
    { ...rest, items: [b, a], reverse: true },
  ];
  const off = (each: Dimension) => Math.abs((spanOf(each, find)?.size ?? Infinity) - wanted);
  return options.toSorted((x, y) => off(x) - off(y))[0] ?? rule;
}

/** The sketch with this in place of what is gone. */
export function withInstead(sketch: Sketch, id: string, name: string): Sketch {
  const rule = ruleIn(sketch, id);
  const lost = rule && lostIn(sketch, rule);
  if (!rule || lost === undefined) return sketch;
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
    constraints: sketch.constraints.map(change),
    dimensions: sketch.dimensions.map(change),
  };
  const find = finder(next);
  return {
    ...next,
    dimensions: next.dimensions.map((each) => (each.id === id ? nearestAngle(each, find) : each)),
  };
}

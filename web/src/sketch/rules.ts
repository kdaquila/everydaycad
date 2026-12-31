import type { EcadDocument, Sketch } from "@/format";
import { stepsIn } from "@/model/names";
import type { IconName } from "@/pieces/Icon";
import { lengthsNow } from "@/units/now";
import { inField } from "@/units/typing";

import { AXES, isAxis } from "./axes";
import { markerInWords, readMarker } from "./markers";
import { drawnCalled, kindCalled } from "./others";
import { isCorner, isOutside } from "./outside";
import { readQuarter } from "./quarters";
import { readSide } from "./sides";
import { itemsOf } from "./tools/editing/reshape";

/* What constraints and dimensions are called. */

export type Constraint = Sketch["constraints"][number];
export type Rule = Constraint | Sketch["dimensions"][number];

export const rulesOf = (sketch: Sketch): Rule[] => [...sketch.constraints, ...sketch.dimensions];

export const KINDS: Record<Constraint["kind"], { name: string; icon: IconName }> = {
  coincident: { name: "Coincident", icon: "coincident" },
  midpoint: { name: "Midpoint", icon: "midpoint" },
  horizontal: { name: "Horizontal", icon: "horizontal" },
  vertical: { name: "Vertical", icon: "vertical" },
  tangent: { name: "Tangent", icon: "tangent" },
  equal: { name: "Equal", icon: "equal" },
  parallel: { name: "Parallel", icon: "parallel" },
  perpendicular: { name: "Perpendicular", icon: "perpendicular" },
  symmetric: { name: "Symmetry", icon: "mirror" },
  polygon: { name: "Polygon", icon: "polygon" },
  projected: { name: "Projected", icon: "project" },
};

/** A size as someone would write it: formulas as they are, and numbers without a long tail. */
function sizeInWords({ kind, value }: Sketch["dimensions"][number]) {
  const lengths = lengthsNow();
  if (kind !== "angle" && lengths.isInches) return inField(String(value));
  return typeof value === "number" ? String(Math.round(value * 1000) / 1000) : value;
}

const isDimension = (rule: Rule): rule is Sketch["dimensions"][number] => "value" in rule;

/** What something in a sketch is called: its own name, or else what it is. */
export function itemName(sketch: Sketch, id: string, document?: EcadDocument) {
  if (id === "origin") return "origin";
  if (isAxis(id)) return AXES[id].name;
  if (isOutside(id)) {
    const drawn = drawnCalled(document, id);
    if (drawn) {
      const { other, item } = drawn;
      const shape = other.shapes.find((each) => each.id === item);
      const called = shape?.name ?? kindCalled(drawn);
      return called ? `${called} of ${other.name}` : `something in ${other.name}`;
    }
    const step = document?.steps.find((each) => each.id === stepsIn(id)[0]);
    const marker = readMarker(id);
    if (marker) return markerInWords(marker.kind, step?.name ?? marker.id);
    const isTilted = readQuarter(id) !== undefined;
    const kind = isTilted
      ? "tilted circle"
      : readSide(id)
        ? "side"
        : isCorner(id)
          ? "corner"
          : "edge";
    return step ? `${kind} of ${step.name}` : `outside ${kind}`;
  }
  const shape = sketch.shapes.find((each) => each.id === id);
  return shape ? (shape.name ?? shape.kind) : "point";
}

/** Such as "Equal, line to line". */
export function ruleName(sketch: Sketch, rule: Rule, document?: EcadDocument) {
  if (isDimension(rule)) return `Dimension ${sizeInWords(rule)}`;
  const { name } = KINDS[rule.kind];
  if (rule.kind === "polygon") return `${name}, ${rule.items.length} sides`;
  const items = rule.items.map((id) => itemName(sketch, id, document));
  const about =
    rule.kind === "symmetric" ? ` across ${itemName(sketch, rule.about, document)}` : "";
  return `${name}, ${items.join(" to ")}${about}`;
}

const SHOWN = 4;

/** These in one phrase, such as "Horizontal and 2 × Equal". */
export function rulesInWords(sketch: Sketch, ids: string[]) {
  const counts = new Map<string, number>();
  for (const rule of rulesOf(sketch)) {
    if (!ids.includes(rule.id)) continue;
    const name = isDimension(rule) ? `dimension ${sizeInWords(rule)}` : KINDS[rule.kind].name;
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const names = [...counts].map(([name, count]) => (count > 1 ? `${count} × ${name}` : name));
  if (names.length > SHOWN) return `${ids.length} constraints and dimensions`;
  return [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");
}

/** The points and shapes that a constraint or dimension is about. */
export const itemsOfRule = (sketch: Sketch, id: string) => {
  const rule = rulesOf(sketch).find((each) => each.id === id);
  return rule ? itemsOf(rule) : [];
};

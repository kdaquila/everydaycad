import { cn } from "cn";
import { memo, useState } from "react";

import type { Position, Sketch } from "@/format";
import { Icon, type IconName } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { useCurrentDocument } from "@/state/file";
import { lensOf } from "@/view/lens";
import { IN_VIEW } from "@/view/useMouse";
import { useView } from "@/view/view";
import { useLengths } from "@/units/now";

import { solvedIn, useBuilt } from "./built";
import { labelsOf, placesOn } from "./dimensions/labels";
import { holdLook } from "./holds";
import { type Anchor, placeIcons } from "./iconPlaces";
import { toPixel } from "./plane";
import { useRattle } from "./rattle";
import { useLost } from "./lost";
import { passWheel } from "./overlay";
import { type Constraint, KINDS, ruleName } from "./rules";
import { useShown } from "./SketchView";
import { useSolving } from "./solving";
import { useOpenSketch, useSketch } from "./state";
import { sharedEnds } from "./tools/constraints/pairing";
import { hoverItem, selectItems, useEditing } from "./tools/editing/editing";
import { type Find, finder, middle, type Where } from "./where";

/* A small icon for each constraint in the open sketch, beside what it holds. */

/** Where a circle touches something. */
function touch(round: Where, other: Where): Position {
  const [x, y] = round.at;
  if (!other.ends) {
    const [dx, dy] = [other.at[0] - x, other.at[1] - y];
    const far = Math.hypot(dx, dy) || 1;
    // Inside the other one, they touch on the far side.
    const isInside = far < Math.max(round.radius ?? 0, other.radius ?? 0);
    const side = isInside && (round.radius ?? 0) < (other.radius ?? 0) ? -1 : 1;
    const reach = (side * (round.radius ?? 0)) / far;
    return [x + dx * reach, y + dy * reach];
  }
  const [[ax, ay], [bx, by]] = other.ends;
  const [wx, wy] = [bx - ax, by - ay];
  const part = ((x - ax) * wx + (y - ay) * wy) / (wx * wx + wy * wy || 1);
  return [ax + wx * part, ay + wy * part];
}

/** Where a curve touches something else: its place that is nearest to doing so. */
function touchOn(along: Position[], other: Where): Position {
  const [[ax, ay], [bx, by]] = other.ends ?? [other.at, other.at];
  const far = Math.hypot(bx - ax, by - ay) || 1;
  const off = ([x, y]: Position) =>
    other.ends
      ? Math.abs((x - ax) * (by - ay) - (y - ay) * (bx - ax)) / far
      : Math.abs(Math.hypot(x - ax, y - ay) - (other.radius ?? 0));
  return along.reduce((best, at) => (off(at) < off(best) ? at : best));
}

/** What the icon goes beside. */
function spotOf(rule: Constraint, find: Find, sketch: Sketch): Where | undefined {
  const items = rule.items.map(find);
  const there = items.filter((where) => where !== undefined);
  // An axis goes on forever, so there is no place on it that the icon belongs to.
  const [first, second] = there.toSorted(
    (a, b) => Number(a.isEndless ?? false) - Number(b.isEndless ?? false),
  );
  const last = there.findLast(({ isEndless }) => !isEndless) ?? first;
  // One end can be lost. Its icon is then what there is to remove.
  if (!first || !last) return undefined;
  switch (rule.kind) {
    case "coincident":
    case "midpoint":
      return (
        there.find(({ ends, radius, along }) => !ends && !along && radius === undefined) ?? first
      );
    case "tangent":
      if (!second) return first;
      if (first.along ?? second.along) {
        const [point] = sharedEnds(sketch, rule.items[0], rule.items[1]);
        const [curve, other] = first.along ? [first, second] : [second, first];
        return (point !== undefined && find(point)) || { at: touchOn(curve.along!, other) };
      }
      return { at: first.radius === undefined ? touch(second, first) : touch(first, second) };
    case "symmetric":
      return { at: middle(first.at, last.at) };
    case "polygon": {
      const [x, y] = there.reduce(([ax, ay], { at }) => [ax + at[0], ay + at[1]], [0, 0]);
      return { at: [x / there.length, y / there.length] };
    }
    case "perpendicular": {
      const [a, b] = rule.items.map((id) => {
        const shape = sketch.shapes.find((each) => each.id === id);
        return shape?.kind === "line" ? [shape.start, shape.end] : [];
      });
      const shared = a?.find((id) => b?.includes(id));
      return (shared && find(shared)) || last;
    }
    default:
      // Equal circles: on the rim, as the middle already has the center.
      return last.radius === undefined
        ? last
        : {
            at: [last.at[0] + last.radius * Math.SQRT1_2, last.at[1] + last.radius * Math.SQRT1_2],
          };
  }
}

export function ConstraintIcons() {
  const saved = useOpenSketch();
  return saved && <Icons saved={saved} />;
}

function Icons({ saved }: { saved: Sketch }) {
  // The view moving is what moves these.
  useView();
  useBuilt();
  useLengths();
  const document = useCurrentDocument();
  const sketch = useShown(saved);
  const place = useSketch((state) => state.open?.place);
  const element = useSketch((state) => state.element);
  const isDrawing = useSketch((state) => state.tool !== undefined);
  const isSwaying = useRattle((state) => state.freedoms !== undefined);
  const { selected, hovered, doomed, moving } = useEditing();
  const holding = useSolving((state) => state.holding);
  const clashing = useSolving((state) => state.clashing);
  const lost = useLost(saved);
  const [sides] = useState(() => new Map<string, number>());
  if (!place || !element || !sketch.constraints.length) return null;

  const lens = lensOf(element);
  const pixel = (at: Position) => toPixel(place.plane, at, lens);
  const find = finder(sketch);
  const anchors = sketch.constraints.flatMap((rule): Anchor[] => {
    const where = spotOf(rule, find, sketch);
    if (!where) return [];
    const at = pixel(where.at);
    if (!where.ends) return [{ id: rule.id, ...at }];
    const [a, b] = [pixel(where.ends[0]), pixel(where.ends[1])];
    const length = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return [{ id: rule.id, ...at, along: { x: (b.x - a.x) / length, y: (b.y - a.y) / length } }];
  });
  const places = placeIcons(
    anchors,
    {
      points: [
        ...[...solvedIn(sketch).points.values(), [0, 0] satisfies Position].map(pixel),
        ...labelsOf(sketch, pixel).flatMap(placesOn),
      ],
      lines: sketch.shapes.flatMap(({ id }) => {
        const ends = find(id)?.ends;
        return ends ? [[pixel(ends[0]), pixel(ends[1])]] : [];
      }),
    },
    sides,
  );
  // A tool takes what is under the icons, and nothing should be in the way of a drag.
  const isInert = isDrawing || isSwaying || moving !== undefined;
  const lit = new Set([...selected, ...holding, ...doomed, ...(hovered ? [hovered] : [])]);

  return (
    <fieldset ref={passWheel} aria-label="Constraints" className="contents">
      <svg className="absolute size-full overflow-visible" aria-hidden="true">
        {sketch.constraints.map((rule) => {
          if (!lit.has(rule.id) || rule.kind === "polygon") return null;
          const held = rule.items.flatMap((id) => find(id) ?? []);
          const own = held.find(({ isEndless }) => !isEndless);
          const ends = held.map((where) => (where.isEndless && own ? touch(own, where) : where.at));
          return (
            <polyline
              key={rule.id}
              points={ends
                .map(pixel)
                .map(({ x, y }) => `${x},${y}`)
                .join(" ")}
              className="fill-none stroke-selected stroke-[1.5]"
              strokeDasharray="5 4"
            />
          );
        })}
      </svg>
      {sketch.constraints.map((rule) => {
        const at = places.get(rule.id);
        if (!at) return null;
        const why = lost.get(rule.id);
        return (
          <RuleIcon
            key={rule.id}
            id={rule.id}
            name={ruleName(saved, rule, document)}
            icon={KINDS[rule.kind].icon}
            x={at.x}
            y={at.y}
            isSmall={at.isSmall && !lit.has(rule.id)}
            isInert={isInert}
            isLit={lit.has(rule.id)}
            isSelected={selected.includes(rule.id)}
            isHolding={holding.includes(rule.id)}
            isDoomed={doomed.includes(rule.id)}
            problem={why ?? (clashing.includes(rule.id) ? CLASHES : undefined)}
          />
        );
      })}
    </fieldset>
  );
}

const CLASHES = "This clashes with others. Remove one of them.";

function onClick(id: string, isAdded: boolean) {
  const { selected } = useEditing.getState();
  const others = selected.filter((each) => each !== id);
  if (!isAdded) selectItems([id]);
  else selectItems(selected.includes(id) ? others : [...others, id]);
}

/** Only drawn again if something about it changed, as there can be a hundred during a drag. */
const RuleIcon = memo(function RuleIcon(props: {
  id: string;
  name: string;
  icon: IconName;
  x: number;
  y: number;
  isSmall: boolean;
  isInert: boolean;
  isLit: boolean;
  isSelected: boolean;
  isHolding: boolean;
  /** Whether it would go along with what is about to be deleted. */
  isDoomed: boolean;
  problem?: string;
}) {
  const { id, name, x, y, isSmall, isInert, isLit, isSelected, isHolding, isDoomed, problem } =
    props;
  const lit = isSelected || isHolding ? "selected" : isLit ? "hovered" : "plain";
  const look = isDoomed || problem ? "wrong" : lit;
  return (
    <Tip name={name} shortcut={isSelected ? "Del" : undefined} help={problem} side="bottom">
      <button
        type="button"
        {...IN_VIEW}
        aria-label={name}
        aria-pressed={isSelected}
        tabIndex={isInert ? -1 : undefined}
        className={cn(
          "absolute flex -translate-1/2 items-center justify-center [&_svg]:size-4",
          isInert ? "pointer-events-none" : "pointer-events-auto",
          isSmall ? "size-2.5 rounded-full [&_svg]:hidden" : "size-5.5 rounded-control",
          holdLook(look, isLit),
        )}
        style={{ left: x, top: y }}
        onClick={({ shiftKey }) => onClick(id, shiftKey)}
        onContextMenu={(event) => {
          event.preventDefault();
          selectItems([id]);
          const { clientX, clientY } = event;
          useEditing.setState({ menu: { x: clientX, y: clientY, id, along: 0 } });
        }}
        onPointerEnter={() => hoverItem(id)}
        onPointerLeave={() => hoverItem(undefined)}
        onFocus={() => hoverItem(id)}
        onBlur={() => hoverItem(undefined)}
      >
        <Icon name={props.icon} />
      </button>
    </Tip>
  );
});

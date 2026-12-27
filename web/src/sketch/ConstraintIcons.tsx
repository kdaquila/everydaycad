import { cn } from "cn";
import { memo, useState } from "react";

import type { Position, Sketch } from "@/format";
import { Icon, type IconName } from "@/pieces/Icon";
import { Tip } from "@/pieces/Tip";
import { useServer } from "@/server/store";
import { useCurrentDocument } from "@/state/file";
import { lensOf } from "@/view/lens";
import { useView } from "@/view/view";

import { solvedIn, useBuilt } from "./built";
import { type Anchor, placeIcons } from "./iconPlaces";
import { edgeCalled, isOutside } from "./outside";
import { toPixel } from "./plane";
import { useRattle } from "./rattle";
import { type Constraint, KINDS, ruleName } from "./rules";
import { useShown } from "./SketchView";
import { useSolving } from "./solving";
import { useOpenSketch, useSketch } from "./state";
import { hoverItem, selectItems, useEditing } from "./tools/editing/editing";

/* A small icon for each constraint in the open sketch, beside what it holds. */

interface Where {
  at: Position;
  /** For something straight. */
  ends?: [Position, Position];
  radius?: number;
}

const middle = ([ax, ay]: Position, [bx, by]: Position): Position => [(ax + bx) / 2, (ay + by) / 2];

/** Where each thing that a constraint can hold is. */
function finder(sketch: Sketch) {
  const { points, radii } = solvedIn(sketch);
  return (id: string): Where | undefined => {
    if (id === "origin") return { at: [0, 0] };
    if (isOutside(id)) {
      const edge = edgeCalled(sketch, id);
      const [a, b] = edge?.points ?? [];
      return a && (b ? { at: middle(a, b), ends: [a, b] } : { at: a, radius: edge?.radius });
    }
    const point = points.get(id);
    if (point) return { at: point };
    const shape = sketch.shapes.find((each) => each.id === id);
    if (shape?.kind === "circle" || shape?.kind === "arc") {
      const center = points.get(shape.center);
      const start = shape.kind === "arc" ? points.get(shape.start) : undefined;
      const radius =
        shape.kind === "circle"
          ? radii.get(id)
          : start && center && Math.hypot(start[0] - center[0], start[1] - center[1]);
      return center && { at: center, radius };
    }
    const [a, b] = shape ? [points.get(shape.start), points.get(shape.end)] : [];
    return a && b && { at: middle(a, b), ends: [a, b] };
  };
}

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

/** What the icon goes beside. */
function spotOf(
  rule: Constraint,
  find: ReturnType<typeof finder>,
  sketch: Sketch,
): Where | undefined {
  const items = rule.items.map(find);
  const there = items.filter((where) => where !== undefined);
  const [first, second] = there;
  const last = there.at(-1);
  // One end can be lost. Its icon is then what there is to remove.
  if (!first || !last) return undefined;
  switch (rule.kind) {
    case "coincident":
    case "midpoint":
      return there.find(({ ends, radius }) => !ends && radius === undefined) ?? first;
    case "tangent":
      if (!second) return first;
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

/** The constraints of the open sketch that can't be found their other end any more, and why. */
function useLost(sketch: Sketch | undefined) {
  const document = useCurrentDocument();
  const problems = useServer((state) => state.solids?.problems);
  const start = `documents/${document?.id}/steps/${sketch?.id}/constraints/`;
  return new Map(
    problems?.flatMap(({ where, message }) =>
      where.startsWith(start) ? [[where.slice(start.length), message] as const] : [],
    ),
  );
}

export function ConstraintIcons() {
  const saved = useOpenSketch();
  return saved && <Icons saved={saved} />;
}

function Icons({ saved }: { saved: Sketch }) {
  // The view moving is what moves these.
  useView();
  useBuilt();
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
      points: [...solvedIn(sketch).points.values(), [0, 0] satisfies Position].map(pixel),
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
          const ends = rule.items.flatMap((id) => {
            const where = find(id);
            return where ? [where.at] : [];
          });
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

function onWheel(event: WheelEvent) {
  event.preventDefault();
  useSketch.getState().element?.dispatchEvent(new WheelEvent(event.type, event));
}

/** The wheel zooms the view over an icon too. Without its own listener, Ctrl would zoom the page. */
function passWheel(icons: HTMLElement | null) {
  icons?.addEventListener("wheel", onWheel, { passive: false });
  return () => icons?.removeEventListener("wheel", onWheel);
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
  const color =
    isDoomed || problem
      ? "bg-rule-wrong"
      : isSelected || isHolding
        ? "bg-rule-selected"
        : isLit
          ? "bg-rule-hovered"
          : "bg-rule";
  return (
    <Tip name={name} shortcut={isSelected ? "Del" : undefined} help={problem} side="bottom">
      <button
        type="button"
        aria-label={name}
        aria-pressed={isSelected}
        tabIndex={isInert ? -1 : undefined}
        className={cn(
          "absolute flex -translate-1/2 items-center justify-center border text-text [&_svg]:size-4",
          isInert ? "pointer-events-none" : "pointer-events-auto",
          isSmall ? "size-2.5 rounded-full [&_svg]:hidden" : "size-5 rounded-[5px]",
          isLit ? "z-10 border-text" : "border-bar",
          color,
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

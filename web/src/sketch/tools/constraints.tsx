import { create } from "zustand";

import type { Position, Sketch } from "@/format";
import { shownParts } from "@/model/open";
import { useServer } from "@/server/store";
import { tryAdding } from "@/sketch/adding";
import { solvedIn } from "@/sketch/built";
import { lengthOf, minus } from "@/sketch/handles";
import { edgeCalled, isOutside, partsToTie } from "@/sketch/outside";
import { flat } from "@/sketch/Planes";
import { useSolving } from "@/sketch/solving";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { say } from "@/state/window";
import { lensOf, pixelIn } from "@/view/lens";
import { Dot } from "@/view/Parts";
import { pick as pickThing } from "@/view/pick";
import { WideLine } from "@/view/WideLine";

import {
  outcomeOf,
  outcomeOfSelected,
  type Pick,
  pickOf,
  type ToolId,
  wanted,
  withRules,
} from "./constraints/pairing";
import {
  clearEditing,
  hoverItem,
  itemUnder,
  onNewItemIds,
  selectItems,
  useEditing,
} from "./editing/editing";

/** What was picked so far, and what a click would pick. Each constraint has its own tool, and they share this. */
const usePicks = create<{ picks: Pick[]; hovered?: Pick }>(() => ({ picks: [] }));
const { getState: get, setState: set } = usePicks;

/** The middle of a line counts within this many pixels. */
const MIDDLE_REACH = 9;

const MIDDLES: ToolId[] = ["coincident"];

function middleOf(sketch: Sketch, id: string): Position | undefined {
  const line = sketch.shapes.find((shape) => shape.id === id);
  const { points } = solvedIn(sketch);
  const ends =
    line?.kind === "line"
      ? [points.get(line.start), points.get(line.end)]
      : isOutside(id)
        ? edgeCalled(sketch, id)?.points
        : undefined;
  const [a, b] = ends ?? [];
  return a && b && [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

/** What the mouse is on, of the kinds that can be picked next. Those of the sketch win over edges of parts. */
function under(tool: ToolId, sketch: Sketch, spot: Spot): Pick | undefined {
  const kinds = wanted(tool, get().picks);
  const fits = (pick: Pick | undefined) => pick && kinds.includes(pick.kind);
  const [first] = get().picks;
  // Two lines go in line with each other, so then a middle means nothing.
  const hasMiddles = MIDDLES.includes(tool) && first?.kind !== "line";
  const withMiddle = (pick: Pick): Pick => {
    const middle = hasMiddles && pick.kind === "line" && middleOf(sketch, pick.id);
    return middle && lengthOf(minus(middle, spot.exact)) < MIDDLE_REACH * spot.pixel
      ? { ...pick, isMiddle: true }
      : pick;
  };
  // At the end of a line, a tool that only takes lines should find the line.
  const hit = itemUnder(sketch, spot, kinds.includes("point"));
  const isAtOrigin = lengthOf(spot.exact) < MIDDLE_REACH * spot.pixel;
  // Points win over the lines they lie on, and the origin is one.
  if (hit?.kind !== "point" && kinds.includes("point") && isAtOrigin)
    return { id: "origin", kind: "point" };
  const inside = hit && pickOf(sketch, hit.id);
  if (inside && fits(inside)) return withMiddle(inside);
  const name = edgeUnder(sketch, spot);
  const outside = name === undefined ? undefined : pickOf(sketch, name);
  // An edge of a part can't be turned level.
  if (tool === "level" && outside?.kind === "line") return undefined;
  return outside && fits(outside) ? withMiddle(outside) : undefined;
}

/** The parts without edges that the sketch can't be tied to. Worked out again only for new ones. */
let known: { solids: unknown; sketch: string; parts: ReturnType<typeof partsToTie> } | undefined;

function edgeUnder(sketch: Sketch, { event }: Spot) {
  const { element } = useSketch.getState();
  const { solids } = useServer.getState();
  if (!element || !solids) return undefined;
  if (known?.solids !== solids || known.sketch !== sketch.id) {
    const parts = partsToTie(
      shownParts().map(({ solid }) => solid),
      sketch,
    );
    known = { solids, sketch: sketch.id, parts };
  }
  const { x, y } = pixelIn(element, event);
  const thing = pickThing(known.parts, lensOf(element), x, y, true, false);
  return thing?.kind === "edge" ? thing.name : undefined;
}

function hover(hovered: Pick | undefined) {
  const before = get().hovered;
  if (before?.id === hovered?.id && before?.isMiddle === hovered?.isMiddle) return;
  set({ hovered });
  hoverItem(hovered?.id);
}

function keep(picks: Pick[]) {
  set({ picks, hovered: undefined });
  hoverItem(undefined);
  selectItems(picks.map(({ id }) => id));
}

function take(tool: ToolId, spot: Spot) {
  const sketch = openSketch();
  if (!sketch) return false;
  if (useSolving.getState().holding.length) useSolving.setState({ holding: [] });
  const hit = under(tool, sketch, spot);
  if (!hit) return false;
  const { picks } = get();
  if (picks.some(({ id }) => id === hit.id)) {
    keep(picks.filter(({ id }) => id !== hit.id)); // Once more takes it back.
    return true;
  }
  const next = [...picks, hit];
  const outcome = outcomeOf(tool, sketch, next);
  if (!outcome) {
    keep(next);
    return true;
  }
  if ("problem" in outcome) {
    say(outcome.problem);
    return true;
  }
  keep([]);
  void tryAdding((now, file) => withRules(now, file, outcome.rules));
  return true;
}

onNewItemIds((follow) => {
  const change = (pick: Pick) => ({ ...pick, id: follow(pick.id) });
  const { picks, hovered } = get();
  if (picks.length || hovered)
    set({ picks: picks.map(change), hovered: hovered && change(hovered) });
});
/** Undo and others can take away what was picked. */
useServer.subscribe((now, before) => {
  const { picks } = get();
  if (now.file === before.file || !picks.length) return;
  const sketch = openSketch();
  const left = picks.filter(({ id }) => sketch && pickOf(sketch, id));
  if (left.length < picks.length) keep(left);
});

const FIRST: Record<ToolId, string> = {
  coincident: "Click a point, a line, its middle, or a circle.",
  level: "Click a line, or two points.",
  tangent: "Click a circle or arc.",
  equal: "Click a line, circle or arc.",
  parallel: "Click a line.",
  perpendicular: "Click a line.",
  symmetric: "Click the first of two things to mirror.",
  regular: "Click a side of a closed shape.",
};

function hintOf(tool: ToolId, picks: Pick[]) {
  const [first, second] = picks;
  if (!first) return `${FIRST[tool]} Esc stops.`;
  const back = "Esc starts over.";
  if (tool === "symmetric" && second) return `Now the line to mirror across. ${back}`;
  if (tool === "coincident") {
    const other = first.kind === "point" ? "what to put it on" : "what goes there";
    return `Now ${other}: a point, a line, its middle, or a circle. ${back}`;
  }
  if (tool === "tangent")
    return `Now ${first.kind === "line" ? "a circle or arc" : "a line, circle or arc"}. ${back}`;
  return `Now another ${first.kind === "round" ? "circle or arc" : first.kind}. ${back}`;
}

/** What is outside the sketch isn't drawn with it, so this lights it up, and middles too. */
function Preview() {
  const sketch = useOpenSketch();
  const { picks, hovered } = usePicks();
  if (!sketch) return null;
  const all = [
    ...picks.map((pick) => ({ pick, color: "selected" })),
    ...(hovered ? [{ pick: hovered, color: "hovered" }] : []),
  ];
  return all.map(({ pick, color }) => {
    const middle = pick.isMiddle && middleOf(sketch, pick.id);
    const shape = isOutside(pick.id) ? edgeCalled(sketch, pick.id) : undefined;
    const [at, end] = shape?.points ?? [];
    return (
      <group key={`${pick.id} ${color}`}>
        {middle && <Dot at={[...middle, 0]} color={color} size={12} />}
        {pick.id === "origin" && <Dot at={[0, 0, 0]} color={color} size={14} />}
        {at && end && <WideLine points={flat([at, end])} color={color} width={3} onTop />}
        {at && !end && shape?.radius === undefined && (
          <Dot at={[...at, 0]} color={color} size={12} />
        )}
        {at && shape?.radius !== undefined && (
          <WideLine points={flat(circle(at, shape.radius))} color={color} width={3} onTop />
        )}
      </group>
    );
  });
}

const circle = ([x, y]: Position, radius: number) =>
  Array.from({ length: 65 }, (_, index): Position => {
    const angle = (index / 64) * 2 * Math.PI;
    return [x + radius * Math.cos(angle), y + radius * Math.sin(angle)];
  });

function clear() {
  if (!get().picks.length) return false;
  keep([]);
  return true;
}

/**
 * Does it right away with what is selected, if all of that fits together. Gives back whether it did.
 * What is selected stays that way.
 */
export function constrainSelected(tool: ToolId) {
  const sketch = openSketch();
  if (!sketch || useSketch.getState().tool) return false;
  const outcome = outcomeOfSelected(tool, sketch, useEditing.getState().selected);
  if (!outcome) return false;
  if ("problem" in outcome) say(outcome.problem);
  else void tryAdding((now, file) => withRules(now, file, outcome.rules));
  return true;
}

const toolFor = (id: ToolId): DrawingTool => ({
  id,
  isPicking: true,
  Hint: () =>
    hintOf(
      id,
      usePicks((state) => state.picks),
    ),
  Preview,
  press: (spot) => take(id, spot),
  move(spot) {
    const sketch = openSketch();
    const hit = sketch && under(id, sketch, spot);
    hover(hit);
    const { element } = useSketch.getState();
    if (element) element.style.cursor = hit ? "pointer" : "";
  },
  // A double click comes with two single ones, which have picked and taken back already.
  doubleClick: () => {},
  escape: clear,
  leave() {
    set({ picks: [], hovered: undefined });
    clearEditing();
    const { element } = useSketch.getState();
    if (element) element.style.cursor = "";
  },
});

/** One tool for each constraint. They take what is there, so they draw nothing themselves. */
export const tools: DrawingTool[] = (
  [
    "coincident",
    "level",
    "tangent",
    "equal",
    "parallel",
    "perpendicular",
    "symmetric",
    "regular",
  ] as const
).map(toolFor);

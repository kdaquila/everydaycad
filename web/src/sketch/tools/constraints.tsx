import { create } from "zustand";

import type { Sketch } from "@/format";
import { useServer } from "@/server/store";
import { tryAdding } from "@/sketch/adding";
import { isOutside } from "@/sketch/outside";
import { useSolving } from "@/sketch/solving";
import { openSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { say } from "@/state/window";

import {
  type NewRule,
  outcomeOf,
  outcomeOfSelected,
  type Pick,
  pickOf,
  type ToolId,
  wanted,
  whyNotPick,
  withRules,
} from "./constraints/pairing";
import { Lit, pickUnder, whyNotUnder } from "./constraints/picking";
import { changeType } from "./editing/changes";
import { joinEnds } from "./editing/joining";
import { clearEditing, hoverItem, onNewItemIds, selectItems, useEditing } from "./editing/editing";

/** What was picked so far, and what a click would pick. Each constraint has its own tool, and they share this. */
const usePicks = create<{ picks: Pick[]; hovered?: Pick }>(() => ({ picks: [] }));
const { getState: get, setState: set } = usePicks;

const MIDDLES: ToolId[] = ["coincident"];

/** What the mouse is on, of the kinds that can be picked next. */
function under(tool: ToolId, sketch: Sketch, spot: Spot): Pick | undefined {
  const { picks } = get();
  // Two lines go in line with each other, so then a middle means nothing.
  const hasMiddles = MIDDLES.includes(tool) && picks[0]?.kind !== "line";
  const hit = pickUnder(sketch, spot, wanted(tool, picks), hasMiddles);
  // An edge of a part or a line of another sketch can't be turned level.
  return tool === "level" && hit?.kind === "line" && isOutside(hit.id) ? undefined : hit;
}

const CANT_TURN = "Nothing in this sketch can turn that line, as it is outside. Click two points.";

/** Whether the mouse is on a line outside the sketch, and the tool would have to turn it. */
const isHeldLine = (tool: ToolId, sketch: Sketch, spot: Spot) =>
  tool === "level" &&
  !get().picks.length &&
  isOutside(pickUnder(sketch, spot, wanted(tool, []))?.id ?? "");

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
  if (!hit) {
    const why = isHeldLine(tool, sketch, spot)
      ? CANT_TURN
      : whyNotUnder(sketch, spot, wanted(tool, get().picks));
    if (why) say(why);
    return why !== undefined;
  }
  const { picks } = get();
  if (picks.some(({ id }) => id === hit.id)) {
    keep(picks.filter(({ id }) => id !== hit.id)); // Once more takes it back.
    return true;
  }
  const problem = whyNotPick(tool, picks, hit);
  if (problem) {
    say(problem);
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
  void carryOut(outcome);
  return true;
}

async function carryOut(
  outcome: { rules: NewRule[] } | { smooth: string } | { join: [string, string] },
) {
  if ("join" in outcome) {
    await joinEnds(...outcome.join);
    return;
  }
  if ("rules" in outcome) {
    void tryAdding((now, file) => withRules(now, file, outcome.rules));
    return;
  }
  if (await changeType(outcome.smooth, "smooth"))
    say("The point where they meet is smooth now, so the curve goes on from there.");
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
  coincident: "Click a point, a line, its middle, a circle or a curve.",
  level: "Click a line, or two points.",
  tangent: "Click a line, circle, arc or curve.",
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
    if (first.kind === "curve") return `Now the point that goes on it. ${back}`;
    return first.kind === "point"
      ? `Now what to put it on: a point, a line, its middle, a circle or a curve. ${back}`
      : `Now what goes there: a point, a line, its middle, or a circle. ${back}`;
  }
  if (tool === "tangent")
    return `Now ${first.kind === "line" ? "a circle, arc or curve" : "a line, circle, arc or curve"}. ${back}`;
  return `Now another ${first.kind === "round" ? "circle or arc" : first.kind}. ${back}`;
}

function Preview() {
  return <Lit {...usePicks()} />;
}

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
  else void carryOut(outcome);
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
    const found = sketch && under(id, sketch, spot);
    const hit = found && !whyNotPick(id, get().picks, found) ? found : undefined;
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

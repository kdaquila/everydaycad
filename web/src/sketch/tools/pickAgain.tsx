import type { Sketch } from "@/format";
import { tryAdding } from "@/sketch/adding";
import { BOTH_FIXED, isFixed, whyNotAxis } from "@/sketch/axes";
import { spanOf } from "@/sketch/dimensions/geometry";
import { lostIn } from "@/sketch/lost";
import { quartersCalled } from "@/sketch/outside";
import {
  canPickAgain,
  quartersWith,
  ruleIn,
  usePickAgain,
  withInstead,
  withQuartersOf,
} from "@/sketch/pickRule";
import { IS_THERE, isProjected } from "@/sketch/projecting";
import { ruleName } from "@/sketch/rules";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { finder } from "@/sketch/where";
import { useServer } from "@/server/store";
import { say } from "@/state/window";
import { currentDocument } from "@/state/file";
import { workOut } from "@/state/workOut";

import type { Kind, Pick } from "./constraints/pairing";
import { edgeUnder, Lit, LitEdge, pickUnder, whyNotUnder } from "./constraints/picking";
import { clearEditing, hoverItem, onNewItemIds, selectItems } from "./editing/editing";

/* Picking something else for a constraint or dimension that was tied to something outside that is gone. */

const { getState: get, setState: set } = usePickAgain;
const EVERY: Kind[] = ["point", "line", "round"];

const under = (sketch: Sketch, spot: Spot): Pick | undefined => {
  const rule = ruleIn(sketch, get().rule);
  if (rule?.kind === "projected") {
    const edge = edgeUnder(sketch, spot);
    return edge && !edge.problem ? { id: edge.name, kind: "line" } : undefined;
  }
  const hit = pickUnder(sketch, spot, EVERY);
  return hit && rule?.items.some((id) => id === hit.id) ? undefined : hit;
};

function onPress(spot: Spot) {
  const sketch = openSketch();
  const { rule: id } = get();
  const hit = sketch && under(sketch, spot);
  if (!sketch || id === undefined) return false;
  if (!hit) {
    const isWhole = ruleIn(sketch, id)?.kind === "projected";
    const why = isWhole ? edgeUnder(sketch, spot)?.problem : whyNotUnder(sketch, spot);
    if (why) say(why);
    return why !== undefined;
  }
  void tieTo(sketch, id, hit.id);
  return true;
}

/** Puts all four quarters of a tilted circle in place of those that were there. */
async function tieAll(sketch: Sketch, id: string, name: string) {
  const old = quartersWith(sketch, ruleIn(sketch, id)) ?? [];
  const four = quartersCalled(sketch, name);
  if (!four) {
    say(
      "These curves come from a tilted circle or ellipse. Pick one that this sketch sees at a slant.",
    );
    return;
  }
  const others = {
    ...sketch,
    constraints: sketch.constraints.filter((each) => old.every((mine) => mine.id !== each.id)),
  };
  if (four.some((each) => isProjected(others, each.name))) {
    say(IS_THERE);
    return;
  }
  const isDone = await tryAdding((now) => withQuartersOf(now, id, name) ?? now);
  if (!isDone || get().rule !== id) return;
  leaveTool();
  selectItems(old.map((each) => each.id));
}

async function tieTo(sketch: Sketch, id: string, name: string) {
  const rule = ruleIn(sketch, id);
  if (quartersWith(sketch, rule)) {
    await tieAll(sketch, id, name);
    return;
  }
  if (rule?.kind === "projected" && quartersCalled(sketch, name)) {
    say(
      "That circle is tilted from here, so it comes in as four curves. Delete this shape, and project that instead.",
    );
    return;
  }
  const { value } = sketch.dimensions.find((each) => each.id === id) ?? {};
  const size = typeof value === "string" ? await workOut(value) : value;
  if (get().rule !== id) return;
  const next = withInstead(sketch, id, name, size);
  const projected = next.constraints.find((each) => each.id === id && each.kind === "projected");
  if (projected && isProjected(next, name, projected.items[0])) {
    say(IS_THERE);
    return;
  }
  if (projected && lostIn(next, projected) !== undefined) {
    const shape = next.shapes.find((each) => each.id === projected.items[0]);
    say(`That can't be a ${shape?.kind ?? "shape"} in this sketch. Pick another one.`);
    return;
  }
  const dimension = next.dimensions.find((each) => each.id === id);
  if (dimension && !spanOf(dimension, finder(next))) {
    say("This size can't be measured to that. Pick something else.");
    return;
  }
  const constraint = next.constraints.find((each) => each.id === id);
  const problem = constraint
    ? whyNotAxis(constraint, (each) => finder(next)(each)?.isEndless === true)
    : dimension?.items.every(isFixed) && BOTH_FIXED;
  if (problem) {
    say(problem);
    return;
  }
  const isDone = await tryAdding((now) => withInstead(now, id, name, size));
  if (!isDone || get().rule !== id) return;
  leaveTool();
  selectItems([id]);
}

/** Goes back to having no tool. */
function leaveTool() {
  if (useSketch.getState().tool !== "pickAgain") return;
  leave();
  useSketch.setState({ tool: undefined });
}

function leave() {
  set({ rule: undefined, hovered: undefined });
  clearEditing();
  const { element } = useSketch.getState();
  if (element) element.style.cursor = "";
}

onNewItemIds((follow) => {
  const { rule } = get();
  if (rule !== undefined) set({ rule: follow(rule) });
});
/** Undo and others can take it away, or bring back what was gone. */
useServer.subscribe((now, before) => {
  const { rule: id } = get();
  if (id === undefined || (now.file === before.file && now.solids === before.solids)) return;
  const sketch = openSketch();
  const rule = ruleIn(sketch, id);
  if (!sketch || !rule || !canPickAgain(sketch, rule)) leaveTool();
});

function Hint() {
  const sketch = useOpenSketch();
  const rule = ruleIn(
    sketch,
    usePickAgain((state) => state.rule),
  );
  if (!sketch || !rule) return null;
  return `Click what ${ruleName(sketch, rule, currentDocument())} should go to now. Esc stops.`;
}

function Preview() {
  const hovered = usePickAgain((state) => state.hovered);
  const sketch = useOpenSketch();
  const rule = ruleIn(
    sketch,
    usePickAgain((state) => state.rule),
  );
  return rule?.kind === "projected" && hovered ? (
    <LitEdge name={hovered.id} />
  ) : (
    <Lit picks={[]} hovered={hovered} />
  );
}

export const tools: DrawingTool[] = [
  {
    id: "pickAgain",
    isPicking: true,
    Hint,
    Preview,
    press: onPress,
    move(spot) {
      const sketch = openSketch();
      const hovered = sketch && under(sketch, spot);
      if (get().hovered?.id !== hovered?.id) set({ hovered });
      hoverItem(hovered?.id);
      const { element } = useSketch.getState();
      if (element) element.style.cursor = hovered ? "pointer" : "";
    },
    doubleClick: () => {},
    leave,
  },
];

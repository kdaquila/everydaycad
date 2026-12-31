import { create } from "zustand";

import { tryAdding } from "@/sketch/adding";
import { withMirrored } from "@/sketch/mirroring";
import { startTool } from "@/sketch/mode";
import { middleAt } from "@/sketch/moving/closed";
import { copyable } from "@/sketch/moving/pieces";
import { openSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { openFile } from "@/state/file";
import { say } from "@/state/window";

import type { Pick } from "./constraints/pairing";
import { Lit, pickUnder, whyNotUnder } from "./constraints/picking";
import {
  clearEditing,
  hoverItem,
  itemUnder,
  selectItems,
  useEditing,
  wholeShape,
} from "./editing/editing";

/* Mirrors what is selected across a line: first what, and then the line. */

const useMirror = create<{
  /** Whether everything is picked, and only the line is left. */
  isReady: boolean;
  /** The line that a click would take. */
  line?: Pick;
  /** The engine is trying it. */
  isBusy: boolean;
}>(() => ({ isReady: false, isBusy: false }));
const { getState: get, setState: set } = useMirror;

/** Starts with what is selected, if there is any of that to mirror. */
export function startMirror() {
  const sketch = openSketch();
  const isIdle = !useSketch.getState().tool;
  const items = sketch && isIdle ? copyable(sketch, useEditing.getState().selected) : [];
  startTool("mirror");
  selectItems(items);
  set({ isReady: items.length > 0 });
}

/** Undo can take away what was picked, and then it asks again. */
const isPlacing = () => get().isReady && useEditing.getState().selected.length > 0;

/** What a click picks to mirror. Points of a shape come with it, so only one by itself counts. */
function under(spot: Spot): string[] {
  const sketch = openSketch();
  if (!sketch) return [];
  const hit = itemUnder(sketch, spot);
  const [found] = hit ? copyable(sketch, [hit.id]) : [];
  const shape = found ?? itemUnder(sketch, spot, false)?.id;
  return shape ? [shape] : (middleAt(sketch, spot.exact) ?? []);
}

const lineUnder = (spot: Spot) => {
  const sketch = openSketch();
  return sketch && pickUnder(sketch, spot, ["line"]);
};

function press(spot: Spot) {
  if (get().isBusy) return true;
  if (isPlacing()) {
    const line = lineUnder(spot);
    if (line) void mirrorAcross(line.id);
    const sketch = openSketch();
    const why = line || !sketch ? undefined : whyNotUnder(sketch, spot, ["line"]);
    if (why) say(why);
    return line !== undefined || why !== undefined;
  }
  // Undo took away what was picked, so this starts over.
  set({ isReady: false });
  const items = under(spot);
  if (!items.length) return false;
  const { selected } = useEditing.getState();
  const others = selected.filter((id) => !items.includes(id));
  // Once more takes it back.
  selectItems(items.every((id) => selected.includes(id)) ? others : [...others, ...items]);
  return true;
}

async function mirrorAcross(about: string) {
  const { selected: items } = useEditing.getState();
  const [file, sketch] = [openFile(), openSketch()];
  if (!file || !sketch) return;
  const { isConstruction } = useSketch.getState();
  const trial = withMirrored(file, sketch, items, about, isConstruction);
  if (typeof trial === "string") {
    say(trial);
    return;
  }
  let images: string[] = [];
  set({ isBusy: true, line: undefined });
  const isDone = await tryAdding(
    (now, saved) => {
      const next = withMirrored(saved, now, items, about, isConstruction);
      if (typeof next === "string") return now;
      images = items.map((id) => next.ids.get(id) ?? id);
      return next.sketch;
    },
    { keepRepeats: true },
  ).finally(() => set({ isBusy: false }));
  // Something else can have been started meanwhile.
  if (!isDone || useSketch.getState().tool !== "mirror" || openSketch()?.id !== sketch.id) return;
  leave();
  useSketch.setState({ tool: undefined });
  selectItems(images);
}

function leave() {
  set({ isReady: false, line: undefined });
  clearEditing();
  const { element } = useSketch.getState();
  if (element) element.style.cursor = "";
}

function Hint() {
  const { isReady, isBusy } = useMirror();
  const count = useEditing(({ selected }) => selected.length);
  if (isBusy) return "Mirroring…";
  if (!count) return "Click what to mirror, or double-click for a whole shape. Esc stops.";
  if (!isReady) return "Click more to mirror with it, or press Enter to go on. Esc starts over.";
  return "Now click the line to mirror across: a line, an axis or an edge. Esc starts over.";
}

function Preview() {
  return <Lit picks={[]} hovered={useMirror(({ line }) => line)} />;
}

export const tools: DrawingTool[] = [
  {
    id: "mirror",
    isPicking: true,
    Hint,
    Preview,
    press,
    move(spot) {
      if (get().isBusy) return;
      const line = isPlacing() ? lineUnder(spot) : undefined;
      if (get().line?.id !== line?.id) set({ line });
      const [first] = isPlacing() ? [line?.id] : under(spot);
      hoverItem(first);
      const { element } = useSketch.getState();
      if (element) element.style.cursor = first ? "pointer" : "";
    },
    doubleClick(spot) {
      const sketch = openSketch();
      const [first] = under(spot);
      if (!sketch || !first || isPlacing() || get().isBusy) return;
      // The two clicks before this picked it and took it back.
      const { selected } = useEditing.getState();
      const isShape = sketch.shapes.some(({ id }) => id === first);
      const all = isShape ? wholeShape(sketch, first) : [first];
      selectItems([...new Set([...selected, ...all])]);
    },
    /** Enter goes on to the line, once there is something to mirror. */
    stop() {
      if (!useEditing.getState().selected.length) return false;
      set({ isReady: true });
      return true;
    },
    escape() {
      const { isBusy } = get();
      const hasAny = useEditing.getState().selected.length > 0;
      if (!isBusy) {
        selectItems([]);
        set({ isReady: false, line: undefined });
      }
      return isBusy || hasAny;
    },
    leave,
  },
];

import { create } from "zustand";

import { tryAdding } from "@/sketch/adding";
import { edgeCalled, WHOLE, whyNotWhole } from "@/sketch/outside";
import { IS_THERE, isProjected, withProjected } from "@/sketch/projecting";
import { drawnNow, openSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { say } from "@/state/window";

import { edgeUnder, LitEdge } from "./constraints/picking";

/* Projects edges of parts and lines of other sketches into the open sketch, one click for each. */

const useProject = create<{ hovered?: string }>(() => ({}));
const { getState: get, setState: set } = useProject;

/** Why this edge can't be a shape of the open sketch, or nothing. */
function whyNot(edge: string) {
  const sketch = openSketch();
  if (!sketch) return "Open a sketch first.";
  if (isProjected(sketch, edge)) return IS_THERE;
  return edgeCalled(sketch, edge + WHOLE) ? undefined : whyNotWhole(sketch, edge);
}

function press(spot: Spot) {
  const sketch = openSketch();
  const edge = sketch && edgeUnder(sketch, spot);
  if (!edge) return false;
  const problem = edge.problem ?? whyNot(edge.name);
  if (problem) say(problem);
  else void add(edge.name);
  return true;
}

function add(edge: string) {
  const { isConstruction } = useSketch.getState();
  return tryAdding(
    (now, file) => {
      const seen = edgeCalled(now, edge + WHOLE);
      // Two quick clicks are only one edge.
      if (!seen || isProjected(now, edge)) return now;
      return drawnNow(now, withProjected(file, now, edge, seen).sketch, isConstruction);
    },
    { keepRepeats: true },
  );
}

function Preview() {
  const hovered = useProject((state) => state.hovered);
  const isDashed = useSketch((state) => state.isConstruction);
  return hovered === undefined ? null : <LitEdge name={hovered} isDashed={isDashed} />;
}

function show(hovered: string | undefined) {
  if (get().hovered !== hovered) set({ hovered });
  const { element } = useSketch.getState();
  if (element) element.style.cursor = hovered === undefined ? "" : "pointer";
}

export const tools: DrawingTool[] = [
  {
    id: "project",
    isPicking: true,
    Hint: () =>
      "Click edges of parts, or lines of other sketches, to have in this one. They follow those. Esc stops.",
    Preview,
    press,
    move(spot) {
      const sketch = openSketch();
      const edge = sketch && edgeUnder(sketch, spot);
      show(edge && !edge.problem && !whyNot(edge.name) ? edge.name : undefined);
    },
    doubleClick: () => {},
    leave: () => show(undefined),
  },
];

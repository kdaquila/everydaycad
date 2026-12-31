import { create } from "zustand";

import { tryAdding } from "@/sketch/adding";
import { Tip } from "@/pieces/Tip";
import { ToolGroup } from "@/pieces/ToolButton";
import { edgeCalled, WHOLE, whyNotWhole } from "@/sketch/outside";
import { IS_THERE, isProjected, withProjected } from "@/sketch/projecting";
import { drawnNow, openSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { say } from "@/state/window";

import { edgeUnder, LitEdge } from "./constraints/picking";
import * as wholeFace from "./projecting/wholeFace";

/*
 * Projects edges of parts and lines of other sketches into the open sketch, one click for each, or all
 * edges of a face in one click.
 */

const useProject = create<{ hovered?: string; isWhole: boolean }>(() => ({ isWhole: false }));
const { getState: get, setState: set } = useProject;

/** Why this edge can't be a shape of the open sketch, or nothing. */
function whyNot(edge: string) {
  const sketch = openSketch();
  if (!sketch) return "Open a sketch first.";
  if (isProjected(sketch, edge)) return IS_THERE;
  return edgeCalled(sketch, edge + WHOLE) ? undefined : whyNotWhole(sketch, edge);
}

function press(spot: Spot) {
  if (get().isWhole) return wholeFace.press(spot);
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
  const { hovered, isWhole } = useProject();
  const isDashed = useSketch((state) => state.isConstruction);
  if (isWhole) return <wholeFace.Preview />;
  return hovered === undefined ? null : <LitEdge name={hovered} isDashed={isDashed} />;
}

function show(hovered: string | undefined) {
  if (get().hovered !== hovered) set({ hovered });
  const { element } = useSketch.getState();
  if (element) element.style.cursor = hovered === undefined ? "" : "pointer";
}

const leave = () => {
  show(undefined);
  wholeFace.leave();
};

const CHOICES = [
  { name: "One edge", isWhole: false, help: "Each click brings in one edge or line." },
  { name: "Whole face", isWhole: true, help: "A click brings in all edges around a face." },
];

function Options() {
  const isWhole = useProject((state) => state.isWhole);
  return (
    <div className="flex flex-col gap-1">
      <span className="text-muted">A click projects</span>
      <ToolGroup label="What a click projects">
        {CHOICES.map((each) => (
          <Tip key={each.name} name={each.name} help={each.help} side="bottom">
            <button
              type="button"
              aria-pressed={each.isWhole === isWhole}
              className="h-control flex-1 whitespace-nowrap hover:bg-raised aria-pressed:bg-accent aria-pressed:text-on-accent"
              onClick={() => {
                leave();
                set({ isWhole: each.isWhole });
              }}
            >
              {each.name}
            </button>
          </Tip>
        ))}
      </ToolGroup>
    </div>
  );
}

function Hint() {
  return useProject((state) => state.isWhole)
    ? "Click a face to have all edges around it in this sketch, also those of its holes. They follow the part. Esc stops."
    : "Click edges of parts, or lines of other sketches, to have in this one. They follow those. Esc stops.";
}

export const tools: DrawingTool[] = [
  {
    id: "project",
    isPicking: true,
    Hint,
    Preview,
    Options,
    press,
    move(spot) {
      if (get().isWhole) {
        wholeFace.move(spot);
        return;
      }
      const sketch = openSketch();
      const edge = sketch && edgeUnder(sketch, spot);
      show(edge && !edge.problem && !whyNot(edge.name) ? edge.name : undefined);
    },
    doubleClick: () => {},
    leave,
  },
];

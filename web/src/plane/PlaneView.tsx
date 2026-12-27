import type { EcadDocument, Position } from "@/format";
import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { squareOf } from "@/sketch/originPlanes";
import { type Plane, toSpace } from "@/sketch/plane";
import { Planes, Square } from "@/sketch/Planes";
import { useSketch } from "@/sketch/state";
import { useCurrentDocument } from "@/state/file";
import { Dot } from "@/view/Parts";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { lineAt, type MadePlane, useMadePlanes } from "./bases";
import { previewOf } from "./mode";
import { type Draft, usePlane } from "./state";

/** How long the lines of a preview are, as a part of the distance from the camera. */
const REACH = 0.13;

const line = (plane: Plane, ...ends: Position[]) =>
  ends.flatMap((end) => toSpace(plane, end).toArray());

/** The directions the leans go by, the plane as it would be, and the way it faces. */
function Preview({ draft }: { draft: Draft }) {
  const distance = useView((view) => view.pose.distance);
  useServer((state) => state.solids);
  useBuilt();
  const preview = previewOf(draft);
  if (!preview) return null;
  const { base, plane } = preview;
  const far = REACH * distance;
  const at: Position = plane ? [Number(draft.x), Number(draft.y)] : [0, 0];
  const middle = toSpace(base, at);
  return (
    <>
      {plane && <Square square={squareOf({ on: "", plane }, distance)} look="aimed" />}
      <WideLine points={line(base, at, [at[0] + far, at[1]])} color="axis-x" width={3} onTop />
      <WideLine points={line(base, at, [at[0], at[1] + far])} color="axis-y" width={3} onTop />
      {plane && (
        <WideLine
          points={[
            ...middle.toArray(),
            ...middle.clone().addScaledVector(plane.out, far).toArray(),
          ]}
          color="light"
          width={2}
          onTop
        />
      )}
      <Dot at={middle.toArray()} color="light" size={10} />
    </>
  );
}

/** The sketch line that the mouse is over, or that was picked. */
function Line({ on, color }: { on: string; color: string }) {
  useBuilt();
  useCurrentDocument();
  const found = lineAt(on);
  if (!found) return null;
  return (
    <WideLine points={line(found.plane, found.start, found.end)} color={color} width={5} onTop />
  );
}

/** Whether a sketch or another plane is on it already. */
const isUsed = ({ on }: MadePlane, document: EcadDocument | undefined) =>
  document?.steps.some(
    (step) =>
      (step.kind === "sketch" && step.on === on) || (step.kind === "plane" && step.place.on === on),
  );

/** Planes that nothing is on yet, and those that are selected. */
function Made() {
  const document = useCurrentDocument();
  const made = useMadePlanes();
  const draft = usePlane((state) => state.draft);
  const aimed = usePlane((state) => state.aimed);
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);
  const selected = useSelection((state) => state.selected);
  const distance = useView((view) => view.pose.distance);
  if (isSketching) return null;
  return made.map((plane) => {
    const isSelected = selected.some(({ kind, name }) => kind === "step" && name === plane.id);
    if (plane.id === draft?.id) return null;
    if (!draft && !isSelected && isUsed(plane, document)) return null;
    const look = draft
      ? aimed === plane.on
        ? "aimed"
        : "plain"
      : isSelected
        ? "selected"
        : "faint";
    return <Square key={plane.id} square={squareOf(plane, distance)} look={look} />;
  });
}

/** Everything about planes in the 3D view. */
export function PlaneView() {
  const draft = usePlane((state) => state.draft);
  const aimed = usePlane((state) => state.aimed);
  return (
    <>
      <Made />
      {draft && !draft.base && <Planes aimed={aimed} made={[]} />}
      {draft && aimed && <Line on={aimed} color="hovered" />}
      {draft?.base && <Line on={draft.base.on} color="selected" />}
      {draft?.base && <Preview draft={draft} />}
    </>
  );
}

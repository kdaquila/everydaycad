import { usePlane } from "@/plane/state";
import { useQuick } from "@/quick/state";
import { useSketch } from "@/sketch/state";

import { AXIS_SIZE } from "./view";
import { WideLine } from "./WideLine";

const AXES = [
  { color: "axis-x", points: [0, 0, 0, AXIS_SIZE, 0, 0] },
  { color: "axis-y", points: [0, 0, 0, 0, AXIS_SIZE, 0] },
  { color: "axis-z", points: [0, 0, 0, 0, 0, AXIS_SIZE] },
];

/** The axes. What asks for a plane draws them itself, along with the planes. */
export function Origin() {
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);
  const isPlacing = usePlane(({ draft }) => draft !== undefined && !draft.picks.some(Boolean));
  const isStarting = useQuick(
    ({ draft }) => draft !== undefined && draft.kind !== "pipe" && !draft.spot,
  );
  if (isSketching || isPlacing || isStarting) return null;
  return AXES.map((axis) => <WideLine key={axis.color} width={3} {...axis} />);
}

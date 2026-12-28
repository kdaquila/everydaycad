import { Vector3 } from "three";

import type { Position } from "@/format";
import type { Solid } from "@/server/shapes";
import { type Plane, toSketch } from "@/sketch/plane";
import { snap, type SnapPoint } from "@/sketch/snap";
import { useWindow } from "@/state/window";
import { gridStep } from "@/view/orbit";
import { useView } from "@/view/view";

/** The middle of a face, and of every round edge on it. */
function pointsOn(solid: Solid | undefined, face: string, plane: Plane): SnapPoint[] {
  const index = solid?.faces.findIndex(({ name }) => name === face) ?? -1;
  const middle = solid?.faces[index]?.center;
  const at = (place: [number, number, number]) => toSketch(plane, new Vector3(...place));
  return [
    ...(solid?.edges ?? []).flatMap(({ center, faces }) =>
      center && faces.includes(index) ? [{ at: at(center), name: "Center" }] : [],
    ),
    ...(middle ? [{ at: at(middle), name: "Middle of the face" }] : []),
    { at: [0, 0], name: "Origin" },
  ];
}

/** Where a hole goes that was clicked at `at`: on a point that stands out, or on the grid. */
export const landOn = (
  { solid, face, plane }: { solid: Solid | undefined; face: string; plane: Plane },
  at: Position,
  how: { isOn: boolean; toPixel: (spot: Position) => { x: number; y: number } },
) =>
  snap(
    at,
    { points: pointsOn(solid, face, plane), lines: [] },
    {
      ...how,
      step: {
        size: gridStep(useView.getState().pose.distance),
        shows: useWindow.getState().showGrid,
      },
    },
  );

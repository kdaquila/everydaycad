import { useMemo } from "react";

import { useArrow } from "@/extrude/arrow";
import { DragArrow } from "@/extrude/ExtrudeView";
import type { Position } from "@/format";
import { useWorth, valueOf } from "@/model/worth";
import { useMadePlanes } from "@/plane/bases";
import { useServer } from "@/server/store";
import { around } from "@/sketch/lines";
import { flat, OnPlane, Planes } from "@/sketch/Planes";
import { Dot } from "@/view/Parts";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { quickArrows } from "./arrows";
import { planeOn } from "./choices";
import { type Draft, type Spot, useQuick } from "./state";

const sizeOf = (typed: string) => Math.max(valueOf(typed) ?? 0, 0);

/** The outline of its sketch, where nothing is drawn for a size that nobody knows yet. */
function outlineOf({ kind, width, depth, diameter }: Draft, [x, y]: Position): Position[] {
  if (kind === "cylinder") {
    const radius = sizeOf(diameter) / 2;
    return radius ? around([x, y], radius, 0, 2 * Math.PI) : [];
  }
  const [across, up] = [sizeOf(width) / 2, sizeOf(depth) / 2];
  if (!across || !up) return [];
  return [
    [x - across, y - up],
    [x + across, y - up],
    [x + across, y + up],
    [x - across, y + up],
    [x - across, y - up],
  ];
}

function Outline({ draft, spot, color }: { draft: Draft; spot: Spot; color: string }) {
  const points = flat(outlineOf(draft, spot.at));
  const middle = useMemo((): [number, number, number] => [...spot.at, 0], [spot]);
  const plane = planeOn(spot);
  if (!plane) return null;
  return (
    <OnPlane plane={plane}>
      <Dot at={middle} color={color} size={8} />
      {points.length > 0 && <WideLine points={points} color={color} width={3} onTop />}
    </OnPlane>
  );
}

/** Where a click would move it to. All of the outline would be in the way of the one it has. */
function NextMiddle({ spot }: { spot: Spot }) {
  const middle = useMemo((): [number, number, number] => [...spot.at, 0], [spot]);
  const plane = planeOn(spot);
  if (!plane) return null;
  return (
    <OnPlane plane={plane}>
      <Dot at={middle} color="hovered" size={8} />
    </OnPlane>
  );
}

/** The planes to pick from, then the outline of the solid and the arrows that size it. */
export function QuickView() {
  const { draft, aimed } = useQuick();
  const far = useView((view) => view.pose.distance);
  // Where the face is changes with these.
  useServer((state) => state.solids);
  useWorth(); // And how big a formula makes it.
  const made = useMadePlanes();
  const isAtArrow = useArrow(({ isAimed, isHeld }) => isAimed || isHeld);
  if (!draft) return null;
  const { spot } = draft;
  if (!spot || !planeOn(spot))
    return (
      <>
        <Planes aimed={aimed?.on} made={made} />
        {aimed && <Outline draft={draft} spot={aimed} color="hovered" />}
      </>
    );
  return (
    <>
      <Outline draft={draft} spot={spot} color="selected" />
      {aimed && !isAtArrow && <NextMiddle spot={aimed} />}
      {quickArrows(far).map((arrow) => (
        <DragArrow key={arrow.name} arrow={arrow} />
      ))}
    </>
  );
}

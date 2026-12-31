import { useMemo } from "react";

import { useArrow } from "@/extrude/arrow";
import { DragArrow } from "@/extrude/ExtrudeView";
import type { Position } from "@/format";
import { useWorth, valueOf } from "@/model/worth";
import { useMadePlanes } from "@/plane/bases";
import { useServer } from "@/server/store";
import { around } from "@/sketch/lines";
import { planeSquares } from "@/sketch/originPlanes";
import { RoundLine } from "@/sketch/RoundLine";
import { flat, OnPlane, Planes, Square } from "@/sketch/Planes";
import { Dot } from "@/view/Parts";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { PathView } from "@/sweep/PathView";

import { baseOf, quickArrows } from "./arrows";
import { askFor, asksForBase, isFromBefore, linesAround, planeOn, planesBefore } from "./choices";
import { type Base, type Draft, type Spot, useQuick } from "./state";

const sizeOf = (typed: string) => Math.max(valueOf(typed) ?? 0, 0);

/**
 * Its outline on what it is on, where nothing is drawn for a size that nobody knows yet. Of a coil it
 * is what the wire goes round.
 */
function outlineOf({ kind, width, depth, diameter }: Draft, [x, y]: Position): Position[] {
  if (kind !== "box") {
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
  const points = outlineOf(draft, spot.at);
  const middle = useMemo((): [number, number, number] => [...spot.at, 0], [spot]);
  const plane = planeOn(spot);
  if (!plane) return null;
  return (
    <OnPlane plane={plane}>
      <Dot at={middle} color={color} size={8} />
      {points.length > 0 && <RoundLine points={points} color={color} width={3} onTop />}
    </OnPlane>
  );
}

/** The outline of a pipe, where it starts. */
function PipeStart({ draft }: { draft: Draft }) {
  const base = baseOf(draft);
  const points = outlineOf(draft, [0, 0]);
  if (!base || !points.length) return null;
  return (
    <OnPlane plane={base.plane}>
      <RoundLine points={points} color="selected" width={3} onTop />
    </OnPlane>
  );
}

const Arrows = ({ far }: { far: number }) =>
  quickArrows(far).map((arrow) => <DragArrow key={arrow.name} arrow={arrow} />);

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

/**
 * What was chosen, while a place on it is: the square of a plane, or the lines around a face. They show
 * through what is in front, and also for a plane that is hidden.
 */
function Chosen({ base }: { base: Base }) {
  const pose = useView((view) => view.pose);
  const square = planeSquares(pose, planesBefore()).find(({ on }) => on === base.on);
  if (square) return <Square square={square} look="faint" />;
  const plane = planeOn(base);
  if (!plane) return null;
  return (
    <OnPlane plane={plane}>
      {linesAround(base).map((points) => (
        <WideLine key={String(points)} points={flat(points)} color="plane-edge" width={2} onTop />
      ))}
    </OnPlane>
  );
}

/** The planes to pick from, then the outline that follows the mouse, then the arrows that size it. */
export function QuickView() {
  const { draft, aimed } = useQuick();
  const far = useView((view) => view.pose.distance);
  // Where the face is changes with these.
  useServer((state) => state.solids);
  useWorth(); // And how big a formula makes it.
  const all = useMadePlanes();
  const isAtArrow = useArrow(({ isAimed, isHeld }) => isAimed || isHeld);
  if (!draft) return null;
  const { spot, base } = draft;
  const made = all.filter(isFromBefore);
  const next = aimed?.at && { ...aimed, at: aimed.at };
  if (draft.kind === "pipe")
    return (
      <>
        <PathView />
        <PipeStart draft={draft} />
        <Arrows far={far} />
      </>
    );
  if (asksForBase(draft)) return <Planes aimed={aimed?.on} made={made} />;
  if (base && askFor(draft))
    return (
      <>
        <Chosen base={base} />
        {next && <Outline draft={draft} spot={next} color="hovered" />}
      </>
    );
  if (!spot) return null;
  return (
    <>
      <Outline draft={draft} spot={spot} color="selected" />
      {next && !isAtArrow && <NextMiddle spot={next} />}
      <Arrows far={far} />
    </>
  );
}

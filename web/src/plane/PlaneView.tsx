import { useMemo } from "react";
import { DoubleSide, Quaternion, Vector3 } from "three";

import { useDeleting } from "@/deleting/state";
import type { Position } from "@/format";
import { useAimedPlane, useMirroring } from "@/mirror/state";
import { usePlaces } from "@/model/open";
import { useHidingNow } from "@/hiding/look";
import { usePointed } from "@/hiding/pointed";
import { without } from "@/hiding/steps";
import { usePreview } from "@/model/preview";
import { useSelection } from "@/model/selection";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { squareOf } from "@/sketch/originPlanes";
import { type Plane, toSpace } from "@/sketch/plane";
import { useEye } from "@/sketch/eye";
import { finer } from "@/sketch/fine";
import { linesOf } from "@/sketch/lines";
import { AXIS_COLORS, Planes, Square } from "@/sketch/Planes";
import { rulesOf } from "@/sketch/rules";
import { canTie, useOpenSketch, useSketch } from "@/sketch/state";
import { itemsOf } from "@/sketch/tools/editing/reshape";
import { hiddenAtFirst } from "@/sketch/shown";
import { useCurrentDocument } from "@/state/file";
import { Dot } from "@/view/Parts";
import { themeColor } from "@/view/themeColor";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import {
  itemIn,
  lineAt,
  shownPlane,
  madeAxes,
  madePlanes,
  madePoints,
  ORIGIN_AXES,
  outlineOf,
  spotOf,
} from "./bases";
import { ends, UCS } from "./looks";
import type { Line } from "./maths";
import { isPlain, numberOf, ownId, previewOf, wayOf } from "./mode";
import { directionOf, pickNext, spotIn } from "./reading";
import { type Draft, type Taken, usePlane } from "./state";

/** How long the lines of a preview are, as a part of the distance from the camera. */
const REACH = 0.13;

const line = (plane: Plane, ...at: Position[]) =>
  at.flatMap((end) => toSpace(plane, end).toArray());

/** Looks for what another step made. */
const COLORS = {
  plain: "plane-edge",
  aimed: "hovered",
  faint: "plane-edge",
  selected: "selected",
  doomed: "error",
  /** To stand out from what is selected. */
  light: "light",
} as const;
type Look = keyof typeof COLORS;

/** A line with a point at its end, for something that has a direction. */
function Arrow({
  from,
  to,
  color,
  width,
}: {
  from: Vector3;
  to: Vector3;
  color: string;
  width: number;
}) {
  const distance = useView((view) => view.pose.distance);
  const size = distance * 0.012;
  const way = to.clone().sub(from).normalize();
  const turn = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), way);
  return (
    <>
      <WideLine points={[...from.toArray(), ...to.toArray()]} color={color} width={width} onTop />
      <mesh position={to} quaternion={turn} renderOrder={2}>
        <coneGeometry args={[size / 2, size * 1.6, 12]} />
        <meshBasicMaterial
          color={themeColor(color)}
          depthTest={false}
          transparent
          side={DoubleSide}
        />
      </mesh>
    </>
  );
}

export function AxisLine({ axis, look }: { axis: Line; look: Look }) {
  const distance = useView((view) => view.pose.distance);
  const [from, to] = ends(axis, distance);
  const isStrong = look !== "plain" && look !== "faint";
  return <Arrow from={from!} to={to!} color={COLORS[look]} width={isStrong ? 4 : 2} />;
}

/** The three directions of a UCS, in the colors that x, y and z have everywhere. */
export function Directions({ plane, reach }: { plane: Plane; reach: number }) {
  const distance = useView((view) => view.pose.distance);
  return (
    <>
      {[plane.x, plane.y, plane.out].map((way, index) => (
        <Arrow
          key={AXIS_COLORS[index]}
          from={plane.at}
          to={plane.at.clone().addScaledVector(way, reach * distance)}
          color={AXIS_COLORS[index]!}
          width={3}
        />
      ))}
      <Dot at={plane.at.toArray()} color="light" size={10} />
    </>
  );
}

/** What it is measured from, and the plane, axis, point or UCS as it would be. */
function Preview({ draft }: { draft: Draft }) {
  const distance = useView((view) => view.pose.distance);
  useServer((state) => state.solids);
  useBuilt();
  const preview = previewOf(draft);
  if (!preview) return null;
  const { base, plane, line: axis, spot } = preview;
  if (draft.kind === "ucs") return plane && <Directions plane={plane} reach={REACH} />;
  const far = REACH * distance;
  const at: Position =
    plane || spot ? [numberOf(draft, "x") ?? 0, numberOf(draft, "y") ?? 0] : [0, 0];
  const foot = base && toSpace(base, at);
  const middle = plane?.at ?? foot;
  return (
    <>
      {plane && <Square square={squareOf({ on: "", plane }, distance)} look="aimed" />}
      {base && (
        <>
          <WideLine points={line(base, at, [at[0] + far, at[1]])} color="axis-x" width={3} onTop />
          <WideLine points={line(base, at, [at[0], at[1] + far])} color="axis-y" width={3} onTop />
        </>
      )}
      {foot && (plane || spot) && (
        <WideLine
          points={[...foot.toArray(), ...(plane?.at ?? spot!).toArray()]}
          color="light"
          width={1.5}
          onTop
        />
      )}
      {plane && (
        <Arrow
          from={plane.at}
          to={plane.at.clone().addScaledVector(plane.out, far)}
          color="light"
          width={2}
        />
      )}
      {axis && <AxisLine axis={axis} look="selected" />}
      {spot && <Dot at={spot.toArray()} color="selected" />}
      {middle && !spot && <Dot at={middle.toArray()} color="light" size={10} />}
    </>
  );
}

/** What was picked, or what the mouse is over. Faces and edges are lit up by `hover` for that. */
export function Mark({ pick, isPicked = false }: { pick: Taken; isPicked?: boolean }) {
  const color = isPicked ? "selected" : "hovered";
  useBuilt();
  usePlaces();
  useServer((state) => state.solids);
  useCurrentDocument();
  const distance = useView((view) => view.pose.distance);
  const { on } = pick;
  const axis = ORIGIN_AXES[on] ?? madeAxes().find((each) => each.on === on)?.line;
  const { sketch, shape } = itemIn(on) ?? {};
  const plane = sketch && shownPlane(sketch);
  const drawn = shape && plane && linesOf(sketch).find(({ id }) => id === shape.id);
  const eye = useEye(plane);
  const spot = spotIn(pick);
  // Corners of parts are lit up along with edges and faces, while the mouse is on them.
  const isDot = pick.as === "spot" || (shape && shape.kind !== "line" && spot);
  const dot = isDot && spot ? spotOf(spot) : undefined;
  const straight = lineAt(on);
  return (
    <>
      {axis && (
        <WideLine
          points={ends(axis, distance).flatMap((end) => end.toArray())}
          color={color}
          width={4}
          onTop
        />
      )}
      {straight ? (
        <WideLine
          points={line(straight.plane, straight.start, straight.end)}
          color={color}
          width={5}
          onTop
        />
      ) : (
        drawn && (
          <WideLine
            points={line(plane, ...finer(drawn.points, eye))}
            color={color}
            width={5}
            onTop
          />
        )
      )}
      {isPicked &&
        outlineOf(on).map((points) => (
          <WideLine key={points.slice(0, 6).join()} points={points} color={color} width={3} onTop />
        ))}
      {dot && <Dot at={dot.toArray()} color={color} />}
    </>
  );
}

/**
 * Planes, axes, points and coordinate systems. At first, one inside a part only shows while nothing uses
 * it yet. One that is selected, or that the mouse is on in the list, always does.
 */
function Made() {
  const document = useCurrentDocument();
  const saved = useServer((state) => state.solids);
  // They move along with a part that is previewed.
  const solids = usePreview((state) => state.preview?.solids) ?? saved;
  const partAt = usePlaces();
  const [planes, axes, points] = useMemo(
    () => [
      madePlanes(document, solids, partAt),
      madeAxes(document, solids, partAt),
      madePoints(document, solids, partAt),
    ],
    [document, solids, partAt],
  );
  const draft = usePlane((state) => state.draft);
  const isMirrorAsking = useMirroring((state) => state.draft?.picking === "across");
  const aimedByMirror = useAimedPlane((state) => state.aimed);
  const aimed = usePlane((state) => state.aimed) ?? aimedByMirror;
  const isSketching = useSketch((state) => state.isPicking || state.open !== undefined);
  // Those of the open sketch that a click can take are lit up there.
  const isTying = useSketch(({ open, tool }) => open !== undefined && canTie(tool));
  const sketch = useOpenSketch();
  /** What the open sketch is tied to already, for its dimensions to end somewhere. */
  const tied = useMemo(() => new Set(sketch && rulesOf(sketch).flatMap(itemsOf)), [sketch]);
  const selected = useSelection((state) => state.selected);
  const doomed = useDeleting((state) => state.doomed);
  const distance = useView((view) => view.pose.distance);
  const { hidden, eyes, switched, leftOut } = useHidingNow();
  const seen = document && without(document, leftOut);
  const pointed = usePointed((state) => state.pointed);
  /** How it is drawn, or nothing if it isn't. */
  const lookOf = ({ id, on, part = "" }: { id: string; on: string; part?: string }) => {
    // What the page can work out itself is drawn by `Preview`.
    if (draft && id === ownId(draft) && (isPlain(draft) || !wayOf(draft))) return undefined;
    if (doomed.has(id)) return "doomed";
    if (leftOut.has(id)) return undefined;
    if (pointed?.kind === "step" && pointed.name === id) return "aimed";
    const isInReach = isTying || tied.has(on);
    if (isSketching && !isInReach) return undefined;
    const isAsking = isInReach || draft !== undefined || isMirrorAsking;
    const isSelected = selected.some(({ kind, name }) => kind === "step" && name === id);
    const eye = eyes.get(id);
    const isAway = switched.has(id) || eye === "hidden" || (hidden.has(part) && eye !== "alone");
    // What the tool is making always shows.
    const isOut = isAway && !(draft && id === ownId(draft));
    if (isOut && (isAsking || !isSelected)) return undefined;
    // They are only in reach while sketching, and not what someone looks at.
    if (isInReach) return "faint";
    if (isAsking) return aimed?.on === on ? "aimed" : "plain";
    if (isSelected) return "selected";
    return eye === undefined && seen && hiddenAtFirst(seen).has(id) ? undefined : "faint";
  };
  return (
    <>
      {planes.map((plane) => {
        const look = lookOf(plane);
        if (!look) return null;
        return (
          <group key={plane.id}>
            {!(isSketching && plane.on.endsWith("/ucs")) && (
              <Square square={squareOf(plane, distance)} look={look} />
            )}
            {plane.on.endsWith("/ucs") && <Directions plane={plane.plane} reach={UCS} />}
          </group>
        );
      })}
      {axes.map((axis) => {
        const look = lookOf(axis);
        return look && <AxisLine key={axis.id} axis={axis.line} look={look} />;
      })}
      {points.map((point) => {
        const look = lookOf(point);
        return look && <Dot key={point.id} at={point.at.toArray()} color={COLORS[look]} />;
      })}
    </>
  );
}

/** While a UCS has no place yet, the ready-made one of whatever the mouse is over. */
function ReadyMade({ draft, aimed }: { draft: Draft; aimed: Taken }) {
  const { picks } = pickNext(draft, aimed, () => false);
  const plane = previewOf({ ...draft, picks })?.plane;
  return plane && <Directions plane={plane} reach={UCS} />;
}

/** Everything about planes, axes, points and coordinate systems in the 3D view. */
export function PlaneView() {
  const draft = usePlane((state) => state.draft);
  const aimed = usePlane((state) => state.aimed);
  const isEmpty = !draft?.picks.some(Boolean);
  return (
    <>
      <Made />
      {draft && isEmpty && <Planes aimed={aimed?.on} made={[]} />}
      {draft && aimed && <Mark pick={aimed} />}
      {draft?.picks.map(
        (pick, index) =>
          pick && (
            <Mark
              key={`${index} ${pick.on} ${pick.at}`}
              pick={{ ...pick, ...(draft.kind === "ucs" && index > 0 && directionOf(pick)) }}
              isPicked
            />
          ),
      )}
      {draft && !isEmpty && <Preview draft={draft} />}
      {draft?.kind === "ucs" && draft.slot === 0 && aimed && (
        <ReadyMade draft={draft} aimed={aimed} />
      )}
    </>
  );
}

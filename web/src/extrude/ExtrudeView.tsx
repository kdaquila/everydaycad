import { useMemo } from "react";
import { Quaternion, Vector3 } from "three";

import { AxisView } from "@/revolve/AxisView";
import { PathView } from "@/sweep/PathView";
import { Area } from "@/area/AreaView";
import { useAreas } from "@/area/state";
import { Dot } from "@/view/Parts";
import { useBuilt } from "@/sketch/built";
import { planeOf } from "@/sketch/plane";
import { OnPlane } from "@/sketch/Planes";
import { themeColor } from "@/view/themeColor";
import { useView } from "@/view/view";
import { WideLine } from "@/view/WideLine";

import { type Arrow, arrowOf, useArrow } from "./arrow";
import { pointsOf, useAimedAbout } from "./pickAbout";
import { useAimed } from "./pickSketch";
import { goesRound, useExtrude } from "./state";

const UP = new Vector3(0, 1, 0);

/** The one of the extrude that is open. */
function DistanceArrow() {
  const draft = useExtrude((state) => state.draft);
  const far = useView((view) => view.pose.distance);
  useAreas();
  useBuilt();
  const arrow = arrowOf(draft, far);
  return arrow && <DragArrow arrow={arrow} />;
}

/** An arrow to drag, over everything else. `useArrowMouse` does the dragging. */
export function DragArrow({ arrow }: { arrow: Arrow }) {
  const far = useView((view) => view.pose.distance);
  const isLit = useArrow(({ isAimed, isHeld, name }) => (isAimed || isHeld) && name === arrow.name);
  const turned = useMemo(
    () => new Quaternion().setFromUnitVectors(UP, arrow.tip.clone().sub(arrow.start).normalize()),
    [arrow],
  );
  const color = isLit ? "hovered" : "selected";
  const size = far * 0.028;
  return (
    <>
      <WideLine
        points={[...arrow.start.toArray(), ...arrow.tip.toArray()]}
        color={color}
        width={5}
        order={7}
        onTop
      />
      <mesh position={arrow.tip} quaternion={turned} renderOrder={7}>
        <coneGeometry args={[size * 0.4, size, 20]} />
        <meshBasicMaterial color={themeColor(color)} depthTest={false} transparent />
      </mesh>
    </>
  );
}

/** The points to scale about while one is being picked, and then the one that was. */
function AboutPoints() {
  const draft = useExtrude((state) => state.draft);
  const aimed = useAimedAbout((state) => state.aimed);
  useBuilt();
  if (draft?.narrowsBy !== "size") return null;
  return pointsOf(draft)
    .filter(({ on }) => draft.isPickingAbout || on === draft.about)
    .map(({ on, at }) => (
      <Dot
        key={on}
        at={at.toArray()}
        color={on === aimed ? "hovered" : on === draft.about ? "selected" : "held"}
      />
    ));
}

/** What an extrude, a revolve or a sweep adds to the 3D view. The areas it takes are in `AreaView`. */
export function ExtrudeView() {
  const isPicking = useExtrude(({ draft }) => draft && !draft.sketch);
  const isTurned = useExtrude(({ draft }) => goesRound(draft));
  const isSwept = useExtrude(({ draft }) => draft?.kind === "sweep");
  const aimed = useAimed((state) => state.aimed);
  if (!isPicking)
    return isTurned ? (
      <AxisView />
    ) : isSwept ? (
      <PathView />
    ) : (
      <>
        <DistanceArrow />
        <AboutPoints />
      </>
    );
  if (!aimed) return null;
  return (
    <OnPlane plane={planeOf(aimed.plane)}>
      <Area area={aimed.area} sketch={aimed.sketch} look="aimed" />
    </OnPlane>
  );
}

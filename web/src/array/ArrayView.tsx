import { usePreview } from "@/model/preview";
import { straightAt } from "@/plane/bases";
import { AxisLine, Mark } from "@/plane/PlaneView";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { PathView } from "@/sweep/PathView";
import { Dot } from "@/view/Parts";

import { goesBothWays } from "./choices";
import { useLook } from "./look";
import { copiesNow, spotsIn, useAimed } from "./pick";
import { type Draft, useArray } from "./state";

/** Whether it has an axis now. */
const goesByAxis = ({ kind, way }: Draft) =>
  kind === "circle" || kind === "transform" || (kind === "line" && way === "axis");

/** What an array goes by, and a dot for each copy, to leave it out or bring it back. */
export function ArrayView() {
  const draft = useArray((state) => state.draft);
  const { axis: aimedAxis, point, copy: aimedCopy } = useAimed((state) => state.aimed);
  // Where things are changes with these.
  useBuilt();
  usePreview();
  useLook();
  useServer((state) => state.solids);
  if (!draft) return null;
  const { picking, axis, kind, sketch, first } = draft;
  const straight = axis && picking !== "axis" && goesByAxis(draft) ? straightAt(axis) : undefined;
  // Arrows point the way that the copies go. A transform can't be turned around.
  const back = straight && { ...straight, way: straight.way.clone().negate() };
  const isReversed = draft.reverse && kind !== "transform";
  const arrows = goesBothWays(draft) ? [straight, back] : [isReversed ? back : straight];
  const isPicking = picking !== undefined && picking !== "what";
  const spots = picking === "point" ? spotsIn() : [];
  const own =
    kind === "points" && picking !== "point"
      ? spotsIn(sketch).find(({ on }) => on === `${sketch}/${first}`)
      : undefined;
  return (
    <>
      {kind === "curve" && <PathView />}
      {arrows.map((arrow, at) => arrow && <AxisLine key={at} axis={arrow} look="light" />)}
      {aimedAxis && <Mark pick={aimedAxis} />}
      {spots.map(({ on, at }) => (
        <Dot
          key={on}
          at={at.toArray()}
          color={on === point ? "hovered" : on === `${sketch}/${first}` ? "selected" : "light"}
          size={on === point ? 16 : 12}
        />
      ))}
      {own && <Dot at={own.at.toArray()} color="selected" />}
      {!isPicking &&
        copiesNow().map(({ copy, at, isSkipped }) => (
          <Dot
            key={copy}
            at={at.toArray()}
            color={copy === aimedCopy ? "hovered" : isSkipped ? "error" : "light"}
            size={isSkipped || copy === aimedCopy ? 14 : 9}
            order={3}
          />
        ))}
    </>
  );
}

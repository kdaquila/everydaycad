import { useMemo } from "react";

import type { Position } from "@/format";
import { useWorth } from "@/model/worth";
import { useServer } from "@/server/store";
import { around } from "@/sketch/lines";
import { flat, OnPlane } from "@/sketch/Planes";
import { Dot } from "@/view/Parts";
import { WideLine } from "@/view/WideLine";

import { radiusOf } from "./choices";
import { placeOn } from "./look";
import { useHole } from "./state";

/** One hole, drawn on its face. Without a number for its size, that is only its middle. */
function Ring({ at, radius, color }: { at: Position; radius?: number; color: string }) {
  const points = useMemo(() => radius && flat(around(at, radius, 0, 2 * Math.PI)), [at, radius]);
  const middle = useMemo((): [number, number, number] => [...at, 0], [at]);
  return (
    <>
      <Dot at={middle} color={color} size={8} />
      {points && <WideLine points={points} color={color} width={3} onTop />}
    </>
  );
}

/** Where the holes go, and where the next one would. */
export function HoleView() {
  const { draft, aimed } = useHole();
  // Where the face is changes with these.
  useServer((state) => state.solids);
  useWorth(); // And how wide a formula makes them.
  if (!draft) return null;
  const radius = radiusOf(draft);
  const place = placeOn(draft)?.place;
  const next = aimed && placeOn(aimed)?.place;
  return (
    <>
      {place && (
        <OnPlane plane={place.plane}>
          {draft.spots.map((at) => (
            <Ring key={at.join()} at={at} radius={radius} color="selected" />
          ))}
        </OnPlane>
      )}
      {next && (
        <OnPlane plane={next.plane}>
          <Ring at={aimed.at} radius={radius} color="hovered" />
        </OnPlane>
      )}
    </>
  );
}

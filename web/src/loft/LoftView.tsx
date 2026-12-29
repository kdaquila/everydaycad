import { useMemo } from "react";

import { keyOf } from "@/area/areas";
import { Area } from "@/area/AreaView";
import type { OutlineSection } from "@/format";
import { useBuilt } from "@/sketch/built";
import { planeOf } from "@/sketch/plane";
import { OnPlane } from "@/sketch/Planes";
import { outlinesOf } from "@/state/edits";
import { Dot } from "@/view/Parts";
import { WideLine } from "@/view/WideLine";

import { areasIn, isSamePlace } from "./choices";
import { useMeeting } from "./look";
import { type Spot, useAimed } from "./picking";
import { useLoft } from "./state";

/** The areas that one outline takes. */
function Outline({ section }: { section: OutlineSection }) {
  const plane = useBuilt((state) => state.sketches.get(section.sketch)?.plane);
  const aimed = useAimed((state) => state.area);
  useBuilt();
  if (!plane) return null;
  const isAimed = (around: string[]) =>
    aimed?.sketch === section.sketch && keyOf(aimed.area.around) === keyOf(around);
  return (
    <OnPlane plane={planeOf(plane)}>
      {areasIn(section).map((area) => (
        <Area
          key={keyOf(area.around)}
          area={area}
          look={isAimed(area.around) ? "chosenAimed" : "chosen"}
        />
      ))}
    </OnPlane>
  );
}

/** The area that a click would add. */
function NextOutline({ outlines }: { outlines: OutlineSection[] }) {
  const aimed = useAimed((state) => state.area);
  const plane = useBuilt((state) => state.sketches.get(aimed?.sketch ?? "")?.plane);
  if (!aimed || !plane) return null;
  const own = outlines.find(({ sketch }) => sketch === aimed.sketch);
  if (own && areasIn(own).some(({ around }) => keyOf(around) === keyOf(aimed.area.around)))
    return null;
  return (
    <OnPlane plane={planeOf(plane)}>
      <Area area={aimed.area} look="aimed" />
    </OnPlane>
  );
}

type Place = [number, number, number];

/** Blue, as a preview is orange all over. */
const CHOSEN = "loose";

function MeetingLine({ from, to, color }: { from: Place; to: Place; color: string }) {
  const points = useMemo(() => [...from, ...to], [from, to]);
  return (
    <WideLine points={points} color={color} width={color === "held" ? 2 : 3} order={7} onTop />
  );
}

/** Lines between the places that meet, with a dot at each end to click. */
function Meeting() {
  const draft = useLoft((state) => state.draft);
  const { spot, match: shown } = useAimed();
  const lines = useMeeting();
  if (!draft) return null;
  const { first } = draft;
  const colorOf = (match: string | undefined) =>
    match === undefined ? "held" : match === shown ? "hovered" : CHOSEN;
  const lit: { spot: Spot; color: string }[] = [];
  if (spot) lit.push({ spot, color: "hovered" });
  const known = lines.flatMap(({ places, at }) =>
    places.map((place, side) => ({ place, at: at[side]! })),
  );
  const start = first && known.find(({ place }) => isSamePlace(place, first));
  if (start) lit.push({ spot: { place: start.place, at: start.at }, color: CHOSEN });
  return (
    <>
      {lines.map(({ places, at: [from, to], match }) => (
        <MeetingLine
          key={places.map(({ section, item, along }) => `${section} ${item} ${along}`).join(" ")}
          from={from}
          to={to}
          color={colorOf(match)}
        />
      ))}
      {known.map(({ place, at }, index) => (
        // The same place can be at the end of several lines.
        // oxlint-disable-next-line react/no-array-index-key
        <Dot key={`${index} ${place.item}`} at={at} color="held" size={10} order={8} />
      ))}
      {lit.map(({ spot: { place, at }, color }) => (
        <Dot key={`${color} ${place.section} ${place.item}`} at={at} color={color} order={9} />
      ))}
    </>
  );
}

/** What a loft adds to the 3D view: its outlines, and which corners meet. */
export function LoftView() {
  const draft = useLoft((state) => state.draft);
  if (!draft) return null;
  const outlines = outlinesOf(draft);
  return (
    <>
      {outlines.map((section) => (
        <Outline key={section.id} section={section} />
      ))}
      <NextOutline outlines={outlines} />
      <Meeting />
    </>
  );
}

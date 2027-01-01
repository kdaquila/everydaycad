import { useDeleting } from "@/deleting/state";
import { directionAt, halfwayAt, isLine, placedPlane } from "@/plane/bases";
import { coordinateSystem, NoPlace } from "@/plane/maths";
import { useEarlierNow } from "@/hiding/leftOut";
import { unfinishedIn } from "@/hiding/steps";
import { usePlaces } from "@/model/open";
import { useSelection } from "@/model/selection";
import { previewOf } from "@/plane/mode";
import { Directions, Mark } from "@/plane/PlaneView";
import { EMPTY } from "@/plane/reading";
import { useServer } from "@/server/store";
import { planeOf } from "@/sketch/plane";
import { useCurrentDocument } from "@/state/file";
import { plainSize } from "@/units/formula";

import { choiceOf } from "./choice";
import { isRelated, isRelationship } from "./relating";
import { useJoint } from "./state";
import type { Draft, Side } from "./state";

/* Joints in the 3D view: the one that is made or changed, and those that are selected. */

/** How long its lines are, as a part of the distance from the camera. */
const REACH = 0.13;
const SMALL = 0.08;

/** The place that the lines are drawn at, before the engine has said anything about it. */
function planeAt(
  { at, z, x, other }: Side,
  { x: byX, y: byY, offset, turn, reverse }: Partial<Draft> = {},
) {
  if (!at) return undefined;
  if (other) {
    const middle = halfwayAt(at.on, other.on);
    const [by, angle] = [
      [byX, byY, offset].map((each) => plainSize(each ?? "") ?? Number.NaN),
      Number(turn),
    ];
    if (!middle || [...by, angle].some(Number.isNaN)) return undefined;
    const ways = { z: z ? directionAt(z) : middle, x: x && directionAt(x) };
    try {
      return coordinateSystem(middle.at, ways, reverse ?? false, angle, by);
    } catch (error) {
      if (error instanceof NoPlace) return undefined;
      throw error;
    }
  }
  const typed = {
    ...EMPTY,
    x: byX ?? "0",
    y: byY ?? "0",
    offset: offset ?? "0",
    turn: turn ?? "0",
  };
  return previewOf({
    ...typed,
    kind: "ucs",
    documentId: "",
    slot: 0,
    picks: [at, z, x],
    reverse: reverse ?? false,
    isTouched: false,
  })?.plane;
}

function DraftLines({ draft }: { draft: Draft }) {
  // Where things are changes with these.
  useServer((state) => state.solids);
  useJoint((state) => state.look);
  usePlaces();
  const [one] = draft.sides;
  const plane = one && planeAt(one, draft);
  return plane && <Directions plane={plane} reach={REACH} />;
}

/** What each side of a joint was picked on. */
function PickedMarks({ sides }: Pick<Draft, "sides">) {
  return sides.flatMap((side, index) =>
    [side?.z?.on === side?.at?.on ? (side?.z ?? side?.at) : side?.at, side?.x, side?.other].map(
      (pick, which) =>
        pick && <Mark key={`${index} ${which} ${pick.on} ${pick.at}`} pick={pick} isPicked />,
    ),
  );
}

/** The lines of joints that are there, where their first part is now. */
function MadeLines({ ids }: { ids: ReadonlySet<string> }) {
  const document = useCurrentDocument();
  const seats = useServer((state) => state.solids?.joints);
  const partAt = usePlaces();
  const leftOut = useEarlierNow()?.leftOut;
  // What they are on can look different while later steps are left out.
  const unfinished = document && leftOut && unfinishedIn(document, leftOut);
  return document?.joints.map((joint) => {
    const { id, parts } = joint;
    if (parts.some((part) => unfinished?.has(part))) return null;
    // A relationship has no directions of its own, so what it is on is lit up instead.
    if (isRelationship(joint))
      return ids.has(id) && <PickedMarks key={id} sides={choiceOf(joint, isLine).sides} />;
    const seat = ids.has(id) ? seats?.find((each) => each.id === id) : undefined;
    if (!seat) return null;
    const plane = placedPlane(planeOf(seat.on[0]), partAt(parts[0]));
    return <Directions key={id} plane={plane} reach={SMALL} />;
  });
}

export function JointView() {
  const draft = useJoint((state) => state.draft);
  const aimed = useJoint((state) => state.aimed);
  const selected = useSelection((state) => state.selected);
  const going = useDeleting((state) => state.deletion?.removal.joints);
  if (!draft) {
    const chosen = selected.flatMap(({ kind, name }) => (kind === "joint" ? [name] : []));
    const ids = new Set([...chosen, ...(going ?? [])]);
    return ids.size > 0 && <MadeLines ids={ids} />;
  }
  return (
    <>
      {aimed && <Mark pick={aimed} />}
      <PickedMarks sides={draft.sides} />
      {!isRelated(draft.kind) && <DraftLines draft={draft} />}
    </>
  );
}

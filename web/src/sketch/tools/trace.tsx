import type { Picture, Position } from "@/format";
import { isSame } from "@/isSame";
import { useServer } from "@/server/store";
import { lengthOf, minus, NOTHING, plus } from "@/sketch/handles";
import { isOnPicture, withPicture } from "@/sketch/pictures";
import { openSketch, useOpenSketch, useSketch } from "@/sketch/state";
import type { DrawingTool, Spot } from "@/sketch/tools";
import { changeSketch } from "@/state/file";
import { Dot } from "@/view/Parts";
import { WideLine } from "@/view/WideLine";

import { tidySpot } from "./editing/reshape";
import { useTrace } from "./trace/state";
import { TraceOptions } from "./trace/TraceOptions";

/* A picture behind the sketch: placing it, and giving it its real size. */

const { getState: get, setState: set } = useTrace;

/** The picture as it was last seen. */
let last: Picture | undefined;
/** The picture when the button went down on it, and where. */
let held: { picture: Picture; from: Position; sketch: string } | undefined;

const cursor = (now: string) => {
  const { element } = useSketch.getState();
  if (element) element.style.cursor = now;
};

function press({ exact }: Spot) {
  const sketch = openSketch();
  if (!sketch?.picture) return false;
  last = sketch.picture;
  const { ends } = get();
  if (ends) {
    // A third click starts over.
    const [first, second] = ends;
    const isTwice = first && !second && lengthOf(minus(first, exact)) < NOTHING;
    if (!isTwice) set({ ends: first && !second ? [first, exact] : [exact] });
    return true;
  }
  if (!isOnPicture(sketch.picture, exact)) return false;
  held = { picture: sketch.picture, from: exact, sketch: sketch.id };
  cursor("grabbing");
  return true;
}

/** Undo, or someone else, can change the picture meanwhile. Then the drag is over. */
useServer.subscribe((now, before) => {
  if (now.file === before.file) return;
  const picture = openSketch()?.picture;
  if (isSame(picture, last)) return;
  last = picture;
  if (held) letGo();
  // Places on the picture as it was say nothing about how it is now.
  set({ shown: undefined, ends: get().ends && [] });
});

function drag({ exact }: Spot) {
  if (!held) return;
  const { picture, from } = held;
  set({ shown: { ...picture, at: tidySpot(plus(picture.at, minus(exact, from))) } });
}

function letGo() {
  const was = held;
  held = undefined;
  cursor("");
  return was;
}

function release() {
  const was = letGo();
  const { shown } = get();
  if (!was || !shown) return;
  set({ shown: undefined });
  changeSketch(was.sketch, (now) =>
    withPicture(now, now.picture && { ...now.picture, at: shown.at }),
  );
}

function Hint() {
  const picture = useOpenSketch()?.picture;
  const ends = useTrace((state) => state.ends);
  if (!picture) return "Pick a picture to put behind the sketch. Esc stops.";
  if (!ends) return "Drag the picture to move it. Esc stops.";
  return ends.length < 2
    ? `Click ${ends.length ? "the other place" : "two places on the picture that you know the distance between"}.`
    : "Type how far apart those really are, and press Enter.";
}

function Preview() {
  const ends = useTrace((state) => state.ends);
  if (!ends) return null;
  return (
    <>
      {ends.length > 1 && (
        <WideLine points={ends.flatMap((at) => [...at, 0])} color="selected" width={2} onTop />
      )}
      {ends.map((at) => (
        <Dot key={at.join()} at={[...at, 0]} color="selected" size={10} />
      ))}
    </>
  );
}

export const tools: DrawingTool[] = [
  {
    id: "trace",
    isPicking: true,
    Hint,
    Preview,
    Options: TraceOptions,
    press,
    drag,
    release,
    move({ exact }) {
      const picture = openSketch()?.picture;
      const isOver = picture && isOnPicture(picture, exact);
      cursor(get().ends ? "crosshair" : isOver ? "grab" : "");
    },
    doubleClick: () => {},
    escape() {
      if (letGo()) {
        set({ shown: undefined });
        return true;
      }
      if (!get().ends) return false;
      set({ ends: undefined });
      return true;
    },
    leave() {
      letGo();
      set({ shown: undefined, ends: undefined });
    },
  },
];

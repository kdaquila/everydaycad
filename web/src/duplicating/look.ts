import { create } from "zustand";

import { isHolding, stopHolding } from "@/extrude/look";
import type { EcadFile } from "@/format";
import { isSame } from "@/isSame";
import { makeAsker } from "@/model/asking";
import { jointOf, spotOf } from "@/model/effects";
import { shownNow } from "@/model/open";
import { usePreview } from "@/model/preview";
import type { Problem } from "@/server/messages";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { currentDocument, openFile, useFile } from "@/state/file";

import { type Built, fileWith } from "./choices";
import { useDuplicate } from "./state";

/* Lets the engine build the copies in the panel, so that the view has them before they are saved. */

type Wanted = NonNullable<ReturnType<typeof fileWith>>;

interface LookState {
  /** The version that has to be shown. */
  wanted?: Wanted;
  /** What came of it. `problem` keeps it from being done, and `breaks` is what would get a mark. */
  look?: { file: EcadFile; problem?: string; breaks: string[] };
}

export const useLook = create<LookState>(() => ({}));
const { getState: get, setState: set } = useLook;

/** Whether the engine still builds the open file. Until then nobody knows where its joints sit. */
export const isWaiting = () =>
  useServer.getState().solids === null || useBuilt.getState().file !== openFile();

export function builtNow(): Built {
  const { joints = [], placed = [], problems = [], arrays } = useServer.getState().solids ?? {};
  // One that holds nothing now could hold the copy, and so move that.
  const broken = new Set(problems.map(jointOf));
  const seats = joints.filter(({ id }) => !broken.has(id));
  return { seats, placed, arrays, shown: shownNow() };
}

/** The file with what is in the panel, if that is complete. */
export function want(): Wanted | undefined {
  const { draft } = useDuplicate.getState();
  const file = openFile();
  if (!draft || !file || currentDocument()?.id !== draft.documentId) return undefined;
  return fileWith(draft, file, builtNow());
}

/** Problems that the file doesn't have yet. What was wrong with an original is so with its copy. */
function newOnes(problems: Problem[], { ids }: Wanted): string[] {
  const known = new Set(useServer.getState().solids?.problems.map(spotOf));
  const lists = {
    parts: ids.part,
    steps: ids.step,
    joints: ids.joint,
    rigid_groups: ids.rigid_group,
  };
  const old = new Map(
    Object.entries(lists).flatMap(([list, made]) =>
      [...made].map(([before, now]) => [`${list}/${now}`, before] as const),
    ),
  );
  const found = problems.filter((problem) => {
    const spot = spotOf(problem);
    const [documents, home, list, id, ...rest] = spot.split("/");
    const before = old.get(`${list}/${id}`);
    const original = [documents, home, list, before, ...rest].join("/");
    return !known.has(spot) && !(before !== undefined && known.has(original));
  });
  return [...new Set(found.map(({ message }) => message))];
}

const { ask, forget } = makeAsker(
  () => get().wanted?.file,
  (file, solids) => {
    const { wanted } = get();
    if (!wanted) return;
    if (typeof solids === "string") {
      set({ look: { file, problem: solids, breaks: [] } });
      return;
    }
    usePreview.setState({ preview: { file, solids } });
    set({ look: { file, breaks: newOnes(solids.problems, wanted) } });
  },
);

function keepUp() {
  const { wanted, look } = get();
  // What is shown stays until there is something newer to go by.
  if (useDuplicate.getState().draft && isWaiting()) return;
  const next = want();
  if (!next) {
    if (!wanted && !look) return;
    forget();
    set({ wanted: undefined, look: undefined });
    if (!isHolding()) usePreview.setState({ preview: undefined });
    return;
  }
  stopHolding();
  // Another place is another version too, though the shapes are the same.
  if (!wanted || !isSame(next.file, wanted.file)) set({ wanted: next });
  ask();
}

/** What came of it as it is now, once the engine has looked. */
export const lookNow = ({ wanted, look }: LookState = get()) =>
  look && look.file === wanted?.file ? look : undefined;

useDuplicate.subscribe(keepUp);
useFile.subscribe(keepUp);
useBuilt.subscribe(keepUp); // The save can come after the solids.
useServer.subscribe((now, was) => {
  if (now.connection !== was.connection) {
    forget(); // An answer that was on its way is lost.
    ask();
  }
  if (now.file !== was.file || now.solids !== was.solids) keepUp();
});

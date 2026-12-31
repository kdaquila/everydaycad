import type { EcadFile, Position, Sketch } from "@/format";
import { useServer } from "@/server/store";
import { tryAdding } from "@/sketch/adding";
import { backToSketch } from "@/sketch/mode";
import { openSketch, useSketch } from "@/sketch/state";
import { selectItems, useEditing } from "@/sketch/tools/editing/editing";
import { changeSketch, openFile } from "@/state/file";
import { say } from "@/state/window";
import { gridNow } from "@/units/now";
import { useView } from "@/view/view";

import { copyable, withCopy } from "./pieces";

/*
 * Copy and paste in a sketch, and from one into another. The computer's own clipboard isn't used, as
 * sizes can be formulas, and those only mean something in the same file.
 */

/** Holds nothing but what was copied, as it was then. */
let copied: Sketch | undefined;
/** How often it was pasted in each sketch, so that the next one doesn't land on the last. */
let pastes = new Map<string, number>();

const NOTHING: Sketch = {
  id: "copied",
  name: "Copied",
  kind: "sketch",
  on: "XY",
  points: [],
  shapes: [],
  constraints: [],
  dimensions: [],
};

export function forgetCopied() {
  copied = undefined;
  pastes = new Map();
}

useServer.subscribe((now, before) => {
  // With only another name, it is the same file.
  if (now.name !== before.name && now.file !== before.file) forgetCopied();
});

const whyNotHere = () => {
  const { open, tool } = useSketch.getState();
  if (!open) return "Open a sketch first.";
  return tool ? "Put the tool away with Esc first." : undefined;
};

/** What of the selection can be copied. */
function chosen() {
  const sketch = openSketch();
  return sketch ? copyable(sketch, useEditing.getState().selected) : [];
}

export function whyNotCopy() {
  if (whyNotHere()) return whyNotHere();
  if (chosen().length) return undefined;
  return useEditing.getState().selected.length
    ? "Only whole lines and shapes can be copied. Select one of those."
    : "Select what to copy first.";
}

export const whyNotPaste = () =>
  whyNotHere() ?? (copied ? undefined : "Copy something in a sketch first.");

export function copySelected() {
  const [file, sketch] = [openFile(), openSketch()];
  if (!file || !sketch) return;
  copied = withCopy(file, sketch, chosen(), [0, 0], NOTHING).sketch;
  pastes = new Map([[sketch.id, 1]]);
  say("Copied. Ctrl+V pastes it, also in another sketch.");
}

/** In another sketch it lands at the same x and y. Beside what is there already, it lands aside. */
export async function paste() {
  const [source, target] = [copied, openSketch()];
  if (!source || !target) return;
  const count = pastes.get(target.id) ?? 0;
  const { distance } = useView.getState().pose;
  const { square, usual } = gridNow(distance);
  // By a square, unless someone chose such large ones that the copy could be out of sight.
  const aside = count * (square > distance / 7 ? usual : square);
  const by: Position = [aside, -aside];
  const items = copyable(
    source,
    [...source.points, ...source.shapes].map(({ id }) => id),
  );
  let ids: string[] = [];
  const edit = (sketch: Sketch, file: EcadFile) => {
    const copy = withCopy(file, source, items, by, sketch);
    ids = items.map((id) => copy.ids.get(id) ?? id);
    return copy.sketch;
  };
  // A formula can be about a variable that is gone by now. The engine knows.
  if (source.constraints.length || source.dimensions.length) {
    if (!(await tryAdding(edit, { keepRepeats: true }))) return;
  } else changeSketch(target.id, edit);
  if (copied === source) pastes.set(target.id, count + 1);
  // Something else can have been started meanwhile.
  if (openSketch()?.id !== target.id || useSketch.getState().tool) return;
  selectItems(ids);
  // The view of an empty sketch can be anywhere.
  if (!target.points.length) backToSketch();
}

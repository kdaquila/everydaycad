import { create } from "zustand";

import type { EcadFile } from "@/format";
import { useServer } from "@/server/store";
import { type NewId, newIdOf } from "@/state/edits";

/**
 * What someone did with the eye of a sketch, plane, axis, point or coordinate system. One that is `alone`
 * also shows while its part is hidden.
 */
export type Eye = "shown" | "alone" | "hidden";

/** What one switch in the view options hides: the shapes of all parts, all sketches, or all the rest. */
export type Kind = "bodies" | "sketches" | "reference";

/** Where the steps of a part start that are left out. */
export interface LeftOut {
  documentId: string;
  /** The first one. All later ones of the part are left out too. */
  step: string;
  /** The one that was chosen, if that is gone. An undo can bring it back. */
  chosen?: string;
  /** All that shaped the part when this was chosen, in order. */
  known: readonly string[];
}

interface Hiding {
  /** The ids of the parts that someone hid, in any document of the open file. */
  hidden: ReadonlySet<string>;
  /**
   * What someone showed or hid of the rest, by `eyeKey`. What isn't in here is as it is at first. The
   * planes, axes and point of the origin go by their name, as every document has the same ones.
   */
  eyes: ReadonlyMap<string, Eye>;
  /** The kinds that are switched off. That is on top of the eyes, and changes none of them. */
  off: ReadonlySet<Kind>;
  /** The parts that show without their last steps, by their id. */
  until: ReadonlyMap<string, LeftOut>;
}

/** The same step id can be in several documents. */
export const eyeKey = (documentId: string, step: string) => `${documentId}/${step}`;
const isOfFile = (key: string) => key.includes("/");

/** What is hidden belongs to the window, like the section view, so it is never saved. */
export const useHiding = create<Hiding>(() => ({
  hidden: new Set(),
  eyes: new Map(),
  off: new Set(),
  until: new Map(),
}));

/** Something else can have taken the id of a part or step meanwhile. Then the one from here has another. */
function followIds(ids: NewId[]) {
  const now = new Map(
    ids.flatMap(({ where, id }) =>
      where.length === 4 && where[2] === "parts" ? [[where[3], id] as const] : [],
    ),
  );
  const { hidden, eyes, until } = useHiding.getState();
  const stepOf = (document: string, step: string) =>
    newIdOf(ids, "documents", document, "steps", step);
  const follow = (key: string) => {
    if (!isOfFile(key)) return key;
    const [document = "", step = ""] = key.split("/");
    return eyeKey(newIdOf(ids, "documents", document), stepOf(document, step));
  };
  useHiding.setState({
    hidden: new Set([...hidden].map((id) => now.get(id) ?? id)),
    eyes: new Map([...eyes].map(([key, eye]) => [follow(key), eye])),
    until: new Map(
      [...until].map(([part, { documentId, step, chosen, known }]) => [
        now.get(part) ?? part,
        {
          documentId: newIdOf(ids, "documents", documentId),
          step: stepOf(documentId, step),
          ...(chosen !== undefined && { chosen: stepOf(documentId, chosen) }),
          known: known.map((id) => stepOf(documentId, id)),
        },
      ]),
    ),
  });
}

/** A new part or step can get the id of one that is gone, and shouldn't be hidden from the start. */
function forgetGone({ documents }: EcadFile) {
  const { hidden, eyes } = useHiding.getState();
  const parts = new Set(documents.flatMap((each) => each.parts.map(({ id }) => id)));
  const steps = new Set(
    documents.flatMap((each) => each.steps.map(({ id }) => eyeKey(each.id, id))),
  );
  const left = [...hidden].filter((id) => parts.has(id));
  const open = [...eyes].filter(([key]) => !isOfFile(key) || steps.has(key));
  if (left.length < hidden.size) useHiding.setState({ hidden: new Set(left) });
  if (open.length < eyes.size) useHiding.setState({ eyes: new Map(open) });
}

useServer.subscribe((now, before) => {
  const { hidden, eyes, off, until } = useHiding.getState();
  if (now.file === before.file || !(hidden.size || eyes.size || off.size || until.size)) return;
  if (now.name !== before.name) {
    const origin = [...eyes].filter(([key]) => !isOfFile(key));
    useHiding.setState({
      hidden: new Set(),
      eyes: new Map(origin),
      off: new Set(),
      until: new Map(),
    });
    return;
  }
  if (now.newIds && now.newIds !== before.newIds) followIds(now.newIds);
  if (now.file) forgetGone(now.file);
});

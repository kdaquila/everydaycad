import { create } from "zustand";

import type { EcadFile } from "@/format";
import { useServer } from "@/server/store";
import type { NewId } from "@/state/edits";

interface Hiding {
  /** The ids of the parts that someone hid, in any document of the open file. */
  hidden: ReadonlySet<string>;
}

/** What is hidden belongs to the window, like the section view, so it is never saved. */
export const useHiding = create<Hiding>(() => ({ hidden: new Set() }));

/** Something else can have taken the id of a part meanwhile. Then the one from here has another. */
function followIds(ids: NewId[]) {
  const now = new Map(
    ids.flatMap(({ where, id }) =>
      where.length === 4 && where[2] === "parts" ? [[where[3], id] as const] : [],
    ),
  );
  const { hidden } = useHiding.getState();
  useHiding.setState({ hidden: new Set([...hidden].map((id) => now.get(id) ?? id)) });
}

/** A new part can get the id of one that is gone, and that one shouldn't be hidden from the start. */
function forgetGone({ documents }: EcadFile) {
  const { hidden } = useHiding.getState();
  const there = new Set(documents.flatMap(({ parts }) => parts.map(({ id }) => id)));
  const left = [...hidden].filter((id) => there.has(id));
  if (left.length < hidden.size) useHiding.setState({ hidden: new Set(left) });
}

useServer.subscribe((now, before) => {
  if (now.file === before.file || !useHiding.getState().hidden.size) return;
  if (now.name !== before.name) {
    useHiding.setState({ hidden: new Set() });
    return;
  }
  if (now.newIds && now.newIds !== before.newIds) followIds(now.newIds);
  if (now.file) forgetGone(now.file);
});

import { create } from "zustand";

import { placingOf, pointIn, undone } from "@/move/placing";
import { useServer } from "@/server/store";
import type { Solid } from "@/server/shapes";
import type { Spotted } from "@/view/pick";

import { shownParts } from "./open";

/** What was clicked last in the view, so that a hole can go right there. */
interface LastClick {
  /** This goes by the part as it was drawn, and only counts as long as that stays the same. */
  clicked?: { spotted: Spotted; solid: Solid };
}

export const useLastClick = create<LastClick>(() => ({}));

export function rememberClick(spotted: Spotted | null) {
  const shown = spotted && shownParts().find(({ solid }) => solid.id === spotted.thing.part);
  if (!shown) {
    useLastClick.setState({ clicked: undefined });
    return;
  }
  const place = pointIn(undone(placingOf(shown.place)), spotted.place);
  useLastClick.setState({ clicked: { spotted: { ...spotted, place }, solid: shown.drawn } });
}

useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) rememberClick(null);
});

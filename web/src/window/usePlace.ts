import { useState } from "react";
import { usePanelRef } from "react-resizable-panels";

import type { PanelProps } from "@/components/ui/resizable";
import { type Place, PLACE_SIZES, useWindow } from "@/state/window";

import { FOLDED } from "./fitPanels";
import { idOf } from "./PanelGroup";

/** Whether a place is open, and what its `ResizablePanel` needs to be resized and folded. */
export function usePlace(place: Place): { isOpen: boolean; props: PanelProps } {
  const wanted = useWindow((state) => state.open[place]);
  // It can also fold because there is no room, or halfway a drag. `PanelGroup` tells the rest of the page.
  const [seen, setSeen] = useState({ wanted, isOpen: wanted });
  const panelRef = usePanelRef();
  return {
    isOpen: seen.wanted === wanted ? seen.isOpen : wanted,
    props: {
      id: idOf(place),
      panelRef,
      collapsible: true,
      collapsedSize: FOLDED,
      // Always the same, as changing it would end a drag. `PanelGroup` folds it before it shows.
      defaultSize: PLACE_SIZES[place].usual,
      minSize: PLACE_SIZES[place].least,
      className: "flex flex-col bg-surface",
      onResize: ({ inPixels }) => {
        if (!inPixels) return; // The column that it is in was folded. That says nothing about this one.
        setSeen({
          wanted: useWindow.getState().open[place],
          isOpen: !panelRef.current?.isCollapsed(),
        });
      },
    },
  };
}

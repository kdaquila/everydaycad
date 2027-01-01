import { useCallback, useEffect, useRef } from "react";
import { type GroupProps, useGroupRef } from "react-resizable-panels";

import { ResizablePanelGroup } from "@/components/ui/resizable";
import { keepDragged, useLayouts } from "@/state/layouts";
import {
  type Arrangement,
  noteSqueezed,
  type Place,
  PLACE_SIZES,
  PLACES,
  useWindow,
} from "@/state/window";

import { fitPanels, FOLDED } from "./fitPanels";

/** The least that is left for the view, or for the panel at the top of the column. */
export const VIEW_WIDTH = 200;
export const LEAST_HEIGHT = 120;
export const idOf = (place: Place) => `${place}-panel`;

/**
 * Panels next to each other or on top of each other, with one panel among them that takes the room
 * that is left. It gives the panels their sizes, and keeps the ones that someone drags them to.
 */
export function PanelGroup({ orientation = "horizontal", ...props }: GroupProps) {
  const group = useGroupRef();
  const element = useRef<HTMLDivElement>(null);
  const open = useWindow((state) => state.open);
  const isSplit = useWindow((state) => state.shows.under !== undefined);
  const timesPicked = useLayouts((state) => state.timesPicked);
  /** What the panels were last arranged for, and the share that each then got. */
  const arrangedFor = useRef("");
  const shares = useRef<Record<string, number>>({});

  /** The room for all panels together, and the ids of those panels. */
  const measure = useCallback(() => {
    const panels = [
      ...(element.current?.querySelectorAll<HTMLElement>(":scope > [data-panel]") ?? []),
    ];
    const sizes = panels.map((panel) =>
      orientation === "horizontal" ? panel.offsetWidth : panel.offsetHeight,
    );
    return { room: sizes.reduce((sum, size) => sum + size, 0), ids: panels.map(({ id }) => id) };
  }, [orientation]);

  /** Everything that asks for arranging them again. A drag isn't in it, as it does that itself. */
  const reason = useCallback(() => {
    const { ids } = measure();
    const { open: isOpen, opened } = useWindow.getState();
    const mine = PLACES.filter((place) => ids.includes(idOf(place)));
    const box = element.current?.getBoundingClientRect();
    return [
      useLayouts.getState().timesPicked,
      orientation === "horizontal" ? box?.width : box?.height,
      ...mine.map((place) => `${place} ${isOpen[place]}`),
      mine.find((place) => place === opened),
    ].join();
  }, [measure, orientation]);

  const arrange = useCallback(() => {
    const { room, ids } = measure();
    if (!room) {
      // Folded away, which can shuffle the sizes. Unfolding it comes here again.
      arrangedFor.current = "";
      return;
    }
    const why = reason();
    if (why === arrangedFor.current) return;
    arrangedFor.current = why;

    const { open: isOpen, sizes, opened } = useWindow.getState();
    const mine = PLACES.filter((place) => ids.includes(idOf(place)));
    const fitted = fitPanels(
      mine.map((place) => ({
        isOpen: isOpen[place],
        size: sizes[place] ?? PLACE_SIZES[place].usual,
        least: PLACE_SIZES[place].least,
        isFavorite: place === opened,
      })),
      room,
      orientation === "horizontal"
        ? { least: VIEW_WIDTH, comfortable: 360 }
        : { least: LEAST_HEIGHT, comfortable: 180 },
    );
    mine.forEach((place, index) => noteSqueezed(place, isOpen[place] && fitted[index]! <= FOLDED));
    const layout = Object.fromEntries(
      mine.map((place, index) => [idOf(place), (fitted[index]! / room) * 100]),
    );
    const used = Object.values(layout).reduce((sum, share) => sum + share, 0);
    const other = ids.find((id) => !(id in layout))!;
    shares.current =
      group.current?.setLayout({ ...layout, [other]: Math.max(0, 100 - used) }) ?? {};
  }, [group, measure, orientation, reason]);

  useEffect(arrange, [arrange, open, isSplit, timesPicked]);
  useEffect(() => {
    // The window can also get larger or smaller.
    const size = new ResizeObserver(arrange);
    if (element.current) size.observe(element.current);
    return () => {
      size.disconnect();
      arrangedFor.current = "";
    };
  }, [arrange]);

  return (
    <ResizablePanelGroup
      groupRef={group}
      elementRef={element}
      orientation={orientation}
      onLayoutChanged={(layout, { isUserInteraction }) => {
        if (!isUserInteraction) return;
        const nowOpen: Partial<Arrangement["open"]> = {};
        const sizes: Arrangement["sizes"] = {};
        // The panels themselves can still have the sizes from before the last key press.
        const { room } = measure();
        for (const place of PLACES) {
          const share = layout[idOf(place)];
          const before = shares.current[idOf(place)];
          // One that didn't move may be smaller than it was asked to be, for lack of room.
          if (share === undefined || (before && Math.abs(share - before) < 0.01)) continue;
          const size = Math.round((share / 100) * room);
          nowOpen[place] = size > FOLDED + 1; // It is rounded, so a folded panel can be one off.
          if (nowOpen[place]) sizes[place] = size;
          noteSqueezed(place, false);
        }
        shares.current = layout;
        keepDragged({ open: nowOpen, sizes });
        arrangedFor.current = reason();
      }}
      {...props}
    />
  );
}

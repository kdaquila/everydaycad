import { useCallback, useEffect, useRef } from "react";
import { type GroupProps, useGroupRef } from "react-resizable-panels";

import { ResizablePanelGroup } from "@/components/ui/resizable";
import { keepDragged, useLayouts } from "@/state/layouts";
import { type Arrangement, PANEL_SIZES, PANELS, type PanelName, useWindow } from "@/state/window";

import { fitPanels } from "./fitPanels";

/** The least that is left for the view, or for the list of parts. */
export const VIEW_WIDTH = 200;
export const LEAST_HEIGHT = 120;
/** How large a panel is when only its title shows. */
export const FOLDED = 36;
/** Sizes are whole pixels, so a folded panel can be one off. */
const isUnfolded = (size: number) => size > FOLDED + 1;
export const idOf = (name: PanelName) => `${name}-panel`;

/**
 * Panels next to each other or on top of each other, with one panel among them that takes the room
 * that is left. It gives the panels their sizes, and keeps the ones that someone drags them to.
 */
export function PanelGroup({ orientation = "horizontal", ...props }: GroupProps) {
  const group = useGroupRef();
  const element = useRef<HTMLDivElement>(null);
  const open = useWindow((state) => state.open);
  const timesPicked = useLayouts((state) => state.timesPicked);
  /** The last layout that this group took the sizes of. It can't while it is folded away. */
  const lastTaken = useRef<number>(undefined);

  /** The sizes in pixels, by the ids of the panels. */
  const measure = useCallback(() => {
    const panels = element.current?.querySelectorAll<HTMLElement>(":scope > [data-panel]") ?? [];
    return new Map(
      [...panels].map((panel) => [
        panel.id,
        orientation === "horizontal" ? panel.offsetWidth : panel.offsetHeight,
      ]),
    );
  }, [orientation]);

  const arrange = useCallback(() => {
    const now = measure();
    const room = [...now.values()].reduce((sum, size) => sum + size, 0);
    if (!room) return; // Folded away. Unfolding it comes here again.

    const { open: isOpen, sizes } = useWindow.getState();
    const { timesPicked: latest } = useLayouts.getState();
    const mine = PANELS.filter((name) => now.has(idOf(name)));
    // While someone drags, the panels are right already, and only the window has to follow.
    const isRight = mine.every((name) => isOpen[name] === isUnfolded(now.get(idOf(name))!));
    if (isRight && lastTaken.current === latest) return;
    lastTaken.current = latest;

    const other = [...now.keys()].find((id) => !mine.some((name) => idOf(name) === id))!;
    const fitted = fitPanels(
      mine.map((name) =>
        isOpen[name]
          ? { size: sizes[name] ?? PANEL_SIZES[name].usual, least: PANEL_SIZES[name].least }
          : { size: FOLDED, least: FOLDED },
      ),
      room,
      orientation === "horizontal"
        ? { least: VIEW_WIDTH, comfortable: 360 }
        : { least: LEAST_HEIGHT, comfortable: 180 },
    );
    const used = fitted.reduce((sum, size) => sum + size, 0);
    const share = (size: number) => (size / room) * 100;
    group.current?.setLayout({
      ...Object.fromEntries(mine.map((name, index) => [idOf(name), share(fitted[index]!)])),
      [other]: share(Math.max(0, room - used)),
    });
  }, [group, measure, orientation]);

  useEffect(arrange, [arrange, open, timesPicked]);
  useEffect(
    () => () => {
      lastTaken.current = undefined;
    },
    [],
  );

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
        const room = [...measure().values()].reduce((sum, size) => sum + size, 0);
        for (const name of PANELS) {
          const share = layout[idOf(name)];
          if (share === undefined) continue;
          const size = Math.round((share / 100) * room);
          nowOpen[name] = isUnfolded(size);
          if (nowOpen[name]) sizes[name] = size;
        }
        keepDragged({ open: nowOpen, sizes });
      }}
      {...props}
    />
  );
}

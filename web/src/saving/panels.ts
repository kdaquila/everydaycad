/*
 * One panel is open at a time. Each tool says here how it is closed, and starting another one closes
 * whatever is open. So no tool needs to know the others. Only a sketch can have a small panel beside it.
 */

export interface Panel {
  isOpen: () => boolean;
  /**
   * Finishes what is still being typed or tried. If that takes a moment, this calls `then` once it is
   * done, and gives back that it waits.
   */
  waitsFor?: (then: () => void) => boolean;
  /** Whether it holds something that can't be saved before the engine has answered. */
  isWaiting?: () => boolean;
  /** Closes it, and keeps all that was done. When another tool takes its place, `isGivingWay`. */
  close: (isGivingWay: boolean) => void;
  /** What Enter does in the view, if that isn't closing it. */
  enter?: () => void;
  /** Esc, if one thing at a time is given up before the panel closes. */
  escape?: () => void;
  /** Whether a small panel can open beside it, such as one for a new variable. */
  hasRoom?: boolean;
}

const panels: Panel[] = [];

export function addPanel(panel: Panel) {
  panels.push(panel);
  return panel;
}

/** The one beside a sketch comes first. */
const openOne = () => {
  const open = panels.filter((panel) => panel.isOpen());
  return open.find(({ hasRoom }) => !hasRoom) ?? open[0];
};

/** Whether a tool has a panel open. */
export const isPanelOpen = () => openOne() !== undefined;

/** Whether something in a panel would be lost if the page closed now. */
export const isPanelWaiting = () => panels.some((panel) => panel.isOpen() && panel.isWaiting?.());

const isInWay = (panel: Panel, isBeside: boolean) => panel.isOpen() && !(isBeside && panel.hasRoom);

/** Makes room for another tool. Nothing is lost by it. `isBeside` is for one that can be beside a sketch. */
export function giveWay(isBeside = false) {
  for (const panel of panels) if (isInWay(panel, isBeside)) panel.close(true);
}

/**
 * The same, for the start of a tool. What was only just typed can still be with the engine. Then this
 * calls `again` a little later, and gives back that it waits.
 */
export function mustWait(again: () => void, isBeside = false) {
  if (panels.some((panel) => isInWay(panel, isBeside) && panel.waitsFor?.(again))) return true;
  giveWay(isBeside);
  return false;
}

/** Gives back whether there was a panel for it. */
export function escapePanel() {
  const panel = openOne();
  if (!panel) return false;
  if (panel.escape) panel.escape();
  else panel.close(false);
  return true;
}

export function enterPanel() {
  const panel = openOne();
  if (!panel) return false;
  if (panel.enter) panel.enter();
  else panel.close(false);
  return true;
}

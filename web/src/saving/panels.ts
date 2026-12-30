/*
 * One panel is open at a time. Each tool says here how it is closed, and starting another one closes
 * whatever is open. So no tool needs to know the others.
 */

export interface Panel {
  isOpen: () => boolean;
  /**
   * Finishes what is still being typed or tried. If that takes a moment, this calls `then` once it is
   * done, and gives back that it waits.
   */
  waitsFor?: (then: () => void) => boolean;
  /** Closes it, and keeps all that was done. When another tool takes its place, `isGivingWay`. */
  close: (isGivingWay: boolean) => void;
  /** What Enter does in the view, if that isn't closing it. */
  enter?: () => void;
  /** Esc, if one thing at a time is given up before the panel closes. */
  escape?: () => void;
}

const panels: Panel[] = [];

export function addPanel(panel: Panel) {
  panels.push(panel);
  return panel;
}

const openOne = () => panels.find((panel) => panel.isOpen());

/** Whether a tool has a panel open. */
export const isPanelOpen = () => openOne() !== undefined;

/** Makes room for another tool. Nothing is lost by it. */
export function giveWay() {
  // Closing one could open another, such as the tool that it was started from.
  for (const panel of panels) if (panel.isOpen()) panel.close(true);
}

/**
 * The same, for the start of a tool. What was only just typed can still be with the engine. Then this
 * calls `again` a little later, and gives back that it waits.
 */
export function mustWait(again: () => void) {
  if (panels.some((panel) => panel.isOpen() && panel.waitsFor?.(again))) return true;
  giveWay();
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

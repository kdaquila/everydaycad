/*
 * One panel is open at a time. Each tool says here how it is closed, and starting another one closes
 * whatever is open. So no tool needs to know the others.
 */

export interface Panel {
  isOpen: () => boolean;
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

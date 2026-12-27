interface Panel {
  isOpen: boolean;
  size: number;
  least: number;
  /** Someone just opened this one, so it is the last to fold. */
  isFavorite?: boolean;
}

/** How large a panel is when only its title shows. */
export const FOLDED = 36;

const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0);

/**
 * Gives every open panel the size it wants if that leaves the least for the one that takes the
 * rest. Otherwise the window is too small for them. Then they all give up some, until the rest is
 * comfortable, and the ones with the most to spare give the most. If even their least is too much,
 * they fold one by one.
 */
export function fitPanels(
  panels: Panel[],
  room: number,
  rest: { least: number; comfortable: number },
): number[] {
  const wanted = panels.map(({ isOpen, size }) => (isOpen ? size : FOLDED));
  if (total(wanted) + rest.least <= room) return wanted;
  const least = panels.map((panel) => (panel.isOpen ? panel.least : FOLDED));
  if (total(least) + rest.least > room) {
    const next =
      panels.find(({ isOpen, isFavorite }) => isOpen && !isFavorite) ??
      panels.find(({ isOpen }) => isOpen);
    if (next)
      return fitPanels(
        panels.map((panel) => (panel === next ? { ...panel, isOpen: false } : panel)),
        room,
        rest,
      );
  }
  const spare = total(wanted) - total(least);
  const tooMuch = total(wanted) + rest.comfortable - room;
  const part = spare ? Math.min(1, tooMuch / spare) : 0;
  return wanted.map((size, index) => size - (size - least[index]!) * part);
}

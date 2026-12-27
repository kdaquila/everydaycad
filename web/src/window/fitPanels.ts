interface Panel {
  size: number;
  least: number;
}

const total = (sizes: number[]) => sizes.reduce((sum, size) => sum + size, 0);

/**
 * Gives every panel the size it wants if that leaves the least for the one that takes the rest.
 * Otherwise the window is too small for them. Then they all give up some, until the rest is
 * comfortable, and the ones with the most to spare give the most. None gets less than its least.
 */
export function fitPanels(
  panels: Panel[],
  room: number,
  rest: { least: number; comfortable: number },
) {
  const wanted = total(panels.map(({ size }) => size));
  if (wanted + rest.least <= room) return panels.map(({ size }) => size);
  const spare = total(panels.map(({ size, least }) => size - least));
  const tooMuch = wanted + rest.comfortable - room;
  const part = spare ? Math.min(1, tooMuch / spare) : 0;
  return panels.map(({ size, least }) => size - (size - least) * part);
}

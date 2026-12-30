/** The first picture without grain comes after this many samples. */
const FIRST = 8;

/**
 * After how many samples there is a picture next. Removing the grain takes a few seconds each time,
 * so it is only done after four times as many, and at the end.
 */
export function nextPicture(have: number, wanted: number, denoise: boolean) {
  if (!denoise) return wanted;
  let next = FIRST;
  while (next <= have) next *= 4;
  return next * 2 >= wanted ? wanted : next;
}

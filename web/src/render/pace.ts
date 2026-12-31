/** Without a new frame for this long, the browser holds them back, in milliseconds. */
const LATE = 100;

/**
 * Does `step` again and again, once per frame of the page. A browser gives a page that is covered or
 * in the background one frame a second, or none. Then the next step comes as soon as the graphics
 * chip `isDone` with the last one, so that a render goes on while someone does something else.
 *
 * What comes back stops it.
 */
export function keepGoing(step: () => void, isDone: () => Promise<unknown>) {
  let isOver = false;
  let steps = 0;
  let timer = 0;
  let framedAt = performance.now();

  function go() {
    if (isOver) return;
    clearTimeout(timer);
    const mine = ++steps;
    step();
    void isDone().then(() => {
      // A frame may have come first.
      if (isOver || mine !== steps) return;
      if (performance.now() - framedAt >= LATE) go();
      else timer = window.setTimeout(go, LATE);
    });
  }
  function onFrame() {
    frame = requestAnimationFrame(onFrame);
    framedAt = performance.now();
    go();
  }
  let frame = requestAnimationFrame(onFrame);
  timer = window.setTimeout(go, LATE);

  return () => {
    isOver = true;
    cancelAnimationFrame(frame);
    clearTimeout(timer);
  };
}

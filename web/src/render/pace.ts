/** Without a new frame for this long, the browser holds them back, in milliseconds. */
const LATE = 100;
/**
 * How many steps the graphics chip may have at a time: one that it does, and one that is ready. With
 * more, what is asked of it next, such as a count or a picture, waits behind all of them.
 */
const MOST = 2;

/**
 * Does `step` again and again, once per frame of the page, or as often as the chip can. A browser gives a page that is covered or
 * in the background one frame a second, or none. Then the next step comes as soon as the graphics
 * chip `isDone` with the last one, so that a render goes on while someone does something else.
 *
 * What comes back stops it.
 */
export function keepGoing(step: () => void, isDone: () => Promise<unknown>) {
  let isOver = false;
  let open = 0;
  /** Whether a frame came while the chip had enough to do. */
  let isWaiting = false;
  let timer = 0;
  let framedAt = performance.now();

  function go() {
    if (isOver) return;
    clearTimeout(timer);
    isWaiting = open >= MOST;
    if (isWaiting) return;
    open += 1;
    step();
    void isDone().then(() => {
      open -= 1;
      if (isOver) return;
      clearTimeout(timer);
      if (isWaiting || performance.now() - framedAt >= LATE) go();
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

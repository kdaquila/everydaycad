import type { EcadFile } from "@/format";
import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";

import { builtNow, withRest } from "./early";

/** In milliseconds. */
const PATIENCE = 300;

/**
 * Lets the engine build versions that aren't saved, for a panel. `wanted` says which one that has to
 * be by now, and `take` gets what came of it, or why it couldn't be tried. `first` is the step that
 * someone waits for. An answer can end there, and `take` gets the rest once that is saved and built.
 * `patience` is how long an answer may take before something newer goes first, in milliseconds.
 * `onFailing` hears of a version that doesn't work so far, while the engine looks for the reason.
 */
export function makeAsker(
  wanted: () => EcadFile | undefined,
  take: (file: EcadFile, answer: Solids | string) => void,
  first: () => string | undefined = () => undefined,
  patience = PATIENCE,
  onFailing: (file: EcadFile) => void = () => undefined,
) {
  /** What was only built up to a step. */
  let early: EcadFile | undefined;

  let asked: { file: EcadFile; at: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  /** One at a time, or nothing would be shown while something changes all the time. */
  function ask() {
    clearTimeout(timer);
    const file = wanted();
    if (!file || file === asked?.file || useServer.getState().connection !== "connected") return;
    const left = asked ? asked.at + patience - Date.now() : 0;
    if (left > 0) {
      timer = setTimeout(ask, left);
      return;
    }
    const mine = { file, at: Date.now() };
    asked = mine;
    void useServer
      .getState()
      .showPreview(file, first(), () => {
        if (asked !== mine) return;
        // There is nothing to see of it soon, so something newer needn't wait.
        mine.at = -Infinity;
        if (wanted() === file) onFailing(file);
        else ask();
      })
      .then((answer) => {
        if (asked !== mine) return;
        // It may be a little old, but it is newer than what is shown.
        if (wanted() && answer !== null) {
          const isEarly = typeof answer !== "string" && answer.ends_at !== undefined;
          early = isEarly ? file : undefined;
          take(file, isEarly ? withRest(file, answer) : answer);
          takeRest();
        }
        // What was asked for stays, so that the same isn't asked again. Without an answer, something
        // else took over, and what comes of that asks for it again.
        const isOther = wanted() !== file;
        if (isOther || answer === null) asked = undefined;
        if (isOther) ask();
        // Opening the file again after a lost connection drops the question, and changes nothing here.
        else if (answer === null) timer = setTimeout(ask, PATIENCE);
      });
  }

  /** An answer that is on its way no longer counts. */
  function forget() {
    clearTimeout(timer);
    asked = undefined;
    early = undefined;
  }

  /** The rest is there once the engine has built what was saved. */
  function takeRest() {
    const built = early && early === wanted() ? builtNow(early) : undefined;
    if (!early || !built) return;
    const file = early;
    early = undefined;
    take(file, built);
  }
  useServer.subscribe(takeRest);

  return { ask, forget };
}

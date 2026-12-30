import { download, fileNameFor, whyNotBesideTool } from "@/export/mode";
import { isDuplicating } from "@/duplicating/state";
import { isGrouping } from "@/grouping/state";
import { isImporting } from "@/importing/state";
import { isInserting } from "@/inserting/state";
import { isSame } from "@/isSame";
import { shownParts } from "@/model/open";
import { useMove } from "@/move/state";
import { type VisiblePart, visibleParts, wholeParts } from "@/section/shown";
import { useServer } from "@/server/store";
import { currentDocument, useFile, whyNoDocument } from "@/state/file";
import { say } from "@/state/window";
import { measure } from "@/view/RealLights";
import { widened } from "@/view/orbit";
import { themeColor } from "@/view/themeColor";
import { heading, isOrthographic, useView, XRAY_OPACITY } from "@/view/view";

import type { Subject } from "./scene";
import { type Size, sizeOf } from "./size";
import { type Render, useRender } from "./state";
import type { Tracing } from "./tracer";

/* A picture of the 3D view that takes its time. It is only in the window: never in the file. */

const { getState: get, setState: set } = useRender;

let tracing: Tracing | undefined;

/** Asks for a graphics chip, as a browser can have WebGPU without one that works. */
export async function findOut() {
  try {
    const adapter = await navigator.gpu?.requestAdapter();
    // One that is only imitated by the processor would take hours.
    set({ canRender: Boolean(adapter && !adapter.info.isFallbackAdapter) });
  } catch {
    set({ canRender: false });
  }
}

/** What has to be finished first, as the view is locked during a render. */
export function whyNotLock() {
  if (whyNotBesideTool()) return whyNotBesideTool();
  if (isGrouping()) return "Finish the rigid group first.";
  if (useMove.getState().isOn) return "Finish moving the part first.";
  if (isImporting()) return "Finish the import first.";
  if (isInserting()) return "Finish inserting the part first.";
  if (isDuplicating()) return "Finish the copies first.";
  return undefined;
}

const nothing = () =>
  shownParts().length ? "Every part is hidden or cut away." : "There's no part to render yet.";

export function whyNotRender() {
  if (get().render) return undefined;
  if (whyNoDocument()) return whyNoDocument();
  if (whyNotLock()) return whyNotLock();
  return visibleParts().length ? undefined : nothing();
}

function newPicture() {
  const picture = document.createElement("canvas");
  picture.className = "size-full object-contain";
  picture.role = "img";
  picture.ariaLabel = "Rendered picture";
  return picture;
}

export function openRender() {
  const parts = visibleParts();
  // Before the first render the button says so, but the last part can also go during one.
  if (!parts.length) {
    closeRender();
    say(nothing());
    return;
  }
  set({
    render: {
      stage: "preparing",
      samples: 0,
      shown: undefined,
      picture: newPicture(),
      parts,
    },
  });
}

export const closeRender = () => {
  if (get().render) set({ render: undefined });
};
export const switchRender = () => (get().render ? closeRender() : openRender());

/** Whether these look the same as when the render was started. */
export const isSameAs = (before: VisiblePart[], now: VisiblePart[]) =>
  before.length === now.length &&
  before.every(({ solid, look }, at) => {
    const other = now[at]!;
    const isSameShape = solid === other.solid || solid.positions === other.solid.positions;
    return isSameShape && isSame({ ...look, shaded: "" }, { ...other.look, shaded: "" });
  });

function subjectOf(parts: VisiblePart[], size: Size) {
  // It may still be on its way to a camera.
  const view = { ...useView.getState(), ...heading() };
  // The ground stays where it is when the view is cut open.
  const around = measure(wholeParts());
  if (!around) return undefined;
  const subject: Subject = {
    parts: parts.map(({ solid, look }) => {
      const isSolid = look.opacity === 1;
      return { solid, look: view.xray && isSolid ? { ...look, opacity: XRAY_OPACITY } : look };
    }),
    light: view.light,
    // The view shows more than the picture of a camera. A render is only of the picture.
    pose: widened(view.pose, 1),
    isOrthographic: isOrthographic(view),
    around,
    background: themeColor("view"),
    ...sizeOf(size, view.frame),
  };
  return subject;
}

/** Starts on the picture, once the view knows its size in pixels. Gives back how to end it. */
export function trace(size: Size) {
  const started = get().render;
  if (!started) return () => {};
  const { picture, parts } = started;
  let isOver = false;
  let mine: Tracing | undefined;
  /** Nothing that comes late may change another render. */
  const update = (change: Partial<Render>) => {
    const { render } = get();
    if (!isOver && render?.picture === picture) set({ render: { ...render, ...change } });
  };
  const fail = (problem: unknown) => {
    if (isOver) return;
    console.error(problem);
    update({ stage: "failed" });
  };

  async function start() {
    const { startTracing } = await import("./tracer");
    const subject = subjectOf(parts, size);
    if (isOver || !subject) return;
    const { samples, denoise } = get();
    mine = await startTracing(
      subject,
      { samples, denoise },
      {
        onProgress: (stage, soFar) => {
          if (!get().render?.stage.startsWith("stop")) update({ stage, samples: soFar });
        },
        onPicture: (canvas, shown) => {
          picture.width = canvas.width;
          picture.height = canvas.height;
          picture.getContext("2d")?.drawImage(canvas, 0, 0);
          update({ shown });
        },
        onNoPicture: () => update({ shown: undefined }),
        onDone: () => {
          const shown = get().render?.shown ?? 0;
          update({ stage: shown < get().samples ? "stopped" : "done", samples: shown });
        },
        onProblem: fail,
      },
    );
    if (isOver) mine.end();
    else {
      tracing = mine;
      // Something else may have been chosen while it was getting ready.
      const now = get();
      if (now.samples !== samples || now.denoise !== denoise) mine.aim(now);
    }
  }
  start().catch(fail);

  return () => {
    isOver = true;
    mine?.end();
    if (tracing === mine) tracing = undefined;
  };
}

export const isBusy = ({ stage }: Render) =>
  ["preparing", "rendering", "denoising", "stopping"].includes(stage);

/** Keeps the best picture so far. Without one, it makes one of what there is, or gives up. */
export function stopRender() {
  const { render, denoise } = get();
  if (!render || !isBusy(render)) return false;
  if (render.stage === "stopping") return true;
  if (render.shown !== undefined) {
    tracing?.stop();
    set({ render: { ...render, stage: "stopped", samples: render.shown } });
  } else if (tracing && render.samples >= 1) {
    set({ render: { ...render, stage: "stopping" } });
    tracing.aim({ samples: render.samples, denoise });
  } else closeRender();
  return true;
}

export function goOn() {
  const { render, samples, denoise } = get();
  if (!render || !tracing) return;
  set({ render: { ...render, stage: "rendering" } });
  tracing.aim({ samples, denoise });
}

export function choose(chosen: { samples: number } | { denoise: boolean }) {
  set(chosen);
  const { render } = get();
  if (!render || render.stage === "failed") return;
  if (render.stage !== "stopped") goOn();
  // It stays stopped, and more samples wait for "Go on".
  else if ("denoise" in chosen && render.shown !== undefined) {
    set({ render: { ...render, stage: "denoising" } });
    tracing?.aim({ samples: render.shown, denoise: chosen.denoise });
  }
}

export function savePicture() {
  const { render } = get();
  if (render?.shown === undefined) return;
  const name = fileNameFor(currentDocument()?.name ?? "Render", "png");
  render.picture.toBlob((data) => {
    if (!data) {
      say("The browser couldn't make a PNG of it.");
      return;
    }
    download(data, name);
    say(`Saved the picture. It's in your browser's downloads as ${name}.`);
  }, "image/png");
}

// It is a picture of one document. Another one needs another picture.
useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) closeRender();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) closeRender();
});

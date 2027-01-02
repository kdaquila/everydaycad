import { mustWait } from "@/saving/panels";
import { fileNameFor } from "@/export/mode";
import { isSame } from "@/isSame";
import { startSavingPicture } from "@/leaving/browsing";
import { withoutEnding } from "@/leaving/pictures";
import { shownParts } from "@/model/open";
import { type VisiblePart, visibleParts, wholeParts } from "@/section/shown";
import { isDraft } from "@/server/drafts";
import { useServer } from "@/server/store";
import { currentDocument, shortName, useFile, whyNoDocument } from "@/state/file";
import { say } from "@/state/window";
import { measure } from "@/view/RealLights";
import { widened } from "@/view/orbit";
import { themeColor } from "@/view/themeColor";
import { heading, isOrthographic, useView } from "@/view/view";

import { fillGaps } from "./gaps";
import type { Subject } from "./scene";
import { type Size, sizeOf } from "./size";
import { type Render, useRender, WHOLE } from "./state";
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

const nothing = () =>
  shownParts().length
    ? "Every part is hidden or cut away."
    : "There's no part to take a snapshot of yet.";

export function whyNotRender() {
  if (whyNoDocument()) return whyNoDocument();
  if (!visibleParts().length) return nothing();
  return useView.getState().transparency === 1
    ? "At 100% transparency there's nothing in a snapshot."
    : undefined;
}

function newPicture() {
  const picture = document.createElement("canvas");
  picture.className = "size-full";
  picture.role = "img";
  picture.ariaLabel = "Snapshot";
  return picture;
}

/** Shows the settings, and how the picture will look. Nothing is computed before Start. */
export function setUpRender() {
  if (mustWait(setUpRender)) return;
  // A snapshot has the look and the light of this one, so you see what you get.
  useView.setState({ shading: "realistic" });
  set({ isSettingUp: true });
}

/** Starts, or makes the picture again. */
export function openRender() {
  if (mustWait(openRender)) return;
  const parts = visibleParts();
  // Before the first render the button says so, but the last part can also go during one.
  if (!parts.length) {
    closeSnapshot();
    say(nothing());
    return;
  }
  // Simple can have been chosen since.
  useView.setState({ shading: "realistic" });
  set({
    isSettingUp: false,
    render: {
      stage: "preparing",
      samples: 0,
      shown: undefined,
      picture: newPicture(),
      parts,
    },
  });
}

/** Ends a render. The settings stay, as the view can still change before Start. */
export const closeRender = () => {
  if (get().render) set({ render: undefined, zoom: WHOLE, size: undefined });
};

/** Enter, also after the view was moved. Gives back whether the settings were showing. */
export function startFromSettings() {
  if (!get().isSettingUp) return false;
  const reason = whyNotRender();
  if (reason) say(reason);
  else openRender();
  return true;
}

/** Gives back whether the settings were showing. */
export function closeSettings() {
  const { isSettingUp } = get();
  if (isSettingUp) set({ isSettingUp: false });
  return isSettingUp;
}

/** Closes what there is, before Start or after. */
export function closeSnapshot() {
  closeSettings();
  closeRender();
}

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
    parts: parts.map(({ solid, look }) => ({
      solid,
      look: { ...look, opacity: look.opacity * (1 - view.transparency) },
    })),
    lightAngle: view.lightAngle,
    // The view shows more than the picture of a camera, and then a render is only of the picture.
    pose: view.frame === undefined ? view.pose : widened(view.pose, 1),
    isOrthographic: isOrthographic(view),
    around,
    ...sizeOf(size, view.frame),
  };
  return subject;
}

/** The gray of the 3D view, unless another color was chosen. */
export const backgroundOf = (chosen: string | undefined) => chosen ?? themeColor("view");

const finishOf = ({
  background,
  exposure,
}: {
  background: string | undefined;
  exposure: number;
}) => ({
  background: backgroundOf(background),
  exposure,
});

/** Starts on the picture, once the view knows its size in pixels. Gives back how to end it. */
export function trace(size: Size) {
  const started = get().render;
  if (!started) return () => {};
  const { picture, parts } = started;
  const ratio = useView.getState().frame ?? size.width / size.height;
  set({ render: { ...started, ratio } });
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
    const { samples, denoise, background, exposure } = get();
    mine = await startTracing(
      subject,
      { samples, denoise, finish: finishOf(get()) },
      {
        onProgress: (stage, soFar) => {
          const isStopping = get().render?.stage.startsWith("stop");
          if (!isStopping || stage === "denoising") update({ stage, samples: soFar });
        },
        onPicture: (canvas, shown, hasGaps) => {
          const { width, height } = canvas;
          // Giving it a size clears it, which takes a while.
          if (picture.width !== width || picture.height !== height)
            Object.assign(picture, { width, height });
          const to = picture.getContext("2d");
          if (to) {
            // Nothing of the picture before may shine through.
            to.globalCompositeOperation = "copy";
            to.drawImage(canvas, 0, 0);
            if (hasGaps) fillGaps(to);
          }
          const { size: last } = get();
          if (!isOver && (last?.width !== width || last.height !== height))
            set({ size: { width, height }, zoom: WHOLE });
          update({ shown });
        },
        onDone: () => {
          const shown = get().render?.shown ?? 0;
          if (shown < get().samples) update({ stage: "stopped", samples: shown });
          else update({ stage: "done", samples: shown, stoppedAt: undefined });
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
      if (now.background !== background || now.exposure !== exposure) mine.paint(finishOf(now));
    }
  }
  start().catch(fail);

  return () => {
    isOver = true;
    mine?.end();
    if (tracing === mine) tracing = undefined;
  };
}

export const canStop = ({ stage }: Render) => stage === "preparing" || stage === "rendering";
export const isBusy = (render: Render) =>
  canStop(render) || render.stage === "denoising" || render.stage === "stopping";

/** Makes a picture of the samples that are there, without grain if that is wanted, or gives up. */
export function stopRender() {
  const { render, denoise } = get();
  if (!render || !isBusy(render)) return false;
  // All that is left to do then is the last picture.
  if (!canStop(render)) return true;
  if (tracing && render.samples >= 1) {
    const { samples } = render;
    set({ render: { ...render, stage: "stopping", stoppedAt: samples } });
    tracing.aim({ samples, denoise });
  } else closeRender();
  return true;
}

export function goOn() {
  const { render, samples, denoise } = get();
  if (!render || !tracing) return;
  set({ render: { ...render, stage: "rendering", stoppedAt: undefined } });
  tracing.aim({ samples, denoise });
}

export function choose(chosen: { samples: number } | { denoise: boolean }) {
  set(chosen);
  const { render } = get();
  if (!render || render.stage === "failed") return;
  const { stoppedAt } = render;
  if (stoppedAt === undefined) goOn();
  // It stays stopped, and more samples wait for "Go on".
  else if ("denoise" in chosen) tracing?.aim({ samples: stoppedAt, denoise: chosen.denoise });
}

/** The color behind the parts, or how bright they are. It shows at once, as nothing is rendered again. */
export function finish(chosen: { background: string | undefined } | { exposure: number }) {
  set(chosen);
  tracing?.paint(finishOf(get()));
}

/** Asks for a name and a folder for what shows now. It can go on getting better meanwhile. */
export function savePicture() {
  const { render } = get();
  if (render?.shown === undefined) return;
  const copy = document.createElement("canvas");
  copy.width = render.picture.width;
  copy.height = render.picture.height;
  copy.getContext("2d")?.drawImage(render.picture, 0, 0);
  const { name } = useServer.getState();
  // A draft has no name of its own yet.
  const own =
    name && !isDraft(name)
      ? shortName(name)
      : withoutEnding(fileNameFor(currentDocument()?.name ?? "Snapshot", "png"));
  startSavingPicture(copy, own);
}

// It is a picture of one document. Another one needs another picture.
useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) closeSnapshot();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) closeSnapshot();
});

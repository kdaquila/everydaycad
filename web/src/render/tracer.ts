import { loadDenoiser } from "oidn-webgpu";
import { LinearSRGBColorSpace, NoToneMapping, type Texture } from "three";
import { type Camera, type Scene, WebGPURenderer } from "three/webgpu";
import { type SampleCounts, WebGPUPathTracer } from "three-gpu-pathtracer/webgpu";
import { GenerateMeshBVHWorker } from "three-mesh-bvh/worker";

import { makeComposer, NOTHING, pictureOf } from "./compose";
import { Denoiser } from "./guides";
import { keepGoing } from "./pace";
import { makeScenes, type Subject, threadFor } from "./scene";

/* The libraries for renders are big, so only `mode.ts` loads this file, for the first render. */

/** In `web/public`, so it comes with the app. Its license is beside it. */
const WEIGHTS = "/rt_hdr_alb_nrm.tza";
/** How long the graphics chip may work before the rest of the page gets a turn, in milliseconds. */
const TURN = 30;
/**
 * How often light goes on from one surface to the next. It takes no longer than 8, which leaves black
 * spots in a deep hole in chrome.
 */
const BOUNCES = 32;
/** While the samples come in, there is a new picture after each one, but not before this many milliseconds. */
const EVERY = 250;
/**
 * The shadow on the ground is soft, so it needs fewer pixels and samples than the parts. This is how
 * many it gets for each pixel of the picture along a side.
 */
const GROUND_SCALE = 0.5;
const GROUND_SAMPLES = 32;

export interface Wanted {
  samples: number;
  denoise: boolean;
}

/** As written for a screen. */
type Background = string;

/** What a render tells while it is being made. */
export interface Listener {
  onProgress: (stage: "preparing" | "rendering" | "denoising", samples: number) => void;
  /**
   * The canvas only has the picture during the call. With gaps, it is clear at the pixels that have no
   * sample yet.
   */
  onPicture: (canvas: HTMLCanvasElement, samples: number, hasGaps: boolean) => void;
  onDone: () => void;
  onProblem: (problem: unknown) => void;
}

export interface Tracing {
  /** Goes on with these. What is there already counts. */
  aim: (wanted: Wanted) => void;
  /** Puts what shows over another color, at once. */
  paint: (background: Background) => void;
  end: () => void;
}

async function makeRenderer({ width, height }: Subject) {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error("The browser doesn't offer a graphics chip.");
  const { maxBufferSize, maxStorageBufferBindingSize } = adapter.limits;
  const renderer = new WebGPURenderer({
    antialias: false,
    // The least that every chip has would be too little for a big model.
    requiredLimits: { maxBufferSize, maxStorageBufferBindingSize },
  });
  await renderer.init();
  renderer.setPixelRatio(1);
  renderer.setSize(width, height, false);
  // `compose.ts` turns light into colors for the screen.
  renderer.toneMapping = NoToneMapping;
  renderer.outputColorSpace = LinearSRGBColorSpace;
  // The tracer takes this for what is behind the parts.
  renderer.setClearColor(0x000000, NOTHING);
  return renderer;
}

function queueOf(renderer: WebGPURenderer) {
  // The types leave it out.
  const device: unknown = Reflect.get(renderer.backend, "device");
  if (!(device instanceof GPUDevice)) throw new Error("There is no graphics chip.");
  return device.queue;
}

const makeDenoiser = () =>
  new Denoiser({
    initUNetFromURL: (url: string, { device }: { device: GPUDevice }) =>
      loadDenoiser(url, { device, hdr: true }),
    auxWeightsUrl: WEIGHTS,
  });

function makeTracer(renderer: WebGPURenderer, denoiser: Denoiser, samples: number) {
  const tracer = new WebGPUPathTracer(renderer);
  tracer.setBVHWorker(GenerateMeshBVHWorker);
  tracer.commonAttributes = ["normal"];
  tracer.dynamicLowRes = false;
  tracer.renderToCanvas = false; // `show` does that, so that nobody sees half of a picture.
  tracer.targetFrameTime = TURN;
  tracer.maxBounces = BOUNCES;
  tracer.setDenoiser(denoiser);
  tracer.maxSamples = samples;
  return tracer;
}

/** A tracer may still be reading a count from the graphics chip, and would complain if that went away.
 * One more count is only there after those before it. */
const whenIdle = (tracer: WebGPUPathTracer) =>
  tracer.getSampleCountsAsync().then(
    () => {},
    () => {},
  );

/** The light on the ground, for the shadow. It has no grain, also in a picture that does. */
function traceGround(
  renderer: WebGPURenderer,
  scene: Scene,
  camera: Camera,
  composer: ReturnType<typeof makeComposer>,
) {
  const denoiser = makeDenoiser();
  const tracer = makeTracer(renderer, denoiser, GROUND_SAMPLES);
  tracer.renderScale = GROUND_SCALE;
  // The camera looks through every surface of the parts.
  tracer.maxTransparentBounces = 1000;
  let isOver = false;
  let halt: (() => void) | undefined;
  const done = (async () => {
    try {
      await tracer.setScene(scene, camera);
      if (isOver) return;
      await new Promise<void>((finish, fail) => {
        denoiser.addEventListener("error", ({ error }) => fail(error));
        tracer.addEventListener("complete", () => finish());
        const pause = keepGoing(
          () => {
            try {
              tracer.renderSample();
            } catch (problem) {
              fail(problem);
            }
          },
          () => queueOf(renderer).onSubmittedWorkDone(),
        );
        halt = () => {
          pause();
          finish();
        };
      });
      if (!isOver && denoiser.texture) {
        const samples = pictureOf();
        tracer.renderTo(samples, { output: "accumulated" });
        composer.keepGround({ samples: samples.texture, clean: denoiser.texture }, samples);
        samples.dispose();
      }
      await whenIdle(tracer);
    } finally {
      halt?.();
      denoiser.dispose();
      tracer.dispose();
    }
  })();
  const stop = () => {
    isOver = true;
    halt?.();
  };
  return { done, stop };
}

export async function startTracing(
  subject: Subject,
  { background: firstColor, ...first }: Wanted & { background: Background },
  { onProgress, onPicture, onDone, onProblem }: Listener,
): Promise<Tracing> {
  const [renderer, thread] = await Promise.all([makeRenderer(subject), threadFor(subject)]);
  const queue = queueOf(renderer);
  const denoiser = makeDenoiser();
  const tracer = makeTracer(renderer, denoiser, first.samples);
  const composer = makeComposer(renderer, subject);
  const taken = pictureOf();
  const { scene, ground, camera } = makeScenes(subject, thread);
  let background = firstColor;
  let shadow: ReturnType<typeof traceGround> | undefined;
  let wanted = first;
  let isRunning = false;
  let isOver = false;
  let hasScene = false;
  /** Whether the shadow is there. It comes while the parts are rendered, so that those show soon. */
  let hasShadow = !ground;
  /** Whether everything else is done. */
  let isOnlyShadowMissing = false;
  let stopSteps: (() => void) | undefined;
  /**
   * Samples that a pixel has on average. Some are far behind, as light can bounce many times in a hole
   * before a sample counts.
   */
  let average = 0;
  /** Whether there are pixels without a sample. */
  let hasGaps = true;
  /** The picture that shows. */
  let last = { samples: 0, average: 0, isClean: false, hasGaps: true, at: 0 };
  /** Whether all samples are there, and only the grain still has to go. */
  let isDenoising = false;
  /** Goes up with every `aim`, so that an older one that still waits gives up. */
  let turn = 0;

  function end() {
    if (isOver) return;
    isOver = true;
    halt();
    shadow?.stop();
    denoiser.dispose();
    const clear = () => {
      tracer.dispose();
      composer.dispose();
      taken.dispose();
      scene.environment?.dispose();
      ground?.environment?.dispose();
      void renderer.dispose();
    };
    if (hasScene)
      void Promise.allSettled([whenIdle(tracer), shadow?.done ?? Promise.resolve()]).then(clear);
    else clear();
  }
  function fail(problem: unknown) {
    if (isOver) return;
    end();
    onProblem(problem);
  }
  function halt() {
    turn += 1;
    isRunning = false;
    isDenoising = false;
    isOnlyShadowMissing = false;
    stopSteps?.();
  }
  function run() {
    if (isRunning || isOver) return;
    isRunning = true;
    stopSteps = keepGoing(
      () => {
        try {
          tracer.renderSample();
        } catch (problem) {
          fail(problem);
        }
      },
      () => queue.onSubmittedWorkDone(),
    );
  }
  function show(samples: number, isClean: boolean, cover?: Texture | null) {
    tracer.renderTo(taken, { output: "accumulated" });
    composer.keep({
      samples: taken.texture,
      ...(isClean && { clean: denoiser.texture, cover }),
    });
    last = { samples, average, isClean, hasGaps, at: performance.now() };
    draw();
  }
  function draw() {
    composer.paint(background);
    onPicture(renderer.domElement, last.samples, last.hasGaps);
  }
  function finish() {
    halt();
    if (hasShadow) onDone();
    else isOnlyShadowMissing = true;
  }
  function onShadow() {
    if (isOver) return;
    hasShadow = true;
    if (last.at) draw();
    if (isOnlyShadowMissing) finish();
  }
  function showClean(cover?: Texture | null) {
    show(last.samples, true, cover);
    finish();
  }
  /** All samples are there. The picture with grain shows until the clean one is ready. */
  function settle() {
    // Fewer may be wanted than there are already.
    const samples = Math.max(tracer.maxSamples, Math.floor(average));
    // A clean picture only makes room for one that has more samples. With grain, the slow pixels can
    // have caught up since the last one, although the number is the same.
    const isNew = last.isClean ? samples > last.samples : average !== last.average;
    if (isNew || (last.isClean && !wanted.denoise)) show(samples, false);
    if (wanted.denoise && !last.isClean) {
      isDenoising = true;
      onProgress("denoising", samples);
      run();
    } else finish();
  }

  function take({ avg, min }: SampleCounts) {
    average = avg;
    hasGaps = min < 1;
  }

  /** Goes on to what is wanted now. What is there already counts. */
  async function aim(now: Wanted) {
    wanted = now;
    halt();
    const mine = turn;
    const counts = await tracer.getSampleCountsAsync();
    if (mine !== turn || isOver) return;
    take(counts);
    tracer.maxSamples = wanted.samples;
    denoiser.reset();
    // The tracer goes by the last count, which was for the old number.
    const { finished } = await tracer.getSampleCountsAsync();
    if (mine !== turn || isOver) return;
    if (finished >= 1) settle();
    else {
      // Denoise was just switched off, and the next picture can take a while.
      if (!wanted.denoise && last.isClean) show(Math.floor(average), false);
      run();
    }
  }

  function onSamples(counts: SampleCounts) {
    // One more count can still come in after the last sample.
    if (isDenoising) return;
    take(counts);
    const samples = Math.min(Math.floor(average), wanted.samples);
    if (counts.finished >= 1) {
      settle();
      return;
    }
    // A clean picture only makes room for one that has more samples.
    if (samples > last.samples && performance.now() - last.at >= EVERY) show(samples, false);
    // What it says goes with what shows. Only while a clean picture stays, it says how far it is.
    onProgress("rendering", last.isClean ? samples : last.samples);
  }

  tracer.addEventListener("progress", ({ stage, samples }) => {
    if (!isRunning || isOver) return;
    if (stage === "rendering") {
      if (samples) onSamples(samples);
    } else if (stage !== "denoising") onProgress("preparing", 0);
  });
  tracer.addEventListener("complete", () => {
    if (!isDenoising || isOver) return;
    tracer.renderTo(taken, { output: "accumulated" });
    const covering = denoiser.coverOf(taken.texture);
    if (!covering) {
      showClean();
      return;
    }
    halt();
    const mine = turn;
    covering
      .then((cover) => {
        if (mine === turn && !isOver) showClean(cover);
      })
      .catch(fail);
  });
  denoiser.addEventListener("error", ({ error }) => fail(error));
  renderer.onDeviceLost = ({ message }) => fail(message);
  renderer.onError = fail;

  try {
    onProgress("preparing", 0);
    denoiser.prepare(renderer, scene, camera);
    await tracer.setScene(scene, camera);
    hasScene = true;
  } catch (problem) {
    end();
    throw problem;
  }
  run();
  if (ground) {
    shadow = traceGround(renderer, ground, camera, composer);
    shadow.done.then(onShadow).catch(fail);
  }
  return {
    aim: (now) => void aim(now).catch(fail),
    paint(color) {
      background = color;
      if (last.at && !isOver) draw();
    },
    end,
  };
}

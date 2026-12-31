import { loadDenoiser } from "oidn-webgpu";
import { CustomToneMapping, LinearSRGBColorSpace } from "three";
import { acesFilmicToneMapping, sRGBTransferOETF } from "three/tsl";
import { WebGPURenderer } from "three/webgpu";
import { type SampleCounts, WebGPUPathTracer } from "three-gpu-pathtracer/webgpu";
import { GenerateMeshBVHWorker } from "three-mesh-bvh/worker";

import { exposure } from "@/view/looks";

import { Denoiser } from "./guides";
import { keepGoing } from "./pace";
import { makeScene, type Subject, threadFor } from "./scene";
import { nextPicture } from "./steps";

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
/** With grain, there is a new picture this often, in milliseconds. */
const EVERY = 500;

export interface Wanted {
  samples: number;
  denoise: boolean;
}

/** What a render tells while it is being made. */
export interface Listener {
  onProgress: (stage: "preparing" | "rendering" | "denoising", samples: number) => void;
  /** The canvas only has the picture during the call. */
  onPicture: (canvas: HTMLCanvasElement, samples: number) => void;
  /** Denoise was switched on, so the picture with grain has to go. */
  onNoPicture: () => void;
  onDone: () => void;
  onProblem: (problem: unknown) => void;
}

export interface Tracing {
  /** Goes on, or starts again after `stop`, with these. */
  aim: (wanted: Wanted) => void;
  stop: () => void;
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
  // As in `realMaterial`, light is turned into colors for the screen here, for the whole picture.
  // The renderer would leave out the second step, as the 3D view switches it off for the page.
  renderer.library.addToneMapping(
    (light, bright) => sRGBTransferOETF(acesFilmicToneMapping(light, bright)),
    CustomToneMapping,
  );
  renderer.toneMapping = CustomToneMapping;
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMappingExposure = exposure;
  return renderer;
}

function queueOf(renderer: WebGPURenderer) {
  // The types leave it out.
  const device: unknown = Reflect.get(renderer.backend, "device");
  if (!(device instanceof GPUDevice)) throw new Error("There is no graphics chip.");
  return device.queue;
}

export async function startTracing(
  subject: Subject,
  first: Wanted,
  { onProgress, onPicture, onNoPicture, onDone, onProblem }: Listener,
): Promise<Tracing> {
  const [renderer, thread] = await Promise.all([makeRenderer(subject), threadFor(subject)]);
  const queue = queueOf(renderer);
  const tracer = new WebGPUPathTracer(renderer);
  const denoiser = new Denoiser({
    initUNetFromURL: (url: string, { device }: { device: GPUDevice }) =>
      loadDenoiser(url, { device, hdr: true }),
    auxWeightsUrl: WEIGHTS,
  });
  const { scene, camera } = makeScene(subject, thread);
  let wanted = first;
  let isRunning = false;
  let isOver = false;
  let hasScene = false;
  let stopSteps: (() => void) | undefined;
  /** Samples that every pixel has. */
  let have = 0;
  let shownAt = 0;
  /** Whether a picture with grain is the one that shows. */
  let isGrainy = false;
  /** Goes up with every `aim` and `stop`, so that an older one that still waits gives up. */
  let turn = 0;

  tracer.setBVHWorker(GenerateMeshBVHWorker);
  tracer.commonAttributes = ["normal"];
  tracer.dynamicLowRes = false;
  tracer.renderToCanvas = false; // `show` does that, so that nobody sees half of a picture.
  tracer.targetFrameTime = TURN;
  tracer.maxBounces = BOUNCES;
  tracer.setDenoiser(denoiser);
  tracer.maxSamples = nextPicture(0, wanted.samples, wanted.denoise);

  function end() {
    if (isOver) return;
    isOver = true;
    halt();
    denoiser.dispose();
    const clear = () => {
      tracer.dispose();
      scene.environment?.dispose();
      void renderer.dispose();
    };
    // It may still be reading a count from the graphics chip, and would complain if that went away.
    // One more count is only there after those before it.
    if (hasScene) tracer.getSampleCountsAsync().then(clear, clear);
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
  function show(samples: number) {
    isGrainy = !wanted.denoise;
    tracer.renderTo(null, { output: isGrainy ? "accumulated" : "beauty" });
    shownAt = performance.now();
    onPicture(renderer.domElement, samples);
  }
  function finish() {
    halt();
    onDone();
  }

  /** Goes for the next picture. What is there already counts. */
  async function aim(now: Wanted) {
    wanted = now;
    halt();
    const mine = turn;
    if (wanted.denoise && isGrainy) {
      isGrainy = false;
      onNoPicture();
    }
    ({ min: have } = await tracer.getSampleCountsAsync());
    if (mine !== turn || isOver) return;
    tracer.maxSamples = nextPicture(have, wanted.samples, wanted.denoise);
    denoiser.reset();
    // The tracer goes by the last count, which was for the old number.
    const { finished } = await tracer.getSampleCountsAsync();
    if (mine !== turn || isOver) return;
    if (finished >= 1 && !wanted.denoise) {
      show(have);
      finish();
    } else run();
  }

  function onSamples({ avg, min, finished }: SampleCounts) {
    have = min;
    onProgress("rendering", Math.min(Math.floor(avg), wanted.samples));
    if (wanted.denoise) return;
    if (finished >= 1) {
      show(tracer.maxSamples);
      finish();
    } else if (min >= 1 && performance.now() - shownAt > EVERY) show(Math.floor(avg));
  }

  tracer.addEventListener("progress", ({ stage, samples }) => {
    if (!isRunning || isOver) return;
    if (stage === "rendering") {
      if (samples) onSamples(samples);
    } else if (stage !== "denoising") onProgress("preparing", 0);
    else if (wanted.denoise) onProgress("denoising", tracer.maxSamples);
  });
  tracer.addEventListener("complete", () => {
    if (!isRunning || isOver || !wanted.denoise) return;
    const samples = tracer.maxSamples;
    show(samples);
    if (samples >= wanted.samples) finish();
    else void aim(wanted).catch(fail);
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
  return { aim: (now) => void aim(now).catch(fail), stop: halt, end };
}

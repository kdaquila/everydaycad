import { loadDenoiser } from "oidn-webgpu";
import { CustomToneMapping, LinearSRGBColorSpace } from "three";
import {
  acesFilmicToneMapping,
  log2,
  max,
  sRGBTransferEOTF,
  sRGBTransferOETF,
  vec3,
} from "three/tsl";
import { type Node, WebGPURenderer } from "three/webgpu";
import { type SampleCounts, WebGPUPathTracer } from "three-gpu-pathtracer/webgpu";
import { GenerateMeshBVHWorker } from "three-mesh-bvh/worker";

import { FILMIC, WHITE_POINT } from "@/view/lightBox";
import { exposure, isBox } from "@/view/looks";

import { Denoiser } from "./guides";
import { keepGoing } from "./pace";
import { makeScene, type Subject, threadFor } from "./scene";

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

export interface Wanted {
  samples: number;
  denoise: boolean;
}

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
  end: () => void;
}

/** `filmic` of `lightBox.ts`, for the graphics chip. What comes out is as written for a screen. */
function filmicToneMapping(light: Node, bright: Node, white: number) {
  // The types of three.js don't say what these two are.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const lit = (light as Node<"vec3">).mul(bright as Node<"float">);
  const stops = log2(max(lit.div(0.18), 1e-10));
  const at = stops.sub(FILMIC.middle).div(FILMIC.half).clamp(-1, 1);
  const shown = FILMIC.powers.reduceRight<Node<"vec3">>(
    (sum, power) => sum.mul(at).add(power),
    vec3(0),
  );
  // The types lose what these give back.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  const linear = sRGBTransferEOTF(shown.clamp(0, 1)) as Node<"vec3">;
  return sRGBTransferOETF(linear.mul(white).clamp(0, 1));
}

async function makeRenderer({ width, height, light: preset }: Subject) {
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
    (light, bright) =>
      isBox(preset)
        ? filmicToneMapping(light, bright, WHITE_POINT[preset])
        : sRGBTransferOETF(acesFilmicToneMapping(light, bright)),
    CustomToneMapping,
  );
  renderer.toneMapping = CustomToneMapping;
  renderer.outputColorSpace = LinearSRGBColorSpace;
  renderer.toneMappingExposure = isBox(preset) ? FILMIC.exposure : exposure;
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
  { onProgress, onPicture, onDone, onProblem }: Listener,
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
  /**
   * Samples that a pixel has on average. Some are far behind, as light can bounce many times in a hole
   * before a sample counts.
   */
  let average = 0;
  /** Whether there are pixels without a sample. */
  let hasGaps = true;
  /** The picture that shows. */
  let last = { samples: 0, average: 0, isClean: false, at: 0 };
  /** Whether all samples are there, and only the grain still has to go. */
  let isDenoising = false;
  /** Goes up with every `aim`, so that an older one that still waits gives up. */
  let turn = 0;

  tracer.setBVHWorker(GenerateMeshBVHWorker);
  tracer.commonAttributes = ["normal"];
  tracer.dynamicLowRes = false;
  tracer.renderToCanvas = false; // `show` does that, so that nobody sees half of a picture.
  tracer.targetFrameTime = TURN;
  tracer.maxBounces = BOUNCES;
  tracer.setDenoiser(denoiser);
  tracer.maxSamples = wanted.samples;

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
    isDenoising = false;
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
  function show(samples: number, isClean: boolean) {
    tracer.renderTo(null, { output: isClean ? "beauty" : "accumulated" });
    last = { samples, average, isClean, at: performance.now() };
    onPicture(renderer.domElement, samples, hasGaps);
  }
  function finish() {
    halt();
    onDone();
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
    show(last.samples, true);
    finish();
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
  return { aim: (now) => void aim(now).catch(fail), end };
}

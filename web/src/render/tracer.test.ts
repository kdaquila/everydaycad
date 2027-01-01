import { EventDispatcher, Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { Subject } from "./scene";
import type { Listener, Tracing, Wanted } from "./tracer";

/* When it shows which picture. The libraries and the graphics chip are only imitated. */

type Events = {
  complete: object;
  progress: { stage: string; samples?: object };
};
class FakeTracer extends EventDispatcher<Events> {
  /** Samples that every pixel has. */
  have = 0;
  maxSamples = 0;
  drawn = "";
  constructor() {
    super();
    keep(this);
  }
  setBVHWorker() {}
  setDenoiser() {}
  dispose() {}
  renderSample() {}
  async setScene() {}
  counts() {
    const { have } = this;
    return { avg: have, min: have, finished: have >= this.maxSamples ? 1 : 0 };
  }
  async getSampleCountsAsync() {
    return this.counts();
  }
  renderTo(_: null, { output }: { output: string }) {
    this.drawn = output === "beauty" ? "clean" : "grain";
  }
  /** As the library tells it, a few times a second. */
  reach(have: number) {
    this.have = have;
    this.dispatchEvent({ type: "progress", stage: "rendering", samples: this.counts() });
  }
}
let tracer: FakeTracer;
const keep = (made: FakeTracer) => void (tracer = made);
vi.mock("three-gpu-pathtracer/webgpu", () => ({ WebGPUPathTracer: FakeTracer }));
vi.mock("three-mesh-bvh/worker", () => ({ GenerateMeshBVHWorker: undefined }));
vi.mock("oidn-webgpu", () => ({ loadDenoiser: undefined }));
vi.mock("./guides", () => ({
  Denoiser: class {
    addEventListener() {}
    prepare() {}
    reset() {}
    dispose() {}
  },
}));
vi.mock("./scene", () => ({
  makeScene: () => ({ scene: {}, camera: {} }),
  threadFor: async () => undefined,
}));
vi.mock("./pace", () => ({ keepGoing: () => () => {} }));
vi.mock("three/webgpu", () => ({
  WebGPURenderer: class {
    backend = { device: new GPUDevice() };
    library = { addToneMapping: () => {} };
    domElement = document.createElement("canvas");
    init = async () => {};
    setPixelRatio() {}
    setSize() {}
    async dispose() {}
  },
}));

let now = 0;
let told: string[] = [];
let tracing: Tracing | undefined;
const listener: Listener = {
  onProgress: (stage) => {
    if (stage === "denoising") told.push(stage);
  },
  onPicture: (_, samples) => void told.push(`${tracer.drawn} ${samples}`),
  onDone: () => void told.push("done"),
  onProblem: (problem) => {
    throw problem;
  },
};
/** What it told since the last time. */
const news = () => told.splice(0);

beforeEach(() => {
  now = 1000;
  told = [];
  vi.stubGlobal(
    "GPUDevice",
    class {
      queue = { onSubmittedWorkDone: async () => {} };
    },
  );
  const limits = { maxBufferSize: 1, maxStorageBufferBindingSize: 1 };
  vi.stubGlobal(
    "navigator",
    Object.assign(navigator, { gpu: { requestAdapter: async () => ({ limits }) } }),
  );
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  tracing?.end();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const subject: Subject = {
  parts: [],
  light: "studio",
  lightAngle: 0,
  pose: { target: new Vector3(), distance: 60, yaw: 0, pitch: 0 },
  isOrthographic: false,
  around: { center: new Vector3(), radius: 9, floor: 0 },
  background: "#3b4045",
  width: 4,
  height: 3,
};
const start = async (wanted: Wanted) => {
  // Only now, as what stands in for the libraries has to be there first.
  const { startTracing } = await import("./tracer");
  tracing = await startTracing(subject, wanted, listener);
  return tracing;
};
const reach = (samples: number) => {
  now += 600;
  tracer.reach(samples);
};
const clean = () => tracer.dispatchEvent({ type: "complete" });
const aim = async (to: Tracing, wanted: Wanted) => {
  to.aim(wanted);
  await vi.waitFor(() => expect(tracer.maxSamples).toBe(wanted.samples));
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

test.each([true, false])(
  "the picture shows from the first sample on, Denoise %s",
  async (denoise) => {
    await start({ samples: 16, denoise });
    reach(0);
    expect(news()).toEqual([]);
    reach(1);
    reach(5);
    expect(news()).toEqual(["grain 1", "grain 5"]);
    // Not more often than is good to look at.
    now -= 500;
    reach(6);
    expect(news()).toEqual([]);
    reach(16);
    expect(news()).toEqual(denoise ? ["grain 16", "denoising"] : ["grain 16", "done"]);
    // A late count changes nothing.
    reach(16);
    clean();
    expect(news()).toEqual(denoise ? ["clean 16", "done"] : []);
  },
);

test("Go on keeps the clean picture until there are more samples, and cleans once at the end", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  clean();
  news();
  await aim(to, { samples: 64, denoise: true });
  reach(16);
  expect(news()).toEqual([]);
  reach(20);
  reach(40);
  // That hardly looks any better.
  reach(43);
  reach(64);
  clean();
  expect(news()).toEqual(["grain 20", "grain 40", "grain 64", "denoising", "clean 64", "done"]);
});

test("a finished picture shows its grain without Denoise, and keeps it until it is clean again", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  clean();
  news();
  await aim(to, { samples: 16, denoise: false });
  expect(news()).toEqual(["grain 16", "done"]);
  await aim(to, { samples: 16, denoise: true });
  expect(news()).toEqual(["denoising"]);
  clean();
  expect(news()).toEqual(["clean 16", "done"]);
});

test("Denoise that is switched off after going on shows the grain at once", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  clean();
  news();
  await aim(to, { samples: 64, denoise: true });
  expect(news()).toEqual([]);
  await aim(to, { samples: 64, denoise: false });
  expect(news()).toEqual(["grain 16"]);
});

test("fewer samples than there are leave the clean picture as it is", async () => {
  const to = await start({ samples: 64, denoise: true });
  reach(64);
  clean();
  news();
  await aim(to, { samples: 16, denoise: true });
  expect(news()).toEqual(["done"]);
});

test("Denoise that is switched off while it works leaves the grain", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  news();
  await aim(to, { samples: 16, denoise: false });
  clean();
  expect(news()).toEqual(["done"]);
});

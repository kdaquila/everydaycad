import { EventDispatcher, Vector3 } from "three";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import type { Finish } from "./compose";
import type { Subject } from "./scene";
import type { Listener, Tracing, Wanted } from "./tracer";

/* When it shows which picture. The libraries and the graphics chip are only imitated. */

type Events = {
  complete: object;
  progress: { stage: string; samples?: object };
};
class FakeTracer extends EventDispatcher<Events> {
  /** Samples that a pixel has on average. */
  have = 0;
  /** How many fewer the slowest pixel has. */
  behind = 0;
  maxSamples = 0;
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
    const min = Math.max(0, have - this.behind);
    return { avg: have, min, finished: min >= this.maxSamples ? 1 : 0 };
  }
  async getSampleCountsAsync() {
    return this.counts();
  }
  renderTo() {}
  /** As the library tells it, a few times a second. */
  reach(have: number) {
    this.have = have;
    this.dispatchEvent({ type: "progress", stage: "rendering", samples: this.counts() });
  }
}
let tracer: FakeTracer;
/** For the shadow. */
let groundTracer: FakeTracer | undefined;
let hasGround = false;
const keep = (made: FakeTracer) => {
  if (hasGround && tracers++) groundTracer = made;
  else tracer = made;
};
let tracers = 0;
vi.mock("three-gpu-pathtracer/webgpu", () => ({ WebGPUPathTracer: FakeTracer }));
vi.mock("three-mesh-bvh/worker", () => ({ GenerateMeshBVHWorker: undefined }));
vi.mock("oidn-webgpu", () => ({ loadDenoiser: undefined }));
/** What the picture was last put together from, and over what. */
let drawn = "";
const painted = vi.fn<(finish: Finish) => void>();
vi.mock("./compose", () => ({
  NOTHING: 0,
  pictureOf: () => ({ dispose: () => {} }),
  makeComposer: () => ({
    keep: (layers: { clean?: unknown }) => void (drawn = "clean" in layers ? "clean" : "grain"),
    keepGround: () => {},
    paint: painted,
    dispose: () => {},
  }),
}));
/** With clear parts, how much they cover comes later than the colors. */
let covering: Promise<null> | undefined;
vi.mock("./guides", () => ({
  Denoiser: class {
    texture = {};
    addEventListener() {}
    prepare() {}
    coverOf = () => covering;
    reset() {}
    dispose() {}
  },
}));
vi.mock("./scene", () => ({
  makeScenes: () => ({ scene: {}, camera: {}, ...(hasGround && { ground: {} }) }),
  threadFor: async () => undefined,
}));
vi.mock("./pace", () => ({ keepGoing: () => () => {} }));
vi.mock("three/webgpu", () => ({
  WebGPURenderer: class {
    backend = { device: new GPUDevice() };
    domElement = document.createElement("canvas");
    init = async () => {};
    setPixelRatio() {}
    setSize() {}
    setClearColor() {}
    async dispose() {}
  },
}));

let now = 0;
let told: string[] = [];
/** The samples that it said last. */
let said = 0;
let tracing: Tracing | undefined;
const listener: Listener = {
  onProgress: (stage, samples) => {
    said = samples;
    if (stage === "denoising") told.push(stage);
  },
  onPicture: (_, samples, hasGaps) =>
    void told.push(`${drawn} ${samples}${hasGaps ? " with gaps" : ""}`),
  onDone: () => void told.push("done"),
  onProblem: (problem) => {
    throw problem;
  },
};
/** What it told since the last time. */
const news = () => told.splice(0);

beforeEach(() => {
  covering = undefined;
  hasGround = false;
  tracers = 0;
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
  lightAngle: 0,
  pose: { target: new Vector3(), distance: 60, yaw: 0, pitch: 0 },
  isOrthographic: false,
  around: { center: new Vector3(), radius: 9, floor: 0 },
  width: 4,
  height: 3,
};
const start = async (wanted: Wanted) => {
  // Only now, as what stands in for the libraries has to be there first.
  const { startTracing } = await import("./tracer");
  tracing = await startTracing(
    subject,
    { ...wanted, finish: { background: "#3b4045", exposure: 0 } },
    listener,
  );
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
    reach(6.4);
    // Nor again without a further sample.
    reach(6.9);
    expect(news()).toEqual(["grain 6"]);
    reach(16);
    expect(news()).toEqual(denoise ? ["grain 16", "denoising"] : ["grain 16", "done"]);
    // A late count changes nothing.
    reach(16);
    clean();
    expect(news()).toEqual(denoise ? ["clean 16", "done"] : []);
  },
);

test("a few slow pixels don't keep the picture from showing", async () => {
  await start({ samples: 16, denoise: true });
  // Light bounces in a hole for so long that its first sample comes after seven of the others.
  tracer.behind = 7;
  reach(0.9);
  expect(news()).toEqual([]);
  for (const samples of [1.2, 2.1, 7.3, 8.2, 15.4]) reach(samples);
  expect(news()).toEqual([
    "grain 1 with gaps",
    "grain 2 with gaps",
    "grain 7 with gaps",
    "grain 8",
    "grain 15",
  ]);
  tracer.behind = 0;
  reach(16);
  clean();
  expect(news()).toEqual(["grain 16", "denoising", "clean 16", "done"]);
});

test("what it says goes with what shows, and counts on under a clean picture", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(3);
  // Too soon for a picture.
  now -= 500;
  reach(5);
  expect([news(), said]).toEqual([["grain 3"], 3]);
  reach(5);
  expect([news(), said]).toEqual([["grain 5"], 5]);
  reach(16);
  clean();
  await aim(to, { samples: 64, denoise: true });
  now -= 500;
  reach(18);
  expect([news(), said]).toEqual([["grain 16", "denoising", "clean 16", "done"], 18]);
});

test("Stop draws it again once the slow pixels have caught up", async () => {
  const to = await start({ samples: 16, denoise: false });
  tracer.behind = 1;
  reach(1.2);
  await aim(to, { samples: 1, denoise: false });
  expect(news()).toEqual(["grain 1 with gaps"]);
  tracer.behind = 0;
  reach(1.3);
  expect(news()).toEqual(["grain 1", "done"]);
});

test("Go on keeps the clean picture until there are more samples, and cleans once at the end", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  clean();
  news();
  await aim(to, { samples: 64, denoise: true });
  reach(16);
  expect(news()).toEqual([]);
  reach(17);
  reach(40);
  reach(64);
  clean();
  expect(news()).toEqual(["grain 17", "grain 40", "grain 64", "denoising", "clean 64", "done"]);
});

test("Stop right after Go on leaves the clean picture as it is", async () => {
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  clean();
  news();
  await aim(to, { samples: 64, denoise: true });
  reach(16.4);
  await aim(to, { samples: 16, denoise: true });
  expect(news()).toEqual(["done"]);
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

test("another finish draws the picture that shows again, and nothing else", async () => {
  const to = await start({ samples: 16, denoise: true });
  // Nothing shows yet.
  to.paint({ background: "#111111", exposure: 1 });
  expect(news()).toEqual([]);
  reach(5);
  expect(painted).toHaveBeenLastCalledWith({ background: "#111111", exposure: 1 });
  reach(16);
  clean();
  news();
  to.paint({ background: "#ffffff", exposure: -1 });
  expect(painted).toHaveBeenLastCalledWith({ background: "#ffffff", exposure: -1 });
  expect(news()).toEqual(["clean 16"]);

  // While it goes on, the clean picture still shows.
  await aim(to, { samples: 64, denoise: true });
  to.paint({ background: "#ff0000", exposure: 0 });
  expect(news()).toEqual(["clean 16"]);
});

const coverFrom = (source: EventTarget) =>
  new Promise<null>((done) => {
    source.addEventListener("there", () => done(null));
  });

test("with clear parts, the clean picture waits for how much they cover", async () => {
  const first = new EventTarget();
  covering = coverFrom(first);
  const to = await start({ samples: 16, denoise: true });
  reach(16);
  news();
  clean();
  expect(news()).toEqual([]);
  first.dispatchEvent(new Event("there"));
  await vi.waitFor(() => expect(news()).toEqual(["clean 16", "done"]));

  // One that comes too late is for a picture that is no longer wanted.
  await aim(to, { samples: 32, denoise: true });
  const late = new EventTarget();
  covering = coverFrom(late);
  reach(32);
  clean();
  await aim(to, { samples: 64, denoise: true });
  news();
  late.dispatchEvent(new Event("there"));
  await covering;
  expect(news()).toEqual([]);
});

test.each([true, false])("the parts don't wait for the shadow, Denoise %s", async (denoise) => {
  hasGround = true;
  await start({ samples: 16, denoise });
  reach(5);
  expect(news()).toEqual(["grain 5"]);
  // Everything else is done first.
  reach(16);
  if (denoise) clean();
  expect(news()).toEqual(denoise ? ["grain 16", "denoising", "clean 16"] : ["grain 16"]);
  await vi.waitFor(() => {
    groundTracer?.dispatchEvent({ type: "complete" });
    expect(news()).toEqual([denoise ? "clean 16" : "grain 16", "done"]);
  });
});

test("a shadow that is there first shows with the next picture", async () => {
  hasGround = true;
  await start({ samples: 16, denoise: false });
  groundTracer?.dispatchEvent({ type: "complete" });
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  expect(news()).toEqual([]);
  reach(16);
  await vi.waitFor(() => expect(news()).toEqual(["grain 16", "done"]));
});

import { act, createRoot, extend } from "@react-three/fiber";
import { DirectionalLight, HemisphereLight } from "three";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import type { Solids } from "@/server/shapes";
import { useServer } from "@/server/store";

import { HOME } from "./orbit";
import { Parts } from "./Parts";
import { useView } from "./view";

extend({ DirectionalLight, HemisphereLight });
const renderer = {
  render() {},
  setSize() {},
  setPixelRatio() {},
  xr: { addEventListener() {}, removeEventListener() {} },
  shadowMap: {},
};
let root: ReturnType<typeof createRoot>;
const start = { ...HOME, distance: 77 };

beforeEach(async () => {
  useServer.setState(useServer.getInitialState(), true);
  useView.setState({ ...useView.getInitialState(), pose: start, aspect: 1.5 });
  root = createRoot(document.createElement("canvas"));
  await root.configure({ gl: () => renderer, frameloop: "never" });
  await act(async () => void root.render(<Parts />));
});
afterEach(async () => {
  await act(async () => root.unmount());
  useServer.setState(useServer.getInitialState(), true);
});

const solids: Solids = {
  name: "test.ecad.json",
  revision: "1",
  parts: [],
  sketches: [],
  problems: [],
};
const build = () => act(async () => useServer.setState({ solids }));

test("the view fits the parts once they are built", async () => {
  await build();
  expect(useView.getState().pose).not.toEqual(start);
});

test("parts that are built after going to a camera leave the view there", async () => {
  useView.setState({ camera: "front" });
  await build();
  expect(useView.getState()).toMatchObject({ camera: "front", pose: start });
});

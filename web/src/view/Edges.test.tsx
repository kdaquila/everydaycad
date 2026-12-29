import { act, createRoot, extend } from "@react-three/fiber";
import { BufferGeometry, LineBasicMaterial, LineSegments, type Scene } from "three";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";

import { Edges } from "./Edges";
import { useView } from "./view";

extend({ LineBasicMaterial, LineSegments });
const renderer = {
  render() {},
  setSize() {},
  setPixelRatio() {},
  xr: { addEventListener() {}, removeEventListener() {} },
  shadowMap: {},
};
let root: ReturnType<typeof createRoot>;
let scene: Scene;

/** How strong each of the lines is that can be seen. */
function seen() {
  const materials: LineBasicMaterial[] = [];
  scene.traverse((each) => {
    if (each instanceof LineSegments && each.material.colorWrite) materials.push(each.material);
  });
  return materials.map(({ opacity }) => opacity);
}

beforeEach(async () => {
  useView.setState({ shading: "edges", edgeOpacity: 1 });
  root = createRoot(document.createElement("canvas"));
  await root.configure({ gl: () => renderer, frameloop: "never" });
  await act(async () => {
    scene = root.render(<Edges geometry={new BufferGeometry()} color="edge" />).getState().scene;
  });
});
afterEach(() => act(async () => root.unmount()));

test("the lines are as strong as was chosen, and come back in full", async () => {
  expect(seen()).toEqual([1]);
  await act(async () => useView.setState({ edgeOpacity: 0.3 }));
  expect(seen()).toEqual([0.3]);
  await act(async () => useView.setState({ edgeOpacity: 1 }));
  expect(seen()).toEqual([1]);
});

test("a wireframe keeps its full lines", async () => {
  await act(async () => useView.setState({ shading: "wireframe", edgeOpacity: 0.3 }));
  expect(seen()).toEqual([1]);
});

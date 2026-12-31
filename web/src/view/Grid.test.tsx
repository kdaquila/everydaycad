import { act, createRoot, extend } from "@react-three/fiber";
import { Group, LineBasicMaterial, LineSegments } from "three";
import { afterEach, expect, test, vi } from "vite-plus/test";

import { openForTest } from "@/state/openForTest";
import { changeSettings } from "@/units/settings";

import { Grid } from "./Grid";
import { HOME } from "./orbit";
import { useView } from "./view";

extend({ Group, LineBasicMaterial, LineSegments });
const renderer = {
  render() {},
  setSize() {},
  setPixelRatio() {},
  xr: { addEventListener() {}, removeEventListener() {} },
  shadowMap: {},
};
const root = createRoot(document.createElement("canvas"));
afterEach(() => act(async () => root.unmount()));

test("a size that was just chosen shows at once, without moving the view", async () => {
  openForTest();
  useView.setState({ pose: HOME });
  await root.configure({ gl: () => renderer, frameloop: "demand" });
  const store = root.render(<Grid />);
  const size = () => store.getState().scene.children[0]?.scale.x;
  await vi.waitFor(() => expect(size()).toBe(10));

  await act(async () => changeSettings({ grids: { mm: 2 } }));
  await vi.waitFor(() => expect(size()).toBe(2));
  await act(async () => changeSettings({ grids: {} }));
  await vi.waitFor(() => expect(size()).toBe(10));
});

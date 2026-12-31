import { expect, test } from "vite-plus/test";

import { placeBy } from "./SelectionPanel";

const panel = { left: 700, right: 952, top: 188, bottom: 320 };

test("it hangs under the panel of the sketch, with what room there is", () => {
  expect(placeBy(panel, { width: 1366, height: 768 })).toEqual({
    left: 700,
    top: 328,
    maxHeight: 434,
  });
});

test("in a low window it goes beside that, and never over it", () => {
  const low = placeBy(panel, { width: 1366, height: 480 });
  expect(low).toEqual({ left: 440, top: 80, maxHeight: 394 });
  const atTheLeft = { ...panel, left: 6, right: 258 };
  expect(placeBy(atTheLeft, { width: 1366, height: 480 }).left).toBe(266);
});

test("in one that is narrow as well, it goes where there is more room", () => {
  const small = { width: 400, height: 480 };
  const high = { left: 6, right: 258, top: 6, bottom: 330 };
  expect(placeBy(high, small)).toEqual({ left: 6, top: 338, maxHeight: 136 });
  const deep = { left: 6, right: 258, top: 300, bottom: 430 };
  expect(placeBy(deep, small)).toEqual({ left: 6, bottom: 188, maxHeight: 286 });
});

import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";

import { keepGoing } from "./pace";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

/** A graphics chip that needs this long for each step. */
const chip = (time: number) => () => new Promise((done) => setTimeout(done, time));

test("there is one step per frame while the page shows", async () => {
  const step = vi.fn<() => void>();
  const stop = keepGoing(step, chip(5));
  await vi.advanceTimersByTimeAsync(1000);
  stop();
  expect(step.mock.calls.length).toBeGreaterThan(55);
  expect(step.mock.calls.length).toBeLessThan(65);
});

test("a chip that is slower than the frames never has more than two steps", async () => {
  let free = 0;
  let open = 0;
  let most = 0;
  const step = vi.fn<() => void>(() => void (most = Math.max(most, ++open)));
  // It does one after the other.
  const isDone = async () => {
    free = Math.max(free, performance.now()) + 45;
    await new Promise((done) => setTimeout(done, free - performance.now()));
    open -= 1;
  };
  const stop = keepGoing(step, isDone);
  await vi.advanceTimersByTimeAsync(4500);
  stop();
  expect(most).toBe(2);
  // And it always has something to do.
  expect(step.mock.calls.length).toBeGreaterThan(97);
});

test("without frames, the next step comes when the last one is done", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 0);
  const step = vi.fn<() => void>();
  const stop = keepGoing(step, chip(20));
  await vi.advanceTimersByTimeAsync(1000);
  expect(step.mock.calls.length).toBeGreaterThan(40);
  expect(step.mock.calls.length).toBeLessThan(51);
  stop();
  step.mockClear();
  await vi.advanceTimersByTimeAsync(1000);
  expect(step).not.toHaveBeenCalled();
});

test("a step can stop it", async () => {
  const step = vi.fn<() => void>(() => stop());
  const stop = keepGoing(step, chip(5));
  await vi.advanceTimersByTimeAsync(1000);
  expect(step).toHaveBeenCalledTimes(1);
});

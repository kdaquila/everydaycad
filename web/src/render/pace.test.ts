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

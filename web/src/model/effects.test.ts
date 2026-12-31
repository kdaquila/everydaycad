// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { spotOf } from "./effects";

test("a broken fillet isn't newly broken when something else helps than before", () => {
  const at = "documents/d/steps/fillet-1/groups";
  const size = { where: `${at}/item 1/radius`, message: "It works up to about 2 mm." };
  const edge = { where: `${at}/item 2/edges/item 1`, message: "No size that was tried works." };
  expect(spotOf(size)).toBe(at);
  expect(spotOf(edge)).toBe(at);
  // A lost edge has to be picked again, so that is news.
  const lost = { ...edge, choices: [{ kind: "edge" as const, part: "p", name: "a" }] };
  expect(spotOf(lost)).toBe(edge.where);
});

import { expect, test } from "vite-plus/test";

import { messageForTest, solidForTest } from "@/model/solidForTest";

import type { SketchPlane } from "./messages";
import { readHead, readShapes } from "./shapes";

test("the binary message gives every face its triangles and every edge its points", () => {
  const solid = solidForTest();
  const problems = [{ where: "parts/arm", message: "No." }];
  const read = readShapes(messageForTest(solid, problems));
  expect(read).toEqual({
    name: "a.ecad.json",
    revision: "r1",
    sketches: [],
    problems,
    parts: [solid],
  });
});

test("the planes that steps made come along", () => {
  const plane = { at: [0, 0, 0], x: [1, 0, 0], y: [0, 1, 0] } satisfies SketchPlane;
  const read = readShapes(messageForTest(solidForTest(), [], [{ id: "tilt", plane }]));
  expect(read.planes).toEqual([{ id: "tilt", plane }]);
});

test("a part with the same key stays the same object, and another one is new", () => {
  const solid = solidForTest();
  const { parts: first } = readShapes(messageForTest(solid));
  expect(readShapes(messageForTest(solid), first).parts[0]).toBe(first[0]);

  const positions = solid.positions.map((value) => value * 2);
  const changed = { ...solid, key: "plate 2", positions };
  const { parts: second } = readShapes(messageForTest(changed), first);
  expect(second).toEqual([changed]);
  // It has its own numbers, and doesn't hold on to the message.
  expect(second[0]?.positions.buffer.byteLength).toBeLessThan(
    messageForTest(changed).byteLength / 2,
  );
});

test("an exported file comes after a head of its own", () => {
  const text = new TextEncoder().encode('{"kind":"exported","reply_to":7} ');
  const data = new Uint8Array([text.length, 0, 0, 0, ...text, 1, 2, 3]).buffer;
  const { head, next } = readHead(data);
  expect(head).toEqual({ kind: "exported", reply_to: 7 });
  expect([...new Uint8Array(data, next)]).toEqual([1, 2, 3]);
  expect(() => readShapes(data)).toThrow("aren't shapes");
});

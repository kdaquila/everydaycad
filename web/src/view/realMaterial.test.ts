// @vitest-environment node

import { expect, test } from "vite-plus/test";

import { lookOf } from "@/state/materials";

import { linear, realMaterial, wear } from "./realMaterial";

const steel = lookOf(null, "steel");
const layered = {
  ...steel,
  color: "#aa01ff",
  coat: { amount: 0.5, roughness: 0.2 },
  sheen: { amount: 0.25, roughness: 0.75 },
};

test("a surface can get another look without being made again", () => {
  const surface = realMaterial(steel);
  expect(surface).toMatchObject({ metalness: 1, clearcoat: 0, sheen: 0, transparent: false });
  wear(surface, layered);
  expect(surface).toMatchObject({
    clearcoat: 0.5,
    clearcoatRoughness: 0.2,
    specularIntensity: 0.5,
  });
  expect(surface).toMatchObject({ sheen: 0.25, sheenRoughness: 0.75 });
  // Halfway from the color of the material to white.
  expect(surface.sheenColor).toEqual(linear("#d480ff"));
  wear(surface, steel);
  expect(surface).toMatchObject({ clearcoat: 0, sheen: 0 });
});

test("only a change between clear and solid needs the graphics card to get ready again", () => {
  const surface = realMaterial(steel);
  const before = surface.version;
  wear(surface, { ...steel, roughness: 0.9 });
  expect(surface.version).toBe(before);
  wear(surface, { ...steel, opacity: 0.5 });
  expect(surface).toMatchObject({ transparent: true, opacity: 0.5, depthWrite: false });
  const clear = surface.version;
  expect(clear).toBeGreaterThan(before);
  wear(surface, { ...steel, opacity: 0.4 });
  expect(surface.version).toBe(clear);

  // Transparency comes on top of how clear it is by itself.
  const clearer = { transparent: true, opacity: 0.3, depthWrite: false };
  wear(surface, { ...steel, opacity: 0.8 }, clearer);
  expect(surface.opacity).toBeCloseTo(0.24);
  wear(surface, steel, clearer);
  expect(surface).toMatchObject(clearer);
  wear(surface, steel);
  expect(surface).toMatchObject({ transparent: false, opacity: 1, depthWrite: true });
});

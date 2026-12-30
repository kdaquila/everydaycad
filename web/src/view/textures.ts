import { useEffect } from "react";
import { RepeatWrapping, SRGBColorSpace, type Texture as Picture, TextureLoader } from "three";
import { create } from "zustand";

import type { Texture } from "@/format";

import numbers from "../../../engine/src/everydaycad/looks.json";

/*
 * The patterns that materials have on their surface in Realistic. They are small gray pictures in the engine, which
 * pictures from Python and glTF files use too, so all of them look the same. `unrolling.py` says where every point of a
 * part is on them, in mm.
 */

const addresses = import.meta.glob<string>("../../../engine/src/everydaycad/textures/*.png", {
  eager: true,
  query: "?url",
  import: "default",
});

/** Those that are there by now. */
const useLoaded = create<Partial<Record<Texture, Picture>>>(() => ({}));
const asked = new Map<Texture, Promise<Picture | undefined>>();

/** The texture, ready to go on a surface with a `uv` in mm. Nothing if it can't be loaded, as looks can do without. */
export function loadTexture(name: Texture) {
  const before = asked.get(name);
  if (before) return before;
  const { picture, size } = numbers.textures[name];
  const address = addresses[`../../../engine/src/everydaycad/textures/${picture}`];
  const loading = new TextureLoader().loadAsync(address ?? "").then(
    (texture) => {
      texture.colorSpace = SRGBColorSpace;
      texture.wrapS = texture.wrapT = RepeatWrapping;
      texture.flipY = false; // Down is down in the engine's numbers.
      texture.anisotropy = 8;
      texture.repeat.setScalar(1 / size);
      useLoaded.setState({ [name]: texture });
      return texture;
    },
    () => {
      asked.delete(name);
      return undefined;
    },
  );
  asked.set(name, loading);
  return loading;
}

/** The texture once it is there. Until then, the surface has an even color. */
export function useTexture(name: Texture | undefined) {
  useEffect(() => {
    if (name) void loadTexture(name);
  }, [name]);
  return useLoaded((loaded) => (name ? loaded[name] : undefined));
}

import { useEffect } from "react";
import {
  RepeatWrapping,
  SRGBColorSpace,
  type Texture as Picture,
  TextureLoader,
  Vector2,
} from "three";
import { create } from "zustand";

import type { Surface } from "@/state/materials";

import numbers from "../../../engine/src/everydaycad/looks.json";

/*
 * What materials have on their surface in Realistic: which way it leans at each spot, how rough it is there, and the
 * color of wood and the like. They are small pictures in the engine, which pictures from Python and glTF files use too.
 * Each has a size of its own, so that two that lie on each other hardly ever repeat together. `unrolling.py` says where
 * every point of a part is on them, in mm.
 */

const addresses = import.meta.glob<string>("../../../engine/src/everydaycad/surfaces/*", {
  eager: true,
  query: "?url",
  import: "default",
});

/** The pictures of a surface, by the names that three.js has for them. */
export interface Maps {
  map?: Picture;
  normalMap?: Picture;
  normalScale?: Vector2;
  roughnessMap?: Picture;
  anisotropy?: number;
  anisotropyRotation?: number;
  anisotropyMap?: Picture;
}

interface Layer {
  picture: string;
  /** How many mm of a part it covers, before it starts again. */
  size: number;
  /** For the way it leans: 1 is as it was drawn. */
  strength?: number;
}
const surfaces: Record<
  Surface,
  {
    color?: Layer;
    normal?: Layer;
    roughness?: Layer;
    /** How much fine lines from left to right stretch what is mirrored, up and down. Unlike the lines, that can also
     * be seen from far away. */
    stretch?: number;
    /** Which way the lines run at each spot, where that isn't always from left to right. */
    ways?: Layer;
  }
> = numbers.surfaces;

async function loadLayer({ picture, size }: Layer) {
  const address = addresses[`../../../engine/src/everydaycad/surfaces/${picture}`];
  const texture = await new TextureLoader().loadAsync(address ?? "");
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.flipY = false; // Down is down in the engine's numbers.
  texture.anisotropy = 8;
  texture.repeat.setScalar(1 / size);
  return texture;
}

async function loadMaps(name: Surface): Promise<Maps> {
  const { color, normal, roughness, stretch, ways } = surfaces[name];
  const [map, normalMap, roughnessMap, anisotropyMap] = await Promise.all(
    [color, normal, roughness, ways].map(async (layer) => layer && (await loadLayer(layer))),
  );
  if (map) map.colorSpace = SRGBColorSpace;
  return {
    ...(map && { map }),
    ...(normalMap && { normalMap, normalScale: new Vector2().setScalar(normal?.strength ?? 1) }),
    ...(roughnessMap && { roughnessMap }),
    ...(stretch && { anisotropy: stretch, anisotropyRotation: Math.PI / 2 }),
    ...(anisotropyMap && { anisotropyMap }),
  };
}

/** Those that are there by now. */
const useLoaded = create<Partial<Record<Surface, Maps>>>(() => ({}));
const asked = new Map<Surface, Promise<Maps | undefined>>();

/** What goes on a surface with a `uv` in mm. Nothing if it can't be loaded, as looks can do without. */
export function loadSurface(name: Surface) {
  const before = asked.get(name);
  if (before) return before;
  const loading = loadMaps(name).then(
    (maps) => {
      useLoaded.setState({ [name]: maps });
      return maps;
    },
    () => {
      asked.delete(name);
      return undefined;
    },
  );
  asked.set(name, loading);
  return loading;
}

const patterns = import.meta.glob<string>("../../../engine/src/everydaycad/patterns/*.png", {
  eager: true,
  query: "?url",
  import: "default",
});

/** One turn of a thread, for a surface with a second `uv` that counts the turns. */
export interface ThreadPictures {
  /** Which way it seems to lean. */
  normal: Picture;
  /** How little light gets to it. */
  shade: Picture;
}

const useThreadLoaded = create<{ pictures?: ThreadPictures }>(() => ({}));
let threadAsked: Promise<ThreadPictures | undefined> | undefined;

async function loadPattern(name: string) {
  const address = patterns[`../../../engine/src/everydaycad/patterns/${name}.png`];
  const texture = await new TextureLoader().loadAsync(address ?? "");
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.flipY = false;
  texture.anisotropy = 8;
  texture.channel = 1;
  return texture;
}

/** Nothing if they can't be loaded. Then a thread is as smooth as its shape. */
export function loadThread() {
  threadAsked ??= Promise.all([loadPattern("thread-normal"), loadPattern("thread-shade")]).then(
    ([normal, shade]) => {
      const pictures = { normal, shade };
      useThreadLoaded.setState({ pictures });
      return pictures;
    },
    () => {
      threadAsked = undefined;
      return undefined;
    },
  );
  return threadAsked;
}

/** The same once they are there, for a part that has a thread. */
export function useThreadPictures(isNeeded: boolean) {
  useEffect(() => {
    if (isNeeded) void loadThread();
  }, [isNeeded]);
  return useThreadLoaded(({ pictures }) => (isNeeded ? pictures : undefined));
}

/** What is on a surface, once it is there. Until then, the surface is even. */
export function useSurface(name: Surface | undefined) {
  useEffect(() => {
    if (name) void loadSurface(name);
  }, [name]);
  return useLoaded((loaded) => (name ? loaded[name] : undefined));
}

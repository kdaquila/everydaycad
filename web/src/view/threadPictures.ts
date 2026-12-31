import { useEffect } from "react";
import { RepeatWrapping, SRGBColorSpace, type Texture as Picture, TextureLoader } from "three";
import { create } from "zustand";

import type { Look } from "@/state/materials";

/*
 * What a thread looks like in Realistic and in renders. Its two pictures are in the engine, and pictures from Python and
 * glTF files use them too. `thread_pattern.py` says where every point of a part is on them.
 */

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

/** If its sides mirrored the room like a polished rod, a thread would look like wire. `thread_pattern.py` has
 * the same number. */
export const onThread = (look: Look): Look => ({
  ...look,
  roughness: Math.max(look.roughness, 0.3),
});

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
      shade.colorSpace = SRGBColorSpace; // As it is multiplied with a color.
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

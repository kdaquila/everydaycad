import { useEffect } from "react";
import {
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  RepeatWrapping,
  SRGBColorSpace,
  type Texture as Picture,
  TextureLoader,
} from "three";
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

/** How many pixels wide a turn is in the first of the smaller pictures that is plain. */
const PLAIN = 16;

/**
 * The smaller versions of a picture, for a thread that is far away. Each is half as wide as the one before. Once a
 * turn is under two pixels of the screen, its stripes would come out as other, wider ones, so by then the picture is
 * plain. `_threaded` in `picture.py` does the same.
 */
export function smaller(row: Uint8ClampedArray) {
  const levels = [Array.from(row)];
  for (let from = levels[0]!; from.length > 4; from = levels.at(-1)!) {
    const half = Array.from({ length: from.length / 2 }, (_, at) => {
      const left = Math.floor(at / 4) * 8 + (at % 4);
      return (from[left]! + from[left + 4]!) / 2;
    });
    levels.push(half);
  }
  const middle = levels.at(-1)!;
  return levels.map((level) =>
    Uint8Array.from(level, (value, at) =>
      Math.round(level.length / 4 > PLAIN ? value : middle[at % 4]!),
    ),
  );
}

/** For the 3D view. A render doesn't need it, as it looks at many places in each pixel. */
function fading(picture: Picture<HTMLImageElement>) {
  const { width, height } = picture.image;
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width, height });
  const brush = canvas.getContext("2d")!;
  brush.drawImage(picture.image, 0, 0);
  // All its rows are the same.
  const levels = smaller(brush.getImageData(0, 0, width, 1).data);
  const faded = new DataTexture(levels[0], width, 1);
  faded.mipmaps = levels.map((data) => ({ data, width: data.length / 4, height: 1 }));
  faded.wrapS = faded.wrapT = RepeatWrapping;
  faded.magFilter = LinearFilter;
  faded.minFilter = LinearMipmapLinearFilter;
  faded.anisotropy = picture.anisotropy;
  faded.channel = picture.channel;
  faded.colorSpace = picture.colorSpace;
  faded.needsUpdate = true;
  return faded;
}

async function loadPattern(name: string) {
  const address = patterns[`../../../engine/src/everydaycad/patterns/${name}.png`];
  const texture = await new TextureLoader().loadAsync(address ?? "");
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.flipY = false;
  texture.anisotropy = 8;
  texture.channel = 1;
  return texture;
}

/** For a render. Nothing if they can't be loaded. Then a thread is as smooth as its shape. */
export function loadThread() {
  threadAsked ??= Promise.all([loadPattern("thread-normal"), loadPattern("thread-shade")])
    .then(([normal, shade]) => {
      shade.colorSpace = SRGBColorSpace; // As it is multiplied with a color.
      const pictures = { normal, shade };
      useThreadLoaded.setState({ pictures: { normal: fading(normal), shade: fading(shade) } });
      return pictures;
    })
    .catch(() => {
      threadAsked = undefined;
      return undefined;
    });
  return threadAsked;
}

/** For the 3D view, once they are there, for a part that has a thread. */
export function useThreadPictures(isNeeded: boolean) {
  useEffect(() => {
    if (isNeeded) void loadThread();
  }, [isNeeded]);
  return useThreadLoaded(({ pictures }) => (isNeeded ? pictures : undefined));
}

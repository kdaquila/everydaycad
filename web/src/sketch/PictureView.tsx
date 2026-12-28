import { useEffect } from "react";
import { DoubleSide } from "three";

import type { Picture, Position, Sketch } from "@/format";
import { Button } from "@/components/ui/button";
import { WideLine } from "@/view/WideLine";

import { DEFAULT_FADE, loadPicture, pickPicture, usePictures } from "./pictures";
import { useSketch } from "./state";
import { useTrace } from "./tools/trace/state";

/** The outline of a picture, in the sketch. */
export function outlineOf({ at, size: [width, height], turn = 0 }: Picture): Position[] {
  const angle = (turn * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1],
    [-1, -1],
  ].map(([across, up]) => {
    const [x, y] = [(across! * width) / 2, (up! * height) / 2];
    return [at[0] + cos * x - sin * y, at[1] + sin * x + cos * y];
  });
}

/** Loads the picture, and says what there is of it. */
function useLoaded(picture: Picture | undefined) {
  const name = picture?.file;
  const loaded = usePictures((state) => (name === undefined ? undefined : state.loaded[name]));
  useEffect(() => {
    if (name !== undefined && !loaded) loadPicture(name);
  }, [name, loaded]);
  return loaded;
}

/** The picture behind the open sketch. One that is missing leaves its outline. */
export function PictureView({ sketch }: { sketch: Sketch }) {
  const shown = useTrace((state) => state.shown);
  const isTracing = useSketch((state) => state.tool) === "trace";
  const picture = sketch.picture && (shown ?? sketch.picture);
  const loaded = useLoaded(picture);
  if (!picture) return null;
  const { at, size, turn = 0, fade = DEFAULT_FADE } = picture;
  const isThere = loaded !== undefined && typeof loaded !== "string";
  return (
    <>
      {isThere && (
        <mesh position={[...at, 0]} rotation={[0, 0, (turn * Math.PI) / 180]} renderOrder={-0.5}>
          <planeGeometry args={size} />
          <meshBasicMaterial
            // Another one needs another material, as the old one was made without it.
            key={loaded.uuid}
            map={loaded}
            opacity={1 - fade}
            transparent
            depthWrite={false}
            toneMapped={false}
            side={DoubleSide}
            // In front of the face that the sketch is on.
            polygonOffset
            polygonOffsetFactor={-2}
            polygonOffsetUnits={-2}
          />
        </mesh>
      )}
      {(isTracing || loaded === "missing") && (
        <WideLine
          points={outlineOf(picture).flatMap((spot) => [...spot, 0])}
          color="reference"
          width={1.25}
          isDashed
          onTop
        />
      )}
    </>
  );
}

/** What to do about a picture that isn't in the folder any more. */
export function MissingPicture({ sketch }: { sketch: Sketch }) {
  const { picture } = sketch;
  const loaded = usePictures((state) => (picture ? state.loaded[picture.file] : undefined));
  if (!picture || loaded !== "missing") return null;
  return (
    <div className="flex flex-col items-start gap-1">
      <p className="text-small text-error-text">
        The picture {picture.file} isn't in the folder called pictures beside the file. Put it back
        there, or pick it again. Everything else still works.
      </p>
      <Button variant="main" onClick={pickPicture}>
        Pick again
      </Button>
    </div>
  );
}

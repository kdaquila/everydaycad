import { SRGBColorSpace, type Texture, TextureLoader } from "three";
import { create } from "zustand";

import type { Picture, Position, Sketch } from "@/format";
import { askToSave } from "@/state/askToSave";
import { isDraft } from "@/server/drafts";
import { inFolder } from "@/server/inFolder";
import { useServer } from "@/server/store";
import { changeSketch } from "@/state/file";
import { say } from "@/state/window";
import { rayAt } from "@/view/pick";
import { lensOf } from "@/view/lens";
import { INCH } from "@/units/lengths";
import { lengthsNow } from "@/units/now";

import { waitFor } from "./adding";
import { lengthOf, minus, plus, times } from "./handles";
import { meet } from "./plane";
import { openSketch, useSketch } from "./state";
import { tidySpot } from "./tools/editing/reshape";

/*
 * Pictures behind a sketch, to draw over. The file only holds the name of one. The server has the
 * pictures themselves, in a folder called `pictures` beside the file, and nothing deletes them.
 */

export const [DEFAULT_FADE, TAKES] = [0.5, "image/png,image/jpeg,image/webp"];

/** A picture that the server has, with its size in pixels. */
export interface Kept {
  name: string;
  width: number;
  height: number;
}

// Changes to a picture. `api.py` has the same: `trace`, `place_picture` and `scale_picture`.

const tidy = (value: number) => Math.round(value * 1e6) / 1e6;

export function withPicture(sketch: Sketch, picture: Picture | undefined): Sketch {
  const { picture: _, ...rest } = sketch;
  return picture ? { ...rest, picture } : rest;
}

/** Another picture where this one is, just as wide. */
export const swapped = (was: Picture, { name, width, height }: Kept): Picture => ({
  ...was,
  file: name,
  size: [was.size[0], tidy((was.size[0] * height) / width)],
});

export const widened = (was: Picture, width: number): Picture => ({
  ...was,
  size: [width, tidy((was.size[1] * width) / was.size[0])],
});

/** The picture with its real size: these two places on it are this far apart. The first stays put. */
export function scaled(was: Picture, a: Position, b: Position, distance: number): Picture {
  const by = distance / lengthOf(minus(b, a));
  return {
    ...was,
    at: tidySpot(plus(a, times(minus(was.at, a), by))),
    size: [tidy(was.size[0] * by), tidy(was.size[1] * by)],
  };
}

/** Whether this place is on the picture. */
export function isOnPicture({ at, size, turn = 0 }: Picture, spot: Position) {
  const [x, y] = minus(spot, at);
  const angle = (-turn * Math.PI) / 180;
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return Math.abs(cos * x - sin * y) <= size[0] / 2 && Math.abs(sin * x + cos * y) <= size[1] / 2;
}

// Showing them

type Loaded = "loading" | "missing" | Texture;
/** What the page has of each picture, by its name. */
export const usePictures = create<{ loaded: Record<string, Loaded> }>(() => ({ loaded: {} }));

const note = (name: string, now: Loaded) =>
  usePictures.setState(({ loaded }) => ({ loaded: { ...loaded, [name]: now } }));

/** Gets a picture from the server, unless it is here or on its way. */
export function loadPicture(name: string) {
  if (usePictures.getState().loaded[name]) return;
  note(name, "loading");
  const isStill = () => usePictures.getState().loaded[name] === "loading";
  new TextureLoader().load(
    inFolder(`/pictures/${encodeURIComponent(name)}`),
    (texture) => {
      texture.colorSpace = SRGBColorSpace;
      if (isStill()) note(name, texture);
      else texture.dispose();
    },
    undefined,
    () => isStill() && note(name, "missing"),
  );
}

/** One that was missing can be there by now, and another folder has other ones. */
function forgetMissing() {
  const { loaded } = usePictures.getState();
  const kept = Object.entries(loaded).filter(([, now]) => typeof now !== "string");
  usePictures.setState({ loaded: Object.fromEntries(kept) });
}
useServer.subscribe((now, before) => {
  if (now.folder !== before.folder) {
    for (const each of Object.values(usePictures.getState().loaded))
      if (typeof each !== "string") each.dispose();
    usePictures.setState({ loaded: {} });
  } else if (now.connection !== before.connection && now.connection === "connected")
    forgetMissing();
});
useSketch.subscribe((now, before) => {
  if (now.open?.id !== before.open?.id) forgetMissing();
});

// Picking one

/** Copies a picture into the folder. A string says why that didn't work. */
async function send(file: File): Promise<Kept | string> {
  try {
    const reply = await fetch(inFolder(`/pictures?name=${encodeURIComponent(file.name)}`), {
      method: "POST",
      body: file,
    });
    if (!reply.ok) return await reply.text();
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The server says this.
    return (await reply.json()) as Kept;
  } catch {
    return "The picture didn't get to the server. Try it again.";
  }
}

/** Where a new picture goes: in the middle of the view, over a good part of its width. */
function placeInView({ width, height }: Kept): Pick<Picture, "at" | "size"> {
  const { open, element } = useSketch.getState();
  const lens = element && lensOf(element);
  const spots = [0.2, 0.5, 0.8].map(
    (part) =>
      lens && open && meet(open.place.plane, rayAt(lens, lens.width * part, lens.height / 2))?.at,
  );
  const [left, middle, right] = spots;
  const seen = left && right ? lengthOf(minus(right, left)) : 100;
  // Two digits are enough to start with.
  const unit = lengthsNow().isInches ? INCH : 1;
  const wide = tidy(Number((seen / unit).toPrecision(2)) * unit) || 100;
  return { at: tidySpot(middle ?? [0, 0]), size: [wide, tidy((wide * height) / width)] };
}

/** Puts this picture behind the open sketch, in the place of the one that is there. */
export async function putPicture(file: File) {
  const id = useSketch.getState().open?.id;
  if (!id) return;
  const why = "A picture is kept in a folder beside your file, so save the draft first.";
  if (isDraft(useServer.getState().name) && !(await askToSave(why))) return;
  const work = putBehind(id, file);
  waitFor(work);
  await work;
}

async function putBehind(id: string, file: File) {
  const kept = await send(file);
  if (typeof kept === "string") {
    say(kept);
    return;
  }
  // It can have been missing under this very name.
  if (usePictures.getState().loaded[kept.name] === "missing") forgetMissing();
  if (openSketch()?.id !== id) return;
  const place = placeInView(kept);
  changeSketch(id, (now) =>
    withPicture(
      now,
      now.picture ? swapped(now.picture, kept) : { file: kept.name, ...place, fade: DEFAULT_FADE },
    ),
  );
}

/** Lets someone pick a picture on this computer. Browsers only allow that right after a click or key. */
export function pickPicture() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = TAKES;
  input.addEventListener("change", () => {
    const [file] = input.files ?? [];
    if (file) void putPicture(file);
  });
  input.click();
}

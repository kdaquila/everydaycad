import { LONGEST_NAME } from "@/state/file";
import { isObject, read, write } from "@/state/kept";

import { type Refused, send } from "./folders";

/* The picture of a snapshot, as a file: its name, its type, and how it gets to the server. */

const KINDS = {
  png: { name: "PNG", type: "image/png" },
  jpg: { name: "JPEG", type: "image/jpeg" },
  webp: { name: "WebP", type: "image/webp" },
};
export type Kind = keyof typeof KINDS;
const ALL: Kind[] = ["png", "jpg", "webp"];
/** For JPEG and WebP, from 0 to 1. Nobody sees a difference to the PNG. */
const QUALITY = 0.95;
const ENDING = /\.(png|jpe?g|webp)$/i;

export const kindName = (kind: Kind) => KINDS[kind].name;
export const isPicture = (name: string) => ENDING.test(name);
export const withoutEnding = (name: string) => name.replace(ENDING, "");

/** The type that a typed name ends with, if it does. */
export function kindIn(name: string): Kind | undefined {
  const ending = ENDING.exec(name.trim())?.[1]?.toLowerCase();
  return ending === "jpeg" ? "jpg" : ALL.find((kind) => kind === ending);
}

/** Those that this browser can make. For others it makes a PNG instead. */
export function kindsHere() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  return ALL.filter((kind) => {
    const { type } = KINDS[kind];
    return kind === "png" || canvas.toDataURL(type)?.startsWith(`data:${type}`);
  });
}

// What the browser keeps of the last one

export const PICTURES = "everydaycad.pictures";

interface Last {
  /** Where it went. */
  folder?: string;
  kind: Kind;
  /** Its name, and the file that it was made of. Another file starts with its own name. */
  name?: string;
  of?: string;
}

const text = (value: unknown) => (typeof value === "string" && value ? value : undefined);

export function lastPicture(): Last {
  const kept = read(PICTURES);
  const { folder, kind, name, of } = isObject(kept) ? kept : {};
  return {
    folder: text(folder),
    kind: ALL.find((each) => each === kind) ?? "png",
    name: text(name),
    of: text(of),
  };
}

export const keepPicture = (change: Partial<Last>) =>
  write(PICTURES, { ...lastPicture(), ...change });

/**
 * The name to offer, beside these files: the next number that is free. `own` is for the first picture
 * of a file, and `last` is the name of the one before. A number counts as taken with any ending.
 */
export function nextName(own: string, last: string | undefined, files: string[]) {
  const [, before, digits] = /^(.+)-(\d{1,9})$/.exec(last ?? "") ?? [];
  const base = before ?? last ?? own;
  const taken = new Set(files.map((name) => withoutEnding(name).toLowerCase()));
  for (let at = last === undefined ? 1 : Number(digits ?? 1) + 1; ; at += 1) {
    const end = `-${String(at).padStart(digits?.length ?? 0, "0")}`;
    const name = base.slice(0, LONGEST_NAME - end.length) + end;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

/** Makes the file in this folder. It never replaces one. */
export async function sendPicture(
  folder: string,
  name: string,
  picture: HTMLCanvasElement,
  kind: Kind,
) {
  const { type, name: called } = KINDS[kind];
  const data = await new Promise<Blob | null>((resolve) => picture.toBlob(resolve, type, QUALITY));
  if (data?.type !== type) {
    const problem = `The browser couldn't make a ${called} of it.`;
    return { kind: "refused", problem } satisfies Refused;
  }
  const body = new FormData();
  body.set("path", folder);
  body.set("name", name);
  body.set("picture", data);
  return send<{ kind: "saved"; path: string }>("/folders/picture", body);
}

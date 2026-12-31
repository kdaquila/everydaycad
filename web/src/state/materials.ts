import type { BuiltInMaterial, EcadFile, Material, OwnMaterial, Part } from "@/format";

import numbers from "../../../engine/src/everydaycad/looks.json";
import { insertsOf, splitName } from "./copies";
import { newId } from "./edits";

/*
 * Which material each part has, how it looks, and all that changes them. `materials.py` has the same rules for the
 * Python API, and reads the same numbers.
 */

/** A pattern on a surface, by its name in `looks.json`. */
export type Texture = keyof typeof numbers.textures;

/** Something that lies on a surface. With an amount of 0 there is none. */
export interface Layer {
  amount: number;
  roughness: number;
}

/** Colors are as written for a screen. The rest is as in glTF, from 0 to 1. */
export interface Look {
  /** For Realistic. */
  color: string;
  roughness: number;
  metalness: number;
  opacity: number;
  /** A clear, shiny layer on top, such as varnish. */
  coat: Layer;
  /** A soft glow where the surface turns away, as on velvet. */
  sheen: Layer;
  /** The color for Shaded. */
  shaded: string;
  /** The pattern on it in Realistic, if there is any. It is in `view/textures.ts`. */
  texture?: Texture | undefined;
}

/** What every new part has. It says nothing about what the part is made of. */
export const PLAIN = "plain";

interface BuiltIn {
  /** What the picker shows it under. */
  group: string;
  /** More words to find it by. */
  words: string;
  look: Omit<Look, "shaded" | "coat" | "sheen" | "texture"> & {
    coat?: Layer;
    sheen?: Layer;
    texture?: string;
  };
}
const known: Record<BuiltInMaterial, BuiltIn> = numbers.materials;
const isTexture = (name: string | undefined): name is Texture =>
  name !== undefined && name in numbers.textures;
const builtIn = new Map<string, Look>(
  Object.entries(known).map(([name, { look }]) => {
    const { texture, ...rest } = look;
    const all = { ...numbers.without, ...rest, shaded: look.color };
    return [name, { ...all, ...(isTexture(texture) && { texture }) }];
  }),
);
export const isBuiltIn = (material: Material): material is BuiltInMaterial => builtIn.has(material);
export const BUILT_IN = [...builtIn.keys()].filter(isBuiltIn);
/** What the picker shows each under, and more words to find it by. */
export const aboutBuiltIn = (material: BuiltInMaterial): Omit<BuiltIn, "look"> => known[material];

const capital = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const ownLooks = new WeakMap<OwnMaterial, Look>();
/** That of its finish, in its own colors. */
function lookOfOwn(own: OwnMaterial): Look {
  const before = ownLooks.get(own);
  if (before) return before;
  const { color, shaded_color: shaded = color } = own;
  const look = { ...builtIn.get(own.finish)!, color, shaded };
  ownLooks.set(own, look);
  return look;
}

/** The one that someone made with this id. */
export const ownMaterial = (file: EcadFile | null | undefined, material: Material | undefined) =>
  material !== undefined && !isBuiltIn(material)
    ? file?.materials?.find(({ id }) => id === material)
    : undefined;

/** How a material looks. One that is gone looks plain. */
export function lookOf(file: EcadFile | null | undefined, material: Material): Look {
  const own = ownMaterial(file, material);
  return own ? lookOfOwn(own) : (builtIn.get(material) ?? builtIn.get(PLAIN)!);
}

export const materialName = (file: EcadFile | null | undefined, material: Material) =>
  ownMaterial(file, material)?.name ?? capital(material);

const found = new WeakMap<EcadFile, Map<string, Material>>();

/** The material of each part in the file, by the id of the part. A copy without one has that of its original. */
export function materialsOn(file: EcadFile): ReadonlyMap<string, Material> {
  const before = found.get(file);
  if (before) return before;
  const parts = file.documents.flatMap((document) => document.parts);
  const said = new Map(parts.map(({ id, material }) => [id, material]));
  const originals = new Map(
    file.documents.flatMap(insertsOf).map(({ part, original }) => [part, original]),
  );
  const follow = (part: string) => {
    const seen = new Set<string>();
    for (let id: string | undefined = part; id !== undefined && !seen.has(id);) {
      const material = said.get(id);
      if (material) return material;
      seen.add(id);
      id = originals.get(id);
    }
    return PLAIN;
  };
  const all = new Map(parts.map(({ id }) => [id, follow(id)]));
  found.set(file, all);
  return all;
}

export const materialOn = (file: EcadFile | null | undefined, part: string): Material =>
  (file && materialsOn(file).get(part)) ?? PLAIN;

/** Every part that has it, in any document, also the copies that have it from their original. */
export function partsWith(file: EcadFile, material: Material) {
  const on = materialsOn(file);
  return file.documents.flatMap((document) =>
    document.parts.filter(({ id }) => on.get(id) === material).map((part) => ({ part, document })),
  );
}

// Changing them

const caseless = (text: string) => text.toLowerCase().replaceAll("ß", "ss");

/** The same name, or with a number after it if that is taken, whatever letters in it are capital. */
function freeName(file: EcadFile, name: string) {
  const taken = new Set(
    [...BUILT_IN, ...(file.materials ?? []).map((own) => own.name)].map(caseless),
  );
  let free = name;
  for (let number = 2; taken.has(caseless(free)); number++) free = `${name} ${number}`;
  return free;
}

/** Puts a material on parts. Without one, a copy goes by its original again, and any other part is plain. */
export function putMaterial(
  file: EcadFile,
  parts: string[],
  material: Material | undefined,
): EcadFile {
  const copies = new Set(file.documents.flatMap(insertsOf).map(({ part }) => part));
  const change = (part: Part): Part => {
    if (!parts.includes(part.id)) return part;
    const next = material ?? (copies.has(part.id) ? undefined : PLAIN);
    if (next === part.material) return part;
    const { material: _before, ...rest } = part;
    return next === undefined ? rest : { ...rest, material: next };
  };
  return {
    ...file,
    documents: file.documents.map((document) =>
      document.parts.some(({ id }) => parts.includes(id))
        ? { ...document, parts: document.parts.map(change) }
        : document,
    ),
  };
}

/** These parts, and the copies that get whatever material is put on them. */
export const partsAlong = (file: EcadFile, parts: string[]) => {
  const nobodyHas = "?";
  return partsWith(putMaterial(file, parts, nobodyHas), nobodyHas);
};

const add = (file: EcadFile, own: Omit<OwnMaterial, "id">): [file: EcadFile, id: string] => {
  const id = newId(file, "material", own.name);
  return [{ ...file, materials: [...(file.materials ?? []), { id, ...own }] }, id];
};

const changeOwn = (
  file: EcadFile,
  material: Material,
  change: (own: OwnMaterial) => OwnMaterial,
): EcadFile => ({
  ...file,
  materials: file.materials?.map((own) => (own.id === material ? change(own) : own)),
});

/** Makes one with default settings, for these parts. */
export function customMaterial(file: EcadFile, parts: string[]): [file: EcadFile, id: string] {
  const { color } = lookOf(file, PLAIN);
  const name = freeName(file, "Custom material");
  const [next, id] = add(file, { name, finish: PLAIN, color });
  return [putMaterial(next, parts, id), id];
}

/** Makes another one that looks the same, for these parts only. Only for one that someone made. */
export function separateMaterial(
  file: EcadFile,
  parts: string[],
  material: Material,
): [file: EcadFile, id: string] {
  const own = ownMaterial(file, material);
  if (!own) return [file, material];
  const { id: _before, name, ...look } = own;
  const [next, id] = add(file, { name: capital(freeName(file, splitName(name)[0])), ...look });
  return [putMaterial(next, parts, id), id];
}

/** Another finish for one that someone made. Its colors stay. */
export const finishMaterial = (file: EcadFile, material: Material, finish: BuiltInMaterial) =>
  changeOwn(file, material, (own) => ({ ...own, finish }));

/** Another color for Realistic. Shaded goes along until it has one of its own. */
export const colorMaterial = (file: EcadFile, material: Material, color: string) =>
  changeOwn(file, material, (own) => ({ ...own, color }));

/** Another color for Shaded. Without one, it is the same as in Realistic. */
export const shadeMaterial = (file: EcadFile, material: Material, color: string | undefined) =>
  changeOwn(file, material, ({ shaded_color: _before, ...own }) => ({
    ...own,
    ...(color && { shaded_color: color }),
  }));

export const renameMaterial = (file: EcadFile, material: Material, name: string) =>
  changeOwn(file, material, (own) => ({ ...own, name }));

/** Takes one out of the file. Its parts get the plain one, and copies go on following their original. */
export function removeMaterial(file: EcadFile, material: Material): EcadFile {
  const parts = file.documents.flatMap((document) =>
    document.parts.filter((part) => part.material === material).map(({ id }) => id),
  );
  const { materials = [], ...rest } = putMaterial(file, parts, PLAIN);
  const left = materials.filter(({ id }) => id !== material);
  return left.length ? { ...rest, materials: left } : rest;
}

/** One that something from another program had, and nobody here has made yet. */
export type FoundMaterial = Pick<OwnMaterial, "name" | "finish" | "color">;

/** The file with this material in it, and its id. One that is the same is used again. */
export function withFound(
  file: EcadFile,
  { name, finish, color }: FoundMaterial,
): [file: EcadFile, id: string] {
  const isNamed = (own: string) =>
    own === name || (own.startsWith(`${name} `) && /^[0-9]+$/.test(own.slice(name.length + 1)));
  const same = file.materials?.find(
    (own) => isNamed(own.name) && !own.shaded_color && own.finish === finish && own.color === color,
  );
  return same ? [file, same.id] : add(file, { name: freeName(file, name), finish, color });
}

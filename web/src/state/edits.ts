import type {
  Mirror,
  Area,
  Array1,
  AxisStep,
  Camera,
  Chamfer,
  Combine,
  EcadDocument,
  EcadFile,
  Extrude,
  Fillet,
  Import,
  Insert,
  Joint,
  Loft,
  Material,
  Mesh,
  OutlineSection,
  Part,
  PlaneStep,
  PointStep,
  Position,
  Revolve,
  Sweep,
  Thread,
  Size,
  Sketch,
  Step,
  UcsStep,
  Variable,
  RigidGroup,
} from "@/format";
import { isSame } from "@/isSame";
import type { Places } from "@/move/state";
import { UNCLEAR, WHY_UNCLEAR } from "@/units/formula";
import type { LengthUnit } from "@/units/lengths";

import { namesAfter } from "./brought";
import { bringBack, usedUp } from "./combining";
import {
  allSteps,
  calledOnCopies,
  freePartName,
  homesOf,
  insertsOf,
  isOnCopy,
  MAKER,
  splitName,
} from "./copies";
import { BUILT_IN, type FoundMaterial, PLAIN, withFound } from "./materials";
import { isArrayCopy, placedIn } from "./repeating";

/*
 * Every change the page makes to a file, as a function from one file to the next. Whatever
 * a change leaves alone is shared between the two, so keeping old versions costs little.
 *
 * The Python API has edits of its own, in `api.py`. The same change has to give the same
 * file in both, down to the new ids. `edits.python.test.ts` compares them.
 */

// Field names and formulas. A test compares these with the schema and `format.py`.

export const SIZES = new Set([
  "value",
  "distance",
  "thickness",
  "back",
  "radius",
  "min",
  "max",
  "at",
  "offset",
  "toward_x",
  "toward_y",
  "angle",
  "turn",
  "taper",
  "end_size",
  "pitch",
  "height",
  "turns",
  "rho",
  "count",
  "by",
  "depth",
  "out",
  "diameter",
]);
export const PARTS = new Set(["part", "parts"]);
/** Those with the id of a step, and nothing else. */
export const STEPS = new Set(["sketch", "repeats", "array"]);
/** Fields that can name a face or edge, or what another step made. */
export const GEOMETRY = new Set([
  "on",
  "face",
  "edges",
  "faces",
  "open",
  "items",
  "about",
  "between",
  "through",
  "axis",
  "across",
  "x",
  "z",
]);

export const UNITS = ["mm", "cm", "m", "in", "deg"];
export const FUNCTIONS = [
  "sqrt",
  "abs",
  "round",
  "floor",
  "ceil",
  "min",
  "max",
  "sin",
  "cos",
  "tan",
];
const RESERVED = new Set([...UNITS, ...FUNCTIONS, "pi"]);

/** In a face or edge name, whatever stands right before a slash is a step id. */
export const STEP_IN_NAME = /(?<![a-z0-9/-])[a-z0-9-]+(?=\/)/g;
/** The same, with the steps of the original in a name on a copy of a part. */
const ANY_STEP_IN_NAME = /(?<![a-z0-9-])[a-z0-9-]+(?=\/)/g;

/**
 * Finds variables in a formula. A number takes its unit along, so `3 m` isn't a variable.
 * Python counts é as part of a word and JavaScript's \w doesn't, so letters are spelled out.
 */
const LETTER = String.raw`[\p{L}\p{N}_]`;
const FORMULA_PART = new RegExp(
  String.raw`(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?(?:\s*(?:${UNITS.join("|")})(?!${LETTER}))?` +
    String.raw`|([A-Za-z_]${LETTER}*)(?!${LETTER})(?!\s*\()`,
  "gu",
);

/** The same data with some of its text changed. Whatever has no change in it stays the same object. */
export function mapText<Data>(
  data: Data,
  change: (text: string, field: string) => string,
  field = "",
): Data {
  let result: unknown = data;
  if (typeof data === "string") {
    result = change(data, field);
  } else if (Array.isArray(data)) {
    const items = data.map((item: unknown) => mapText(item, change, field));
    if (items.some((item, index) => item !== data[index])) result = items;
  } else if (typeof data === "object" && data !== null) {
    const before = Object.entries(data);
    const after = before.map(([name, value]) => [name, mapText(value, change, name)] as const);
    if (after.some(([, value], index) => value !== before[index]?.[1])) {
      result = Object.fromEntries(after);
    }
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Only text inside it changed.
  return result as Data;
}

// Ids

type Kind = "document" | "part" | "step" | "joint" | "rigid_group" | "camera" | "material";

/** Every id of this kind that is in use, or is still mentioned after its owner was deleted. */
export function takenIds(file: EcadFile, kind: Kind) {
  if (kind === "material") {
    const mentioned = file.documents.flatMap(({ parts }) => parts.map((part) => part.material));
    const own = (file.materials ?? []).map(({ id }) => id);
    return new Set([
      ...BUILT_IN.map(slugOf),
      ...own,
      ...mentioned.filter((it) => it !== undefined),
    ]);
  }
  const things =
    kind === "document"
      ? file.documents
      : file.documents.flatMap((document): { id: string }[] => document[`${kind}s`] ?? []);
  const taken = new Set(things.map((thing) => thing.id));
  mapText(file, (text, field) => {
    if (kind === "part" && (PARTS.has(field) || field === "original")) taken.add(text);
    if (kind === "step" && STEPS.has(field)) taken.add(text);
    if (kind === "step" && GEOMETRY.has(field)) {
      for (const [id] of text.matchAll(ANY_STEP_IN_NAME)) taken.add(id);
    }
    return text;
  });
  return taken;
}

/** A name as an id, if nothing has that yet. The steps are in the same order as in `format.slug`. */
function slugOf(name: string) {
  const plain = name.toLowerCase().replaceAll("ß", "ss").normalize("NFKD");
  const words = plain.replace(/\P{ASCII}/gu, "").match(/[a-z0-9]+/g);
  return words?.join("-") ?? "item";
}

/** Makes a permanent id from a name. */
export function pickId(taken: Set<string>, name: string) {
  const slug = slugOf(name);
  let id = slug;
  for (let number = 2; taken.has(id); number++) id = `${slug}-${number}`;
  return id;
}

export const newId = (file: EcadFile, kind: Kind, name: string) =>
  pickId(takenIds(file, kind), name);

/** One id for both a copy of a part and the step that makes it, like `format.new_copy_id`. */
const newCopyId = (file: EcadFile, name: string) =>
  pickId(new Set([...takenIds(file, "part"), ...takenIds(file, "step")]), name);

/** What to call another copy of a part with this name, and its id. They have the same number if that is
 * free. As `format.name_copy`. */
function nameCopy(file: EcadFile, document: EcadDocument, original: string) {
  const name = freePartName(document, original);
  const id = newCopyId(file, name);
  // bar-3, and not bar-2-2
  return { name, id: id === slugOf(name) ? id : newCopyId(file, splitName(original)[0]) };
}

/** Text such as p1, wherever it stands in something longer. */
const ITEM_IN_NAME = /(?<![a-z0-9])[a-z]+[0-9]+(?![a-z0-9])/g;

function pickItemId(taken: Set<string>, prefix: string) {
  let number = 1;
  while (taken.has(`${prefix}${number}`)) number++;
  return `${prefix}${number}`;
}

/** Fields of a sketch that hold what someone typed, or the name of a file. */
const WORDS_IN_SKETCH = new Set(["name", "description", "drawing"]);

/** Every id in this sketch, and those still mentioned after what had them was deleted. */
function takenItemIds(file: EcadFile, sketch: Sketch) {
  const taken = new Set<string>();
  const take = (text: string) => {
    for (const [id] of text.matchAll(ITEM_IN_NAME)) taken.add(id);
    return text;
  };
  mapText(sketch, (text, field) => (WORDS_IN_SKETCH.has(field) ? text : take(text)));
  // Areas and face names elsewhere can still mention a line that was deleted.
  for (const thing of file.documents.flatMap(({ steps }) => steps)) {
    const isOnIt = "sketch" in thing && thing.sketch === sketch.id;
    if ("kind" in thing && thing.kind === "loft") mentionedBy(thing, sketch.id).forEach(take);
    mapText(thing, (text, field) =>
      (GEOMETRY.has(field) && text.includes("/")) || (field === "around" && isOnIt)
        ? take(text)
        : text,
    );
  }
  // The points that arrays and their copies go by.
  for (const { steps } of file.documents) {
    const arrays = new Set<string>();
    for (const step of steps)
      if (
        step.kind === "array" &&
        step.shape.kind === "points" &&
        step.shape.sketch === sketch.id
      ) {
        arrays.add(step.id);
        for (const point of [step.shape.first, ...(step.skip ?? [])]) take(String(point));
      } else if (isArrayCopy(step) && arrays.has(step.array)) take(String(step.number));
  }
  return taken;
}

/**
 * Makes ids for things in a sketch, such as p1 for the prefix "p", like `format.new_item_id`. It never
 * gives the same one twice, so it can be asked for all the ids of a shape before that is added.
 */
export function itemIds(file: EcadFile, sketch: Sketch) {
  const taken = takenItemIds(file, sketch);
  return (prefix: string) => {
    const id = pickItemId(taken, prefix);
    taken.add(id);
    return id;
  };
}

/** One id. For a second one, put what has the first in the sketch before asking again. */
export const newItemId = (file: EcadFile, sketch: Sketch, prefix: string) =>
  itemIds(file, sketch)(prefix);

// Files and documents

const emptyDocument = (id: string, name: string): EcadDocument => ({
  id,
  name,
  parts: [],
  steps: [],
  joints: [],
});

/** A new file, with one document of this name. */
export function newFile(name: string): EcadFile {
  return addDocument({ version: 2, variables: [], documents: [] }, name);
}

/** Has sizes shown and typed in another unit. All that is in the file stays as it is. */
export const changeUnit = (file: EcadFile, unit: LengthUnit): EcadFile =>
  (file.unit ?? "mm") === unit ? file : { ...file, unit };

export function addDocument(file: EcadFile, name: string): EcadFile {
  const added = emptyDocument(newId(file, "document", name), name);
  return { ...file, documents: [...file.documents, added] };
}

export function renameDocument(file: EcadFile, id: string, name: string): EcadFile {
  if (!file.documents.some((document) => document.id === id && document.name !== name)) return file;
  return {
    ...file,
    documents: file.documents.map((document) =>
      document.id === id ? { ...document, name } : document,
    ),
  };
}

export const removeDocument = (file: EcadFile, id: string): EcadFile => ({
  ...file,
  documents: file.documents.filter((document) => document.id !== id),
});

/** Puts a copy right after the original. It has ids of its own, and only refers to itself, also where it
 * has copies of its own parts. */
export function duplicateDocument(file: EcadFile, id: string): EcadFile {
  const index = file.documents.findIndex((document) => document.id === id);
  const original = file.documents[index];
  if (!original) return file;

  /** From each old id to a new one. */
  function newIds(kind: Kind, things: { id: string; name: string }[]) {
    const taken = takenIds(file, kind);
    const ids = new Map<string, string>();
    for (const thing of things) {
      const made = pickId(taken, thing.name);
      taken.add(made);
      ids.set(thing.id, made);
    }
    return (old: string) => ids.get(old) ?? old;
  }
  const part = newIds("part", original.parts);
  const step = newIds("step", original.steps);
  const joint = newIds("joint", original.joints);
  const { rigid_groups: groups, cameras } = original;
  const group = newIds("rigid_group", groups ?? []);
  const camera = newIds("camera", cameras ?? []);

  const own = new Set(original.parts.map((each) => each.id));
  const copied = new Map(insertsOf(original).map((each) => [each.id, each.original]));
  /** After the step of a copy come those of its original, which can be from here too. */
  const stepsIn = (names: string) => {
    let isOwn = true;
    const said = names.slice(0, -1).split("/");
    const now = said.map((each) => {
      const next = isOwn ? step(each) : each;
      isOwn &&= own.has(copied.get(each) ?? "");
      return next;
    });
    return `${now.join("/")}/`;
  };
  const follow = <Data>(data: Data) =>
    mapText(data, (text, field) => {
      if (PARTS.has(field) || field === "original") return part(text);
      if (STEPS.has(field)) return step(text);
      return GEOMETRY.has(field) ? text.replace(MAKER, stepsIn) : text;
    });
  const name = `${original.name} copy`;
  const copy: EcadDocument = {
    id: newId(file, "document", name),
    name,
    parts: original.parts.map((each) => ({ ...each, id: part(each.id) })),
    steps: original.steps.map((each) => ({ ...follow(each), id: step(each.id) })),
    joints: original.joints.map((each) => ({ ...follow(each), id: joint(each.id) })),
    ...(groups && {
      rigid_groups: groups.map((each) => ({ ...follow(each), id: group(each.id) })),
    }),
    ...(cameras && { cameras: cameras.map((each) => ({ ...each, id: camera(each.id) })) }),
  };
  return { ...file, documents: file.documents.toSpliced(index + 1, 0, copy) };
}

/** A thing in a file that got another id, and where it was. */
export interface NewId {
  /** Such as documents, lid, steps, hole, with the old ids. */
  where: string[];
  id: string;
}

/** A side in a face name, such as base/l2, which line l2 made. */
const ITEM_OF_STEP = /(?<![a-z0-9/-])([a-z0-9-]+)\/([a-z]+[0-9]+)(?![a-z0-9])/g;
/** Fields that hold the ids of points and lines in the same sketch. */
const DRAWN_ON = new Set(["start", "end", "center", "corner", "items", "about"]);
const IN_SKETCH = ["points", "shapes", "constraints", "dimensions"] as const;

/** The new id of something in a sketch. The sketch and its document go by the old ids. */
export const newItemIdOf = (ids: NewId[], document: string, sketch: string, item: string) =>
  ids.find(
    ({ where }) =>
      where.length === 6 &&
      where[1] === document &&
      where[3] === sketch &&
      where[4] !== "drawings" &&
      where[5] === item,
  )?.id ?? item;

/** A sketch with new ids for what is drawn in it. */
export function withNewItems(sketch: Sketch, document: string, ids: NewId[]): Sketch {
  if (!ids.some(({ where }) => where.length === 6 && where[3] === sketch.id)) return sketch;
  const follow = (id: string) => newItemIdOf(ids, document, sketch.id, id);
  const called = (name: string) =>
    newIdOf(ids, "documents", document, "steps", sketch.id, "drawings", name);
  const change = <Item extends { id: string }>(items: Item[]) =>
    items.map((item) => {
      const next = mapText(item, (text, field) => (DRAWN_ON.has(field) ? follow(text) : text));
      const id = follow(item.id);
      return id === item.id ? next : { ...next, id };
    });
  return {
    ...sketch,
    points: change(sketch.points),
    // Drawings have names, which come along when someone else imported another one with that name.
    shapes: change(sketch.shapes).map((shape) =>
      shape.drawing === undefined ? shape : { ...shape, drawing: called(shape.drawing) },
    ),
    constraints: change(sketch.constraints),
    dimensions: change(sketch.dimensions),
  };
}

/**
 * Finds the sketch that something in a name is drawn in: by the step in front of it, and what comes
 * right after it. On a loft that says which outline, as in `vase/l1(s2)`. As `drawn_in` in format.py.
 */
export function drawnIn({ steps }: Pick<EcadDocument, "steps">) {
  const byId = new Map(steps.map((each) => [each.id, each]));
  return (id: string, after: string) => {
    const step = byId.get(id);
    if (isFromSketch(step)) return step.sketch;
    if (step?.kind === "sketch") return id; // As in row/l1.
    // `row/p4(peg/top)` is on the copy at a point.
    if (step?.kind === "array") return step.shape.kind === "points" ? step.shape.sketch : undefined;
    if (step?.kind !== "loft") return undefined;
    const outline = /^\(([a-z]+\d+)[-)]/.exec(after)?.[1];
    return outlinesOf(step).find((each) => each.id === outline)?.sketch;
  };
}

/** All the steps in front of a name, and the point or line after them, if that is what it has. */
const NAMED = /(?<![a-z0-9/-])((?:[a-z0-9-]+\/)+)((?:[a-z]+[0-9]+(?![a-z0-9]))?)/g;

/**
 * Lets names on copies of parts follow what gets another id in the document of the original. The
 * steps of the copy's own document are still called what they were after this.
 */
function followOriginals(file: EcadFile, document: EcadDocument, ids: NewId[]) {
  const homes = homesOf(file);
  const follow = (name: string) =>
    name.replace(NAMED, (all: string, steps: string, item: string, at: number) => {
      const [first = "", ...others] = steps.slice(0, -1).split("/");
      if (!others.length) return all; // It is about something of this document itself.
      let [home, step] = [document, first];
      const said = [first];
      for (const other of others) {
        const insert = insertsOf(home).find(({ id }) => id === step);
        const next = insert && homes.get(insert.original);
        if (!next) return all;
        [home, step] = [next, other];
        said.push(newIdOf(ids, "documents", home.id, "steps", step));
      }
      const sketch = drawnIn(home)(step, name.slice(at + all.length));
      const now = sketch === undefined ? item : newItemIdOf(ids, home.id, sketch, item);
      return `${said.join("/")}/${now}`;
    });
  const steps = allSteps(file, document, homes).map((step) => follow(`${step}/`).slice(0, -1));
  const change = <Data>(data: Data) =>
    mapText(data, (text, field) => {
      if (field === "original") {
        const home = homes.get(text);
        return home ? newIdOf(ids, "documents", home.id, "parts", text) : text;
      }
      if (!GEOMETRY.has(field)) return text;
      const renamed = follow(text);
      return renamed === text ? text : inOrder(renamed, steps);
    });
  return { steps, change };
}

/**
 * Changes the text in something from a document to go with the new ids. The document is the one from
 * before, to see which sketch each step was made from. `steps` are all of its steps in order.
 */
export function withNewIds<Data>(
  data: Data,
  document: EcadDocument,
  ids: NewId[],
  steps = document.steps.map(({ id }) => id),
): Data {
  const find = (kind: string) => {
    const found = ids.filter(
      ({ where }) => where.length === 4 && where[1] === document.id && where[2] === kind,
    );
    const map = new Map(found.map(({ where, id }) => [where[3], id]));
    return (old: string) => map.get(old) ?? old;
  };
  const part = find("parts");
  const step = find("steps");
  const sketchOf = drawnIn(document);
  return mapText(data, (text, field) => {
    if (PARTS.has(field)) return part(text);
    if (STEPS.has(field)) return step(text);
    if (!GEOMETRY.has(field)) return text;
    const renamed = text.replace(ITEM_OF_STEP, (all: string, from: string, item: string, at) => {
      const sketch = sketchOf(from, text.slice(Number(at) + all.length));
      return `${from}/${sketch ? newItemIdOf(ids, document.id, sketch, item) : item}`;
    });
    return (renamed === text ? text : inOrder(renamed, steps)).replace(STEP_IN_NAME, step);
  });
}

/** Which side of the axis of a revolve something is on, as in `knob/l1(start)`. */
const OF_SIDE = /\((?:start|middle|end|left|right|above|below)\)/g;
const compare = (a: string, b: string) => Number(a > b) - Number(a < b);
const FROM_OTHER = /^from\((.+)\)$/;

/**
 * A name with what is inside `side(...)` and `corner(...)` from old to new again, after something in
 * there got another id. The same as `in_order` in format.py.
 */
export function inOrder(text: string, steps: string[]): string {
  const start = /\/(?:side|corner)\(/.exec(text);
  if (!start) return text;
  const from = start.index + start[0].length;
  const inside = [""];
  let depth = 1;
  let at = from;
  for (; at < text.length; at += 1) {
    const sign = text[at] ?? "";
    if (sign === "(") depth += 1;
    if (sign === ")") depth -= 1;
    if (depth === 0) break;
    if (sign === "+" && depth === 1) inside.push("");
    else inside[inside.length - 1] += sign;
  }
  const names = inside.map((each) => {
    const name = inOrder(each, steps);
    // On a copy, the steps of the original are in there too.
    const made = /^(?:[a-z0-9-]+\/)*/.exec(name)?.[0] ?? "";
    // What a combine calls something on a part that it keeps goes by what that is.
    let own = name.slice(made.length);
    for (let other = FROM_OTHER.exec(own); other; other = FROM_OTHER.exec(own))
      own = other[1]!.slice(other[1]!.indexOf("/") + 1);
    const isLate =
      !/^(?:top|bottom|start|end|[a-z]+[0-9]+|(?:[a-z]+[0-9]+|ledge|start|end)\((?:[a-z]+[0-9]+|back|start|middle|end|left|right|above|below)\)|.+ at(?: -?[0-9.]+){3} size [0-9.]+)$/.test(
        own.replace(/^tip\((.+)\)$/, "$1"),
      );
    const place = steps.indexOf(made.slice(0, -1));
    const first = made.slice(0, made.indexOf("/"));
    const plain = name.replace(OF_SIDE, "");
    return { name, plain, step: place < 0 ? steps.indexOf(first) : place, isLate };
  });
  names.sort(
    (a, b) =>
      a.step - b.step ||
      Number(a.isLate) - Number(b.isLate) ||
      compare(a.plain, b.plain) ||
      Number(a.name === a.plain) - Number(b.name === b.plain) ||
      compare(a.name, b.name),
  );
  return (
    text.slice(0, from) + names.map(({ name }) => name).join("+") + inOrder(text.slice(at), steps)
  );
}

/** The id that a document had before, if it is one of these now. */
export const oldDocumentId = (ids: NewId[], now: string) =>
  ids.find(({ where, id }) => where.length === 2 && where[0] === "documents" && id === now)
    ?.where[1] ?? now;

export const newIdOf = (ids: NewId[], ...where: string[]) =>
  ids.find((each) => isSame(each.where, where))?.id ?? where.at(-1) ?? "";

/** New ids for whatever has one of these by now, though it is something else. */
export function makeRoom(file: EcadFile, ids: NewId[]): NewId[] {
  const things = ids.filter(({ where }) => where.length < 6);
  const wanted = new Set(things.map(({ id }) => id));
  const kinds = ["document", "part", "step", "joint", "rigid_group", "camera", "material"] as const;
  const taken = new Set([...wanted, ...kinds.flatMap((kind) => [...takenIds(file, kind)])]);
  const room: NewId[] = [];
  const move = (...where: string[]) => {
    const old = where.at(-1) ?? "";
    if (!wanted.has(old)) return;
    const id = pickId(taken, old.replace(/-\d+$/, ""));
    taken.add(id);
    room.push({ where, id });
  };
  for (const { id } of file.materials ?? []) move("materials", id);
  for (const document of file.documents) {
    const { id, parts, steps, joints, rigid_groups = [], cameras = [] } = document;
    move("documents", id);
    const all = { parts, steps, joints, rigid_groups, cameras };
    for (const [kind, items] of Object.entries(all))
      for (const item of items) move("documents", id, kind, item.id);
    for (const step of steps) if (step.kind === "sketch") room.push(...roomIn(file, id, step, ids));
  }
  return room;
}

function roomIn(file: EcadFile, document: string, sketch: Sketch, ids: NewId[]): NewId[] {
  const here = ids.filter(
    ({ where }) => where.length === 6 && where[1] === document && where[3] === sketch.id,
  );
  if (!here.length) return [];
  const wanted = new Set(here.map(({ id }) => id));
  const taken = takenItemIds(file, sketch);
  for (const id of wanted) taken.add(id);
  return IN_SKETCH.flatMap((kind) =>
    sketch[kind].flatMap((item) => {
      if (!wanted.has(item.id)) return [];
      const id = pickItemId(taken, item.id.replace(/\d+$/, ""));
      taken.add(id);
      return [{ where: ["documents", document, "steps", sketch.id, kind, item.id], id }];
    }),
  );
}

/**
 * What a loft goes through, with new ids for what its areas and matches have of the sketches. The
 * sketches themselves still have the old ones.
 */
export function withNewDrawn<Own extends { sections: LoftSection[]; matches?: Match[] }>(
  { sections, matches }: Own,
  document: string,
  ids: NewId[],
): Pick<Own, "sections" | "matches"> {
  const sketches = new Map(outlinesOf({ sections }).map(({ id, sketch }) => [id, sketch]));
  const follow = (sketch: string, item: string) => newItemIdOf(ids, document, sketch, item);
  const next = {
    sections: sections.map((section) =>
      section.kind === "outline"
        ? mapText(section, (text, field) => {
            if (field !== "around") return text;
            const item = text.replace(/^-/, "");
            return text.slice(0, text.length - item.length) + follow(section.sketch, item);
          })
        : section,
    ),
    ...(matches && {
      matches: matches.map((match) => ({
        ...match,
        places: match.places.map((place) => ({
          ...place,
          item: follow(sketches.get(place.section) ?? "", place.item),
        })),
      })),
    }),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- There are as many as before.
  return next as Pick<Own, "sections" | "matches">;
}

/** What each file became, so that the same version stays the same object everywhere. */
const withIds = new WeakMap<EcadFile, { ids: NewId[]; to: EcadFile }>();

function putMaterialIds(file: EcadFile, ids: NewId[]): EcadFile {
  const { materials } = file;
  const free = ids.filter((each) => !materials?.some(({ id }) => id === each.id));
  const change = <Has extends { id: string }>(has: Has, field: keyof Has, id: string) => {
    const next = newIdOf(free, "materials", id);
    return next === id ? has : { ...has, [field]: next };
  };
  if (!materials?.some(({ id }) => newIdOf(free, "materials", id) !== id)) return file;
  return {
    ...file,
    materials: materials.map((own) => change(own, "id", own.id)),
    documents: file.documents.map((document) => ({
      ...document,
      parts: document.parts.map((part) =>
        part.material === undefined ? part : change(part, "material", part.material),
      ),
    })),
  };
}

/** Gives things in a file other ids, everywhere they are used, like `apart.rename`. */
export function changeIds(file: EcadFile, ids: NewId[]): EcadFile {
  const before = withIds.get(file);
  if (before?.ids === ids) return before.to;
  const to = putIds(file, ids);
  withIds.set(file, { ids, to });
  return to;
}

function putIds(before: EcadFile, all: NewId[]): EcadFile {
  const isOfMaterial = ({ where }: NewId) => where[0] === "materials";
  const file = putMaterialIds(before, all.filter(isOfMaterial));
  const ids = all.filter((each) => !isOfMaterial(each));
  // An old version can have something else by that id. Then it is left as it was.
  const isTaken = ({ where, id }: NewId) =>
    file.documents.some((document) => {
      if (where.length === 2) return document.id === id;
      if (where.length === 4)
        return [
          ...document.parts,
          ...document.steps,
          ...document.joints,
          ...(document.rigid_groups ?? []),
          ...(document.cameras ?? []),
        ].some((it) => it.id === id);
      return document.steps.some(
        (step) =>
          document.id === where[1] &&
          step.id === where[3] &&
          step.kind === "sketch" &&
          where[4] !== "drawings" &&
          IN_SKETCH.some((kind) => step[kind].some((item) => item.id === id)),
      );
    });
  const free = ids.filter((each) => !isTaken(each));
  const documents = file.documents.map((document) => {
    const isOwn = free.some(({ where }) => where[1] === document.id);
    if (!isOwn && !(free.length && insertsOf(document).length)) return document;
    const originals = followOriginals(file, document, free);
    const follow = <Item extends { id: string }>(kind: string, items: Item[]) =>
      items.map((item) => {
        const id = newIdOf(free, "documents", document.id, kind, item.id);
        const next = withNewIds(originals.change(item), document, free, originals.steps);
        return id === item.id ? next : { ...next, id };
      });
    const steps = document.steps.map((step) => {
      if (step.kind === "sketch") return withNewItems(step, document.id, free);
      if (step.kind === "loft") return { ...step, ...withNewDrawn(step, document.id, free) };
      if (!isFromSketch(step)) return step;
      return mapText(step, (text, field) => {
        if (field !== "around") return text;
        const item = text.replace(/^-/, "");
        const sign = text.slice(0, text.length - item.length);
        return sign + newItemIdOf(free, document.id, step.sketch, item);
      });
    });
    const next: EcadDocument = {
      ...document,
      id: newIdOf(free, "documents", document.id),
      parts: follow("parts", document.parts),
      steps: follow("steps", steps),
      joints: follow("joints", document.joints),
      ...(document.rigid_groups && {
        rigid_groups: follow("rigid_groups", document.rigid_groups),
      }),
      ...(document.cameras && { cameras: follow("cameras", document.cameras) }),
    };
    return isOwn || !isSame(next, document) ? next : document;
  });
  const isChanged = documents.some((document, index) => document !== file.documents[index]);
  return isChanged ? { ...file, documents } : file;
}

// Sketches

const changeSteps = (
  file: EcadFile,
  change: (steps: EcadDocument["steps"]) => EcadDocument["steps"],
): EcadFile => ({
  ...file,
  documents: file.documents.map((document) => {
    const steps = change(document.steps);
    return steps === document.steps ? document : { ...document, steps };
  }),
});

const addStep = (file: EcadFile, documentId: string, step: Step): EcadFile => ({
  ...file,
  documents: file.documents.map((document) =>
    document.id === documentId ? { ...document, steps: [...document.steps, step] } : document,
  ),
});

/** Adds an empty sketch at the end of a document's steps. */
export function addSketch(
  file: EcadFile,
  documentId: string,
  { name, on, part }: Pick<Sketch, "name" | "on" | "part">,
): EcadFile {
  const added: Sketch = {
    id: newId(file, "step", name),
    name,
    kind: "sketch",
    ...(part && { part }),
    on,
    points: [],
    shapes: [],
    constraints: [],
    dimensions: [],
  };
  return addStep(file, documentId, added);
}

export const changeSketch = (
  file: EcadFile,
  id: string,
  change: (sketch: Sketch) => Sketch,
): EcadFile =>
  changeSteps(file, (steps) => {
    const index = steps.findIndex((step) => step.id === id);
    const sketch = steps[index];
    return sketch?.kind === "sketch" ? steps.with(index, change(sketch)) : steps;
  });

// Copies of parts

/** Adds a part that is a copy of another one, like `Model.insert_part`. With `across`, it is a mirror
 * image. */
export function addInsert(
  file: EcadFile,
  documentId: string,
  {
    original,
    name: given,
    place,
    across,
  }: { original: string; name?: string; place?: Part["place"]; across?: string },
): EcadFile {
  const home = file.documents.find(({ id }) => id === documentId);
  const made = file.documents.flatMap(({ parts }) => parts).find(({ id }) => id === original);
  if (!home || !made) return file;
  const { name, id } =
    given === undefined
      ? nameCopy(file, home, made.name)
      : { name: given, id: newCopyId(file, given) };
  const part: Part = { id, name, ...(place && { place }) };
  const added = {
    ...file,
    documents: file.documents.map((document) =>
      document.id === documentId ? { ...document, parts: [...document.parts, part] } : document,
    ),
  };
  return addStep(added, documentId, {
    id,
    name,
    kind: "insert",
    part: id,
    original,
    ...(across !== undefined && { across }),
  });
}

/** Makes it a copy of another part. A copy in an array goes by that. */
export const changeInsert = (file: EcadFile, id: string, original: string): EcadFile =>
  changeSome(file, [id], (step) =>
    step.kind === "insert" && !isArrayCopy(step) ? { ...step, original } : step,
  );

// Arrays

/** All there is to choose about an array. */
export type Repeated = Pick<Array1, "part" | "repeats" | "parts" | "shape" | "skip">;

const arrayFrom = (
  { id, name, description, group }: Pick<Array1, "id" | "name" | "description" | "group">,
  { part, repeats, parts, shape, skip }: Repeated,
): Array1 => ({
  id,
  name,
  kind: "array",
  ...(description !== undefined && { description }),
  ...(part !== undefined && { part }),
  ...(group !== undefined && { group }),
  ...(repeats && { repeats }),
  ...(parts && { parts }),
  shape,
  ...(skip && { skip }),
});

/** Adds an array. The engine then says which copies of whole parts there have to be. */
export const addArray = (
  file: EcadFile,
  documentId: string,
  { name, ...chosen }: { name: string } & Repeated,
): EcadFile =>
  addStep(file, documentId, arrayFrom({ id: newId(file, "step", name), name }, chosen));

export const changeArray = (file: EcadFile, id: string, chosen: Repeated): EcadFile =>
  changeSome(file, [id], (step) => (step.kind === "array" ? arrayFrom(step, chosen) : step));

// Mirrors

/** All there is to choose about a mirror. Without `repeats`, it is of the whole part. */
export type Mirrored = Pick<Mirror, "part" | "repeats" | "across">;

const mirrorFrom = (
  { id, name, description, group }: Pick<Mirror, "id" | "name" | "description" | "group">,
  { part, repeats, across }: Mirrored,
): Mirror => ({
  id,
  name,
  kind: "mirror",
  ...(description !== undefined && { description }),
  part,
  ...(group !== undefined && { group }),
  across,
  ...(repeats && { repeats }),
});

/** Makes the other half of a part, or puts steps of it on the other side too, like `Part.mirror`. */
export const addMirror = (
  file: EcadFile,
  documentId: string,
  { name, ...chosen }: { name: string } & Mirrored,
): EcadFile =>
  addStep(file, documentId, mirrorFrom({ id: newId(file, "step", name), name }, chosen));

export const changeMirror = (file: EcadFile, id: string, chosen: Mirrored): EcadFile =>
  changeSome(file, [id], (step) => (step.kind === "mirror" ? mirrorFrom(step, chosen) : step));

/** Makes another part the original of a mirror image, or puts it across something else. That gives it
 * another place too. */
export function changeMirrorImage(
  file: EcadFile,
  id: string,
  { original, across, place }: { original: string; across: string; place?: Part["place"] },
): EcadFile {
  const home = file.documents.find(({ steps }) => steps.some((step) => step.id === id));
  const made = home?.steps.find((step) => step.id === id);
  if (made?.kind !== "insert") return file;
  const next = changeSome(file, [id], (step) =>
    step.kind === "insert" ? { ...step, original, across } : step,
  );
  return {
    ...next,
    documents: next.documents.map((document) => {
      if (document.id !== home?.id) return document;
      const parts = document.parts.map((part) => {
        if (part.id !== made.part) return part;
        const { place: _place, ...rest } = part;
        return place ? { ...rest, place } : rest;
      });
      return { ...document, parts };
    }),
  };
}

// Imports

/** One solid in a file of another CAD program. */
export interface FoundSolid {
  /** Empty if nobody gave it one. */
  name: string;
  /** What a step calls it. No other in the file has the same. */
  solid: string;
  /** The one here that fits, or nothing if it needs a new one. */
  material: Material | null;
  /** That new one. */
  made: FoundMaterial | null;
}

export interface ImportedFile {
  /** What it is called in the folder `imports`. */
  file: string;
  /** What to call a part when the file has no name for it. */
  called: string;
  solids: FoundSolid[];
}

/** Adds a part for each solid, like `Model.import_file`. */
export const addImports = (
  file: EcadFile,
  documentId: string,
  { file: from, called, solids }: ImportedFile,
): EcadFile =>
  solids.reduce((start, { name: given, solid, material: fits, made }) => {
    const name = given || called;
    const [before, material] = made ? withFound(start, made) : [start, fits ?? PLAIN];
    const part: Part = { id: newId(before, "part", name), name, material };
    const id = newId(before, "step", name);
    const step: Import = { id, name, kind: "import", part: part.id, file: from, solid };
    const added = {
      ...before,
      documents: before.documents.map((document) =>
        document.id === documentId ? { ...document, parts: [...document.parts, part] } : document,
      ),
    };
    return addStep(added, documentId, step);
  }, file);

/** What an STL or OBJ file has, and the unit that someone said it is in. */
export interface ImportedMesh {
  file: string;
  called: string;
  unit: Mesh["unit"];
}

/** Adds one part with all of it, like `Model.import_file`. */
export function addMesh(
  before: EcadFile,
  documentId: string,
  { file, called: name, unit }: ImportedMesh,
): EcadFile {
  const part: Part = { id: newId(before, "part", name), name, material: PLAIN };
  const id = newId(before, "step", name);
  const added = {
    ...before,
    documents: before.documents.map((document) =>
      document.id === documentId ? { ...document, parts: [...document.parts, part] } : document,
    ),
  };
  return addStep(added, documentId, { id, name, kind: "mesh", part: part.id, file, unit });
}

/** Puts a newer version in the place of a mesh, like `Model.update_import`, and says what unit it is
 * in. With `step`, the unit is only for that one. */
export const updateMeshes = (
  file: EcadFile,
  documentId: string,
  {
    from,
    file: now,
    unit,
    step: only,
  }: Omit<ImportedMesh, "called"> & { from: string; step?: string },
): EcadFile => {
  const home = file.documents.find(({ id }) => id === documentId);
  const ours = new Set(
    home?.steps.flatMap((step) => (step.kind === "mesh" && step.file === from ? [step.id] : [])),
  );
  return changeSteps(file, (all) =>
    all.some(({ id }) => ours.has(id))
      ? all.map((step) =>
          step.kind === "mesh" && ours.has(step.id)
            ? {
                ...step,
                file: now,
                unit: only === undefined || only === step.id ? unit : step.unit,
              }
            : step,
        )
      : all,
  );
};

/** A newer version of a file: what is in it, what was in the old one if that is known, and what to
 * use for steps whose solid isn't there any more. */
export interface Newer {
  solids: FoundSolid[];
  known?: string[];
  picks: Record<string, string>;
  /** Names that would come to mean another face, and what to call them so that they are lost. */
  elsewhere?: Record<string, string>;
}

/** Which solid each of these steps gets, which ones have none, and which solids are new. */
export function matchSolids(steps: Import[], { solids, known, picks }: Newer) {
  const before = new Set(known ?? steps.map(({ solid }) => solid));
  const there = new Set(solids.map(({ solid }) => solid));
  const [only] = there;
  // With one in each file, it is that one, whatever it is called now.
  const isAlone = known !== undefined && before.size === 1 && there.size === 1;
  const now = (solid: string) =>
    isAlone && before.has(solid) && only !== undefined ? only : solid;
  const own = new Map(steps.map(({ id, solid }) => [id, now(solid)]));
  const solidOf = new Map(steps.map(({ id }) => [id, picks[id] ?? own.get(id) ?? ""]));
  const old = new Set([...before].map(now));
  const used = new Set(solidOf.values());
  return {
    solidOf,
    lost: steps.filter(({ id }) => !there.has(own.get(id) ?? "")),
    added: solids.filter(({ solid }) => !old.has(solid) && !used.has(solid)),
  };
}

/** Puts a newer version in the place of a file, like `Model.update_import`. */
export function updateImports(
  file: EcadFile,
  documentId: string,
  { from, ...newer }: ImportedFile & Newer & { from: string },
): EcadFile {
  const home = file.documents.find(({ id }) => id === documentId);
  const steps = home?.steps.filter((step) => step.kind === "import" && step.file === from) ?? [];
  const { solidOf, added } = matchSolids(
    steps.filter((step) => step.kind === "import"),
    newer,
  );
  const updated = changeSteps(file, (all) =>
    all.some(({ id }) => solidOf.has(id))
      ? all.map((step) =>
          step.kind === "import" && solidOf.has(step.id)
            ? { ...step, file: newer.file, solid: solidOf.get(step.id) ?? step.solid }
            : step,
        )
      : all,
  );
  const elsewhere = new Map(Object.entries(newer.elsewhere ?? {}));
  // Copies of these parts have those faces too, also in other documents.
  const homes = new Set([
    documentId,
    ...steps.flatMap(({ id, part }) =>
      calledOnCopies(file, part ?? "", id).map(({ document }) => document.id),
    ),
  ]);
  const flagged = !elsewhere.size
    ? updated
    : {
        ...updated,
        documents: updated.documents.map((document) =>
          homes.has(document.id)
            ? mapText(document, (text, field) =>
                GEOMETRY.has(field) ? (elsewhere.get(text) ?? text) : text,
              )
            : document,
        ),
      };
  return addImports(flagged, documentId, { ...newer, solids: added });
}

/** Moves a sketch to another plane or face. */
export const putOn = (file: EcadFile, sketch: string, on: string): EcadFile =>
  changeSketch(file, sketch, (before) => ({ ...before, on }));

/** Areas of a sketch the way the file has them, each by the shapes around it. */
export function toAreas(areas: string[][]): Extrude["areas"] {
  const [first, ...others] = areas.flatMap(([shape, ...more]): Area[] =>
    shape === undefined ? [] : [{ around: [shape, ...more] }],
  );
  return first && [first, ...others];
}

// Extrudes, revolves and cuts

/** A step that makes something solid out of the areas of a sketch. */
export type FromSketch = Extrude | Revolve | Sweep;

/** The same, with those that go by several sketches. */
export type MakesSolid = FromSketch | Loft;

export const makesSolid = (step: Step | undefined): step is MakesSolid =>
  isFromSketch(step) || step?.kind === "loft";

/** Whether a part starts with this step. */
export const makesPart = (step: Step): step is MakesSolid | Import | Mesh | Insert =>
  step.kind === "import" ||
  step.kind === "mesh" ||
  step.kind === "insert" ||
  (makesSolid(step) && step.operation === "new");

export const isFromSketch = (step: Step | undefined): step is FromSketch =>
  step?.kind === "extrude" || step?.kind === "revolve" || step?.kind === "sweep";

/** The outlines that a loft goes through, without the points. */
export const outlinesOf = ({ sections }: { sections: LoftSection[] }): OutlineSection[] =>
  sections.flatMap((section) => (section.kind === "outline" ? [section] : []));

/** The sketches that a step makes something solid from. */
export const sketchesOf = (step: Step): string[] =>
  step.kind === "loft"
    ? outlinesOf(step).map(({ sketch }) => sketch)
    : isFromSketch(step)
      ? [step.sketch]
      : [];

/** The points and lines of a sketch that a loft has in its areas and matches. */
export function mentionedBy({ sections, matches }: Loft, sketch: string): string[] {
  const ours = outlinesOf({ sections }).filter((each) => each.sketch === sketch);
  const around = ours.flatMap(({ areas = [] }) => areas.flatMap((area) => area.around));
  const places = (matches ?? []).flatMap((match) =>
    match.places.filter(({ section }) => ours.some(({ id }) => id === section)),
  );
  return [...around.map((name) => name.replace(/^-/, "")), ...places.map(({ item }) => item)];
}

/** What there is to choose about all of them. Without areas it takes the whole sketch. */
type Chosen = Pick<Extrude, "part" | "operation" | "areas" | "keep_lines">;
/** With an axis it is a revolve, with a path a sweep, and otherwise an extrude. */
export type Push = Chosen &
  (
    | Pick<Extrude, "extent" | "reverse" | "taper" | "end_size" | "about" | "widths">
    | Pick<Revolve, "axis" | "extent" | "reverse">
    | Pick<Sweep, "path">
  );

const kindOf = (push: Push) => ("axis" in push ? "revolve" : "path" in push ? "sweep" : "extrude");

/** The file leaves out what makes no difference, like the Python API does. */
function solidFrom(
  step: Pick<Extrude, "id" | "name" | "description" | "sketch">,
  { areas, keep_lines, ...push }: Push,
): FromSketch {
  const more = {
    ...(areas && { areas }),
    ...(keep_lines && push.operation === "add" && { keep_lines }),
  };
  if ("path" in push) return { ...step, kind: "sweep", ...push, ...more };
  const { reverse, ...rest } = push;
  const way = reverse && { reverse };
  return "axis" in rest
    ? { ...step, kind: "revolve", ...rest, ...way, ...more }
    : { ...step, kind: "extrude", ...rest, ...way, ...more };
}

/** Adds an extrude, a revolve, a sweep or a cut at the end of a document's steps. */
export function addExtrude(
  file: EcadFile,
  documentId: string,
  { name, sketch, ...push }: Pick<Extrude, "name" | "sketch"> & Push,
): EcadFile {
  const id = newId(file, "step", name);
  return addStep(file, documentId, solidFrom({ id, name, sketch }, push));
}

/** What a hole is before it is a sketch and a cut. */
export interface Holes extends Pick<Extrude, "part" | "extent" | "widths"> {
  /** The flat face they go into. */
  on: string;
  /** Their centers, in a sketch on that face. */
  spots: Position[];
  diameter: Size;
  /** About half of that, for a start. A formula is worked out later. */
  radius: number;
  sketchName: string;
  cutName: string;
}

/**
 * Adds a sketch with a circle for each hole, and an ordinary cut of it. The first circle has the
 * diameter, and the others are kept equal to it, so there is one size to change.
 */
export function addHoles(file: EcadFile, documentId: string, holes: Holes): EcadFile {
  const { on, part, spots, diameter, radius, sketchName, cutName, extent, widths } = holes;
  const added = addSketch(file, documentId, { name: sketchName, on, part });
  const sketch = newId(file, "step", sketchName);
  const drawn = changeSketch(added, sketch, (empty) => {
    const newItem = itemIds(added, empty);
    const points = spots.map((at) => ({ id: newItem("p"), at }));
    const circles = points.map(({ id: center }) => ({
      id: newItem("o"),
      kind: "circle" as const,
      center,
      radius,
    }));
    const [first, ...others] = circles;
    if (!first) return empty;
    return {
      ...empty,
      points,
      shapes: circles,
      constraints: others.map(({ id }) => ({
        id: newItem("c"),
        kind: "equal" as const,
        items: [first.id, id],
      })),
      dimensions: [{ id: newItem("d"), kind: "diameter", items: [first.id], value: diameter }],
    };
  });
  const cut = { name: cutName, sketch, part, operation: "cut", extent, widths } as const;
  return addExtrude(drawn, documentId, { ...cut, reverse: true });
}

/** `Omit` for each kind on its own. */
type Without<Each, Name extends string> = Each extends unknown ? Omit<Each, Name> : never;

/** Adds a part with the step that makes it. Its sketch stays as it is, as `belonging.ts` says where that goes. */
export function extrudePart(
  file: EcadFile,
  documentId: string,
  {
    partName,
    ...push
  }: Pick<Extrude, "name" | "sketch"> & Without<Push, "part" | "operation"> & { partName: string },
): EcadFile {
  const part = newId(file, "part", partName);
  const added: EcadFile = {
    ...file,
    documents: file.documents.map((document) =>
      document.id === documentId
        ? { ...document, parts: [...document.parts, { id: part, name: partName, material: PLAIN }] }
        : document,
    ),
  };
  return addExtrude(added, documentId, { ...push, part, operation: "new" });
}

/** Changes everything that was chosen about an extrude, a revolve, a sweep or a cut. */
export const changeExtrude = (file: EcadFile, id: string, push: Push): EcadFile =>
  changeSteps(file, (steps) => {
    const index = steps.findIndex((step) => step.id === id);
    const step = steps[index];
    if (!isFromSketch(step) || step.kind !== kindOf(push)) return steps;
    const { areas: _a, keep_lines: _k, ...same } = step;
    const { id: own, name, description, sketch, part, group } = same;
    const words = { name, ...(description && { description }) };
    const rest = { id: own, ...words, ...(group && { group }), sketch, part };
    return steps.with(index, solidFrom(rest, push));
  });

/**
 * What a step calls something on one of its widths, such as `l1(w1)`, or along a piece of its path,
 * such as `l1(s1)` or `l1(s1-s2)`. As in `format.py`.
 */
const TAGGED = /(?:[a-z]+[0-9]+|ledge|end)\(([a-z]+[0-9]+(?:-[a-z]+[0-9]+)?|back)\)/g;

/**
 * An id for another width of an extrude, or another piece of a path. It is none that is in use, or that
 * a name still mentions after that was taken out. `format.width_ids` finds the same ones.
 */
export function newWidthId(file: EcadFile, document: EcadDocument, others: string[], prefix = "w") {
  const taken = new Set(others);
  const take = (home: EcadDocument) =>
    mapText([home.steps, home.joints], (text, field) => {
      // Another document can only mention them on copies of parts.
      if (GEOMETRY.has(field) && (home.id === document.id || isOnCopy(text)))
        for (const [, id] of text.matchAll(TAGGED))
          for (const each of id!.split("-")) taken.add(each);
      return text;
    });
  for (const step of document.steps) for (const { id } of tagsOf(step)) taken.add(id);
  file.documents.forEach(take);
  return pickItemId(taken, prefix);
}

/** The parts of a step that the names of its faces mention, and the pieces of the curve of an array. */
function tagsOf(step: Step): { id: string }[] {
  if (step.kind === "extrude") return step.widths ?? [];
  if (step.kind === "loft") return step.sections;
  if (step.kind === "array") return step.shape.kind === "curve" ? step.shape.path : [];
  return step.kind === "sweep" && step.path.kind === "along" ? step.path.items : [];
}

// Lofts

export type LoftSection = Loft["sections"][number];
type Match = NonNullable<Loft["matches"]>[number];

/** What there is to choose about one. */
export interface Lofted extends Pick<Loft, "part" | "operation" | "keep_lines"> {
  /** In order. A loft needs two or more. */
  sections: LoftSection[];
  smooth: boolean;
  matches: Match[];
}

/** The file leaves out what makes no difference, like the Python API does. */
function loftFrom(
  step: Pick<Loft, "id" | "name" | "description" | "group">,
  { part, operation, sections, smooth, matches, keep_lines }: Lofted,
): Loft {
  const [first, second, ...others] = sections;
  if (!first || !second) throw new Error("A loft needs two outlines, or an outline and a point.");
  return {
    ...step,
    kind: "loft",
    part,
    operation,
    sections: [first, second, ...others],
    ...(smooth && { smooth }),
    ...(isAny(matches) && { matches }),
    ...(keep_lines && operation === "add" && { keep_lines }),
  };
}

/** Adds a loft at the end of a document's steps. */
export const addLoft = (
  file: EcadFile,
  documentId: string,
  { name, ...lofted }: { name: string } & Lofted,
): EcadFile => addStep(file, documentId, loftFrom({ id: newId(file, "step", name), name }, lofted));

/** Adds a part with the loft that makes it. Its sketches stay as they are, as with `extrudePart`. */
export function loftPart(
  file: EcadFile,
  documentId: string,
  { partName, ...lofted }: { name: string; partName: string } & Omit<Lofted, "part" | "operation">,
): EcadFile {
  const part = newId(file, "part", partName);
  const added: EcadFile = {
    ...file,
    documents: file.documents.map((document) =>
      document.id === documentId
        ? { ...document, parts: [...document.parts, { id: part, name: partName, material: PLAIN }] }
        : document,
    ),
  };
  return addLoft(added, documentId, { ...lofted, part, operation: "new" });
}

/** Changes everything that was chosen about a loft. */
export const changeLoft = (file: EcadFile, id: string, lofted: Lofted): EcadFile =>
  changeSome(file, [id], (step) => {
    if (step.kind !== "loft") return step;
    const { name, description, group } = step;
    return loftFrom(
      { id, name, ...(description && { description }), ...(group && { group }) },
      lofted,
    );
  });

// Combines

/** What there is to choose about one. */
export type Combined = Pick<Combine, "part" | "operation" | "others" | "keep" | "keep_lines">;

/** The file leaves out what makes no difference, like the Python API does. */
const combineFrom = (
  step: Pick<Combine, "id" | "name" | "description" | "group">,
  { keep, keep_lines, ...chosen }: Combined,
): Combine => ({
  ...step,
  kind: "combine",
  ...chosen,
  ...(keep && { keep }),
  ...(keep_lines && chosen.operation === "join" && { keep_lines }),
});

/** Adds a step that uses whole parts on another one, at the end of a document's steps. */
export const addCombine = (
  file: EcadFile,
  documentId: string,
  { name, ...chosen }: { name: string } & Combined,
): EcadFile =>
  addStep(file, documentId, combineFrom({ id: newId(file, "step", name), name }, chosen));

/** Changes the names of what a combine brought, after it was changed or taken out. */
export function letNamesFollow(
  document: EcadDocument,
  was: Combine,
  now: Combine | undefined,
  order = document.steps.map(({ id }) => id),
): EcadDocument {
  const { own, follow, inStep } = namesAfter(document, was, now);
  const change = <Data>(data: Data, by: (name: string) => string) =>
    mapText(data, (text, field) => {
      const name = GEOMETRY.has(field) ? by(text) : text;
      return name === text ? text : inOrder(name, order);
    });
  const place = document.steps.findIndex(({ id }) => id === was.id);
  return {
    ...document,
    steps: document.steps.map((step, index) => (index > place ? change(step, inStep) : step)),
    joints: document.joints.map((joint) =>
      joint.parts.some((part) => own.has(part)) ? joint : change(joint, follow),
    ),
  };
}

/** Changes everything that was chosen. The places in the file have to be where the parts are, as
 * those that aren't used up any more are put where they are now. */
export function changeCombine(file: EcadFile, id: string, chosen: Combined): EcadFile {
  const next = changeSteps(file, (steps) => {
    const index = steps.findIndex((step) => step.id === id);
    const step = steps[index];
    if (step?.kind !== "combine") return steps;
    const { name, description, group } = step;
    const same = { id, name, ...(description && { description }), ...(group && { group }) };
    return steps.with(index, combineFrom(same, chosen));
  });
  return {
    ...next,
    documents: next.documents.map((document, index) => {
      const before = file.documents[index]!;
      if (document === before) return document;
      const [was, now] = [before, document].map(({ steps }) => steps.find((it) => it.id === id));
      if (was?.kind !== "combine" || now?.kind !== "combine") return document;
      const { steps, joints } = letNamesFollow(before, was, now, allSteps(file, before));
      const renamed = steps.map((step) => (step.id === id ? now : step));
      return bringBack(before, { ...document, steps: renamed, joints });
    }),
  };
}

// Fillets and chamfers

/** What there is to choose about a fillet or a chamfer: the edges that get each size. */
export type Rounds = Pick<Fillet, "kind" | "groups"> | Pick<Chamfer, "kind" | "groups">;

/** Adds a fillet or a chamfer at the end of a document's steps. */
export function addRounds(
  file: EcadFile,
  documentId: string,
  { name, part, ...rounds }: { name: string; part: string } & Rounds,
): EcadFile {
  const id = newId(file, "step", name);
  return addStep(file, documentId, { id, name, part, ...rounds });
}

/** Changes the edges and sizes of a fillet or a chamfer. */
export const changeRounds = (file: EcadFile, id: string, rounds: Rounds): EcadFile =>
  changeSteps(file, (steps) =>
    steps.map((step) => {
      if (step.id !== id) return step;
      if (step.kind === "fillet" && rounds.kind === "fillet") return { ...step, ...rounds };
      if (step.kind === "chamfer" && rounds.kind === "chamfer") return { ...step, ...rounds };
      return step;
    }),
  );

// Shells

/** What there is to choose about a shell. What is empty isn't in the file. */
export interface Hollow {
  thickness: Size;
  /** The faces that are taken away. */
  open: string[];
  /** Faces with walls of another thickness. */
  walls: { faces: string[]; thickness: Size }[];
  isOutward: boolean;
}

const isAny = <Item>(items: Item[]): items is [Item, ...Item[]] => items.length > 0;

function toShell({ thickness, open, walls, isOutward }: Hollow) {
  const others = walls.flatMap(({ faces, thickness: own }) =>
    isAny(faces) ? [{ faces, thickness: own }] : [],
  );
  return {
    thickness,
    ...(isAny(open) && { open }),
    ...(isAny(others) && { walls: others }),
    ...(isOutward && { outward: true }),
  };
}

/** Adds a shell at the end of a document's steps. */
export function addShell(
  file: EcadFile,
  documentId: string,
  { name, part, ...hollow }: { name: string; part: string } & Hollow,
): EcadFile {
  const id = newId(file, "step", name);
  return addStep(file, documentId, { id, name, kind: "shell", part, ...toShell(hollow) });
}

export const changeShell = (file: EcadFile, id: string, hollow: Hollow): EcadFile =>
  changeSteps(file, (steps) =>
    steps.map((step) => {
      if (step.id !== id || step.kind !== "shell") return step;
      const { open: _open, walls: _walls, outward: _outward, ...rest } = step;
      return { ...rest, ...toShell(hollow) };
    }),
  );

// Threads

/** What there is to choose about a thread. What isn't chosen isn't in the file. */
export type Threading = Pick<Thread, "face" | "size" | "pitch" | "reach" | "left_handed">;

/** Adds a thread at the end of a document's steps. */
export function addThread(
  file: EcadFile,
  documentId: string,
  { name, part, ...threading }: { name: string; part: string } & Threading,
): EcadFile {
  const id = newId(file, "step", name);
  return addStep(file, documentId, { id, name, kind: "thread", part, ...threading });
}

export const changeThread = (file: EcadFile, id: string, threading: Threading): EcadFile =>
  changeSteps(file, (steps) =>
    steps.map((step) => {
      if (step.id !== id || step.kind !== "thread") return step;
      const { size: _size, pitch: _pitch, reach: _reach, left_handed: _hand, ...rest } = step;
      return { ...rest, ...threading };
    }),
  );

/** The areas that a step takes of a sketch, if it names them. */
export const areasFrom = (step: Step, sketch: string): Area[] | undefined =>
  step.kind === "loft"
    ? outlinesOf(step).find((each) => each.sketch === sketch)?.areas
    : isFromSketch(step) && step.sketch === sketch
      ? step.areas
      : undefined;

/** The step with these areas of a sketch, in place of those that it took. */
function withAreas(step: Step, sketch: string, areas: NonNullable<Extrude["areas"]>): Step {
  if (isFromSketch(step)) return step.sketch === sketch ? { ...step, areas } : step;
  if (step.kind !== "loft") return step;
  const [first, second, ...others] = step.sections;
  const change = (section: LoftSection): LoftSection =>
    section.kind === "outline" && section.sketch === sketch ? { ...section, areas } : section;
  return { ...step, sections: [change(first), change(second), ...others.map(change)] };
}

/** Lets a step take these areas of a sketch, each by the shapes around it. */
function pickAreas(file: EcadFile, id: string, sketch: string, picks: string[][]): EcadFile {
  const areas = toAreas(picks);
  return areas ? changeSome(file, [id], (step) => withAreas(step, sketch, areas)) : file;
}

/**
 * Puts in what the engine made of a sketch without a piece of a line. `picks` are the steps whose
 * areas go by other names now, with all the areas they take. `Sketch.trim` in Python does the same.
 */
export const putTrimmed = (
  file: EcadFile,
  sketch: Sketch,
  picks: Record<string, string[][]>,
): EcadFile => {
  let next = changeSketch(file, sketch.id, () => sketch);
  for (const [step, areas] of Object.entries(picks)) next = pickAreas(next, step, sketch.id, areas);
  return next;
};

// Two points that become one

/**
 * Finds a point of a sketch in names: `outline/p1`, and the edge that it makes, such as `plate/p1`, or
 * `vase/p1(s2)` on a loft. Copies have another step in front: `plate-2/plate/p1`.
 */
function namedAfter(document: EcadDocument, sketch: string, point: string) {
  const makers = [sketch];
  const lofted: string[] = [];
  for (const step of document.steps) {
    if (step.kind === "loft") {
      for (const section of outlinesOf(step))
        if (section.sketch === sketch)
          lofted.push(String.raw`${step.id}/${point}(?=\(${section.id}[-)])`);
    } else if (isFromSketch(step) && step.sketch === sketch) makers.push(step.id);
  }
  const names = [`(?:${makers.join("|")})/${point}(?![a-z0-9-])`, ...lofted];
  return new RegExp(`(?<![a-z0-9-])(?:${names.join("|")})`, "g");
}

const startsAt = (step: Step, sketch: string, point: string) =>
  step.kind === "array" &&
  step.shape.kind === "points" &&
  step.shape.sketch === sketch &&
  step.shape.first === point;

/** The matches of a loft that are at a point of this sketch. */
const matchedAt = (step: Step, sketch: string, point: string) => {
  if (step.kind !== "loft") return () => false;
  const ours = new Set(outlinesOf(step).flatMap((it) => (it.sketch === sketch ? [it.id] : [])));
  return ({ section, item }: { section: string; item: string }) =>
    ours.has(section) && item === point;
};

/** Whether something outside of a sketch goes by one of its points, like `renaming.uses_point`. */
export function usesPoint(file: EcadFile, document: EcadDocument, sketch: string, point: string) {
  const name = namedAfter(document, sketch, point);
  let isUsed = false;
  mapText(file.documents, (text, field) => {
    if (GEOMETRY.has(field) && text.search(name) >= 0) isUsed = true;
    return text;
  });
  return (
    isUsed ||
    document.steps.some(
      (step) =>
        startsAt(step, sketch, point) ||
        (step.kind === "loft" &&
          step.matches?.some(({ places }) => places.some(matchedAt(step, sketch, point)))),
    )
  );
}

/** Without an edge that is in it twice. The first one says the size. */
function once<Blend extends Fillet | Chamfer>(blend: Blend): Blend {
  const seen = new Set<string>();
  const groups = blend.groups.map((group) => ({
    ...group,
    edges: group.edges.filter((edge) => !seen.has(edge) && seen.add(edge)),
  }));
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The first edge always stays.
  return { ...blend, groups: groups.filter(({ edges }) => edges.length) };
}

/**
 * Lets everything that goes by one point of a sketch go by another, as the two are one now. The same
 * as `renaming.follow_point`.
 */
export function followPoint(
  file: EcadFile,
  document: EcadDocument,
  sketch: string,
  gone: string,
  kept: string,
): EcadFile {
  const name = namedAfter(document, sketch, gone);
  const homes = homesOf(file);
  const documents = file.documents.map((each) => {
    const steps = allSteps(file, each, homes);
    const follow = <Data>(data: Data) =>
      mapText(data, (text, field) => {
        if (!GEOMETRY.has(field)) return text;
        const now = text.replace(name, (found) => found.slice(0, -gone.length) + kept);
        return now === text ? text : inOrder(now, steps);
      });
    return {
      ...each,
      steps: each.steps.map((step): Step => {
        const next = follow(step);
        if (next !== step && (next.kind === "fillet" || next.kind === "chamfer")) return once(next);
        if (next.kind === "array" && next.shape.kind === "points" && startsAt(next, sketch, gone))
          return { ...next, shape: { ...next.shape, first: kept } };
        if (next.kind !== "loft" || !next.matches) return next;
        const isThere = matchedAt(next, sketch, gone);
        const matches = next.matches.map((match) => ({
          ...match,
          places: match.places.map((it) => (isThere(it) ? { ...it, item: kept } : it)),
        }));
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- As many as there were.
        return { ...next, matches } as Loft;
      }),
      joints: follow(each.joints),
    };
  });
  return { ...file, documents };
}

/** Puts in what the engine made of a sketch with one point in place of two ends. */
export function putJoined(file: EcadFile, sketch: Sketch, gone: string, kept: string): EcadFile {
  const document = file.documents.find(({ steps }) => steps.some(({ id }) => id === sketch.id));
  if (!document) return file;
  return changeSketch(followPoint(file, document, sketch.id, gone, kept), sketch.id, () => sketch);
}

/** Changes the names of the areas that other steps take of a sketch, after its lines were changed. */
export const followAreas = (
  file: EcadFile,
  sketch: string,
  follow: (around: string[]) => string[],
): EcadFile =>
  changeSteps(file, (steps) =>
    steps.some((step) => areasFrom(step, sketch))
      ? steps.map((step) => {
          const areas = toAreas(areasFrom(step, sketch)?.map(({ around }) => follow(around)) ?? []);
          return areas ? withAreas(step, sketch, areas) : step;
        })
      : steps,
  );

/** Two halves of what was one line, or the line that is left of two and the one that went into it. */
export type Remade = { split: [string, string]; cut?: Cut } | { joined: [string, string] };

const piecesOf = (step: Step | undefined) =>
  step?.kind === "sweep" && step.path.kind === "along"
    ? step.path.items
    : step?.kind === "array" && step.shape.kind === "curve"
      ? step.shape.path
      : [];

/** The new point between two halves, and how much of the length the first one has. */
interface Cut {
  point: string;
  part: number;
}

const rounded = (along: number) => Math.round(along * 1e6) / 1e6;

/** Keeps the matches of lofts on a line where they are, once that is in two. As `Sketch.split` does. */
export const followMatches = (
  file: EcadFile,
  sketch: string,
  [first, second]: [string, string],
  { point, part }: Cut,
): EcadFile =>
  changeSteps(file, (steps) =>
    steps.map((step) => {
      if (step.kind !== "loft" || !step.matches) return step;
      const ours = new Set(
        outlinesOf(step).flatMap((each) => (each.sketch === sketch ? [each.id] : [])),
      );
      const isOnIt = ({ section, item, along }: Match["places"][number]) =>
        ours.has(section) && item === first && along !== undefined;
      if (!step.matches.some(({ places }) => places.some(isOnIt))) return step;
      const follow = (place: Match["places"][number]): Match["places"][number] => {
        const { section, along = 0 } = place;
        if (!isOnIt(place)) return place;
        if (Math.abs(along - part) < 1e-6) return { section, item: point };
        return along < part
          ? { ...place, along: rounded(along / part) }
          : { section, item: second, along: rounded((along - part) / (1 - part)) };
      };
      const matches = step.matches.map(({ places: [one, other], ...match }) => ({
        ...match,
        places: [follow(one), follow(other)] satisfies Match["places"],
      }));
      return isAny(matches) ? { ...step, matches } : step;
    }),
  );

/** Lets sweeps and arrays go on along lines of a sketch that were split or joined. `Sketch.split` does the same. */
export function followPaths(file: EcadFile, sketch: string, remade: Remade): EcadFile {
  const [a, b] = "split" in remade ? remade.split : remade.joined;
  const [first, second] = [`${sketch}/${a}`, `${sketch}/${b}`];
  let next = file;
  for (const home of file.documents)
    for (const { id } of home.steps) {
      // Each one can take an id, so the next has to look at the file with that.
      const document = next.documents.find((it) => it.id === home.id)!;
      const items = piecesOf(document.steps.find((it) => it.id === id));
      const has = (on: string) => items.some((item) => item.on === on);
      if (!has("split" in remade ? first : second)) continue;
      const now =
        "split" in remade
          ? items.flatMap((item) =>
              item.on === first
                ? [item, { id: newWidthId(next, document, [], "s"), on: second }]
                : [item],
            )
          : has(first)
            ? items.filter(({ on }) => on !== second)
            : items.map((item) => (item.on === second ? { ...item, on: first } : item));
      const [start, ...others] = now;
      if (!start) continue;
      next = changeSome(next, [id], (step) => {
        if (step.kind === "sweep" && step.path.kind === "along")
          return { ...step, path: { ...step.path, items: [start, ...others] } };
        if (step.kind === "array" && step.shape.kind === "curve")
          return { ...step, shape: { ...step.shape, path: [start, ...others] } };
        return step;
      });
    }
  return next;
}

/** Changes some steps. What isn't different afterwards stays the same object. */
const changeSome = (file: EcadFile, ids: string[], change: (step: Step) => Step): EcadFile =>
  changeSteps(file, (steps) =>
    steps.some(({ id }) => ids.includes(id))
      ? steps.map((step) => (ids.includes(step.id) ? change(step) : step))
      : steps,
  );

/**
 * Another name and description. An empty name keeps the old one, and so does leaving out the
 * description. An empty description takes it away.
 */
function reword<Thing extends { name: string; description?: string }>(
  thing: Thing,
  name: string,
  description?: string,
): Thing {
  const next: Thing = { ...thing, name: name || thing.name };
  if (description) next.description = description;
  else if (description === "") delete next.description;
  return next;
}

export const renameStep = (
  file: EcadFile,
  id: string,
  name: string,
  description?: string,
): EcadFile => changeSome(file, [id], (step) => reword(step, name, description));

export const renamePart = (
  file: EcadFile,
  id: string,
  name: string,
  description?: string,
): EcadFile => ({
  ...file,
  documents: file.documents.map((document) =>
    document.parts.some((part) => part.id === id)
      ? {
          ...document,
          parts: document.parts.map((part) =>
            part.id === id ? reword(part, name, description) : part,
          ),
        }
      : document,
  ),
});

/** Puts steps in the group of this name, or takes them out of theirs. */
export const groupSteps = (file: EcadFile, ids: string[], group: string | undefined): EcadFile =>
  changeSome(file, ids, (step) => {
    const { group: _, ...rest } = step;
    return group === undefined ? rest : { ...rest, group };
  });

export const removeStep = (file: EcadFile, id: string): EcadFile =>
  changeSteps(file, (steps) =>
    steps.some((step) => step.id === id) ? steps.filter((step) => step.id !== id) : steps,
  );

// Joints

const changeJoints = (
  file: EcadFile,
  documentId: string,
  change: (joints: Joint[]) => Joint[],
): EcadFile => ({
  ...file,
  documents: file.documents.map((document) =>
    document.id === documentId ? { ...document, joints: change(document.joints) } : document,
  ),
});

/** Adds a joint at the end, or puts it in the place of the one with its id. */
export const putJoint = (file: EcadFile, documentId: string, joint: Joint): EcadFile =>
  changeJoints(file, documentId, (joints) =>
    joints.some(({ id }) => id === joint.id)
      ? joints.map((each) => (each.id === joint.id ? joint : each))
      : [...joints, joint],
  );

export const renameJoint = (
  file: EcadFile,
  documentId: string,
  id: string,
  name: string,
  description?: string,
) =>
  changeJoints(file, documentId, (joints) =>
    joints.map((joint) => (joint.id === id ? reword(joint, name, description) : joint)),
  );

const changeDocument = (
  file: EcadFile,
  documentId: string,
  change: (document: EcadDocument) => EcadDocument,
): EcadFile => ({
  ...file,
  documents: file.documents.map((each) => (each.id === documentId ? change(each) : each)),
});

/** Adds a rigid group at the end, or puts it in the place of the one with its id. */
export const putRigidGroup = (file: EcadFile, documentId: string, group: RigidGroup) =>
  changeDocument(file, documentId, (document) => {
    const groups = document.rigid_groups ?? [];
    const isThere = groups.some(({ id }) => id === group.id);
    const next = isThere
      ? groups.map((each) => (each.id === group.id ? group : each))
      : [...groups, group];
    return { ...document, rigid_groups: next };
  });

export const renameRigidGroup = (
  file: EcadFile,
  documentId: string,
  id: string,
  name: string,
  description?: string,
) =>
  changeDocument(file, documentId, (document) => ({
    ...document,
    rigid_groups: document.rigid_groups?.map((each) =>
      each.id === id ? reword(each, name, description) : each,
    ),
  }));

/** Says whether these parts stay when joints move the others, as `Part.grounded` does in Python. */
export const setGrounded = (file: EcadFile, documentId: string, ids: string[], isOn: boolean) =>
  changeDocument(file, documentId, (document) => {
    const isSaid = document.parts.some((part) => part.grounded && !ids.includes(part.id));
    const parts = document.parts.map((part, index) => {
      if (!ids.includes(part.id)) return part;
      const { grounded: _, ...rest } = part;
      if (isOn) return { ...rest, grounded: true };
      // The first one stays unless something says that it doesn't.
      const isWhole = [...usedUp(document).values()].some((step) => step.part === part.id);
      return (index === 0 && !isSaid) || isWhole ? { ...rest, grounded: false } : rest;
    });
    return { ...document, parts };
  });

// Cameras

/** Everything about a camera but its name. */
export type CameraView = Omit<Camera, "id" | "name">;

const camerasOf = (document: EcadDocument) => document.cameras ?? [];

/** Adds a camera at the end. */
export const addCamera = (file: EcadFile, documentId: string, name: string, view: CameraView) =>
  changeDocument(file, documentId, (document) => {
    const camera = { id: newId(file, "camera", name), name, ...view };
    return { ...document, cameras: [...camerasOf(document), camera] };
  });

const changeCameraIn = (
  file: EcadFile,
  documentId: string,
  id: string,
  change: (camera: Camera) => Camera[],
) =>
  changeDocument(file, documentId, ({ cameras = [], ...document }) => {
    const next = cameras.flatMap((each) => (each.id === id ? change(each) : each));
    return next.length ? { ...document, cameras: next } : document;
  });

/** Gives a camera another view. Its name stays. */
export const changeCamera = (file: EcadFile, documentId: string, id: string, view: CameraView) =>
  changeCameraIn(file, documentId, id, ({ name }) => [{ id, name, ...view }]);

/** An empty name leaves it as it was. */
export const renameCamera = (file: EcadFile, documentId: string, id: string, name: string) =>
  changeCameraIn(file, documentId, id, (camera) => [{ ...camera, name: name || camera.name }]);

/** Puts a copy right after it. */
export const duplicateCamera = (file: EcadFile, documentId: string, id: string) =>
  changeCameraIn(file, documentId, id, (camera) => {
    const name = `${camera.name} copy`;
    return [camera, { ...camera, id: newId(file, "camera", name), name }];
  });

export const removeCamera = (file: EcadFile, documentId: string, id: string) =>
  changeCameraIn(file, documentId, id, () => []);

// Planes

/** Reference geometry: a step that makes something to build on or measure from, and nothing solid. */
export type Marker = PlaneStep | AxisStep | PointStep | UcsStep;

export const isMarker = (step: Step | undefined): step is Marker =>
  step !== undefined && "place" in step;

/** Whether this plane leans from a line of a sketch, and so counts from its start. */
export const leansOn = (step: Step, line: string) =>
  step.kind === "plane" && step.place.kind === "lean" && step.place.on === line;

/** Whether a plane, axis, point or UCS uses the middle of this line. */
export function goesByMiddle(step: Step, line: string) {
  const isIn = (data: unknown): boolean => {
    if (typeof data !== "object" || data === null) return false;
    if ("kind" in data && "on" in data && data.kind === "middle" && data.on === line) return true;
    return Object.values(data).some(isIn);
  };
  return isMarker(step) && isIn(step.place);
}

/** The file leaves out what is 0, off or not there, like the Python API does. */
export function tidyPlace<Place extends object>(place: Place): Place {
  const fields = Object.entries(place).filter(([, value]) =>
    Array.isArray(value)
      ? value.some((each) => each !== 0)
      : value !== undefined && value !== 0 && value !== false,
  );
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Those can all be left out.
  return Object.fromEntries(fields) as Place;
}

/** Adds a plane, axis, point or UCS at the end of a document's steps. */
export function addMarker(
  file: EcadFile,
  documentId: string,
  { name, part, kind, place }: Placing & { name: string; part?: string },
): EcadFile {
  const id = newId(file, "step", name);
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- Its kind goes with its place.
  const step = { id, name, kind, ...(part && { part }), place: tidyPlace(place) } as Marker;
  return addStep(file, documentId, step);
}

/** What is made, and where it goes. */
export type Placing = Marker extends infer Each
  ? Each extends Marker
    ? Pick<Each, "kind" | "place">
    : never
  : never;

/** Puts one somewhere else. */
export const changeMarker = (file: EcadFile, id: string, place: Marker["place"]): EcadFile =>
  changeSteps(file, (steps) => {
    const index = steps.findIndex((step) => step.id === id);
    const step = steps[index];
    if (!isMarker(step)) return steps;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The place is for this kind.
    return steps.with(index, { ...step, place: tidyPlace(place) } as Marker);
  });

/** Every text in some data, with the field it is in. */
export function textsIn(data: object) {
  const texts: { text: string; field: string }[] = [];
  mapText(data, (text, field) => {
    texts.push({ text, field });
    return text;
  });
  return texts;
}

/** The names of all that something is measured from. */
export const namesIn = (data: object) =>
  textsIn(data).flatMap(({ text, field }) => (GEOMETRY.has(field) ? [text] : []));

/** The ids of the steps in the name of a face, edge or line. */
export const stepsNamedIn = (name: string) => [...name.matchAll(STEP_IN_NAME)].map(([id]) => id);

/** Puts parts in other places, all in one go. One without a place goes where it was drawn. */
export const placeParts = (file: EcadFile, places: Places): EcadFile => ({
  ...file,
  documents: file.documents.map((document) => {
    return document.parts.some(({ id }) => id in places) ? placedIn(document, places) : document;
  }),
});

// Variables

/** Plain numbers are kept as numbers, and anything else as a formula. */
export function toSize(typed: string): Size {
  const text = typed.trim();
  const isNumber = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/.test(text);
  return isNumber && Number.isFinite(Number(text)) ? Number(text) : text;
}

/** Where a variable is now. By name if it was replaced by a newer version of itself. */
export function indexOfVariable(variables: Variable[], variable: Variable) {
  const index = variables.indexOf(variable);
  return index < 0 ? variables.findIndex(({ name }) => name === variable.name) : index;
}

/** What is wrong with a variable's name, or nothing. `current` is the variable that has it now. */
export function nameProblem(variables: Variable[], typed: string, current?: Variable) {
  const name = typed.trim();
  if (!name) return "Type a name.";
  if (!/^[a-z_]\w*$/i.test(name)) return "Use letters, digits and _, and don't start with a digit.";
  if (RESERVED.has(name)) return "Formulas already use this name. Pick another.";
  const own = current && indexOfVariable(variables, current);
  if (variables.some((variable, index) => index !== own && variable.name === name))
    return `There's already a variable called ${name}.`;
  return undefined;
}

export const valueProblem = (typed: string) =>
  typed.trim()
    ? typed.endsWith(UNCLEAR)
      ? WHY_UNCLEAR
      : undefined
    : "Type a number or a formula.";

/** The file leaves out a description that says nothing. */
function tidy(variable: Variable): Variable {
  const { description, ...rest } = variable;
  return description ? variable : rest;
}

export const addVariable = (file: EcadFile, variable: Variable): EcadFile => ({
  ...file,
  variables: [...file.variables, tidy(variable)],
});

/** Makes the formulas in part of a file use the new name of a variable. */
export const renameInFormulas = <Data>(data: Data, old: string, name: string) =>
  mapText(data, (text, field) =>
    SIZES.has(field)
      ? text.replace(FORMULA_PART, (part, used) => (used === old ? name : part))
      : text,
  );

/**
 * The old and new names of the variables that were renamed between two versions. A change made here
 * only has another name in the same place. Something else can have removed one and added another, so
 * then the formulas have to show it: all that used the old name use the new one now.
 */
export function renamedVariables(
  was: EcadFile,
  now: EcadFile,
  isMadeHere: boolean,
): [string, string][] {
  const [before, after] = [was.variables, now.variables];
  if (before === after || before.length !== after.length) return [];
  const [old, names] = [before, after].map((list) => new Set(list.map(({ name }) => name)));
  return before.flatMap((variable, index): [string, string][] => {
    const next = after[index]!;
    if (variable.name === "pi" || names!.has(variable.name) || old!.has(next.name)) return [];
    const uses = countUses(was, variable.name);
    const isRenamed =
      (isMadeHere && isSame({ ...variable, name: next.name }, next)) ||
      (uses > 0 && !countUses(now, variable.name) && countUses(now, next.name) === uses);
    return isRenamed ? [[variable.name, next.name]] : [];
  });
}

/** Changes one variable of this file. Formulas anywhere in the file follow a new name. */
export function changeVariable(
  file: EcadFile,
  variable: Variable,
  next: Partial<Variable>,
): EcadFile {
  const index = indexOfVariable(file.variables, variable);
  const before = file.variables[index];
  if (!before) return file;
  const changed = tidy({ ...before, ...next });
  const variables = file.variables.with(index, changed);
  const old = before.name;
  // Formulas keep the old name if it still means something: the number pi, or another
  // variable with the same name, which is a problem that renaming one of them solves.
  const stays = old === "pi" || variables.some(({ name }) => name === old);
  const renamed = { ...file, variables };
  return stays ? renamed : renameInFormulas(renamed, old, changed.name);
}

export function removeVariable(file: EcadFile, variable: Variable): EcadFile {
  const index = indexOfVariable(file.variables, variable);
  if (index < 0) return file;
  return { ...file, variables: file.variables.toSpliced(index, 1) };
}

/** How many sizes in the file need a variable that isn't there any more. */
export function countMissing(file: EcadFile, name: string) {
  if (name === "pi" || file.variables.some((variable) => variable.name === name)) return 0;
  return countUses(file, name);
}

/** How many sizes in the file, or in part of it, use a variable. */
const countUses = (data: object, name: string) => usedBy(data).get(name) ?? 0;

/** Every name that sizes in here use, and how many do. */
function countNames(data: object) {
  const counts = new Map<string, number>();
  mapText(data, (text, field) => {
    const names = SIZES.has(field) ? [...text.matchAll(FORMULA_PART)].map(([, used]) => used) : [];
    for (const name of new Set(names)) if (name) counts.set(name, (counts.get(name) ?? 0) + 1);
    return text;
  });
  return counts;
}

/** Going through a long file takes a while, and a change leaves nearly all of it as it was. */
const counted = new WeakMap<object, ReturnType<typeof countNames>>();
function usedBy(data: object) {
  const known = counted.get(data) ?? countNames(data);
  counted.set(data, known);
  return known;
}

/** What uses a variable, by name: other variables, and the steps and joints of every document. */
export function usesOf(file: EcadFile, name: string): { name: string; count: number }[] {
  const { variables, documents } = file;
  const things = [...variables, ...documents.flatMap(({ steps, joints }) => [...steps, ...joints])];
  return things.flatMap((thing) => {
    const count = countUses(thing, name);
    return count ? [{ name: thing.name, count }] : [];
  });
}

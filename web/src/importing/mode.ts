import { isBlending, useBlend, whyNotBesideBlend } from "@/blend/state";
import { isLofting, useLoft, whyNotBesideLoft } from "@/loft/state";
import { isArraying, useArray, whyNotBesideArray } from "@/array/state";
import { isMirroring, useMirroring, whyNotBesideMirror } from "@/mirror/state";
import { isShelling, useShell, whyNotBesideShell } from "@/shell/state";
import { isThreading, useThread, whyNotBesideThread } from "@/thread/state";
import { isCombining, useCombine, whyNotBesideCombine } from "@/combining/state";
import { isDeleting, useDeleting, whyNotBesideDeleting } from "@/deleting/state";
import { useExport } from "@/export/state";
import { isExtruding, useExtrude, whyNotBesideExtrude } from "@/extrude/state";
import type { EcadDocument, Import, Mesh } from "@/format";
import { isDrilling, useHole, whyNotBesideHole } from "@/hole/state";
import { isQuick, useQuick, whyNotBesideQuick } from "@/quick/state";
import { isJointing, useJoint, whyNotBesideJoint } from "@/joint/state";
import { isGrouping, useGrouping } from "@/grouping/state";
import { cancelPickAgain, usePickAgain } from "@/model/pickAgain";
import { useDuplicate } from "@/duplicating/state";
import { useInsert } from "@/inserting/state";
import { isPlacing, usePlane, whyNotBesidePlacing } from "@/plane/state";
import { isSectioning, useSection, whyNotBesideSection } from "@/section/state";
import { askToSave } from "@/state/askToSave";
import { isDraft } from "@/server/drafts";
import { inFolder } from "@/server/inFolder";
import { useServer } from "@/server/store";
import { stopPicking } from "@/sketch/mode";
import { bringIn } from "@/sketch/bringing/bringing";
import { useSketch } from "@/sketch/state";
import { calledOnCopies, makersIn } from "@/state/copies";
import { matchSolids, namesIn } from "@/state/edits";
import {
  addImports,
  addMesh,
  currentDocument,
  openFile,
  updateImports,
  updateMeshes,
  useFile,
  whyNoDocument,
} from "@/state/file";
import { LARGEST, type Linework, SMALLEST, UNITS } from "@/state/linework";
import { hasDraft, say, useWindow } from "@/state/window";

import { type Draft, type Found, isImporting, type MeshUnit, useImport } from "./state";

/*
 * Bringing in what another program made: solids from a STEP file, or a mesh from an STL or OBJ file.
 * The server reads the file, keeps it in a folder called `imports` beside ours, and says what is in it.
 * Nothing changes here before OK.
 */

/** Only lines can go into a sketch that is open. */
const [PARTS, DRAWINGS] = [".step,.stp,.stl,.obj", ".dxf,.svg"];
const takes = () => (useSketch.getState().open ? DRAWINGS : `${PARTS},${DRAWINGS}`);
const isDrawing = (called: string) => /\.(?:dxf|svg)$/i.test(called);

const { getState: get, setState: set } = useImport;
const patch = (more: Partial<Draft>) => {
  const { draft } = get();
  if (draft) set({ draft: { ...draft, ...more } });
};

export function whyNotImport() {
  if (whyNoDocument()) return whyNoDocument();
  if (isPlacing()) return whyNotBesidePlacing();
  if (isExtruding()) return whyNotBesideExtrude();
  if (isBlending()) return whyNotBesideBlend();
  if (isLofting()) return whyNotBesideLoft();
  if (isShelling()) return whyNotBesideShell();
  if (isThreading()) return whyNotBesideThread();
  if (isArraying()) return whyNotBesideArray();
  if (isMirroring()) return whyNotBesideMirror();
  if (whyNotBesideCombine()) return whyNotBesideCombine();
  if (isDrilling()) return whyNotBesideHole();
  if (isQuick()) return whyNotBesideQuick();
  if (whyNotBesideJoint()) return whyNotBesideJoint();
  if (isDeleting()) return whyNotBesideDeleting();
  if (isSectioning()) return whyNotBesideSection();
  if (hasDraft()) return "Finish the new variable first.";
  if (usePickAgain.getState().chosen) return "Finish picking the face first.";
  return undefined;
}

export const importsIn = (document: EcadDocument | undefined): Import[] =>
  document?.steps.filter((step) => step.kind === "import") ?? [];

export const meshStepsIn = (document: EcadDocument | undefined): Mesh[] =>
  document?.steps.filter((step) => step.kind === "mesh") ?? [];

/** The steps that this can be a newer version for. A mesh can't take the place of a solid. */
export const replaceableIn = (document: EcadDocument | undefined, { mesh }: Found) =>
  mesh ? meshStepsIn(document) : importsIn(document);

/** `motor` for `motor-3f9a1c2b.step`. It stays when a newer version comes in. */
export const cameAs = (file: string) => file.replace(/-[0-9a-f]{8}\.[a-z]+$/, "");

/** What parts are called when the file has no name for them. */
export const stem = (called: string) =>
  called
    .replace(/(?!^)\.[^.]*$/, "")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ") || "Import";

// Asking the server

async function ask<Answer = Found>(address: string, sent?: File): Promise<Answer | string> {
  try {
    const reply = await fetch(inFolder(address), sent && { method: "POST", body: sent });
    if (!reply.ok) return (await reply.text()) || "The server couldn't read that file.";
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The server says this.
    return (await reply.json()) as Answer;
  } catch {
    return "The file didn't get to the server. Try it again.";
  }
}

const askAbout = (name: string) => ask(`/imports/${encodeURIComponent(name)}`);

const ONLY_MESH = "This part is a mesh, so it needs another STL or OBJ file.";
const ONLY_SOLIDS =
  "This part came from a STEP file, and a mesh can't take its place. Import the mesh as a part of its own.";

/** Counts what was asked, so that only the last answer counts. */
let reads = 0;

async function read(called: string, asking: Promise<Found | string>) {
  reads += 1;
  const mine = reads;
  patch({
    called,
    isReading: true,
    problem: undefined,
    found: undefined,
    compared: undefined,
    picks: {},
  });
  const found = await asking;
  if (mine !== reads || !get().draft) return;
  patch({ isReading: false, ...(typeof found === "string" ? { problem: found } : { found }) });
  const { step } = get().draft ?? {};
  if (typeof found !== "string" && step !== undefined) {
    const wasMesh = meshStepsIn(currentDocument()).some(({ id }) => id === step);
    if (wasMesh !== Boolean(found.mesh))
      patch({ found: undefined, problem: wasMesh ? ONLY_MESH : ONLY_SOLIDS });
    return;
  }
  if (typeof found !== "string" && called) guessReplaced(found);
}

/** A file with the same name as one in use is most likely a newer version of that. */
function guessReplaced(found: Found) {
  const steps = replaceableIn(currentDocument(), found);
  const same = steps.find(({ file }) => cameAs(file) === cameAs(found.name));
  chooseReplaced(same?.file);
}

/** Reads the lines of a DXF or SVG file, and shows them in the open sketch, or in a new one. */
async function readDrawing(file: File) {
  reads += 1;
  const mine = reads;
  // It isn't a newer version of any part.
  set({ draft: { called: file.name, isReading: true, picks: {} } });
  const address = `/drawings?name=${encodeURIComponent(file.name)}`;
  const lines = await ask<Linework>(address, file);
  if (mine !== reads || !get().draft) return;
  if (typeof lines === "string") {
    patch({ isReading: false, problem: lines });
    return;
  }
  set({ draft: undefined });
  bringIn(file.name, lines);
}

/** Reads a file from this computer, and opens the panel if it isn't yet. */
export async function putImport(file: File) {
  const isLines = isDrawing(file.name);
  if (!isLines && useSketch.getState().open) {
    say("Finish the sketch first. Only the lines of a DXF or SVG file can go into it.");
    return;
  }
  const why = "The file is kept in a folder beside yours, so save the draft first.";
  if (!isLines && isDraft(useServer.getState().name) && !(await askToSave(why))) return;
  if (!get().draft) {
    const problem = whyNotImport();
    if (problem) {
      say(problem);
      return;
    }
    open({});
  }
  if (isLines) {
    await readDrawing(file);
    return;
  }
  await read(file.name, ask(`/imports?name=${encodeURIComponent(file.name)}`, file));
}

/** Lets someone pick a file. Browsers only allow that right after a click or key. */
export function pickImport() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = takes();
  input.addEventListener("change", () => {
    const [file] = input.files ?? [];
    if (file) void putImport(file);
  });
  input.click();
}

// The panel

function open(draft: Partial<Draft>) {
  cancelPickAgain();
  stopPicking();
  useWindow.setState({ draft: undefined });
  set({ draft: { called: "", isReading: false, picks: {}, ...draft } });
}

/** Shows what is in the file that a part came from, to pick another solid or a newer version. */
export function editImport(id: string) {
  const isDrawn = useSketch.getState().open !== undefined;
  const problem = isDrawn ? "Finish the sketch first." : whyNotImport();
  const document = currentDocument();
  const step = [...importsIn(document), ...meshStepsIn(document)].find((each) => each.id === id);
  if (problem || !step) {
    if (problem) say(problem);
    return;
  }
  open({ step: id });
  chooseReplaced(step.file);
  void read("", askAbout(step.file));
}

/** Says which file in use this is a newer version of, or that it is something new. */
export function chooseReplaced(replaces: string | undefined) {
  patch({ replaces, known: undefined, isOldLost: false, picks: {} });
  if (!replaces) return;
  const { step } = get().draft ?? {};
  const meshes = meshStepsIn(currentDocument()).filter(({ file }) => file === replaces);
  if (meshes.length) {
    // Most likely still in the same unit. It has no faces to compare.
    patch({ unit: (meshes.find(({ id }) => id === step) ?? meshes[0])?.unit });
    return;
  }
  void askAbout(replaces).then((before) => {
    if (get().draft?.replaces !== replaces) return;
    patch(
      typeof before === "string"
        ? { isOldLost: true }
        : { known: before.solids.map(({ solid }) => solid) },
    );
  });
}

/** What the server has to compare before this can be done, as it is sent there. */
function toCompare(draft: Draft) {
  const { found, replaces, known } = draft;
  const document = currentDocument();
  if (!found || !replaces || !known || !document) return undefined;
  const { steps, solidOf } = planFor(document, draft);
  const swaps = steps.flatMap(({ id, part, solid: before }) => {
    const now = solidOf.get(id) ?? before;
    if (found.name === replaces && now === before) return [];
    // Copies of the part in other documents have those faces too.
    const file = openFile();
    const copies = file && part !== undefined ? calledOnCopies(file, part, id) : [];
    return [{ document, called: id }, ...copies].flatMap(({ document: home, called }) => {
      const names = [...new Set(namesIn(home))];
      const used = names.filter((name) => makersIn(name).includes(called));
      return used.length ? [{ step: called, before, now, names: used }] : [];
    });
  });
  return swaps.length
    ? JSON.stringify({ before: replaces, now: found.name, steps: swaps })
    : undefined;
}

/** What is being compared right now. */
let comparing: string | undefined;

/** Finds out which names would mean another face, whenever that can be something else. */
async function compare() {
  const { draft } = get();
  const asked = draft && toCompare(draft);
  if (!asked || asked === comparing || asked === draft.compared?.asked) return;
  comparing = asked;
  let compared: Omit<NonNullable<Draft["compared"]>, "asked">;
  try {
    const reply = await fetch(inFolder("/imports/compare"), { method: "POST", body: asked });
    if (!reply.ok) throw new Error(await reply.text());
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- The server says this.
    compared = (await reply.json()) as typeof compared;
  } catch {
    compared = { names: {}, problem: "The two files couldn't be compared. Pick the file again." };
  }
  if (comparing !== asked) return;
  comparing = undefined;
  patch({ compared: { ...compared, asked } });
}

export const chooseUnit = (unit: MeshUnit) => patch({ unit });

export const pickSolid = (step: string, solid: string) => {
  const { [step]: _, ...others } = get().draft?.picks ?? {};
  patch({ picks: solid ? { ...others, [step]: solid } : others });
};

/** What comes of the parts from the file that this replaces. */
export function planFor(document: EcadDocument | undefined, draft: Draft) {
  const { found, replaces, known, picks } = draft;
  const steps = importsIn(document).filter(({ file }) => file === replaces);
  if (!found || !replaces)
    return { steps, solidOf: new Map<string, string>(), lost: [], added: found?.solids ?? [] };
  return { steps, ...matchSolids(steps, { solids: found.solids, known, picks }) };
}

/** How big a mesh is in mm. */
export const sizeIn = (size: [number, number, number], unit: MeshUnit) =>
  size.map((value) => value * UNITS[unit]);

/** With the wrong unit, a part can be so big or small that nothing works on it. */
function sizeProblem(size: [number, number, number], unit: MeshUnit) {
  const most = Math.max(...sizeIn(size, unit));
  if (most > LARGEST) return "That is over 1 km. Pick another unit.";
  return most < SMALLEST ? "That is under 0.1 mm. Pick another unit." : undefined;
}

export function whyNotReady(draft: Draft) {
  if (draft.isReading) return "The file is being read. This can take a moment.";
  if (!draft.found) return "Pick another file.";
  if (draft.found.mesh)
    return draft.unit ? sizeProblem(draft.found.mesh.size, draft.unit) : "Pick the unit first.";
  if (draft.replaces && !draft.known && !draft.isOldLost)
    return "The older file is being read. This can take a moment.";
  const asked = toCompare(draft);
  if (asked && asked !== draft.compared?.asked)
    return "The two files are being compared. This can take a moment.";
  if (asked && draft.compared?.problem) return draft.compared.problem;
  return undefined;
}

/** Whether OK would change something. */
export const isTouched = ({ called, found, picks, unit, step }: Draft) =>
  Boolean((called && found) || Object.keys(picks).length) ||
  meshStepsIn(currentDocument()).some((each) => each.id === step && each.unit !== unit);

export const cancelImport = () => {
  if (isImporting()) set({ draft: undefined });
};

const count = (number: number, one: string) => `${number} ${one}${number === 1 ? "" : "s"}`;

export function finishImport() {
  const { draft } = get();
  const home = currentDocument();
  if (!draft || !home) return;
  const { called, found, replaces, known, picks, compared } = draft;
  const problem = whyNotReady(draft);
  if (problem || !found) {
    say(problem ?? "");
    return;
  }
  if (found.mesh) {
    finishMesh(draft, found.name);
    return;
  }
  const { steps, lost, added } = planFor(home, draft);
  const elsewhere = toCompare(draft) ? compared?.names : undefined;
  set({ draft: undefined });
  if (!replaces) {
    addImports({ file: found.name, called: stem(called), solids: found.solids });
    say(`Imported ${count(added.length, "part")} from ${called}.`);
    return;
  }
  if (!called && !isTouched(draft)) return;
  updateImports({
    from: replaces,
    file: found.name,
    called: stem(called || cameAs(found.name)),
    solids: found.solids,
    known,
    picks,
    elsewhere,
  });
  const kept = steps.length - lost.filter(({ id }) => !picks[id]).length;
  const more = [
    ...(added.length ? [`${count(added.length, "part")} new`] : []),
    ...(kept < steps.length ? [`${steps.length - kept} not in it any more`] : []),
  ];
  say([`Updated ${count(kept, "part")}`, ...more].join(", ") + ".");
}

function finishMesh(draft: Draft, file: string) {
  const { called, replaces, unit, step } = draft;
  if (!unit) return;
  const isChanged = isTouched(draft);
  set({ draft: undefined });
  if (!replaces) {
    addMesh({ file, called: stem(called), unit });
    say(`Imported ${called}.`);
    return;
  }
  if (!isChanged) return;
  updateMeshes({ from: replaces, file, unit, step });
  say(called ? `Updated ${cameAs(replaces)} from ${called}.` : "Changed the size.");
}

// Keeping up

useImport.subscribe(() => void compare());
useServer.subscribe((now, before) => {
  if (now.file !== before.file) void compare();
});
useServer.subscribe((now, before) => {
  if (now.name !== before.name && now.file !== before.file) cancelImport();
});
useFile.subscribe((now, before) => {
  if (now.currentId !== before.currentId) cancelImport();
});

// One tool at a time.
useWindow.subscribe(({ draft }) => {
  if (draft) cancelImport();
});
useSketch.subscribe((now, before) => {
  // Lines can be on their way into the sketch that is open.
  if (now.isPicking && !before.isPicking) cancelImport();
  if (now.open?.id !== before.open?.id) cancelImport();
  if (now.tool && now.tool !== before.tool) cancelImport();
});
usePlane.subscribe(() => {
  if (isPlacing()) cancelImport();
});
useExtrude.subscribe(() => {
  if (isExtruding()) cancelImport();
});
useBlend.subscribe(() => {
  if (isBlending()) cancelImport();
});
useLoft.subscribe(() => {
  if (isLofting()) cancelImport();
});
useShell.subscribe(() => {
  if (isShelling()) cancelImport();
});
useThread.subscribe(() => {
  if (isThreading()) cancelImport();
});
useArray.subscribe(() => {
  if (isArraying()) cancelImport();
});
useMirroring.subscribe(() => {
  if (isMirroring()) cancelImport();
});
useCombine.subscribe(() => {
  if (isCombining()) cancelImport();
});
useHole.subscribe(() => {
  if (isDrilling()) cancelImport();
});
useQuick.subscribe(() => {
  if (isQuick()) cancelImport();
});
useJoint.subscribe(() => {
  if (isJointing()) cancelImport();
});
useGrouping.subscribe(() => {
  if (isGrouping()) cancelImport();
});
useDeleting.subscribe(() => {
  if (isDeleting()) cancelImport();
});
useSection.subscribe(() => {
  if (isSectioning()) cancelImport();
});
useExport.subscribe(({ draft }) => {
  if (draft) cancelImport();
});
usePickAgain.subscribe(({ where }) => {
  if (where) cancelImport();
});
useInsert.subscribe(({ draft }) => {
  if (draft) cancelImport();
});
useDuplicate.subscribe(({ draft }) => {
  if (draft) cancelImport();
});

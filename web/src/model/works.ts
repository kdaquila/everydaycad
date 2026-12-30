import { useSketch } from "@/sketch/state";
import { useServer } from "@/server/store";
import { meshesIn } from "@/state/copies";
import { currentDocument } from "@/state/file";

import table from "../../../engine/src/everydaycad/works.json";
import { type Picked, useSelection } from "./selection";

/*
 * What works on a part that is a mesh. `works.json` in the engine is the one place that says so, with
 * a reason for each no, and Python gives the same ones as its errors.
 */

interface Row {
  id: string;
  commands?: string[];
  formats?: string[];
  /** Whether it works on a mesh, or why not. */
  mesh: boolean | string;
}
const ROWS: Row[] = table.tools;

type RowId = (typeof table.tools)[number]["id"];

/** Every command there is has to be in one of these. */
export const listedCommands = [
  ...ROWS.flatMap(({ commands = [] }) => commands),
  ...table.not_about_parts.commands,
];

/** The meshes of the open file, and copies of them, in any document. */
export function meshesNow() {
  const { file } = useServer.getState();
  return file ? meshesIn(file) : new Set<string>();
}

function nameOf(id: string) {
  const parts = useServer.getState().file?.documents.flatMap((document) => document.parts);
  return parts?.find((part) => part.id === id)?.name ?? id;
}

const said = (id: string, { mesh }: Row) =>
  typeof mesh === "string" ? `"${nameOf(id)}" is a mesh. ${mesh}` : undefined;

/** Why something can't be done with this part, if that is because it is a mesh. */
export function whyNotWith(part: string | undefined, id: RowId): string | undefined {
  const row = ROWS.find((each) => each.id === id);
  return row && part !== undefined && meshesNow().has(part) ? said(part, row) : undefined;
}

/** The same for a kind of file to export these parts to. */
export function whyNotAs(parts: { id: string }[], format: string): string | undefined {
  const row = ROWS.find(({ formats }) => formats?.includes(format));
  const meshes = meshesNow();
  const [first, ...others] = parts.filter(({ id }) => meshes.has(id));
  if (!row || !first || typeof row.mesh !== "string") return undefined;
  if (!others.length) return said(first.id, row);
  const names = [first, ...others].map(({ id }) => `"${nameOf(id)}"`);
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)} are meshes. ${row.mesh}`;
}

/** The part that something selected is about: itself, a spot on it, or the step that brought it in. */
function partOf({ kind, part, name }: Picked) {
  if (kind === "joint" || kind === "rigid_group") return undefined;
  if (kind !== "step") return part;
  const step = currentDocument()?.steps.find(({ id }) => id === name);
  return step?.kind === "mesh" || step?.kind === "insert" ? step.part : undefined;
}

/** Why a command can't be used on what is selected, if that is because it is a mesh. */
export function whyNotSelected(command: string): string | undefined {
  const row = ROWS.find(({ commands }) => commands?.includes(command));
  if (!row || row.mesh === true || useSketch.getState().open) return undefined;
  const { selected } = useSelection.getState();
  if (!selected.length) return undefined;
  const meshes = meshesNow();
  const mesh = selected.map(partOf).find((part) => part !== undefined && meshes.has(part));
  return mesh && `${said(mesh, row)} Click beside it first to use this on something else.`;
}

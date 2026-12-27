import type { Author } from "@/server/messages";

const KINDS = { you: "you", script: "a script", other: "another program" };

function nameOf({ kind, name }: Author) {
  // A script chooses its own name, and could choose this one.
  if (kind === "script" && name && Object.values(KINDS).includes(name.toLowerCase()))
    return `a script called “${name}”`;
  return name || KINDS[kind];
}

/** The people and programs that made a change, as part of a sentence. */
export function whoMade(by: Author[]) {
  const names = [...new Set(by.map(nameOf))];
  if (!names.length) return KINDS.other;
  return [names.slice(0, -1).join(", "), names.at(-1)].filter(Boolean).join(" and ");
}

/** Who made a change, for keeping a list of them. Someone did, even if it isn't known who. */
export const someone = (by: Author[]): Author[] => (by.length ? by : [{ kind: "other" }]);

export const capital = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

const SHOWN = 3;

/** The first few changes, and how many more there are. */
export function sumUp(changes: string[], shown = SHOWN) {
  const left = changes.length - shown;
  const more = left > 0 ? ` And ${left} more ${left === 1 ? "change" : "changes"}.` : "";
  return `${changes.slice(0, shown).join(" ")}${more}`;
}

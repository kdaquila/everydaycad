import { create } from "zustand";

/* What lights up between the panel and the view, besides the one thing that `hover` is about. */

interface Lit {
  /** The edges of the group whose row has the mouse or the keyboard. */
  inPanel: string[];
  /** The edge under the mouse in the view, as the engine calls it. */
  inView?: string;
}

const NONE: string[] = [];
export const useLit = create<Lit>(() => ({ inPanel: NONE }));

/** One row can have the keyboard while the mouse is on another. The last one counts. */
let rows: { edges: string[] }[] = [];

/** Lights up the edges of a row, until what it returns is called. */
export function light(edges: string[]) {
  const row = { edges };
  const show = (now: typeof rows) => {
    rows = now;
    useLit.setState({ inPanel: rows.at(-1)?.edges ?? NONE });
  };
  show([...rows, row]);
  return () => show(rows.filter((each) => each !== row));
}

export const aimAt = (inView: string | undefined) => useLit.setState({ inView });

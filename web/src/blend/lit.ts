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

export const light = (inPanel: string[] = NONE) => useLit.setState({ inPanel });

export const aimAt = (inView: string | undefined) => useLit.setState({ inView });

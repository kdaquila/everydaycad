import { create } from "zustand";

/** A color that is being picked. The view shows it already, and the file gets it at the end. */
export const useTrying = create<{ parts: string[]; color: string | undefined }>(() => ({
  parts: [],
  color: undefined,
}));

export const tryColor = (parts: string[], color: string) => useTrying.setState({ parts, color });

export const stopTrying = () => useTrying.setState({ parts: [], color: undefined });

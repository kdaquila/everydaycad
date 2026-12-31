import { create } from "zustand";

/** The field that needs another name, as the problem says it. Empty when nothing is being picked. */
export const usePickAgain = create<{ where: string }>(() => ({ where: "" }));

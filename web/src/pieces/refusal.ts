import { create } from "zustand";

/** Counts how often Enter was pressed, so that a panel that is still open can say why. */
const useEnters = create(() => ({ count: 0 }));

/** After Enter tried to finish the panel, from inside it or not. */
export const afterEnter = () => useEnters.setState(({ count }) => ({ count: count + 1 }));
export const onEnterTried = (listener: () => void) => useEnters.subscribe(listener);

import { useEffect } from "react";
import { create } from "zustand";

import type { Picked } from "@/model/selection";

/**
 * The plane, axis, point or coordinate system that the mouse is on in the Outline. It lights up in the 3D
 * view, also when it is hidden.
 */
export const usePointed = create<{ pointed?: Picked }>(() => ({}));

export const pointAt = (pointed: Picked | undefined) => {
  if (pointed !== usePointed.getState().pointed) usePointed.setState({ pointed });
};

/** For a row of the list. One that goes away under the mouse never hears that the mouse left. */
export const useForgetPointed = () => useEffect(() => () => pointAt(undefined), []);

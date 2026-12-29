/*
 * What the browser keeps for the person at this computer. None of it is ever in a file. It may be
 * damaged or from another version, so whoever reads it has to use only what makes sense.
 */

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** Nothing if there is nothing, if it is damaged, or if the browser doesn't let us keep things. */
export function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

/** Whether the browser took it. */
export function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

import type { ListName } from "./state";

/** The rows of a list that show now, by their names, from the top. */
export const rowsForTest = (list: ListName) =>
  [...document.querySelectorAll<HTMLElement>(`[data-list=${list}] [data-row]`)].map(
    (row) => [row.querySelector(".truncate")?.textContent ?? "", row] as const,
  );

export const namesForTest = (list: ListName) => rowsForTest(list).map(([name]) => name);

export const findRow = (list: ListName, name: string) =>
  rowsForTest(list).find(([each]) => each === name)?.[1];

export function rowForTest(list: ListName, name: string) {
  const row = findRow(list, name);
  if (!row) throw new Error(`${name} isn't in ${namesForTest(list).join(", ")}`);
  return row;
}

/** Whether a row stands out for something that isn't itself. */
export const isLit = (row: HTMLElement) =>
  row.closest(String.raw`.group\/row`)!.classList.contains("bg-raised");

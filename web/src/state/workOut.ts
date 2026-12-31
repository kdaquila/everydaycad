import { useEffect, useState } from "react";

import type { Quantity } from "@/server/messages";
import { useServer } from "@/server/store";

import { lengthsNow } from "@/units/now";

import { openFile, useVariables } from "./file";

/**
 * What these formulas come to with the variables of the open file, as the engine works them out. An
 * answer is only given for the question it was for, so nothing old is ever shown as if it were new.
 */
export function useWorkedOut(formulas: string[]): (Quantity | undefined)[] {
  const variables = useVariables();
  const connection = useServer((state) => state.connection);
  const [answer, setAnswer] = useState<{ asked: string; results: Quantity[] }>();
  const asked = JSON.stringify([variables, formulas]);
  useEffect(() => {
    let isCurrent = true;
    const [now, texts]: [typeof variables, string[]] = JSON.parse(asked);
    if (texts.length && connection !== "lost")
      void useServer
        .getState()
        .askSketch("work_out", { variables: now.map((each) => ({ ...each })), formulas: texts })
        .then((reply) => {
          if (isCurrent && typeof reply !== "string") setAnswer({ asked, results: reply.results });
        });
    return () => {
      isCurrent = false;
    };
  }, [asked, connection]);
  return formulas.map((_, index) => (answer?.asked === asked ? answer.results[index] : undefined));
}

/** What one formula comes to right now, or why nobody can tell. */
export async function quantityOf(formula: string): Promise<Quantity | string | undefined> {
  const variables = (openFile()?.variables ?? []).map((each) => ({ ...each }));
  const question = { variables, formulas: [formula] };
  const reply = await useServer.getState().askSketch("work_out", question);
  return typeof reply === "string" ? reply : reply.results[0];
}

/** Only the number, or nothing if it can't be worked out. */
export async function workOut(formula: string) {
  const found = await quantityOf(formula);
  return typeof found === "string" ? undefined : found?.value;
}

/** For where only a length can be, so that a plain number is one too: it is in mm. */
export const asLength = (found: Quantity): Quantity =>
  lengthsNow().isInches && !found.length && !found.angle ? { ...found, length: 1 } : found;

/** Such as "40 mm" or "30°", with a length in the unit of the file. A plain number, such as 2 * 3, can be used as either, so it stays one. */
export function inWords({ value, length = 0, angle = 0 }: Quantity) {
  if (value === undefined) return undefined;
  const number = String(Math.round(value * 1000) / 1000 + 0);
  if (angle === 1 && !length) return `${number}°`;
  if (!length || angle) return number;
  const lengths = lengthsNow();
  if (length === 1) return lengths.full(value);
  if (lengths.isInches && length === 2) return `${lengths.area(value)} in²`;
  if (lengths.isInches && length === 3) return `${lengths.volume(value)} in³`;
  return `${number} mm${length === 2 ? "²" : length === 3 ? "³" : `^${length}`}`;
}

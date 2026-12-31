import type { Lengths } from "./lengths";

/*
 * The engine and Python always say sizes in mm. In a file that is in inches, the page says them in
 * inches. What is in quotes is a name or a formula, so that stays.
 */

const NUMBER = String.raw`-?\d+(?:\.\d+)?(?:e[-+]?\d+)?`;
const LIST = String.raw`${NUMBER}(?:, ${NUMBER})*`;
/** Such as "3 mm", "from 3 to 4 mm", "z = 3 to 4 mm", "(3, 4) mm" and "3 x 4 cubic mm". */
const SIZES = new RegExp(
  String.raw`(?<![\w./])(?:\(${LIST}\)|${LIST}(?: (?:to|and|or|by|x|×) ${LIST})*) (?:(square|cubic) )?mm([²³]?)(?![\w²³])`,
  "g",
);

/** What the engine says, with the sizes in it in the unit of the file. */
export function inUnit(text: string, lengths: Lengths): string {
  if (!lengths.isInches || !text.includes("mm")) return text;
  return text
    .split(/("[^"]*")/)
    .map((piece, index) =>
      index % 2
        ? piece
        : piece.replace(SIZES, (all, word: string | undefined, sign: string) => {
            const power = word === "square" || sign === "²" ? 2 : word || sign ? 3 : 1;
            const numbers = all.replace(/ (?:(?:square|cubic) )?mm[²³]?$/, "");
            const shown = numbers.replace(new RegExp(NUMBER, "g"), (number) =>
              power === 1
                ? lengths.said(Number(number))
                : String(Number((Number(number) / 25.4 ** power).toPrecision(4))),
            );
            return `${shown} ${word ? `${word} ` : ""}in${sign}`;
          }),
    )
    .join("");
}

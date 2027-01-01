import type { EcadFile, Material } from "@/format";
import { aboutBuiltIn, familyOf, isBuiltIn, materialName, ownMaterial } from "@/state/materials";

const wordsIn = (text: string) => text.toLowerCase().split(/[\s,-]+/);

/** All that a material can be found by: its name, and what it is like, such as shiny. */
function wordsOf(file: EcadFile, material: Material): string[] {
  const own = ownMaterial(file, material);
  const like = own ? own.base : material;
  const more = isBuiltIn(like) ? `${like} ${aboutBuiltIn(like).words}` : "";
  return wordsIn(`${materialName(file, material)} ${more}`);
}

/** The same, and all of what its family is called, for a list that shows that too. */
export const isFoundWithFamily = (file: EcadFile, material: Material, typed: string) =>
  isFound(file, material, typed, wordsIn(familyOf(material)));

/** Whether a material is what someone looks for. Every word that they typed has to be the start of one of its own. */
export function isFound(file: EcadFile, material: Material, typed: string, more: string[] = []) {
  const words = [...wordsOf(file, material), ...more];
  return wordsIn(typed.trim()).every((each) => words.some((word) => word.startsWith(each)));
}

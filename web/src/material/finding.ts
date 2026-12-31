import type { EcadFile, Material } from "@/format";
import { aboutBuiltIn, isBuiltIn, materialName, ownMaterial } from "@/state/materials";

const wordsIn = (text: string) => text.toLowerCase().split(/[\s,-]+/);

/** All that a material can be found by: its name, and what it is like, such as shiny. */
function wordsOf(file: EcadFile, material: Material): string[] {
  const own = ownMaterial(file, material);
  const like = own ? own.finish : material;
  const more = isBuiltIn(like) ? `${like} ${aboutBuiltIn(like).words}` : "";
  return wordsIn(`${materialName(file, material)} ${more}`);
}

/** Whether a material is what someone looks for. Every word that they typed has to be the start of one of its own. */
export function isFound(file: EcadFile, material: Material, typed: string) {
  const words = wordsOf(file, material);
  return wordsIn(typed.trim()).every((each) => words.some((word) => word.startsWith(each)));
}

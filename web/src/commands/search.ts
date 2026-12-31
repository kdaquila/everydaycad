import { commands } from "./commands";

/** Commands with every typed word in their name, menu, place or other words, the closest names first. */
export function searchCommands(typed: string) {
  const query = typed.trim().toLowerCase();
  const words = query.split(/\s+/);
  const place = (name: string) => {
    const index = name.toLowerCase().indexOf(query);
    return index < 0 ? name.length : index;
  };
  return commands
    .filter(({ name, menu, under = "", where, also = "", isHidden }) => {
      if (isHidden?.()) return false;
      const text = `${menu ?? where ?? ""} ${under} ${name} ${also}`.toLowerCase();
      return words.every((word) => text.includes(word));
    })
    .toSorted((a, b) => place(a.name) - place(b.name));
}

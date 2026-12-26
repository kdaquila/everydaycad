import type { Command } from "@/commands/commands";
import { useFile } from "@/state/file";
import { useWindow } from "@/state/window";
import { isOrthographic, useView } from "@/view/view";

/** Whether a command can be used, kept up to date with everything that decides it. */
export function useCommandState(command: Command) {
  useFile();
  useWindow();
  useView(isOrthographic);
  return { whyNot: command.whyNot?.(), isOn: command.isOn?.() };
}

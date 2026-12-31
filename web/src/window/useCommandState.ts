import { useAreas } from "@/area/state";
import { useCombine } from "@/combining/state";
import { useBlend } from "@/blend/state";
import { useLoft } from "@/loft/state";
import { useArray } from "@/array/state";
import { useShell } from "@/shell/state";
import { useThread } from "@/thread/state";
import { type Command, whyNotRun } from "@/commands/commands";
import { useDeleting } from "@/deleting/state";
import { useDuplicate } from "@/duplicating/state";
import { useExport } from "@/export/state";
import { useExtrude } from "@/extrude/state";
import { useImport } from "@/importing/state";
import { useInsert } from "@/inserting/state";
import { useBringing } from "@/sketch/bringing/state";
import { useEarlier } from "@/hiding/leftOut";
import { useHiding } from "@/hiding/state";
import { useHole } from "@/hole/state";
import { useQuick } from "@/quick/state";
import { useJoint } from "@/joint/state";
import { useMirroring } from "@/mirror/state";
import { useGrouping } from "@/grouping/state";
import { usePickAgain } from "@/model/again";
import { usePreview } from "@/model/preview";
import { useSelection } from "@/model/selection";
import { useMove } from "@/move/state";
import { usePlane } from "@/plane/state";
import { useRender } from "@/render/state";
import { useSection } from "@/section/state";
import { useServer } from "@/server/store";
import { useBuilt } from "@/sketch/built";
import { useRattle } from "@/sketch/rattle";
import { useSketch } from "@/sketch/state";
import { useEditing } from "@/sketch/tools/editing/editing";
import { useFile } from "@/state/file";
import { useWindow } from "@/state/window";
import { useView } from "@/view/view";

/** Asks again whenever a store changes, but only draws again when the answer is different. */
export function useAnswer<Answer>(ask?: () => Answer) {
  const answer = () => ask?.();
  useFile(answer);
  useServer(answer);
  useWindow(answer);
  useSelection(answer);
  usePreview(answer);
  useBuilt(answer);
  useSketch(answer);
  useEditing(answer);
  useRattle(answer);
  usePlane(answer);
  useAreas(answer);
  useExtrude(answer);
  useBlend(answer);
  useShell(answer);
  useThread(answer);
  useArray(answer);
  useMirroring(answer);
  useLoft(answer);
  useCombine(answer);
  useHole(answer);
  useQuick(answer);
  useJoint(answer);
  useGrouping(answer);
  useDeleting(answer);
  usePickAgain(answer);
  useExport(answer);
  useImport(answer);
  useInsert(answer);
  useDuplicate(answer);
  useBringing(answer);
  useSection(answer);
  useHiding(answer);
  useEarlier(answer);
  useMove(answer);
  useRender(answer);
  return useView(answer);
}

/** Whether a command can be used, kept up to date with everything that decides it. */
export function useCommandState(command: Command) {
  return { whyNot: useAnswer(() => whyNotRun(command)), isOn: useAnswer(command.isOn) };
}

import { makePickLook } from "@/model/pickLook";
import { usePreview } from "@/model/preview";
import type { MeetingLine, Thing } from "@/server/messages";
import type { Solids } from "@/server/shapes";

import { fileWith } from "./choices";
import { type Draft, useLoft } from "./state";

/** What is wrong with one outline or point, or with one of the matches. */
export interface Trouble {
  /** Its id in the loft. */
  section?: string;
  match?: string;
  message: string;
  /** What to pick from instead, if a point is lost. */
  choices: Thing[];
}

export const { useLook, saving, problemNow } = makePickLook({
  useDraft: useLoft,
  fileWith,
  troubleOf: ({ at: [field, id], ...said }): Trouble | undefined => {
    if (field === "sections" && id) return { ...said, section: id };
    return field === "matches" && id ? { ...said, match: id } : undefined;
  },
});

const NONE: MeetingLine[] = [];

/** Which corners meet, as the engine found last. An outline can have been taken out since. */
export function meetingIn(
  draft: Draft | undefined,
  { solids, step }: { solids?: Solids; step?: string } = usePreview.getState().preview ?? {},
): MeetingLine[] {
  const lines = step && solids?.lofts?.find(({ id }) => id === step)?.lines;
  if (!draft || !lines) return NONE;
  const places = new Map(draft.sections.map(({ id }, index) => [id, index]));
  return lines.filter(({ places: [one, other] }) => {
    const [a, b] = [places.get(one.section), places.get(other.section)];
    return a !== undefined && b !== undefined && Math.abs(a - b) === 1;
  });
}

export function useMeeting() {
  const draft = useLoft((state) => state.draft);
  return meetingIn(draft, usePreview((state) => state.preview) ?? {});
}

import { useServer } from "@/server/store";
import { capital, whoMade } from "@/state/who";

/** The scripts that have the open file open, or the last one that had for a while after it ended. */
function useScripts() {
  const script = useServer((state) => state.working[state.name ?? ""]);
  return script?.by.length ? script : undefined;
}

/** A soft border around the view. It is a hint: the view under it works as always. */
export function ScriptBorder() {
  const scripts = useScripts();
  if (!scripts) return null;
  return (
    <div
      className={`pointer-events-none absolute inset-0 border-2 ${
        scripts.is_over ? "border-link/30" : "border-link/70"
      }`}
    />
  );
}

/** Says who it is. */
export function ScriptLabel() {
  const scripts = useScripts();
  const now = (scripts?.by.length ?? 0) > 1 ? "are" : "is";
  return (
    // Always here, because screen readers only notice changes to something that already was.
    <p
      aria-live="polite"
      className="mb-1.5 flex w-fit max-w-full rounded-control bg-bar/90 px-2.5 py-1.5 text-link empty:hidden"
    >
      {scripts && (
        <>
          <span className="truncate">{capital(whoMade(scripts.by))}</span>
          <span className="shrink-0 whitespace-pre">
            {` ${scripts.is_over ? "was just" : now} working on this file`}
          </span>
        </>
      )}
    </p>
  );
}

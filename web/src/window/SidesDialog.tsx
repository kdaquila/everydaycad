import { useEffect, useState } from "react";

import { WideDialog } from "@/components/ui/dialog";
import type { Pictures } from "@/server/messages";
import { useServer } from "@/server/store";
import { useWindow } from "@/state/window";
import { Said } from "@/pieces/Said";

type Side = Pictures["sides"][number];

function SideCard({ side: { title, picture, problems, changes } }: { side: Side }) {
  return (
    <section aria-label={title} className="min-w-0 flex-1 basis-72">
      <h3 className="mb-1.5 font-semibold">{title}</h3>
      {picture ? (
        <img src={picture} alt={`The parts in: ${title}`} className="w-full rounded-control" />
      ) : (
        <p className="flex aspect-4/3 items-center justify-center rounded-control bg-well px-3 text-center text-muted">
          There is nothing to draw.
        </p>
      )}
      {problems.map(({ where, message }) => (
        <p key={`${where} ${message}`} className="mt-1.5 text-small text-error-text">
          <Said isAboutFile text={message} />
        </p>
      ))}
      {changes.map((change) => (
        <p key={change} className="mt-1.5 text-small text-muted">
          <Said isAboutFile text={change} />
        </p>
      ))}
    </section>
  );
}

function Sides({ version }: { version: string }) {
  const [answer, setAnswer] = useState<Pictures | null>();
  useEffect(() => {
    let isWanted = true;
    const { showSides } = useServer.getState();
    void showSides(version).then((found) => isWanted && setAnswer(found));
    return () => {
      isWanted = false;
    };
  }, [version]);

  if (answer === undefined) return <p className="text-muted">Drawing the parts…</p>;
  if (!answer) return <p className="text-muted">These versions can&apos;t be shown any more.</p>;
  return (
    <div className="flex flex-wrap gap-3">
      {answer.sides.map((side) => (
        <SideCard key={side.title} side={side} />
      ))}
    </div>
  );
}

/** Two sets of changes can each be fine and still not go together. This is to check that. */
export function SidesDialog() {
  const version = useWindow((state) => state.comparing);
  return (
    <WideDialog
      title="Both versions"
      open={version !== undefined}
      onOpenChange={(isOpen) => !isOpen && useWindow.setState({ comparing: undefined })}
    >
      {version && <Sides key={version} version={version} />}
    </WideDialog>
  );
}

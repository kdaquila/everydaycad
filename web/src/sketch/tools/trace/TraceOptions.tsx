import { Button } from "@/components/ui/button";
import type { Picture } from "@/format";
import { LabelledRow } from "@/pieces/fields";
import { aboveZero, PlainNumber } from "@/pieces/PlainNumber";
import { DEFAULT_FADE, pickPicture, scaled, widened, withPicture } from "@/sketch/pictures";
import { useOpenSketch } from "@/sketch/state";
import { changeSketch } from "@/state/file";

import { useTrace } from "./state";

/** One that is faded all the way can't be found again. */
const MOST_FADED = 0.95;

function Controls({ sketch, picture }: { sketch: string; picture: Picture }) {
  const shown = useTrace((state) => state.shown);
  const ends = useTrace((state) => state.ends);
  const { size, turn = 0, fade = DEFAULT_FADE } = shown ?? picture;
  const [a, b] = ends ?? [];
  const change = (edit: (was: Picture) => Picture | undefined) => {
    useTrace.setState({ shown: undefined });
    changeSketch(sketch, (now) => withPicture(now, now.picture && edit(now.picture)));
  };
  /** Saves what the slider was left at, as one step to undo. */
  function keepFade() {
    const last = useTrace.getState().shown?.fade;
    if (last !== undefined && last !== picture.fade) change((was) => ({ ...was, fade: last }));
  }
  return (
    <>
      <PlainNumber
        label="Width"
        unit="mm"
        value={size[0]}
        problemWith={aboveZero}
        onDone={(width) => change((was) => widened(was, width))}
      />
      <PlainNumber
        label="Turn"
        unit="°"
        value={turn}
        onDone={(angle) => change((was) => ({ ...was, turn: angle }))}
      />
      <LabelledRow label="Fade">
        <input
          type="range"
          className="w-full accent-accent"
          min={0}
          max={MOST_FADED}
          step={0.05}
          value={fade}
          onChange={({ target }) =>
            useTrace.setState({ shown: { ...picture, fade: Number(target.value) } })
          }
          onPointerUp={keepFade}
          onKeyUp={keepFade}
          onBlur={keepFade}
        />
      </LabelledRow>
      {a && b && (
        <PlainNumber
          key={[...a, ...b].join()}
          label="Distance"
          unit="mm"
          isFirst
          problemWith={aboveZero}
          onDone={(distance) => {
            useTrace.setState({ ends: undefined });
            change((was) => scaled(was, a, b, distance));
          }}
        />
      )}
      <div className="flex flex-wrap gap-1">
        <Button
          aria-pressed={ends !== undefined}
          className="aria-pressed:bg-raised aria-pressed:text-text"
          onClick={() => useTrace.setState({ ends: ends ? undefined : [] })}
        >
          Set real size
        </Button>
        <Button onClick={pickPicture}>Change</Button>
        <Button onClick={() => change(() => undefined)}>Remove</Button>
      </div>
    </>
  );
}

/** In the sketch's panel, while the tool is in use. */
export function TraceOptions() {
  const sketch = useOpenSketch();
  const picture = sketch?.picture;
  if (!sketch) return null;
  if (picture) return <Controls sketch={sketch.id} picture={picture} />;
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button variant="main" onClick={pickPicture}>
        Pick a picture
      </Button>
      <p className="text-small text-muted">
        A PNG, JPEG or WebP of 20 MB at most. A copy goes into a folder called pictures, beside the
        file.
      </p>
    </div>
  );
}

"""Does what a person's notes ask, and leaves a question where it isn't sure.

Makes a small file with two notes on it first, to have something to answer. Saves it
in this folder, or in the one that you name: `uv run --project engine python
examples/scripts/answer_a_note.py my/folder`
"""

import sys
from pathlib import Path

import everydaycad as ecad

folder = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
path = folder / "shelf.ecad.json"

# This part stands in for the person, who does it in the app.
model = ecad.new("Shelf")
shelf = model.add_part("Shelf", material="wood")
outline = shelf.add_sketch("Outline")
outline.rectangle(200, 80)
board = shelf.extrude(outline, 12, name="Board")
shelf.add_note("I bump into this corner. Round it, 15 mm?", "board/p2")
shelf.add_note("Hole for a cable here", board.top, (100, 65, 12))
model.save(path, by="Someone")

# Here the agent starts. First read them all, and look at each spot.
model = ecad.open(path, by="Agent")
for id, note in model.notes.items():
    if not note.done and not note.problem:
        print(f"{id}: {note.text} ({note.part.name}, {note.on.name}, {note.at})")
        model.picture(folder / f"{id}.png", note.view, close_up=note, across=60)

# This one is clear, so do it. The edge is gone then, so the note goes on what is there.
corner = next(note for note in model.notes.values() if "corner" in note.text)
shelf, edge = corner.part, corner.on.name
fillet = shelf.fillet(edge, 15, name="Round corner")
corner.pin(fillet.side(edge))
corner.done = True

# This one doesn't say how big. So don't make one up, and ask at the same spot.
cable = next(note for note in model.notes.values() if "cable" in note.text)
cable.text += " / How wide is the plug that has to go through?"

# Check it, look at it, and save it.
assert not model.problems, model.problems
[rounded] = [face for face in shelf.faces if face.radius]
print(f"Rounded by {rounded.radius} mm, and the shelf is still {shelf.size}")
model.picture(folder / "shelf.png")
model.save(by="Agent", note="Round corner, and a question about the cable")

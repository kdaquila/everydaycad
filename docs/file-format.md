# File format

An EverydayCAD file ends in `.ecad.json`. It is plain JSON that the app, the Python API, you and an AI agent can all edit. It holds what you decided, never the shapes worked out from it.

The full list of fields is in the [JSON Schema](../schema/ecad.schema.json). There are complete files in [examples](../examples/).

```json
{
  "version": 1,
  "variables": [
    { "name": "width", "value": 60 }
  ],
  "documents": [
    {
      "id": "coaster",
      "name": "Coaster",
      "parts": [
        { "id": "disc", "name": "Disc" }
      ],
      "steps": [
        {
          "id": "outline",
          "name": "Outline",
          "kind": "sketch",
          "on": "XY",
          "points": [
            { "id": "p1", "at": [0, 0] }
          ],
          "shapes": [
            { "id": "o1", "kind": "circle", "center": "p1", "radius": 30 }
          ],
          "constraints": [
            { "id": "c1", "kind": "coincident", "items": ["p1", "origin"] }
          ],
          "dimensions": [
            { "id": "d1", "kind": "diameter", "items": ["o1"], "value": "width" }
          ]
        },
        {
          "id": "disc",
          "name": "Disc",
          "kind": "extrude",
          "note": "Thin enough to stack.",
          "part": "disc",
          "operation": "new",
          "sketch": "outline",
          "extent": { "kind": "distance", "distance": 4 }
        }
      ],
      "joints": []
    }
  ]
}
```

- **Sizes** are in millimetres and angles in degrees. Each is a number, or a formula in text.
- **Ids never change**, even when the name does. No two parts in the file share an id, and the same goes for documents, steps and joints. A part and the step that makes it can. Ids inside a sketch are unique in that sketch.
- **Faces and edges** are named after the step that made them, such as `disc/top`.
  - An extrude's `top` is the end on the side its sketch faces, even when it goes the opposite way. The other end is `bottom`, and each side is named after its line or circle, such as `plate/l1`.
  - A piece of a face that was split says what it touches, such as `plate/top[near plate/l4]`.
  - An edge is named after the two faces that meet there, such as `plate/l1 & plate/top`. An edge between two sides of the same extrude is named after the sketch point it starts from, such as `plate/p2`, and keeps that name when other steps change the faces beside it.
  - A step whose name no longer fits exactly one face is a problem to fix, and isn't built. It never moves to another face by itself.
- **Dimensions** are never negative. A horizontal or vertical one keeps its two points on the sides where they are drawn.
- **Steps run in order**, and can only use what comes before them.
- **Areas**, when an extrude takes only some of a sketch, are named by the shapes around them.
- **A copy can say what it came from**, in `based_on`: the name of the other file and the SHA-256 of its bytes. `based_on(path)` in `everydaycad.format` makes the entry. The Python API also [keeps that version](python-api.md#working-with-someone-else), because the app saves over the file it has open.
- **Two files can be compared and combined** without the app or the CAD libraries: `compare` in `everydaycad.changes`, and `merge` in `everydaycad.merge`.

Which way each sketch plane faces, and where its 0, 0 is, is written under `on` in the schema.

## Reading and writing

This is the plain way, for programs that only want the data. To build and measure parts, use the [Python API](python-api.md).

Only Python writes files, always in the same order and layout, so changing one thing changes one line.

```python
from everydaycad.format import read, write

file, problems = read("coaster.ecad.json")
file.variables[0].value = 80
write(file, "coaster.ecad.json")
```

A file that doesn't fit the schema, or comes from a newer version, isn't opened, and the error says what to fix. A file that fits but doesn't make sense, such as a step using a missing sketch, still opens. `problems` lists what is wrong.

## Changing the format

Edit `schema/ecad.schema.json`, then run `npm run generate` to remake the Python and TypeScript types. `npm run check` fails if you forget. Once people have files, a change that breaks them also needs a new version number and an entry in `UPGRADES` in `engine/src/everydaycad/format.py`.

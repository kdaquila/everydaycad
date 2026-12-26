# File format

An EverydayCAD file ends in `.ecad.json`. It is plain JSON that the app, the Python API, you and an AI agent can all edit. It holds what you decided, never the shapes worked out from it.

The full list of fields is in the [JSON Schema](../schema/ecad.schema.json). There are two complete files in [examples](../examples/).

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
          "id": "body",
          "name": "Body",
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
- **Ids never change**, even when the name does. Ids of documents, parts, steps and joints are unique in the file. Ids inside a sketch are unique in that sketch.
- **Faces and edges** are named after the step that made them, such as `body/top`.
- **Steps run in order**, and can only use what comes before them.

## Reading and writing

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

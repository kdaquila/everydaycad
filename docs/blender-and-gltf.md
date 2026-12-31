# Blender and glTF

One `.glb` file takes a model to [Blender](https://www.blender.org) for good-looking pictures, and to other programs that read glTF, such as the game engine [Godot](https://godotengine.org). It has the joints too, so a program can move the parts. Export it from Python:

```python
import everydaycad as ecad

ecad.open("examples/two-plates.ecad.json").export("plates.glb")
```

Exporting again replaces the file. In the app it is in the File menu: Export, then glTF. How finely curves are cut into triangles is [Coarse, Normal or Fine](python-api.md#how-fine-the-triangles-are), and it starts on Fine. Blender isn't needed for the rest of EverydayCAD. The script below is tried with Blender 5.3.

## A picture from Blender

On Windows, in PowerShell:

```
& "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python-exit-code 1 --python tools/blender/render.py -- plates.glb plates.png --swing 40
```

That is where Blender's installer puts it. For another version, change the number. On Linux, start with `blender` instead.

- `--swing 40` turns every hinge 40° on from where the part is, within its limits. Leave it out to see the parts where they are.
- `--draft` makes a rougher picture at half the size, in seconds.
- `--width` and `--height` set the size, 1600 by 1067 if you leave them out.

The finished picture uses the graphics card if Blender can. Without one it can take a few minutes. It says which one it uses. Warnings that CUEW or HIPEW failed only mean that there is no NVIDIA or AMD card.

The script lights the model, puts it on a plain backdrop and fits it in the picture, whatever its size. Steel, brass and other [materials](python-api.md#materials) look as they do in the file, with their textures. Parts with the plain material, which every new part has, get satin paint, a bit deeper than the color in the file. The shapes stay exactly as exported, so a sharp edge looks sharp. For rounded edges, add a fillet or chamfer to the model.

## What is in the file

It is ordinary glTF 2.0: in meters, with Y up, so x, y, z in the app is x, z, -y in the file.

- **One node per part**, with the part's name. A part with a joint sits under the part it is joined to, whatever the kind of joint, so it goes where that goes. If that joint can turn, its origin is on the joint. So for a part that can swing on a hinge, turning the node about the hinge's axis swings the part. All other parts keep the document's origin.
- **A part that was [moved](python-api.md#moving-parts)** has its mesh as it was drawn, and its node says how far it is moved and turned. So a node can have a rotation from the start. Turn it on from there, and don't replace it.
- **`extras` on a node** has `part`, the part's id. Go by this and not by the name, because names can repeat, and Blender and Godot change some of them.
- **`extras.hinge`**, on a part that can swing by itself, along with what sits under it:

  | Field | What it is |
  | --- | --- |
  | `id`, `name` | The joint's |
  | `fixed`, `moving` | The ids of the part that holds it, and of the part itself |
  | `axis` | Which way the hinge points, in the file's own directions, for the parts as they were drawn. Positive angles turn by the right-hand rule. |
  | `min`, `max` | In degrees from where the part is in the file, also if it was turned about its hinge before. Both are missing if it turns freely. |

- **`extras.loops`**, a list on a part where a loop closes, as in a linkage. A node can only sit under one other, so some joints of a loop have no node that hangs by them. Those are here. Without them a program can't know that the parts hold on to each other there:

  | Field | What it is |
  | --- | --- |
  | `id`, `name`, `kind` | The joint's, such as `revolute` or `slider`. It can also be a [relationship](python-api.md#relationships-one-thing-at-a-time). |
  | `other` | The id of the part at the other side |
  | `at`, `other_at` | Where the joint is on this node and on the node of the other part, in meters, each in that node's own space. Relationships don't have these. |
  | `axis`, `min`, `max` | Only for a hinge, and the same as in `extras.hinge`, for this part |

- **Materials** use what every glTF program knows: a color, how metallic and how rough it is, and `alphaMode: BLEND` for anything clear, such as acrylic. Many built-in ones also have a [texture](#textures).
  - A coat and a sheen are the extensions `KHR_materials_clearcoat` and `KHR_materials_sheen`. Only some finishes have them, such as `varnished oak` and `velvet`. They are never required, so a program that doesn't know them shows the part without. glTF has no amount for a sheen, so half of one is a sheen in half as bright a color.
  - Blender 5.3 reads both, as Coat and Sheen of its Principled BSDF, with the same numbers. Godot 4.8 opens the file, and leaves both out.
  - Each has the name of the part's material, such as `brass` or "Red plastic", and the same name in `extras.material`. Parts with the same material share it. The numbers are those for Realistic. The color for Shaded isn't in the file.
  - The plain material, which every new part has, is called `plain` and has no `extras`, as nobody said what the part is made of.
  - The part's node has `extras.material` too, so a program can look up what a part is made of without its look. It is missing if nobody said.
  - Two of your own materials can have the same name. Blender then calls the second one `Red plastic.001`, and leaves `extras` as they were.
- **`extras.faces` on a mesh** lists the part's faces: their `names`, as in the app, and which triangles are theirs, by `start` and `count`. If a mesh has two primitives, `start` counts on through the second one. A face with a [thread](#threads) has `thread` as well: its `size` if it is a common one, its `pitch` in millimeters, and `left_handed`.

Blender shows `extras` as custom properties. Its importer turns the model Z up again, so an axis of x, y, z is x, -z, y there. Godot keeps `extras` as the metadata `extras`.

## Threads

A [thread](python-api.md#threads) is only marked, so in the file it is a plain cylinder with a picture on it. It shows in Blender as it does in the app.

- The triangles with a thread are a second primitive of the mesh. Its material has the name of the part's own, with "thread" behind it, such as `steel thread`. In Blender that is a second material of the object, so if you change the color of a part, change both.
- The pictures of the thread are a normal map and an occlusion map. They go by a second UV map, where 1 is one turn of the thread. The first one is that of the part, as for all other faces.

## Textures

Every part has a UV map, whatever its material, so your own textures fit on it. **1 in the UV map is 1 meter on the part.** In the file itself, v is 1 at the origin and grows downward, as glTF counts it from the top. Flat faces are laid out flat, and round ones are unrolled. Up in the picture is up in the map.

- It starts at the origin of the part, as it was drawn: in Blender, 0, 0 is there. u goes along the part's longest side. So a texture stays where it is when the part gets longer. Only when another side becomes the longest does it turn along with that.
- The longest side is that along x, y or z. For a part that is drawn at an angle, it is the one along its own edges.
- **To put your own texture on in Blender:** add an Image Texture to the material, and connect the UV output of a Texture Coordinate node to it through a Mapping node. For a picture that is 200 mm wide in real life, set Scale to 5 in the Mapping node, as 1 / 0.2 is 5. If it isn't square, X and Y each go by their own side. Leave Location at 0.
- Pieces of the map lie on top of each other, as each face goes by the same origin. That is right for a texture that repeats. To paint on a part or to bake light, make another UV map, with Smart UV Project for example.
- A ball, a ring, a rounded corner, a bend in a pipe or a loft can't be laid flat without stretching. There it has the right size along the middle of the face, and is stretched or squeezed away from it. On a loft from a square to a circle that was up to 1.6 times.
- A part from an STL or OBJ file has no faces, so its map is laid on from six sides, each triangle from the one that it faces most. Slanted ones are stretched, up to 1.7 times.

The built-in textures are small gray pictures inside the file, which are multiplied with the color. Their size is in the glTF extension `KHR_texture_transform`, which Blender and Godot know. A program without it shows each picture 1 meter wide.

If you add the file to a Godot project of your own, Godot's importer gives a meaning to some endings of a part's name, such as `-col`, `-colonly`, `-noimp`, `-rigid` and `-wheel`. A part called "Lid-noimp" is left out, for example. Rename such a part, or turn off "Use Name Suffixes" and "Use Node Type Suffixes" when importing.

Parts that aren't made yet are left out. The parts of every document in the file are included.

A [rigid group](python-api.md#rigid-groups-several-parts-as-one) needs nothing extra: its parts hang under one of them, so they turn along with it.

**Not in the file yet:** how anything but a hinge moves. The parts are in the right places, but a slider, a ball joint, a [custom joint](python-api.md#free-what-you-want) or a [relationship](python-api.md#relationships-one-thing-at-a-time) has no such `extras`, unless it closes a loop. A hinge in a loop, as in a linkage, or one whose parts also have a relationship, has no `extras.hinge` either: it only turns together with others, and turning one node would tear the loop apart. Joints that have a problem have to be fixed first, and the error names them. A script can read [where every joint is](python-api.md#where-a-joint-is-for-other-programs), whatever its kind.

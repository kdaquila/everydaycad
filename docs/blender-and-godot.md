# Blender and Godot

One `.glb` file takes a model to [Blender](https://www.blender.org) for good-looking pictures, and to [Godot](https://godotengine.org) to move its parts by hand. Export it from Python:

```python
import everydaycad as ecad

ecad.open("examples/two-plates.ecad.json").export("plates.glb")
```

Exporting again replaces the file. In the app it is in the File menu: Export, then glTF. Neither program changes it, and neither is needed for the rest of EverydayCAD. Both scripts below are tried with Blender 5.3 and Godot 4.8.

## A motion that both programs play

A mechanism can come with one ready-made motion, such as a key press from 0 to 100 %. One joint goes from one place to another, and everything that hangs together with it goes along: loops, [Motion Links](python-api.md#motion-links-gears-racks-and-screws), rigid groups and limits. EverydayCAD works all of that out while it exports, as neither program can.

In the app, choose Export, then glTF, and pick a joint under **Motion**. From and To say where it starts and ends, and can be formulas. Leave them empty for the joint's limits. A joint that turns without limits goes from 0 to 360°. "Takes" is how long it lasts.

In Python:

```python
import everydaycad as ecad

model = ecad.open("examples/four-bar.ecad.json")
crank = model.joints["Main pin"]
model.export("four-bar.glb", motion=ecad.Motion(crank, seconds=3))
model.export("swing.glb", motion=ecad.Motion(crank, angle=(0, 90), name="Quarter turn"))
```

For a joint that slides, use `distance=(0, 20)`, in mm. [More about `Motion`](python-api.md#a-motion-for-blender-and-godot).

- **The joint moves evenly**, so halfway through the time is 50 % of the way.
- The motion only goes one way. Both programs can play it backwards, or to and fro.
- Exporting changes nothing in the model. The app doesn't save the choice in the file, and only remembers it until the page is loaded again.

**In Blender** (File > Import > glTF 2.0), press Space to play it. It starts at frame 0, and lasts its seconds times the frame rate: 48 frames for 2 seconds at 24 a second. Set the start of the timeline to 0 and its end to that. Blender opens at frame 1, which is already a little on the way, so go to frame 0 to see the start. To stop halfway for a picture, go to frame 24. The parts follow the motion as soon as the file is open, so they aren't where they are in EverydayCAD.

**In Godot**, a scene made from the file has an `AnimationPlayer` with the motion in it. This presses a key as far as you want, from 0 to 1:

```gdscript
var player: AnimationPlayer = $AnimationPlayer
player.play("Key hinge")
player.pause()

func press(share: float) -> void:
	player.seek(share * player.current_animation_length, true)
```

Some things to know:

- **Turn off Godot's optimizer.** When Godot imports a file into a project, it throws away keys that it thinks it can do without, and parts can be more than 1 mm off then. Double-click the file, pick the `AnimationPlayer` in the window that opens, and turn off Optimizer > Enabled. What is left comes from the 30 pictures that Godot reads from each second. In most mechanisms that is less than 0.1 mm, and with many bars on each other a few tenths. A higher "FPS" under Animation makes it smaller.
- Godot changes some characters in a name, such as `:`, `/`, `[` and `,`. If `play` doesn't find the motion, give it a plain name with `name`.
- It passes through where the parts are now, if that is on the way. This matters for a linkage that can lie flat, such as scissors, as it can go on from there in two ways. If the motion goes somewhere else than you want, first bring the parts to a place on the way that you do want.
- A wheel that turns more than a quarter turn from one picture to the next would seem to turn the wrong way. Such a motion isn't exported, and the error says how many seconds it needs.

## A picture from Blender

On Windows, in PowerShell:

```
& "C:\Program Files\Blender Foundation\Blender 5.3\blender.exe" --background --factory-startup --python-exit-code 1 --python tools/blender/render.py -- plates.glb plates.png --swing 40
```

That is where Blender's installer puts it. For another version, change the number. On Linux, start with `blender` instead.

- `--swing 40` turns every hinge 40° on from where the part is, within its limits. Leave it out to see the parts where they are.
- `--at 50` shows the parts halfway through the motion in the file, if it has one. It can't be used together with `--swing`. Without either, the parts are where they are in EverydayCAD.
- `--draft` makes a rougher picture at half the size, in seconds.
- `--width` and `--height` set the size, 1600 by 1067 if you leave them out.

The finished picture uses the graphics card if Blender can. Without one it can take a few minutes. It says which one it uses. Warnings that CUEW or HIPEW failed only mean that there is no NVIDIA or AMD card.

The script lights the model, puts it on a plain backdrop and fits it in the picture, whatever its size. Steel, brass and other [materials](python-api.md#materials) look as they do in the file. Parts without a material get satin paint, a bit deeper than the color in the file. Sharp edges catch the light a bit softer. The shapes stay exactly as exported.

## Swinging parts in Godot

```
godot --path tools/godot -- C:/full/path/to/plates.glb
```

Drag a part to swing it, within its hinge's limits. Drag the background to look around, and scroll to zoom. To see another file, or a newer export, drop it on the window. Godot needs the full path, because `--path` changes the folder it looks in.

If there is a motion in the file, Space plays it, and the slider at the bottom brings it to any place from 0 to 100 %. A motion that ends where it starts goes round and round, and any other to and fro.

This tries every hinge with a pretend mouse, and the motion, without opening a window:

```
godot_console --headless --path tools/godot --script check.gd -- C:/full/path/to/plates.glb
```

`godot_console` is Godot for a terminal on Windows. Elsewhere it is just `godot`.

## What is in the file

It is ordinary glTF 2.0: in meters, with Y up, so x, y, z in the app is x, z, -y in the file.

- **One node per part**, with the part's name. A part with a joint sits under the part it is joined to, whatever the kind of joint, so it goes where that goes. If that joint can turn, its origin is on the joint. So for a part that can swing on a hinge, turning the node about the hinge's axis swings the part. All other parts keep the document's origin.
- **A part that was [moved](python-api.md#moving-parts)** has its mesh as it was drawn, and its node says how far it is moved and turned. So a node can have a rotation from the start. Turn it on from there, and don't replace it.
- **`extras` on a node** has `part`, the part's id. Go by this and not by the name, because names can repeat, and both programs change some of them.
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

- **`animations`** has the motion, if there is one, called after its joint or what you named it. Only the parts that move have tracks. The keys are close enough together that parts are within 1/10,000 of their size at any time. Its `extras` have the `joint`, what that `moves` (`turn` or `slide`), and `from` and `to` in degrees or mm. Neither program keeps those extras.
- **Materials** use only what every glTF program knows: a color, how metallic and how rough it is, and `alphaMode: BLEND` for clear acrylic. There are no textures.
  - One that comes from the part's material has its name, such as `brass`, and the same name in `extras.material`. Parts with the same material and color share it.
  - A part without a material has one of its own, with the part's name and no `extras`.
  - The part's node has `extras.material` too, so a program can look up what a part is made of without its look. It is missing if nobody said.
  - Two materials can both be called `brass` if their colors differ. Blender calls the second one `brass.001`, and leaves `extras` as they were.
- **`extras.faces` on a mesh** lists the part's faces: their `names`, as in the app, and which triangles are theirs, by `start` and `count`.

Blender shows `extras` as custom properties. Its importer turns the model Z up again, so an axis of x, y, z is x, -z, y there. Godot keeps `extras` as the metadata `extras`.

If you add the file to a Godot project of your own, Godot's importer gives a meaning to some endings of a part's name, such as `-col`, `-colonly`, `-noimp`, `-rigid` and `-wheel`. A part called "Lid-noimp" is left out, for example. Rename such a part, or turn off "Use Name Suffixes" and "Use Node Type Suffixes" when importing. The viewer here isn't affected.

Parts that aren't made yet are left out. The parts of every document in the file are included.

A [rigid group](python-api.md#rigid-groups-several-parts-as-one) needs nothing extra: its parts hang under one of them, so they turn along with it.

**Not in the file:** Motion Links. The motion has what they do, but if you swing gears by hand, they turn one by one. The `.ecad.json` file has them under [`links`](file-format.md). Nor is there anything about how anything but a hinge moves. The parts are in the right places, but a slider, a ball joint, a [custom joint](python-api.md#free-what-you-want) or a [relationship](python-api.md#relationships-one-thing-at-a-time) has no such `extras`, unless it closes a loop. A hinge in a loop, as in a linkage, or one whose parts also have a relationship, has no `extras.hinge` either: it only turns together with others, and turning one node would tear the loop apart. Joints that have a problem have to be fixed first, and the error names them.

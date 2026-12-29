"""Takes a picture of a `.glb` that EverydayCAD exported. Run it with Blender:

blender --background --factory-startup --python-exit-code 1 --python render.py --
    model.glb picture.png --swing 40

Add --draft for a quick look. `docs/blender-and-godot.md` says more.
"""

import argparse
import colorsys
import json
import math
import struct
import sys
from pathlib import Path

import bpy
from mathutils import Matrix, Vector

LOOKING = Vector((-0.55, 1.0, -0.85))  # which way the camera faces
BACKDROP = (0.62, 0.60, 0.57)


def main() -> None:
    options = read_options()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=str(options.model.resolve()))
    parts = [thing for thing in bpy.context.scene.objects if thing.type == "MESH"]
    if not parts:
        sys.exit("There are no parts in this file.")
    pose(options.model, options.at)
    for part in parts:
        swing(part, options.swing)
    corners = fit(parts)
    for part in parts:
        for slot in part.material_slots:
            finish(slot.material)
    add_backdrop(min(corner.z for corner in corners))
    add_lights()
    add_camera(corners, options.width, options.height)
    render(options.picture.resolve(), options.draft)


def read_options() -> argparse.Namespace:
    parser = argparse.ArgumentParser(prog="render.py", description="Render a .glb.")
    parser.add_argument("model", type=Path)
    parser.add_argument("picture", type=Path)
    parser.add_argument("--draft", action="store_true", help="a quick, rougher picture")
    parser.add_argument(
        "--swing",
        type=float,
        default=0,
        metavar="DEGREES",
        help="turn every hinge this far from where it is, within its limits",
    )
    parser.add_argument(
        "--at",
        type=float,
        metavar="PERCENT",
        help="show the parts this far into the motion in the file, from 0 to 100",
    )
    parser.add_argument("--width", type=int, default=1600)
    parser.add_argument("--height", type=int, default=1067)
    start = sys.argv.index("--") + 1 if "--" in sys.argv else len(sys.argv)
    options = parser.parse_args(sys.argv[start:])
    if not options.model.is_file():
        parser.error(f"There is no file {options.model}.")
    if options.at is not None and not 0 <= options.at <= 100:
        parser.error("--at goes from 0 to 100.")
    if options.at is not None and options.swing:
        parser.error("Use --at or --swing, not both.")
    if options.picture.suffix.lower() != ".png":
        parser.error("The picture's name has to end in .png.")
    if set("{}") & set(str(options.picture.resolve())):
        parser.error("Blender can't save to a path with { or } in it. Pick another.")
    return options


def pose(model: Path, percent: float | None) -> None:
    """Leave the parts where the motion has them, or where the file has them without a
    percentage. Then let go of the motion, as it would undo whatever is moved later."""
    scene = bpy.context.scene
    moving = [thing for thing in scene.objects if thing.animation_data]
    if percent is not None:
        if not moving:
            sys.exit("There is no motion in this file. Export it again with one.")
        ends = [thing.animation_data.action.frame_range[1] for thing in moving]
        frame = max(ends) * percent / 100  # the importer starts at frame 0
        scene.frame_set(int(frame), subframe=frame % 1)
    for thing in moving:
        place = thing.matrix_basis.copy()
        thing.animation_data_clear()
        thing.matrix_basis = place
    if percent is None and moving:  # The importer has them where the motion starts.
        nodes = {node.get("extras", {}).get("part"): node for node in read_nodes(model)}
        for thing in moving:
            node = nodes.get(thing.get("part"))
            if thing.get("part") is None or node is None:
                continue  # It isn't from EverydayCAD.
            x, y, z = node["translation"]
            thing.location = (x, -z, y)  # Blender has Z up
            x, y, z, w = node.get("rotation", (0, 0, 0, 1))
            thing.rotation_quaternion = (w, x, -z, y)


def read_nodes(model: Path) -> list[dict]:
    data = model.read_bytes()
    [size] = struct.unpack_from("<I", data, 12)
    return json.loads(data[20 : 20 + size])["nodes"]


def swing(part: bpy.types.Object, degrees: float) -> None:
    hinge = part.get("hinge")
    if hinge is None or not degrees:
        return
    turn = min(max(degrees, hinge.get("min", -math.inf)), hinge.get("max", math.inf))
    x, y, z = hinge["axis"]
    axis = Vector((x, -z, y))  # Blender has Z up
    part.rotation_mode = "QUATERNION"  # as the importer has it too
    # After how it is turned already, for a part that was moved in the app.
    part.rotation_quaternion @= Matrix.Rotation(
        math.radians(turn), 3, axis
    ).to_quaternion()


def fit(parts: list[bpy.types.Object]) -> list[Vector]:
    """Center the model and make it 1 m across, so that light, shadows and everything
    below work the same for a watch and a shed. Returns every corner of its mesh."""
    bpy.context.view_layer.update()
    corners = [part.matrix_world @ v.co for part in parts for v in part.data.vertices]
    low = Vector(min(corner[i] for corner in corners) for i in range(3))
    high = Vector(max(corner[i] for corner in corners) for i in range(3))
    change = Matrix.Scale(1 / (high - low).length, 4)
    change @= Matrix.Translation(-(low + high) / 2)
    for thing in bpy.context.scene.objects:
        if thing.parent is None:
            thing.matrix_world = change @ thing.matrix_world
    bpy.context.view_layer.update()
    return [change @ corner for corner in corners]


def finish(material: bpy.types.Material) -> None:
    """Steel stays steel. A part that isn't made of anything gets satin paint in the
    file's color, but deeper, as strong light washes it out."""
    nodes, links = material.node_tree.nodes, material.node_tree.links
    shader = next(node for node in nodes if node.type == "BSDF_PRINCIPLED")
    if "material" not in material:
        color = shader.inputs["Base Color"]
        hue, strength, value = colorsys.rgb_to_hsv(*color.default_value[:3])
        deeper = colorsys.hsv_to_rgb(hue, min(strength * 2.3, 0.92), value * 0.78)
        color.default_value = (*deeper, 1)
        shader.inputs["Roughness"].default_value = 0.38
    # Real edges are never perfectly sharp. This rounds how they shade, not their
    # shape, and only in the finished picture, as the draft's renderer can't do it.
    bevel = nodes.new("ShaderNodeBevel")
    bevel.samples = 8
    bevel.inputs["Radius"].default_value = 0.006
    links.new(bevel.outputs["Normal"], shader.inputs["Normal"])


def add_backdrop(floor: float) -> None:
    """A floor that curves up into a wall, so there is no horizon."""
    bend, back, wide = 2.0, 3.0, 14.0
    curve = [math.pi / 2 * i / 32 for i in range(33)]
    profile = [(-12.0, 0.0)]
    profile += [(back + bend * math.sin(a), bend * (1 - math.cos(a))) for a in curve]
    profile += [(back + bend, 14.0)]
    rows = [(side * wide, y, z) for y, z in profile for side in (-1, 1)]
    mesh = bpy.data.meshes.new("Backdrop")
    strips = range(0, len(rows) - 2, 2)
    mesh.from_pydata(rows, [], [(i, i + 1, i + 3, i + 2) for i in strips])
    mesh.shade_smooth()
    paper = bpy.data.materials.new("Backdrop")
    shader = paper.node_tree.nodes["Principled BSDF"]
    shader.inputs["Base Color"].default_value = (*BACKDROP, 1)
    shader.inputs["Roughness"].default_value = 0.8
    mesh.materials.append(paper)
    backdrop = bpy.data.objects.new("Backdrop", mesh)
    # Turned to face the camera, and a hair below the model so the two don't flicker.
    backdrop.rotation_euler.z = math.atan2(-LOOKING.x, LOOKING.y)
    backdrop.location.z = floor - 0.0005
    bpy.context.scene.collection.objects.link(backdrop)


def add_lights() -> None:
    """A strong lamp from the left, a wide weak one to fill in, and a soft one behind
    that gives flat tops a little sheen. More of it turns their colors milky."""
    for name, place, width, power, color in (
        ("Key", (-2.6, 0.1, 1.9), 0.7, 125, (1.0, 0.95, 0.88)),
        ("Fill", (2.4, -2.0, 1.2), 2.6, 28, (0.86, 0.93, 1.0)),
        ("Back", (-0.9, 2.6, 1.5), 1.5, 4, (1.0, 1.0, 1.0)),
    ):
        lamp = bpy.data.lights.new(name, "AREA")
        lamp.size, lamp.energy, lamp.color = width, power, color
        light = bpy.data.objects.new(name, lamp)
        light.location = place
        light.rotation_euler = (-Vector(place)).to_track_quat("-Z", "Y").to_euler()
        bpy.context.scene.collection.objects.link(light)
    world = bpy.data.worlds.new("World")
    sky = world.node_tree.nodes["Background"]
    sky.inputs["Color"].default_value = (0.85, 0.92, 1, 1)
    sky.inputs["Strength"].default_value = 0.18
    bpy.context.scene.world = world


def add_camera(corners: list[Vector], width: int, height: int) -> None:
    scene = bpy.context.scene
    scene.render.resolution_x, scene.render.resolution_y = width, height
    lens = bpy.data.cameras.new("Camera")
    lens.lens = 85
    lens.clip_start, lens.clip_end = 0.01, 100
    camera = bpy.data.objects.new("Camera", lens)
    camera.rotation_euler = LOOKING.to_track_quat("-Z", "Y").to_euler()
    scene.collection.objects.link(camera)
    scene.camera = camera
    bpy.context.view_layer.update()
    place, _ = camera.camera_fit_coords(
        bpy.context.evaluated_depsgraph_get(), [c for corner in corners for c in corner]
    )
    # Straight back a little, for some room around it and its shadow.
    camera.location = place - LOOKING.normalized() * place.length * 0.22


def render(picture: Path, draft: bool) -> None:
    scene = bpy.context.scene
    scene.view_settings.view_transform = "AgX"
    scene.view_settings.look = "AgX - High Contrast"
    if draft:
        scene.render.resolution_percentage = 50
        scene.render.engine = "BLENDER_EEVEE"
        scene.eevee.taa_render_samples = 32
    else:
        scene.render.engine = "CYCLES"
        scene.cycles.samples = 64
        scene.cycles.use_denoising = True
        use_graphics_card()
    scene.render.image_settings.file_format = "PNG"
    scene.render.filepath = str(picture)
    bpy.ops.render.render(write_still=True)


def use_graphics_card() -> None:
    """For this run only, if there is one that Cycles knows. Otherwise it is slower."""
    settings = bpy.context.preferences.addons["cycles"].preferences
    for kind in ("OPTIX", "CUDA", "HIP", "ONEAPI"):
        try:
            settings.compute_device_type = kind
        except TypeError:  # this Blender was built without it
            continue
        settings.get_devices()
        if any(device.type == kind for device in settings.devices):
            for device in settings.devices:
                device.use = device.type == kind
            bpy.context.scene.cycles.device = "GPU"
            print("Rendering on the graphics card.", flush=True)
            return
    print("Rendering on the processor, which can take minutes.", flush=True)


main()

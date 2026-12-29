extends Node3D
## Shows a `.glb` that EverydayCAD exported, and lets you swing its parts by hand:
## godot --path tools/godot -- C:/full/path/to/model.glb

const Hinge := preload("res://hinge.gd")
const HELP := "Drag a part to swing it. Drag the background to look around. Scroll to zoom."
const PLAYS := " Space plays the motion, and the slider at the bottom moves it."
const EMPTY := "Drop a .glb from EverydayCAD here."

var model: Node3D
var hinges: Array[Hinge] = []
var held: Hinge
var grabbed: Vector3  ## Where the held part was grabbed, in its own space.
var camera := Camera3D.new()
var label := Label.new()
var player: AnimationPlayer  ## Has the motion in the file, if there is one.
var slider := HSlider.new()  ## How far that is, in percent.
var turn := Vector2(-25, -35)  ## The camera's, in degrees: around, then up and down.
var distance := 1.8


func _ready() -> void:
	add_child(camera)
	camera.fov = 35
	camera.near = 0.01
	_add_light()
	label.position = Vector2(20, 16)
	label.add_theme_color_override("font_color", Color(0.2, 0.22, 0.25))
	add_child(label)
	slider.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_WIDE, Control.PRESET_MODE_MINSIZE, 24)
	slider.step = 0.1
	slider.focus_mode = Control.FOCUS_NONE
	slider.hide()
	slider.value_changed.connect(show_at)
	add_child(slider)
	get_window().files_dropped.connect(func(files: PackedStringArray) -> void: open(files[0]))
	_place_camera()
	label.text = EMPTY
	var arguments := OS.get_cmdline_user_args()
	if arguments:
		open(arguments[0])


## Read a file as it is now, without Godot's own import. Returns whether that worked.
func open(path: String) -> bool:
	var document := GLTFDocument.new()
	var state := GLTFState.new()
	var scene: Node3D
	if document.append_from_file(path, state) == OK:
		scene = document.generate_scene(state)
	if scene == null:
		label.text = "Couldn't open %s. Is it a whole .glb file, and is this its full path?" % path
		return false
	if model:
		model.free()
	held = null
	hinges = []
	model = Node3D.new()
	model.add_child(scene)
	add_child(model)
	_fit()
	for part: MeshInstance3D in model.find_children("*", "MeshInstance3D", true, false):
		_make_solid(part)
		var extras: Dictionary = part.get_meta("extras", {})
		if extras.has("hinge"):
			hinges.append(Hinge.new(part, extras["hinge"]))
	get_window().title = path.get_file()
	_find_motion(scene)
	label.text = _help()
	return true


func _find_motion(scene: Node) -> void:
	player = null
	for found: AnimationPlayer in scene.find_children("*", "AnimationPlayer", true, false):
		player = found
	slider.visible = player != null
	slider.set_value_no_signal(0)
	if player == null:
		return
	player.assigned_animation = player.get_animation_list()[0]
	# What ends where it starts goes round and round. Anything else goes to and fro.
	var motion := player.get_animation(player.assigned_animation)
	motion.loop_mode = Animation.LOOP_LINEAR if _is_round(motion) else Animation.LOOP_PINGPONG


## Whether every part ends where it starts. A gear that is linked to a wheel may not.
func _is_round(motion: Animation) -> bool:
	for track in motion.get_track_count():
		var first: Variant = motion.track_get_key_value(track, 0)
		var last: Variant = motion.track_get_key_value(track, motion.track_get_key_count(track) - 1)
		if first is Quaternion:
			if first.angle_to(last) > 0.001:
				return false
		elif first.distance_to(last) > 0.00001:
			return false
	return true


## Bring the parts to this many percent of the motion.
func show_at(percent: float) -> void:
	player.pause()
	# At its very end, one that goes round would be at its start again.
	var end := player.current_animation_length - 0.00001
	player.seek(minf(player.current_animation_length * percent / 100, end), true)
	label.text = "%s: %.0f %%" % [player.assigned_animation, percent]


func _process(_delta: float) -> void:
	if player and player.is_playing():
		slider.set_value_no_signal(player.current_animation_position / player.current_animation_length * 100)


func _help() -> String:
	return EMPTY if model == null else HELP + PLAYS if player else HELP


## Center the model and make it 1 m across, so that light and clicks work at any size.
func _fit() -> void:
	var box := AABB()
	for part: MeshInstance3D in model.find_children("*", "MeshInstance3D", true, false):
		var its_box := part.global_transform * part.get_aabb()
		box = box.merge(its_box) if box.size else its_box
	var zoom := 1 / box.size.length()
	model.transform = Transform3D(Basis.from_scale(Vector3.ONE * zoom), -box.get_center() * zoom)


## Let clicks hit a part. The shape is made at the size it is shown, because Jolt drops
## triangles smaller than about a square millimeter.
func _make_solid(part: MeshInstance3D) -> void:
	var zoom := model.scale.x
	var corners := PackedVector3Array()  # not get_faces(), which rounds to 0.1 mm
	for i in part.mesh.get_surface_count():
		var surface := part.mesh.surface_get_arrays(i)
		for corner: int in surface[Mesh.ARRAY_INDEX]:
			corners.append(surface[Mesh.ARRAY_VERTEX][corner] * zoom)
	var shape := ConcavePolygonShape3D.new()
	shape.set_faces(corners)
	var collider := CollisionShape3D.new()
	collider.shape = shape
	var body := StaticBody3D.new()
	body.scale = Vector3.ONE / zoom
	body.add_child(collider)
	part.add_child(body)


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and event.keycode == KEY_SPACE and player:
		if player.is_playing():
			player.pause()
		else:
			player.play()
	elif event is InputEventMouseButton:
		match event.button_index:
			MOUSE_BUTTON_LEFT:
				held = null
				label.text = _help()
				if event.pressed:
					_grab(event.position)
			MOUSE_BUTTON_WHEEL_UP:
				distance = maxf(distance * 0.9, 0.3)
			MOUSE_BUTTON_WHEEL_DOWN:
				distance = minf(distance / 0.9, 10)
		_place_camera()
	elif event is InputEventMouseMotion:
		if held:
			held.follow(grabbed, event.position, camera)
			label.text = "%s: %.0f°" % [held.name, rad_to_deg(held.angle)]
		elif event.button_mask & MOUSE_BUTTON_MASK_LEFT:
			turn -= event.relative * 0.4
			turn.y = clampf(turn.y, -89, 89)
			_place_camera()
		else:
			var over := not _hit(event.position).is_empty()
			Input.set_default_cursor_shape(Input.CURSOR_POINTING_HAND if over else Input.CURSOR_ARROW)


func _grab(mouse: Vector2) -> void:
	var hit := _hit(mouse)
	if hit:
		held = hit["hinge"]
		if player:
			player.pause()
		held.look()
		grabbed = held.part.to_local(hit["position"])


## What the mouse is over: the nearest part, or the one that carries it, that can turn.
func _hit(mouse: Vector2) -> Dictionary:
	var from := camera.project_ray_origin(mouse)
	var to := from + camera.project_ray_normal(mouse) * 20
	var hit := get_world_3d().direct_space_state.intersect_ray(PhysicsRayQueryParameters3D.create(from, to))
	var node: Node = hit["collider"] if hit else null
	while node:
		for hinge in hinges:
			if hinge.part == node:
				return {"hinge": hinge, "position": hit["position"]}
		node = node.get_parent()
	return {}


func _place_camera() -> void:
	camera.rotation_degrees = Vector3(turn.y, turn.x, 0)
	camera.position = camera.basis.z * distance


func _add_light() -> void:
	for lamp: Array in [[Vector3(-50, 125, 0), 0.6, true], [Vector3(-30, -60, 0), 0.15, false]]:
		var sun := DirectionalLight3D.new()
		sun.rotation_degrees = lamp[0]
		sun.light_energy = lamp[1]
		sun.shadow_enabled = lamp[2]
		sun.directional_shadow_max_distance = 12
		# Lower than usual, or thin parts lose their shadow.
		sun.shadow_bias = 0.02
		sun.shadow_normal_bias = 0.5
		add_child(sun)
	var look := Environment.new()
	look.background_mode = Environment.BG_COLOR
	look.background_color = Color(0.72, 0.71, 0.69)
	look.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	look.ambient_light_color = Color(0.85, 0.92, 1)
	look.ambient_light_energy = 0.3
	look.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	look.ssao_enabled = true
	look.ssao_radius = 0.1
	var world := WorldEnvironment.new()
	world.environment = look
	add_child(world)

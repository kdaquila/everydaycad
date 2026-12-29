extends SceneTree
## Swings every hinge with a pretend mouse, plays the motion if there is one, and says
## whether each did what it should:
## godot_console --headless --path tools/godot --script check.gd -- C:/full/path/to/model.glb

var failed := 0


func _initialize() -> void:
	await process_frame
	var files := OS.get_cmdline_user_args()
	_expect("a file was given", not files.is_empty())
	for path in files:
		print(path.get_file())
		var viewer: Node3D = load("res://main.tscn").instantiate()
		root.add_child(viewer)
		var opened: bool = viewer.open(path)
		_expect("it opens", opened)
		await physics_frame
		await physics_frame
		if not opened:
			viewer.free()
			continue
		_expect("it has hinges or a motion", viewer.player != null or not viewer.hinges.is_empty())
		# The window is tiny without a screen, so the slider would be in the mouse's way.
		viewer.slider.hide()
		for hinge in viewer.hinges:
			_check(viewer, hinge)
		viewer.slider.visible = viewer.player != null
		if viewer.player:
			await _check_motion(viewer)
		viewer.free()
	print("FAILED: %d" % failed if failed else "All good")
	quit(1 if failed else 0)


func _expect(what: String, ok: bool) -> void:
	print("  ", "ok    " if ok else "FAILED ", what)
	if not ok:
		failed += 1


func _check(viewer: Node3D, hinge: RefCounted) -> void:
	print("  ", hinge.part.get_meta("extras"))
	var camera: Camera3D = viewer.camera
	var center: Vector3 = hinge.part.global_position
	var axis: Vector3 = (hinge.part.global_basis * hinge.axis).normalized()

	# A quarter turn takes what lies to one side of the axis round by the right-hand rule.
	var side := axis.cross(Vector3(0.3, 0.5, 0.7)).normalized()
	var tip: Vector3 = hinge.part.to_local(center + side)
	var limits := [hinge.low, hinge.high]
	hinge.low = -INF
	hinge.high = INF
	hinge.turn_to(PI / 2)
	_expect("turns the right way", hinge.part.to_global(tip).distance_to(center + axis.cross(side)) < 1e-3)
	_expect("stays on its hinge", hinge.part.global_position.distance_to(center) < 1e-5)
	hinge.low = limits[0]
	hinge.high = limits[1]
	hinge.turn_to(0)

	# Look along the axis, from whichever side the part can be seen, and grab it there.
	var start := rad_to_deg(hinge.angle)  # not 0 if the limits leave that out
	var low := rad_to_deg(hinge.low)
	var high := rad_to_deg(hinge.high)
	var up := Vector3.UP if absf(axis.y) < 0.9 else Vector3.FORWARD
	var arm := Vector3.ZERO
	for way: int in [1, -1]:
		if arm == Vector3.ZERO:
			camera.look_at_from_position(center + axis * way * 2, center, up)
			arm = _find_arm(viewer, hinge, center, axis)
	_expect("a click finds the part", arm != Vector3.ZERO)
	if arm == Vector3.ZERO:
		return
	var at := func(degrees: float) -> Vector2:
		return camera.unproject_position(center + arm.rotated(axis, deg_to_rad(degrees - start)))
	viewer._grab(at.call(start))
	_expect("and grabs it", viewer.held == hinge)
	var goal := clampf(start + 30, low, high)
	_drag(at, start, goal)
	_expect_angle("dragged", hinge, goal, 0.5)
	_drag(at, goal, start)
	for end: float in [high, low]:
		if is_inf(end):
			continue
		var past := end + (60 if end == high else -60)
		_drag(at, start, past)
		_expect_angle("dragged past its limit", hinge, end, 0.01)
		_drag(at, past, start)
		_expect_angle("and back", hinge, start, 0.5)

	# From the side, the axis is square to the view.
	camera.look_at_from_position(center + arm.slide(axis).normalized() * 2, center, axis)
	goal = start + 20 if start + 20 <= high else maxf(start - 20, low)
	_drag(at, start, goal)
	_expect_angle("dragged, seen edge on", hinge, goal, 1)
	_mouse(InputEventMouseButton.new(), at.call(goal))
	_expect("letting go lets go", viewer.held == null)
	hinge.turn_to(0)


func _check_motion(viewer: Node3D) -> void:
	var player: AnimationPlayer = viewer.player
	print("  ", player.assigned_animation, ", %.2f seconds" % player.current_animation_length)
	var parts: Array[Node] = viewer.model.find_children("*", "MeshInstance3D", true, false)
	var places := func() -> Array:
		return parts.map(func(part: Node3D) -> Transform3D: return part.global_transform)
	viewer.show_at(0)
	var first: Array = places.call()
	viewer.show_at(37)
	_expect("something moves", places.call() != first)
	for hinge in viewer.hinges:
		var before: Basis = hinge.part.basis
		hinge.look()
		hinge.turn_to(hinge.angle)
		_expect("a hinge can be swung on from there", hinge.part.basis.is_equal_approx(before))
	viewer.show_at(99.9)
	var late: Array = places.call()
	viewer.show_at(100)
	var last: Array = places.call()
	var is_near := true
	for i in last.size():
		var turned: float = last[i].basis.get_rotation_quaternion().angle_to(late[i].basis.get_rotation_quaternion())
		is_near = is_near and turned < 0.2
	_expect("the end of the slider is the end of the motion", is_near)
	viewer.show_at(0)
	var space := InputEventKey.new()
	space.keycode = KEY_SPACE
	space.pressed = true
	root.push_input(space)
	_expect("Space plays it", player.is_playing())
	for i in 5:
		await process_frame
	_expect("and the slider goes along", viewer.slider.value > 0)
	root.push_input(space)
	_expect("Space stops it", not player.is_playing())


func _expect_angle(what: String, hinge: RefCounted, goal: float, margin: float) -> void:
	var angle := rad_to_deg(hinge.angle)
	_expect("%s to %.2f, it is at %.2f" % [what, goal, angle], absf(angle - goal) < margin)


## The farthest triangle from the hinge where a click hits this part and no other.
func _find_arm(viewer: Node3D, hinge: RefCounted, center: Vector3, axis: Vector3) -> Vector3:
	var corners: PackedVector3Array = hinge.part.mesh.get_faces()
	var spots: Array[Vector3] = []
	for i in range(0, corners.size(), 3):
		var middle := (corners[i] + corners[i + 1] + corners[i + 2]) / 3
		spots.append(hinge.part.to_global(middle) - center)
	spots.sort_custom(func(a: Vector3, b: Vector3) -> bool:
		return a.slide(axis).length() > b.slide(axis).length())
	for spot in spots:
		var hit: Dictionary = viewer._hit(viewer.camera.unproject_position(center + spot))
		if hit and hit["hinge"] == hinge:
			return hit["position"] - center
	return Vector3.ZERO


func _drag(at: Callable, from: float, to: float) -> void:
	for i in range(1, 21):
		var event := InputEventMouseMotion.new()
		event.button_mask = MOUSE_BUTTON_MASK_LEFT
		_mouse(event, at.call(lerpf(from, to, i / 20.0)))


## Send it through the window, as a real mouse would.
func _mouse(event: InputEventMouse, at: Vector2) -> void:
	if event is InputEventMouseButton:
		event.button_index = MOUSE_BUTTON_LEFT
	event.position = at
	root.push_input(event)

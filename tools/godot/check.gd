extends SceneTree
## Swings every hinge with a pretend mouse, and says whether each did what it should:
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
		_expect("it has hinges", opened and not viewer.hinges.is_empty())
		for hinge in viewer.hinges:
			_check(viewer, hinge)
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

	# Look along the axis, and find a spot on the part itself to grab.
	var up := Vector3.UP if absf(axis.y) < 0.9 else Vector3.FORWARD
	camera.look_at_from_position(center + axis * 2, center, up)
	var arm := _find_arm(viewer, hinge, center, axis)
	_expect("a click finds the part", arm != Vector3.ZERO)
	if arm == Vector3.ZERO:
		return
	var at := func(degrees: float) -> Vector2:
		return camera.unproject_position(center + arm.rotated(axis, deg_to_rad(degrees)))
	viewer._grab(at.call(0))
	_expect("and grabs it", viewer.held == hinge)
	_drag(at, 0, 30)
	_expect("dragged to 30, it is at %.2f" % rad_to_deg(hinge.angle), absf(rad_to_deg(hinge.angle) - 30) < 0.5)
	for way: int in [1, -1]:
		var end: float = rad_to_deg(hinge.high if way > 0 else hinge.low)
		if is_inf(end):
			continue
		_drag(at, 0, end + way * 60)
		_expect("dragged past %.0f, it stops at %.2f" % [end, rad_to_deg(hinge.angle)], absf(rad_to_deg(hinge.angle) - end) < 0.01)
		_drag(at, end + way * 60, 0)
		_expect("and comes back to %.2f" % rad_to_deg(hinge.angle), absf(rad_to_deg(hinge.angle)) < 0.5)

	# From the side, the axis is square to the view.
	camera.look_at_from_position(center + arm.normalized() * 2, center, axis)
	_drag(at, 0, 20)
	_expect("seen edge on, it is at %.2f" % rad_to_deg(hinge.angle), absf(rad_to_deg(hinge.angle) - 20) < 1)
	_mouse(InputEventMouseButton.new(), at.call(20))
	_expect("letting go lets go", viewer.held == null)
	hinge.turn_to(0)


## The farthest place from the hinge where a click hits this part and no other.
func _find_arm(viewer: Node3D, hinge: RefCounted, center: Vector3, axis: Vector3) -> Vector3:
	var flat := axis.cross(Vector3(0.3, 0.5, 0.7)).normalized()
	for i in range(40, 2, -1):
		for degrees in range(0, 360, 10):
			var spot := flat.rotated(axis, deg_to_rad(degrees)) * i * 0.02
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

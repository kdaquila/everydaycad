extends RefCounted
## One hinge, read from the extras of the part that turns. That part's origin is on it.

var part: Node3D
var name: String
var axis: Vector3  ## In the part's own space, as glTF and Godot both have Y up.
var low := -INF
var high := INF
var angle := 0.0  ## In radians, from where the part was built.

var _built: Basis


func _init(node: Node3D, data: Dictionary) -> void:
	part = node
	name = data["name"]
	axis = Vector3(data["axis"][0], data["axis"][1], data["axis"][2]).normalized()
	low = deg_to_rad(data.get("min", -INF))
	high = deg_to_rad(data.get("max", INF))
	_built = node.basis


## Something else can have turned it since, such as the motion in the file.
func look() -> void:
	var turn := Quaternion((_built.inverse() * part.basis).orthonormalized())
	var now := 2 * atan2(Vector3(turn.x, turn.y, turn.z).dot(axis), turn.w)
	for each: float in [now, now + TAU, now - TAU]:
		if each >= low - 0.001 and each <= high + 0.001 and absf(each - angle) < absf(now - angle):
			now = each
	if now < low - 0.001:
		now += TAU
	elif now > high + 0.001:
		now -= TAU
	angle = clampf(now, low, high)


func turn_to(value: float) -> void:
	angle = clampf(value, low, high)
	part.basis = _built * Basis(axis, angle)


## Turn so that a point of the part, in its own space, looks as close to the mouse as it
## can. Small steps from where it is now keep it from jumping between its two limits.
func follow(point: Vector3, mouse: Vector2, camera: Camera3D) -> void:
	var step := deg_to_rad(10)
	while step > 0.0001:
		var before := _distance(angle, point, mouse, camera)
		var ahead := clampf(angle + step, low, high)
		var back := clampf(angle - step, low, high)
		if _distance(ahead, point, mouse, camera) < before:
			turn_to(ahead)
		elif _distance(back, point, mouse, camera) < before:
			turn_to(back)
		else:
			step /= 2


func _distance(value: float, point: Vector3, mouse: Vector2, camera: Camera3D) -> float:
	var turned := part.transform
	turned.basis = _built * Basis(axis, value)
	var place: Vector3 = part.get_parent_node_3d().global_transform * turned * point
	return camera.unproject_position(place).distance_to(mouse)

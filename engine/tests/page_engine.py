"""The real engine, for the page's tests that compare the two.

`web/src/testEngine.ts` starts this, and lends it to one file of tests after the
other, as loading the libraries takes seconds. Each line that comes in is one job, and
gets one line back.
"""

import json
import os
import pkgutil
import sys
import traceback
from contextlib import redirect_stdout
from importlib import import_module
from io import StringIO
from typing import Any

from pydantic import TypeAdapter

import everydaycad
from everydaycad.format import FormatError
from everydaycad.joint_desk import JointDesk
from everydaycad.joint_desk import Question as AboutJoints
from everydaycad.sketch_desk import Question as AboutSketch
from everydaycad.sketch_desk import SketchDesk

questions: TypeAdapter[Any] = TypeAdapter(AboutSketch | AboutJoints)


# All of them, as `run` can only put back what is here before the script.
modules = [
    import_module(f"everydaycad.{it.name}")
    for it in pkgutil.iter_modules(everydaycad.__path__)
    if not it.name.startswith("__")
]


def run(script: str, given: str) -> str:
    """What it prints. What it replaces in a module of the engine is put back, for the
    next one, but not what it changes in a class."""
    printed, before = StringIO(), sys.stdin
    kept = [(vars(module), dict(vars(module))) for module in modules]
    sys.stdin = StringIO(given)
    try:
        with redirect_stdout(printed):
            exec(compile(script, "script", "exec"), {"__name__": "__main__"})
    finally:
        sys.stdin = before
        for now, then in kept:
            now.update(then)
    return printed.getvalue()


def main() -> None:
    # What Open CASCADE prints by itself must not get in between the replies.
    replies = os.fdopen(os.dup(1), "w", encoding="utf-8", newline="\n")
    os.dup2(2, 1)
    sketches, joints = SketchDesk(), JointDesk()
    for line in sys.stdin:
        job = json.loads(line)
        reply: dict[str, Any] = {}
        try:
            if job["do"] == "start":  # for the next file of tests
                sketches, joints = SketchDesk(), JointDesk()
            elif job["do"] == "run":
                reply["said"] = run(job["script"], job["given"])
            else:
                question = questions.validate_python(job["question"])
                is_joint = isinstance(question, AboutJoints.__value__)
                answer = (joints if is_joint else sketches).answer(question)
                reply["said"] = answer.model_dump_json(exclude_none=True)
        except FormatError as error:
            reply["said"] = json.dumps(str(error))
        except BaseException:
            reply["error"] = traceback.format_exc()
        print(json.dumps(reply), file=replies, flush=True)


if __name__ == "__main__":
    main()

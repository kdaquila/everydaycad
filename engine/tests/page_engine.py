"""The real engine, for the page's tests that compare the two.

`web/src/testEngine.ts` starts this, and lends it to one file of tests after the
other, as loading the libraries takes seconds. Each line that comes in is one job, and
gets one line back.
"""

import json
import os
import sys
import traceback
from contextlib import redirect_stdout
from io import StringIO
from typing import Any

from pydantic import TypeAdapter

import everydaycad.importing  # noqa: F401 -- `run` only puts back what is here already.
from everydaycad.format import FormatError
from everydaycad.joint_desk import JointDesk
from everydaycad.joint_desk import Question as AboutJoints
from everydaycad.sketch_desk import Question as AboutSketch
from everydaycad.sketch_desk import SketchDesk

questions: TypeAdapter[Any] = TypeAdapter(AboutSketch | AboutJoints)


def run(script: str, given: str) -> str:
    """What it prints, as if it had a process for itself: what it replaces in a module
    of the engine is put back, for the next one."""
    printed, before = StringIO(), sys.stdin
    modules = [it for name, it in sys.modules.items() if name.startswith("everydaycad")]
    kept = [(vars(module), dict(vars(module))) for module in modules]
    sys.stdin = StringIO(given)
    try:
        with redirect_stdout(printed):
            exec(compile(script, "script", "exec"), {"__name__": "__main__"})
    finally:
        sys.stdin = before
        for now, then in kept:
            now.clear()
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

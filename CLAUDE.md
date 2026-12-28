# Rules for agents

To do an issue, use the skill `issue`. To merge a pull request, use `finish`, and only if the user has told you to merge. Both are in `.claude/skills/`.

The repository is public. The user's name, address and folders never go in it.

## Before a pull request is merged

GitHub checks every pull request, on the exact commit that would go to `main`, on Windows and Linux. That check has to pass.

- On the computer, run only the tests of what you change, and near the end the dormant ones of that area. Not the full check, as several sessions work here at the same time.
- `npm run check -- package` is quick and runs all that isn't a test: format, lint, types and the build. Run it before you push.
- The last job of the check on GitHub is called `result`. It says `CHECK PASSED` or `CHECK FAILED`, with the time of every machine. `gh pr checks 12 --watch` waits for it.
- A push starts it again and stops the one before. So push when you are done, and not after each commit.
- A test that fails now and then is a fault to fix. Don't just start the check again.

## The tests have a time budget

The slowest machine should take 4 minutes, from its start to its end, with setting it up. Over that it warns, and over 6 minutes the check fails. Both numbers are in `test-budget.json`, and changing them needs the owner's yes.

- **The time belongs to whoever has the open pull request.** "Those tests aren't from my change" is no reason to leave it.
- Trimming tests from other work is always in scope.
- When it is over, bring it back to 4:00, not just under 6:00. Each machine lists its slowest tests and files at the end of its log: `gh run view --job <number> --log`.
- The number of machines is fixed. Adding one, or moving tests to another, is no way to make room, unless the owner says yes.
- Make slow tests faster first: share what is slow to start, use smaller shapes, wait less, repeat random runs less often.
- Then make dormant those that add the least, such as near duplicates and long random runs. Keep at least one awake test for each feature and for each bug that was fixed.
- Never delete a test for being slow.

A dormant test is kept, but the check leaves it out. When you change an area, run its dormant tests by hand: `npm run dormant -- saving` runs those in files with "saving" in their path, and `npm run dormant` all of them. They take turns across all worktrees, so run them in the background.

To make one dormant:

- Engine: `@pytest.mark.dormant` above it, or `dormant(value)` from `engine/tests/dormant.py` for one value in `parametrize`.
- Page: `test("its name", { tags: "dormant" }, () => …)`.

# Rules for agents

To do an issue, use the skill `issue`. To merge a pull request, use `finish`, which says when you may. Both are in `.claude/skills/`.

The repository is public. The user's name, address and folders never go in it.

## How it is checked

- **A pull request gets the quick check:** format, lint, types and build, on the exact commit that would go to `main`. Its last job is called `result`. `gh pr checks 12 --watch` waits for it. Run the same on the computer before you push: `npm run check -- package`.
- **The tests run on `main` after each merge,** on Windows and Linux, and the dormant ones every night.
- **If the tests fail on `main`, whoever merged that repairs it right away.** Until then nothing else lands.
- On the computer, run the tests of what you change, before the pull request. Not the full check, as several sessions work here at the same time. For a change that could break tests elsewhere, push the branch once `npm run finish` finds nothing private, and run them all on GitHub: `gh workflow run tests.yml --ref <branch>`.
- A test that fails now and then is a fault to fix. Don't just start it again.

## The tests have a time budget

The slowest machine should take 4 minutes, from its start to its end, with setting it up. Over 6 minutes the tests fail. Both numbers are in `test-budget.json`. Changing them, or the number of machines, needs the owner's yes.

- Over 4 minutes doesn't hold up a pull request. If the last five runs on `main` are typically over it, `npm run finish` says so, and that gets an issue of its own.
- Whoever does that brings it back to 4:00, whoever wrote the slow tests. Each machine lists its slowest ones at the end of its log: `gh run view --job <number> --log`.
- Make slow tests faster first: share what is slow to start, use smaller shapes, wait less, repeat random runs less often.
- Then make dormant those that add the least, such as near duplicates and long random runs. Keep at least one awake test for each feature and for each bug that was fixed.
- Never delete a test for being slow.

To make one dormant:

- Engine: `@pytest.mark.dormant` above it, or `dormant(value)` from `engine/tests/dormant.py` for one value in `parametrize`.
- Page: `test("its name", { tags: "dormant" }, () => …)`.

To look into one, `npm run dormant -- saving` runs the dormant tests in files with "saving" in their path.

# Rules for agents

## The tests have a time budget

The whole check should take 4 minutes on GitHub, on Windows and on Linux. Over that it warns. Over 6 minutes it fails. Both numbers are in `test-budget.json`, and changing them needs the owner's yes.

- **The time belongs to whoever has the open pull request.** "Those tests aren't from my change" is no reason to leave it.
- Trimming tests from other work is always in scope.
- When it is over, bring it back to 4:00, not just under 6:00.
- Make slow tests faster first: share what is slow to start, use smaller shapes, wait less, repeat random runs less often.
- Then make dormant those that add the least, such as near duplicates and long random runs. Keep at least one awake test for each feature and for each bug that was fixed.
- Never delete a test for being slow.
- When you change an area, run its dormant tests by hand.

A dormant test is kept, but `npm run check` leaves it out. To make one dormant:

- Engine: `@pytest.mark.dormant` above it, or `dormant(value)` from `engine/tests/dormant.py` for one value in `parametrize`.
- Page: `test("its name", { tags: "dormant" }, () => …)`.

## Commands

- `npm run check` runs every check, as GitHub does.
- `npm run dormant` runs all dormant tests, and `npm run dormant -- saving` those in files with "saving" in their path.
- `npm run fix` fixes formatting and the simpler lint problems.

On GitHub, the summary of the Check run says how long it took and lists the slowest tests and files.

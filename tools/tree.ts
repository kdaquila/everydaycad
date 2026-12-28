/**
 * Ends a program together with everything that it started. Run as a program, it does that once its own
 * input ends: `check.ts` starts one, because whatever kills a check may leave its tests running.
 */

import { execFileSync } from "node:child_process";

function run(command: string, ...args: string[]) {
  return execFileSync(command, args, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
}

export function endTree(pid: number) {
  if (process.platform !== "win32") {
    ignoring(() => process.kill(-pid, "SIGKILL")); // It was started as a group.
    return;
  }
  ignoring(() => run("taskkill", "/T", "/F", "/PID", String(pid)));
  // If the first one is gone already, the ones it started still have its number.
  const find = `(Get-CimInstance Win32_Process -Filter 'ParentProcessId=${pid}').ProcessId`;
  ignoring(() => {
    for (const child of run("powershell", "-NoProfile", "-Command", find).split(/\s+/))
      if (child) ignoring(() => run("taskkill", "/T", "/F", "/PID", child));
  });
}

/** What isn't there any more can't be ended, and that is fine. */
function ignoring(action: () => void) {
  try {
    action();
  } catch {}
}

if (import.meta.main) {
  let isDone = false;
  process.stdin.on("data", () => (isDone = true));
  process.stdin.on("close", () => {
    if (!isDone) endTree(Number(process.argv[2]));
  });
}

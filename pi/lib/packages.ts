import { DefaultPackageManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Returns the install directory of the package of pi's settings whose
 * `package.json` has the name `name`, from any source (npm, git or a path).
 *
 * @param name The `name` field of the package's `package.json`.
 * @param cwd The directory whose project settings apply.
 * @param agentDir pi's agent directory.
 *
 * @returns The directory, or undefined when no installed package has that name.
 */
export function installedPackageDir(name: string, cwd: string, agentDir: string): string | undefined {
  const manager = new DefaultPackageManager({ cwd, agentDir, settingsManager: SettingsManager.create(cwd, agentDir) });
  return manager.listConfiguredPackages().find(({ installedPath }) => installedPath !== undefined && packageName(installedPath) === name)
    ?.installedPath;
}

/** Returns the `name` of the `package.json` in `dir`, or undefined when it has none. */
function packageName(dir: string): string | undefined {
  try {
    return (JSON.parse(readFileSync(join(dir, "package.json"), "utf8")) as { name?: string }).name;
  } catch {
    return undefined;
  }
}

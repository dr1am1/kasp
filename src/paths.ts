import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function findPackageRoot(startUrl: string = import.meta.url): string {
  return resolve(dirname(fileURLToPath(startUrl)), "..", "..");
}

export function resolveProjectPath(packageRoot: string, ...parts: string[]): string {
  return resolve(packageRoot, ...parts);
}


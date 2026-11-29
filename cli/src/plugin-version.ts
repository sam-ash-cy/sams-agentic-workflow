// Claude Code copies a plugin into its cache at install and never refreshes it on its
// own, so the hooks can run an old snapshot while `saw` on PATH runs newer code.
// pluginDrift compares three versions: the installed snapshot, its marketplace source
// (a directory marketplace's .claude-plugin/plugin.json) and this saw's own.
import { readFileSync } from "node:fs";
import { join } from "node:path";

const NAME = "sams-agentic-workflow";
const ID = `${NAME}@${NAME}`;

const readJson = (path: string): unknown => {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return undefined;
  }
};

export function pluginDrift(configDir: string, ownVersion: string | undefined): string | undefined {
  const installed = readJson(join(configDir, "plugins", "installed_plugins.json")) as { plugins?: Record<string, { version?: string }[]> } | undefined;
  const version = installed?.plugins?.[ID]?.[0]?.version;
  if (typeof version !== "string") return undefined;
  const market = readJson(join(configDir, "plugins", "known_marketplaces.json")) as Record<string, { source?: { source?: string; path?: string } }> | undefined;
  const src = market?.[NAME]?.source;
  const source = src?.source === "directory" && typeof src.path === "string" ? (readJson(join(src.path, ".claude-plugin", "plugin.json")) as { version?: string } | undefined)?.version : undefined;
  const parts: string[] = [];
  if (typeof source === "string" && source !== version) parts.push(`its source is ${source}`);
  if (ownVersion && ownVersion !== version) parts.push(`this saw is ${ownVersion}`);
  if (!parts.length) return undefined;
  return `the installed saw plugin is ${version}, but ${parts.join(" and ")}: run \`claude plugin marketplace update ${NAME}\`, then \`claude plugin update ${ID}\`, then restart Claude Code`;
}

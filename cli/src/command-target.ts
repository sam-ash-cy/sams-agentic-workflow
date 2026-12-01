// The folder a Bash command acts on: its `git -C <dir>` or a leading `cd <dir>` when given,
// else the session's. The verify and branch checks measure that repo, worktree and branch,
// not whatever checkout the session happened to start in. A shell variable or expansion
// can't be resolved here, so it stays on the session's folder: never looser than before.
const GIT_DIR = /(?:^|[;&|\n(]\s*)git\s+(?:-c\s+\S+\s+|--[\w-]+\s+)*-C\s+("[^"]+"|'[^']+'|\S+)/;
const CD_DIR = /^\s*cd\s+("[^"]+"|'[^']+'|\S+)\s*(?:&&|;)/;

export function commandTarget(command: string, cwd: string): string {
  const m = GIT_DIR.exec(command) ?? CD_DIR.exec(command);
  if (!m) return cwd;
  const dir = (m[1] ?? "").replace(/^["']|["']$/g, "");
  if (!dir || /[$%`~]/.test(dir)) return cwd;
  return /^([A-Za-z]:)?[\\/]/.test(dir) ? dir : `${cwd}/${dir}`;
}

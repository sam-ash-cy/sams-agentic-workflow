import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { addProject, deadProjects, inspectProject, listProjects, projectsFile, pruneProjects, registerProject, removeProject, sawHome } from "../src/projects";
import { run } from "../src/main";

const tmp = (): string => mkdtempSync(join(tmpdir(), "saw-proj-"));
function project(toml?: string): string {
  const dir = tmp();
  mkdirSync(join(dir, ".git"));
  if (toml !== undefined) writeFileSync(join(dir, "workflow.toml"), toml);
  return dir;
}

// Tests call saw init and task start, which register their temp dirs. Without the
// bunfig.toml preload those land in the owner's real ~/.saw/projects.json.
test("tests never use the real saw home", () => {
  expect(sawHome()).not.toBe(join(homedir(), ".saw"));
  expect(sawHome().startsWith(tmpdir())).toBe(true);
});

describe("registry", () => {
  test("register is idempotent and keeps the first added date", () => {
    const home = tmp();
    const dir = project("");
    expect(registerProject(dir, home)).toBe(true);
    const first = listProjects(home);
    expect(first).toHaveLength(1);
    expect(registerProject(dir, home)).toBe(true);
    const second = listProjects(home);
    expect(second).toHaveLength(1);
    expect(second[0]!.added).toBe(first[0]!.added);
    expect(second[0]!.name).toBeTruthy();
  });

  test("a broken projects.json never throws", () => {
    const home = tmp();
    writeFileSync(projectsFile(home), "{ not json");
    expect(listProjects(home)).toEqual([]);
    expect(() => registerProject(project(""), home)).not.toThrow();
  });

  test("remove forgets the entry and leaves the folder alone", () => {
    const home = tmp();
    const dir = project("");
    registerProject(dir, home);
    expect(removeProject(dir, home)).toBe(true);
    expect(listProjects(home)).toHaveLength(0);
    expect(readFileSync(join(dir, "workflow.toml"), "utf8")).toBe("");
    expect(removeProject(dir, home)).toBe(false);
  });

  test("add rejects a folder that does not exist", () => {
    const r = addProject(join(tmp(), "nope"), tmp());
    expect(r.ok).toBe(false);
    expect(r.problem).toBeTruthy();
  });

  test("add stores a folder that is not set up, and says so", () => {
    const home = tmp();
    const r = addProject(project(), home);
    expect(r.ok).toBe(true);
    expect(r.inspection?.state).toBe("not set up");
    expect(listProjects(home)).toHaveLength(1);
  });
});

describe("inspectProject", () => {
  test("ready", () => {
    expect(inspectProject(project('[tokens]\nmode = "soft"\n')).state).toBe("ready");
  });
  test("not set up", () => {
    expect(inspectProject(project()).state).toBe("not set up");
  });
  test("broken settings", () => {
    const r = inspectProject(project("[tokens\nmode = "));
    expect(r.state).toBe("broken settings");
    expect(r.problems.length).toBeGreaterThan(0);
  });
  test("missing", () => {
    expect(inspectProject(join(tmp(), "gone")).state).toBe("missing");
  });
});

// Plan 14 WP0.2: entries whose folder is gone (old test temp dirs, deleted repos).
describe("prune", () => {
  test("prune forgets only entries whose folder is gone", () => {
    const home = tmp();
    const kept = project("");
    const gone = project("");
    registerProject(kept, home);
    registerProject(gone, home);
    rmSync(gone, { recursive: true });
    expect(deadProjects(home).map((p) => p.path)).toEqual([listProjects(home)[1]!.path]);
    expect(pruneProjects(home)).toHaveLength(1);
    expect(listProjects(home)).toHaveLength(1);
    expect(pruneProjects(home)).toEqual([]);
  });

  test("saw doctor --fix prunes the registry under SAW_HOME; plain doctor leaves it", () => {
    const home = process.env.SAW_HOME!;
    const gone = project("");
    registerProject(gone, home);
    rmSync(gone, { recursive: true });
    const before = listProjects(home).length;
    run(["doctor", "--no-plugin"], tmp());
    expect(listProjects(home)).toHaveLength(before);
    run(["doctor", "--fix", "--no-plugin"], tmp());
    expect(deadProjects(home)).toEqual([]);
  });
});

test.skipIf(process.platform === "win32" || process.getuid?.() === 0)("prune keeps a project it cannot reach (EACCES), as on an unmounted drive", () => {
  const home = tmp();
  const parent = tmp();
  const inner = join(parent, "repo");
  mkdirSync(inner);
  registerProject(inner, home);
  chmodSync(parent, 0o000);
  try {
    expect(deadProjects(home)).toEqual([]);
    expect(pruneProjects(home)).toEqual([]);
    expect(listProjects(home)).toHaveLength(1);
  } finally {
    chmodSync(parent, 0o755);
  }
});

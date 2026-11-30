# Upgrade from 1.x to 2.0

2.0 changes defaults, not just features. With `automation = "auto"` (the new default), a code prompt opens a task, every enforcement mode is hard, branch names must follow `<type>/<description>`, and only a reviewer subagent's signed verdict passes a review check. See [FEATURES.md](../FEATURES.md#automation-baseline-200-beta1) for the full list. To keep 1.x behaviour, set `automation = "assisted"` (step 5).

Run each step with `--dry-run` first where it has one, and read the output before the real run.

## 1. Update the clone and the plugin

**Installed with the old README `/plugin` commands (no clone)?** That route never cloned the repo or put `saw` on PATH, and its marketplace tracks GitHub's default branch (1.x). Switch to the clone first. The bootstrap then re-adds the marketplace from the clone and installs the plugin from it:

```bash
git clone https://github.com/sam-ash-cy/sams-agentic-workflow.git ~/sams-agentic-workflow
export PATH="$HOME/sams-agentic-workflow/bin:$PATH"   # also add to ~/.bashrc or ~/.zshrc
claude plugin marketplace remove sams-agentic-workflow
sh ~/sams-agentic-workflow/bootstrap.sh --dry-run
sh ~/sams-agentic-workflow/bootstrap.sh
```

Windows: the clone and PATH commands are in [STARTUP.md](../STARTUP.md#1-clone-and-put-saw-on-your-path). Then go on to step 2.

**Already have a clone:**

```bash
cd ~/sams-agentic-workflow
git pull
claude plugin marketplace update sams-agentic-workflow
claude plugin update sams-agentic-workflow@sams-agentic-workflow
sh bootstrap.sh            # or .\bootstrap.ps1; refreshes saw-workflow.md, backing up the old one
```

Restart Claude Code afterwards: the installed plugin is a snapshot and only reloads on restart. `saw doctor` warns while the snapshot differs from the clone.

Check that `saw` is still on your PATH and runnable (`saw doctor --no-plugin`). If it says `permission denied`, your clone predates the fix for `bin/saw`'s exec bit: `git pull` again, or run `chmod +x ~/sams-agentic-workflow/bin/saw`.

## 2. Update the project templates

In each project:

```bash
saw init --upgrade --dry-run
saw init --upgrade
```

Template files you haven't edited are updated. Edited ones are listed as `kept (edited)` for you to merge by hand.

## 3. Rewrite merged and deprecated settings

```bash
saw migrate --dry-run
saw migrate               # add --global to also rewrite ~/.saw/config.toml
```

`saw migrate` folds the old per-feature toggles into the merged groups (`features.insights`, `features.context`, `features.recommend`, `pipeline.stages`). It names deprecated settings (`features.implementer`, `review_session.enabled`) without rewriting them; remove those yourself. Comments survive.

## 4. Sync and check

```bash
saw sync --dry-run
saw sync
saw doctor --hooks
```

`saw sync` writes the resolved settings, the agent models and the matching Claude Code permission rules. Run `saw sync --scope global` too if you changed the global layer. `saw doctor` should end with `saw doctor: ok`; `saw doctor --fix` repairs `.gitignore` and forgets registered projects whose folder is gone.

## 5. Optional: keep 1.x behaviour

```bash
saw config set automation assisted --scope global   # every project on this machine
saw config set automation assisted                  # this project only (local layer)
```

`assisted` keeps v1's soft defaults. `manual` also turns off opening tasks from the prompt. Either way, a committed `workflow.toml` can still only tighten guardrails.

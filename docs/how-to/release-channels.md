# Pick a release channel

Releases are tagged `vX.Y.Z` (pre-releases `vX.Y.Z-beta.N`) and listed on the GitHub Releases page with notes from [CHANGELOG.md](../../CHANGELOG.md). Most people should stay on **Stable**.

| Channel | Add the marketplace with | `marketplace update` moves to |
|---|---|---|
| Stable (recommended) | `https://github.com/sam-ash-cy/sams-agentic-workflow.git#stable` | each final release |
| Beta | `...sams-agentic-workflow.git#beta` | every release, betas included |
| Pinned | `...sams-agentic-workflow.git#v2.0.0` | nothing; re-add at a new tag to upgrade |
| Latest | `...sams-agentic-workflow.git` | every merge to `main`: releases and hotfixes only |

## Switch channel

```bash
claude plugin marketplace remove sams-agentic-workflow
claude plugin marketplace add https://github.com/sam-ash-cy/sams-agentic-workflow.git#beta
claude plugin marketplace update sams-agentic-workflow
```

With a local clone, run `git checkout stable` (or a tag) instead of `git pull` on `main`. Then restart Claude Code and run `saw doctor`; it flags manifests whose versions disagree.

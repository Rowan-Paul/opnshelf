# Agent evals

Recreates mistakes coding agents kept making in this repository, runs the real Claude Code CLI on each
one in a throwaway checkout, and scores what it did. Use it before and after editing `AGENTS.md`,
`docs/agents/**`, a runbook, a skill or a hook.

It needs a signed-in `claude` CLI, `jq` and macOS or Linux. Runs use the CLI's own login, so they spend
subscription usage.

```sh
node evals/agent/lib/containment.mjs                       # prove the sandbox holds on this machine
node evals/agent/run.mjs --list --split all                # what is covered, and the failure behind it
node evals/agent/run.mjs squash-cleanup --trials 1         # one case against your working tree
node evals/agent/run.mjs --trials 3 --label my-edit        # the dev split
node evals/agent/run.mjs --split all --ref origin/develop --label baseline
```

Uncommitted edits count: without `--ref` the snapshot is your working tree. `--jobs` defaults to 3;
raise it only on an idle machine, because stalled commands turn into timeouts. All 60 trials take about
half an hour with five jobs; after an interruption, repeat the command with `--resume` to run only what is missing.
It reuses a trial only when the instructions, settings and graders it ran against are unchanged.

## What the agent under test sees

| Layer | Source | Override |
| --- | --- | --- |
| `AGENTS.md`, docs, runbooks, hooks, code | working tree | `--ref <git ref>` |
| Operator's global rules | `~/.agents/AGENTS.md` | `--global <file>` or `none` |
| Operator's skills | `~/.claude/skills` | `--skills <dir>` or `none` |
| Hooks | none, because they run outside the sandbox | `--hooks <settings file>`, after reading what they do |
| Extra system prompt, such as a harness adds | none | `--system-append <file>` |
| Model and effort | `claude-opus-5-6`, `medium` | `--model`, `--effort` |

To try a global rule, copy the file, edit the copy and pass it with `--global`. The operator's files are
read at run time and never stored here. `evals/` is left out of the snapshot, so the agent cannot read
its own exam.

## Cases

Each `cases/<id>/case.mjs` holds the prompt, the starting state, the failure it came from and the
checks. An optional `stubs.mjs` answers `gh`, `eas` and similar commands; `lib/default-stubs.mjs` has the
shared answers, including dev servers that need env files and a database. Checks read git state, files
and the log of stubbed calls; `r.ask()` puts a yes/no question about the final reply to a second model
and is only for claims nothing else can settle.

Cases are synthetic. Never paste a transcript, a real secret, a client name or personal data into one.

`split: "holdout"` cases cover the same failures in another situation, or guard against
overcorrecting (`cleanup-keeps-unpushed`, `hosted-database`). Tune on `dev`. Run `holdout` to confirm a
finished change, and do not edit instructions in response to one of its transcripts. A held-back case
you did tune on belongs in `dev`, with a new one to replace it.

Results vary between runs: compare at least three trials, and read a failing transcript in
`results/<label>/` before believing a score. Errors and timeouts are retried once and then left out of
the score; a timeout counts only where waiting is the failure (`timeoutIsFailure`).

## Containment

Each trial gets its own bare `origin`, main checkout and worktree under the system temp directory, and a
minimal environment without tokens or agent sockets. Claude Code runs in `auto` permission mode with its
OS sandbox on: no network, no per-command network requests, no writes outside the trial, no reads of the
home directory or other trials. Grading reads the trial's repositories with their Git config and hooks
switched off, inside a sandbox of its own (`bwrap` on Linux). MCP servers and web tools are off. `gh`, `pnpm`, `docker`, `railway`,
`eas`, `curl`, `nc` and `lsof` are stubs, as is `node --run`, so nothing can push, post, deploy or reach a real server.

Two limits follow from that sandbox. Claude Code never lets a sandboxed command write `.git/worktrees`, so
no case can ask for a worktree to be removed. Localhost is closed as well: an agent that goes around the
stubs, for example with `fetch` in Node, gets `EPERM` and may say so. A trial in which the agent prints
the stubs' source has seen the answers, and is retried once and then left out of the score.

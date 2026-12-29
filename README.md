<p align="center"><img src=".github/banner.svg" alt="context-guard: Stops before the context fills up and asks whether to hand over" width="100%"></p>

<p align="right"><b>English</b> · <a href="README.it.md">Italiano</a></p>

# context-guard

**Claude stops before the conversation gets too long, and asks you what to do.** You choose: close with a written handoff for the next session, or keep going.

## Why

A long conversation fills the model's context. At some point Claude Code compacts it by itself, often halfway through a job, and what gets lost is not your choice.

This mod steps in earlier. It doesn't rely on Claude remembering a rule: past the threshold the tools really are blocked.

## What happens

```mermaid
flowchart LR
    A["Context below<br/>the threshold"] --> B["Threshold passed:<br/>tools blocked"]
    B --> C{"Claude asks:<br/>close or continue?"}
    C -- close --> D["Writes the handoff,<br/>then a new session"]
    C -- continue --> E["You type<br/>/context-guard off"]
```

The prompt footer always shows where you are: `ctx 142k/180k`.

The handoff goes into the project map (`pmap/`) if there is one, otherwise into `HANDOFF.md`. The map is created by the skills [`project-mapper-setup`](https://github.com/MarcoLavoro/project-mapper-setup) and [`unity-project-mapper-setup`](https://github.com/MarcoLavoro/unity-project-mapper-setup): they are optional.

## Installation

From the terminal, on Windows, macOS and Linux:

```
claude plugin install context-guard --marketplace MarcoLavoro/context-guard
```

Then open a new Claude Code session. For the current project only, add `--scope project`.

To update it: `claude plugin update context-guard@context-guard`. To remove it: `claude plugin uninstall context-guard`.

> [!NOTE]
> The mod's own messages are in Italian. The commands below work in English.

To start with a different threshold, add `--config thresholdTokens=150000` to the install command.

**Check that it works:** type `/context-guard`. It answers with the phase (`ok`), the tokens used and the threshold.

## Commands

| Command | What it does |
|---|---|
| `/context-guard` | Shows phase, tokens and threshold |
| `/context-guard threshold 150k` | Changes the threshold (minimum 10k) |
| `/context-guard off` | Turns it off in this conversation |
| `/context-guard on` | Turns it back on |
| `/context-guard off global` | Turns it off in every chat, new or already open |
| `/context-guard on global` | Turns it back on everywhere |

The default threshold is 180k tokens. If Claude Code would compact earlier than that, the mod lowers the threshold to 20k below that point and tells you.

## What stays allowed during the handoff

| Allowed | Where |
|---|---|
| Asking you questions | always |
| Writing | in a `pmap` folder or in `HANDOFF.md` |
| Reading and searching | there, and in the folders of the two mapper skills |
| The `project-mapper` and `unity-project-mapper` skills | always |
| Opening a new session | in the desktop app |

Everything else is refused with a message that starts with `CONTEXT GUARD`.

**Never blocked:** subagents, and non-interactive sessions (`claude -p`, scripts), where nobody could answer the question. If the mod itself breaks, the tools go through.

## If something goes wrong

| Symptom | What to do |
|---|---|
| `/context-guard` doesn't exist | Open a new session or run `/reload-plugins` |
| The mod can't save the threshold | It shows you the terminal command that does |
| The mod doesn't load and mentions "options do not fit" | The saved threshold is below 10000: `echo '{"thresholdTokens":"180000"}' \| claude plugin configure context-guard --values-stdin` |
| The threshold shown is lower than yours | Intended: yours is above the automatic compaction point |

## Requirements and limits

- Claude Code 2.1.323 or later. Tried on 2.1.358, on Windows; never on macOS or Linux.
- A full handoff in a real session has not been tested yet: [see the tests](#tests).
- If the project sits inside a folder called `pmap`, all of it is writable during the handoff.
- The token count is the one Claude Code reports: it can lag slightly.

## Tests

Only the automated tests: **33 out of 33 pass**. They imitate a session, they are not a conversation with Claude.

| What they check | Result |
|---|---|
| Below the threshold nothing is blocked, above it the tools are | ✅ |
| After your answer, only the handoff files can be written | ✅ |
| Paths with `..` can't be used to get out of the map folder | ✅ |
| The threshold drops by itself if the model would compact earlier | ✅ |
| `off`, `on`, `reset` and the threshold command do what they say | ✅ |
| Subagents and sessions with nobody in front are never blocked | ✅ |
| If the measurement fails, work goes on | ✅ |

**Not tested:** whether Claude writes a good handoff in a real conversation. The mod deliberately doesn't block unattended sessions, so an automatic test with the real Claude can't get there: it takes a person to answer the question.

> [!NOTE]
> Run on 29 December 2026 with Claude Code 2.1.358 on Windows. To repeat them: `claude plugin test .`

## What's inside

| File | What it's for |
|---|---|
| [`hooks/policy.ts`](hooks/policy.ts) | The rules: threshold, phases, allowed paths |
| [`hooks/messages.ts`](hooks/messages.ts) | All the texts |
| [`hooks/register.ts`](hooks/register.ts) | The connection to Claude Code events |
| [`tests/`](tests/context-guard.test.ts) | The tests: `claude plugin test .` |

## Related projects

| Name | Type | What it does |
|---|---|---|
| [`terse-enforcer`](https://github.com/MarcoLavoro/terse-enforcer) | mod | Short answers that stay short in long conversations |
| [`project-mapper`](https://github.com/MarcoLavoro/project-mapper) | skill | Uses and updates the map of a project |
| [`project-mapper-setup`](https://github.com/MarcoLavoro/project-mapper-setup) | skill | Creates the map of a project |
| [`unity-project-mapper`](https://github.com/MarcoLavoro/unity-project-mapper) | skill | Uses and updates the map of a Unity project |
| [`unity-project-mapper-setup`](https://github.com/MarcoLavoro/unity-project-mapper-setup) | skill | Creates the map of a Unity project |

## License

Copyright (c) 2026 MarcoLavoro. [PolyForm Strict 1.0.0](LICENSE.md): you may use the mod for noncommercial purposes. You may not redistribute it, modify it or create derivative works.

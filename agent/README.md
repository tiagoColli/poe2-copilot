# poe2 plugin

The Claude Code plugin `poe2`: a router skill and one skill per specialist. The
marketplace that lists it is `.claude-plugin/marketplace.json` at the repo
root. Install steps are in the root [`README.md`](../README.md#agent-skills).

```
agent/
  .claude-plugin/plugin.json
  skills/
    router/SKILL.md          poe2:router, loaded first for any PoE2 question
    economy/SKILL.md         poe2:economy
    price-check/SKILL.md     poe2:price-check
    build-coach/SKILL.md     poe2:build-coach
    kb-update/SKILL.md       poe2:kb-update
```

The router picks a subject from its table, says which sources it will use and
loads `poe2:<subject>` with the Skill tool. A PoE2 question that no subject
covers gets "no specialist owns it yet" and loads nothing; Claude may then
answer it itself, without our tools or sources. Questions that are not about
PoE2 should not load the router.

The tools come from the `poe2` MCP server, which the repo-root `.mcp.json`
registers; the plugin does not define a server of its own.

The specialists are stubs for now: each one calls the `ping` tool and replies
that it is not built yet.

## Writing a skill

Every specialist's `SKILL.md` has frontmatter and these six `##` sections,
each exactly once:

| Section             | What it says                                                                                     |
| ------------------- | ------------------------------------------------------------------------------------------------ |
| **Answers**         | the questions this skill answers                                                                 |
| **Does not answer** | what it leaves to the other specialists, naming each one                                         |
| **Tools**           | the tools it calls, named both ways: `ping` on the `poe2` server (`mcp__poe2__ping`)             |
| **Trusted sources** | one bullet per source, the same set as the skill's row in the router table                       |
| **Freshness**       | how to show how old the data is: the time the tool returns, as "checked at" followed by the time |
| **Steps**           | what to do, in order; when a tool fails, say so and never answer from memory                     |

Frontmatter:

```yaml
name: economy # the folder name
description: PoE2 economy specialist. Loaded by the poe2 router; not for direct use.
allowed-tools: mcp__poe2__ping
```

Rules:

- **Allowed tools are `Skill` and `mcp__poe2__<tool>`** for a tool in the
  registry (`packages/tools/src/index.ts`; no wildcards), nothing else: never Read,
  Bash, Glob, Grep, Write or the Web tools. The web chat loads these same
  files with its own `load_skill` tool (see "In the web chat"), where the
  skills must work with only our tools.
- **`allowed-tools` is not a permission boundary.** It does not restrict:
  Claude can still call other tools, so keep the steps to the allowed ones. Nor
  does it grant: in a headless `claude -p` run, a plugin skill's
  `allowed-tools` did not approve `mcp__poe2__ping`, and the Skill tool itself
  needs approval. Headless runs pass
  `--allowedTools Skill mcp__poe2__ping`.
- **Put shared data inline** in the skill that uses it. A step such as "see the
  other skill's sources" makes Claude open files with Read or Bash.
- **Name each tool both ways**, as the MCP tool (`ping` on `poe2`) and as
  Claude Code's tool name (`mcp__poe2__ping`).
- **The router table and the skill folders change together.** A new specialist
  is a new folder plus a new row; its Trusted sources match that row.
- **Source names have no commas.** The router's sources cell is split on
  commas.

## In the web chat

The chat reads the same `agent/skills` files; nothing is copied or generated.

- The system prompt holds an index of specialists built from the router
  table's Subject and Covers columns. `router` and `kb-update` are not in it.
- The model loads a specialist with `load_skill(name)`. It returns that
  specialist's `SKILL.md` body, with `mcp__poe2__x` shown as `x`. An unknown
  name returns the names that exist.
- The skills are read once, when the chat starts. A missing file or a router
  without a table stops the start; it does not fail a turn.
- The chat shows each source and its time on cards, so a line appended to
  every loaded skill (and to the prompt) tells the model not to print them,
  and overrides each Freshness section above.
- The Docker image copies `agent/skills`; a workspace test fails when it does
  not.

## The lint

`pnpm test` runs `test/agent/skills.test.ts`, which checks the plugin with
these rules:

| Rule              | Checks                                                                                                                                                                                   |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `manifest`        | the marketplace is named `poe2-copilot` and lists exactly one plugin, `poe2`, with source `./agent`; `plugin.json` is named `poe2`                                                       |
| `skill-file`      | every folder in `agent/skills/` has a `SKILL.md`                                                                                                                                         |
| `frontmatter`     | the frontmatter parses, `name` is the folder name, `description` is not empty                                                                                                            |
| `allowed-tools`   | each entry is `Skill` or `mcp__poe2__<tool>` for a tool in the registry; `.mcp.json` has a server named `poe2`                                                                           |
| `tool-names`      | every tool a skill body names (`mcp__poe2__<tool>`, or a name followed by "on the `poe2` server") is offered where the skill runs: in both MCP and the chat, or, for `kb-update`, in MCP |
| `router-table`    | the router has one table with header `Subject \| Covers \| Sources it will use`, each subject once with at least one source, and the subjects equal the specialist folders               |
| `sections`        | each specialist has each of the six sections exactly once                                                                                                                                |
| `trusted-sources` | each specialist's Trusted sources bullets equal its router row's sources, with no duplicates                                                                                             |

CI has no Claude Code, so it can't run `claude plugin validate`. Run it
yourself after editing the manifests:

```
claude plugin validate --strict ./
claude plugin validate --strict ./agent
```

## Editing skills

The plugin is installed from a folder, so Claude Code reads the skills straight
from that folder: edits take effect in the next session, with no version bump
or update step.

That folder is the checkout where you installed the plugin. A session in
another worktree does not see that worktree's edits: it runs the installed
checkout's skills, if any. To test a worktree's own skills, start Claude Code
there with:

```
claude --plugin-dir ./agent
```

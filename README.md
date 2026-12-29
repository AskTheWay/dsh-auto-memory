# dsh-auto-memory

[![CI](https://github.com/AskTheWay/dsh-auto-memory/actions/workflows/ci.yml/badge.svg)](https://github.com/AskTheWay/dsh-auto-memory/actions/workflows/ci.yml)
[![npm version](https://img.shields.io/npm/v/dsh-auto-memory)](https://www.npmjs.com/package/dsh-auto-memory)
[![npm downloads](https://img.shields.io/npm/dm/dsh-auto-memory)](https://www.npmjs.com/package/dsh-auto-memory)
[![License: MIT](https://img.shields.io/npm/l/dsh-auto-memory)](LICENSE)
[![Node](https://img.shields.io/node/v/dsh-auto-memory)](package.json)

[English](README.md) | [中文](README.zh.md) | [Русский](README.ru.md)

![How dsh-auto-memory writes Markdown memories, rebuilds the index, injects it and recalls it in a later session](imgs/memory-overview-en.png)

| Library | Injection log |
| --- | --- |
| [![Project list alongside the selected reading layout specification](imgs/memory-library-zh.jpg)](imgs/memory-library-zh.jpg) | [![Four sample injections with the budget and memories loaded for the selected session](imgs/memory-activity-zh.jpg)](imgs/memory-activity-zh.jpg) |
| **Review** | **Settings** |
| [![A disputed record and a candidate procedure in the review queue](imgs/memory-maintenance-zh.jpg)](imgs/memory-maintenance-zh.jpg) | [![Session controls, worktree references, injection budget and automatic consolidation](imgs/memory-settings-zh.jpg)](imgs/memory-settings-zh.jpg) |

These screenshots show v1.15.0 in Chinese with two fictional projects, Atlas Reader and Paper Bookshop. Select an image to view it at full size.

> ### Your dsh agent forgets everything you tell it. Every. Single. Session.
> **Fix it with one command.** Claude Code-style persistent memory for
> [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) — native,
> zero servers, zero embeddings, zero setup.

```sh
dsh plugin --profile web add dsh-auto-memory
```

Say *"Remember: I'm a Python backend engineer preparing for interviews"* today —
open a brand-new session tomorrow, ask *"what do you know about me?"*, and it
**remembers**.

---

## Highlights

**1.8 — memory hygiene**: sessions that ran web/search/MCP tools are flagged
(host tool-event metadata, no content sniffing) — their consolidation gets a
"only persist what the user themselves stated" guard and an importance cap;
index receipts report two tiers (75% filling up / 90% near cap); verified on
dsh 0.2.2-rc.3.

**1.7 — memory maintenance**: retrieval keywords (vector-free semantic
generalization), an aging tier for long-unverified candidates, citation
discipline + freshness banners (citing a memory doesn't make it truer),
dead-link health checks, near-cap write receipts, and a graded capability
contract (`docs/CONTRACT.md`).

**1.6 — memory has a shelf life**: time-sensitive facts (plans, prices,
versions) carry a `validUntil`; expired memories stop being injected, surface
on the health board with one-click renew, and are marked as historical when
recalled. High-recall memories now rank higher in the index (a gentle
reads multiplier), and writes carrying secrets get an explicit "redacted"
receipt instead of silent sanitization.

**1.5 — a panel, not a wall**: tabbed UI (Memories first-class, Insights,
Health, Settings), monochrome SVG iconography, color-blind-checked identity
colors — and health rows jump straight to the memory card they're about.

**1.4 — runtime settings + a recall funnel**: a Settings card (presets,
sliders, per-field reset) changes the injection budget, value gate and
eviction **at runtime — next request, no restart**; the recall funnel makes
"injected but never actually read" visible and actionable (mute the budget
hogs, pin the buried gems).

**1.x — trustworthy memory + measured end-to-end**: consolidation products are
born `candidate` with verbatim evidence quotes; only *you* can grant
`verified`; disputed memories are never re-injected; every write passes an
injection-pattern guard at the store. The evaluation suite covers regression, evidence recall, injection budgets and model smoke tests.
Full history: [CHANGELOG.md](CHANGELOG.md) ·
[Releases](https://github.com/AskTheWay/dsh-auto-memory/releases)

## Claude Code has this. dsh didn't. Now it does.

DeepSeek Harness is the hottest open agent harness on GitHub right now —
models, tools, sandboxes, everything is a plugin. But it ships with **no memory
subsystem at all**. The official answer is three *default-off* MCP configs to
third-party servers, which the official docs themselves qualify: not
auto-injected, no forgetting policy, substring-only search. Your agent has
amnesia by design.

`dsh-auto-memory` closes that gap natively:

| | MCP bridge approach | **dsh-auto-memory** |
|---|---|---|
| Memories injected into **every** system prompt, automatically | ✗ | ✓ (zero tokens when empty) |
| Typed memories: user / feedback / project / reference | ✗ | ✓ |
| Workspace + user scope layers — no cross-project leakage | ✗ | ✓ |
| **Trust machine**: candidate / verified / disputed / superseded + verbatim evidence | ✗ | ✓ |
| **Auditability**: every injection logged, recall funnel, health board | — | ✓ |
| Crash & concurrency safety (cross-process locks, orphan recovery) | — | ✓ |
| External services / databases / embeddings required | ✓✓✓ | **none — just plain Markdown files** |

Memories are ordinary files under `$DSH_HOME/memory/` — hand-editable,
grep-able, git-friendly, yours.

### Trustworthy, not just persistent (1.0.0)

Model-consolidated memories can be confidently wrong — and a wrong memory
gets re-injected every session. So memories carry a **trust status**:
consolidation products are born `candidate` (with a verbatim evidence quote
from the transcript — fabricated citations are dropped by checking against
it), `verified` can only be granted by *you* in the panel, `disputed` /
`superseded` are never injected. Every write path passes an injection-pattern
guard at the store choke point; content changes downgrade trust and expire
old evidence. A `🩺` health board surfaces unverified / zombie / conflicting
memories for review. Same flat files, same zero services — now with an audit
trail for *whether to believe them*.

## One minute to feel it

```sh
node scripts/demo.mjs   # no API key, no browser: watch write → index → inject → recall → forget
```

Or for real, in a chat: tell your agent things worth remembering. The model
calls `memory_write` / `memory_read` / `memory_list` / `memory_search` /
`memory_delete`, following Claude Code's write discipline: **dedupe-and-update
over piling up**, absolute dates only, `[[name]]` cross-links, `feedback`
memories carry **Why:** / **How to apply:** lines.

Saving or merging a body over the configured limit fails without changing existing entries. The default is 2,000 UTF-16 code units; `maxBodyChars` can raise it to 16,000 in Memory → Settings. Automatic consolidation skips oversized bodies and reports the count in Activity. This limit is separate from the injection budget.

## The memory panel

v1.14.1 in English · [Library](imgs/img-1.png) · [Injection log](imgs/image-2.png)

The whole memory system has one home in the dsh Web UI: user-scope and
project-scope groups, per-memory read counts and trust badges, pin / disable /
edit / delete, injection statistics (per memory and per project, with budget
truncation boards), the health board, and the Claude Code import/export
bridges.

The library searches body text and keywords in user memory and the current workspace. Record details show whether the file is listed in the current index. The **Injection log** tab filters by workspace and shows the budget and snapshot phase for each recorded injection, as well as the most recent consolidation result.

If nothing was saved, check **Injection log → Latest consolidation**. It shows which session ran, whether the model returned candidates, and how many fell below that run's importance threshold. Automatic consolidation runs at session end, not after every reply. Use **Injection log → Extract now** on an open, idle session to process the conversation buffered by this DSH process without quitting. Manual extraction uses the session model, even if automatic consolidation is off (then it only has buffered user input), and won't resend the same batch after a successful run.

### Session memory and worktree references

In **Settings → Sessions and workspaces → Session memory**, select a blank DSH session before sending its first message, choose a mode, and save.

| Mode | Access |
| --- | --- |
| Default | Automatically use the current workspace and enabled user memory. The Agent may explicitly search another project using `scope: "cross_project"` or an approved same-repository worktree using `scope: "worktree"`. |
| Workspace only | Limit injection, memory tools, and consolidation to the current workspace. |
| Disable memory | Turn off this plugin’s injection, memory tools, and automatic consolidation for the session. |

To reuse memory from another local worktree of the same Git repository, open **Settings → Sessions and workspaces → Same-repo worktree**. Choose an open session in the receiving workspace, select the source worktree, and choose **Save link**. The one-way link is saved for the receiving workspace. In default mode, ask the Agent to search that worktree; it can read the source records on demand. The linked workspace stays separate from automatic injection and ordinary search.

A different repository can still be consulted explicitly in default mode. For example, ask “Search project A for deployment rollback experience.” The Agent can call `memory_search({ query: "deployment rollback", scope: "cross_project", project: "project-a" })` and read the result using the returned project ID. Both reference paths are read-only.

## Import from Claude Code — and take it back

The panel's **📥 Import from Claude Code** button scans
`~/.claude/projects/*/memory` read-only and lists every memory grouped by source
project. Tick what you want and apply: fields map one-to-one (same four types,
H1 → title, ISO `modified` → epoch), same-name memories are skipped, never
overwritten.

Imported files carry an `origin` block (`kind` / `slug` / `file` / `imported` /
`hash`) in their frontmatter, so the checkbox becomes reversible: uncheck an
already-imported memory and apply, and it is deleted from this plugin — the
Claude Code source stays untouched and can be re-imported any time. If the
memory was edited after import, the content fingerprint no longer matches; the
entry is marked **modified** and kept, never silently discarded. Memories
imported by earlier versions (no `origin` block) are recognised by exact content
equality and marked **legacy import**, so they can be revoked the same way.

You don't even have to check: the host scans the Claude memory directory every
5 minutes, and a hint bar appears above the list whenever sync-able memories
are waiting.

### Export to AGENTS.md — the bridge goes both ways

A panel button renders your *trusted* memories (verified or unset — candidates
and disputed never leave) as an **AGENTS.md** snippet copied to the clipboard.
Paste it into any tool that follows the AGENTS.md convention — Claude Code,
Codex, Cursor — and what this plugin learned travels with you. Same flat
files, two directions.

## What the model actually sees

Every request, one system-prompt section (order 4000) carries the index —
re-evaluated per step, byte-budgeted, and **gone entirely when the store is
empty**:

Since 1.9.0 the index is a **session snapshot**: the assembly right after
your first message freezes the selection for the whole session — writes land
on disk immediately (tools can read them at once) and join the injection on
the *next* session, keeping the session's prompt prefix absolutely stable
(same semantics as Claude Code's official auto-memory). When the index
exceeds budget, the current workspace's memories get a guaranteed 60% share.
Full design: [docs/injection-design.md](docs/injection-design.md).

```
# Persistent memory index
## Project memories
- [压测过 PostgreSQL](id-generator-benchmark.md) — psycopg2 连接池有踩坑经验 (2026-09)
- [用户是 Python 后端工程师](user-prefers-python.md) — 正在准备面试; 偏好中文交流
```

Chinese titles, YAML frontmatter, one file per memory — exactly the Claude
Code `MEMORY.md` model, rebuilt natively on dsh's prompt-assembly pipeline.

## Hardened before first release

This plugin survived a **12-agent adversarial code review** (680k tokens of
source-level scrutiny) before v0.1.0. Five production-grade traps were caught
and fixed — with regression tests — including two that would have been
field incidents:

- **The NTFS silent destroyer**: a memory named `memory` collides with
  `MEMORY.md` on case-insensitive filesystems — the write *succeeds* while
  destroying the record. Blocked by a reserved-name guard.
- **The poisoned-prompt bomb**: three literal `{{{ }}}` braces in any memory
  could crash *every* model request in the workspace — with no way for the
  model to self-recover. Neutralized by a converging sanitizer.

Plus: orphaned-lock self-healing (Ctrl+C can't brick your memory store),
symlink-read protection, malformed-file tolerance, stable index ordering to
protect KV-prefix caches, and a strict no-custom-session-events policy (they
make dsh sessions refuse to resume).

## Memory evaluation

- CI checks the entire injected section against the current **16 KiB** default. The budget experiment reports bytes and relevant entries retained in a mixed user and project library.
- Twelve maintenance questions replay repository changes through native DSH tools and local session archives. Time-aware reads and current records improved the scripted replay from 7/12 to 12/12, with zero stale reads on the three current-state questions.
- The opt-in model smoke run uses at most eight API requests, split between consolidation and paired QA on fixed synthetic fixtures. The other checks run offline.

See the evaluation guide for metrics and reproduction commands. [Current evaluation](evals/README.md) · [Historical results](evals/archive/README.md)

**Verified platform matrix** (manually tested, not just declared):

| | CLI | Desktop | Web profile | Web profile |
|---|---|---|---|---|
| dsh version | 0.1.5-rc.2 | 0.2.0-rc.2 | 0.2.2-rc.3 | 0.4.0-rc.1 |
| status | ✓ tools/prompt/consolidation | ✓ panel + import + audit | ✓ panel + settings + health (5 boards) | ✓ Memory Library, settings API, tool visibility by session |

**Run `npm test` for the current regression results.**

## Install

The package lives on npm ([dsh-auto-memory](https://www.npmjs.com/package/dsh-auto-memory)) —
`dsh plugin add` pulls it straight from the registry, no manual download:

```sh
# 1) install into a profile (web is the default graphical one;
#    substitute your own profile name if you use another)
dsh plugin --profile web add dsh-auto-memory

# 2) restart the profile — done
dsh web
```

**Desktop client instead?** Open the built-in plugin manager (Plugins page),
search `dsh-auto-memory`, click install — same package, same versions.

From source: `npm install && npm run build && dsh plugin --profile web add /abs/path`.
Requires `@deepseek-ai/dsh >= 0.1.5-rc.2` (Node `^22.19 || >=24`). Works with
the official desktop client — verified on 0.2.0-rc.2.

Then just talk to your agent: say *"remember that I prefer Chinese comments"*,
open the **Memory** panel in the web UI, or watch the injection stats fill up
after a few sessions.

### Using Research Graph alongside Memory

[DSH Research Graph](https://github.com/benz-ai-x/dsh-research-graph) organizes sessions and source-linked knowledge cards; Memory supplies persistent facts to agents. Its maintainer [reported installing both](https://github.com/AskTheWay/dsh-auto-memory/issues/25), starting, and stopping DSH Web `0.2.3-alpha.3` with Research Graph `0.2.3-alpha.3` and Memory `1.12.0`. That check did not cover day-to-day workflows. The plugins do not sync their stores.

## Configuration

Two layers, hottest knobs first:

**Runtime settings (1.4.0)** — the panel's Settings card, no restart, no
YAML. Focus/Companion presets, sliders for index budget / value gate /
soft eviction, auto-consolidate toggle. Every field shows where its value
comes from (`profile` or `your override`) and resets to the profile default
with one ↺. Changes apply to the **next request** — the injection budget,
consolidation gate and eviction read a live config object, not a frozen
snapshot. Stored as overrides in the memory root's `settings.json`
(whitelist + range validated; `memoryDir` deliberately not settable):

| field | range | default | what it does |
| --- | --- | --- | --- |
| `maxBytes` | 1024–65536 | 16384 | injection budget in bytes for new session snapshots |
| `maxBodyChars` | 2000–16000 | 2000 | maximum body length for saves, merges and consolidation, in UTF-16 code units |
| `minImportance` | 0–10 | 4 | consolidation value gate (0 = off) |
| `staleAfterDays` | 0–3650 | 0 | soft-hide zero-read memories (0 = off) |
| `autoSummarize` | on/off | false | consolidate durable facts on session end |
| `autoSummarizeMaxMemories` | 1–20 | 5 | cap per consolidation |

**Profile config** — override in your profile's `cordis.patch.yml` (config
replaces wholesale). This is where `memoryDir` and `enableUserScope` live,
and where the defaults the runtime layer falls back to come from:

```yaml
- id: auto-memory
  config:
    maxBytes: 16384         # injection budget (index + guidance + wrapper; default, Claude-Code-scale)
    memoryDir: D:/memories  # default: $DSH_HOME/memory
    enableUserScope: true   # false: user layer off on every path
    autoSummarize: false         # true: on root-session end, a background LLM files durable new facts
    autoSummarizeMaxMemories: 5  # cap per consolidation
    autoSummarizeMaxTokens: 2048 # consolidation output cap
    staleAfterDays: 0            # >0: soft-hide zero-read memories older than N days (files kept)
```

## How it works (60 seconds)

- **Write**: tool `execute` → name normalized to `[a-z0-9-]` (reserved names
  rejected) → cross-process file lock (official `dsh-atomic-write`) → atomic
  write → full index rebuild inside the lock.
- **Inject**: one dynamic section re-evaluated on every step assembly; reads
  the index synchronously, enforces the byte budget, neutralizes `{{`.
  Tool writes take effect on the **very next request** — no restart, ever.
- **Audit**: no custom session events (third-party types make dsh refuse to
  resume); everything flows through standard `tool/call` / `tool/result`.
  Since 1.0, every injection is also logged to `audit.jsonl` (which memories,
  which session, what the budget cut) and aggregated into the panel's
  statistics — memory with a paper trail.

Deep dives: [design decisions](docs/design.md) ·
[postmortem: shipping a PR to awesome-dsh-plugin](docs/postmortem-pr-5696.md)

## Roadmap

- [x] P0 — typed store, four tools, prompt injection, scoped layers, crash safety
- [x] P1 — auto-consolidation on session end, forgetting & eviction, recall expansion, human-gated bulk delete
- [x] P2 — Web UI memory panel, token-cost / recall-quality benchmarks
- [x] P3 — update-replace semantics, matching core shared with the eval harness
- [x] 0.8–1.0 — Claude Code import bridge (revocable), injection audit + stats, trustworthy memory (status / evidence / guard / health)
- [x] 1.1–1.2 — L2 end-to-end + LongMemEval alignment, `memory_search`, import watcher, reverse AGENTS.md export
- [x] 1.3–1.4 — consolidation value gate + chitchat suppressor, relevance-ranked truncation, memory evolution lineage, runtime settings center, injection→recall funnel
- [ ] real-coding-session blind eval (#20), community-driven work

## Changelog

Per-version notes: [CHANGELOG.md](CHANGELOG.md) ·
[GitHub Releases](https://github.com/AskTheWay/dsh-auto-memory/releases)

## License

MIT

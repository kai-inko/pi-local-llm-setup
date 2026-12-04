# Pi Quick Fetch

Native Pi extension and companion skill for large skill and MCP catalogs. The installed package is `~/.pi/agent/pi-quick-fetch`, enabled by `./pi-quick-fetch` in the `packages` list of the user settings. Restart Pi or use `/reload` in an existing session.

## Use

- `/quick-fetch search <task>` searches skills, MCP servers and individual tools. The interactive command can report explicit-only skill metadata but never loads those skills; the model-facing `quick_fetch` tool excludes them. Use `/skill:<name>` to invoke a skill explicitly.
- `/quick-fetch search --offset N <same task>` follows the previous page. The model-facing tool also accepts `query`, independent `subtasks`, `offset`, and `explain`. Results use S (essential), A (high), B (supporting), and C (conditional). Results below the adaptive threshold are excluded (D). These are heuristic labels, not permission or instruction precedence.
- `/quick-fetch explain <task>` adds score evidence (e.g., identifier match, dependency, or full-text evidence), overlap and conflict hints.
- `/quick-fetch status` reports index counts and the most recent refresh. `/quick-fetch doctor` adds adapter status (when emitted), index health and prompt estimates. `/quick-fetch refresh` rescans the capabilities Pi currently knows; use `/reload` first after adding or removing packages/resources. `/quick-fetch benchmark` writes a JSON report to the cache directory. `/quick-fetch enable` and `/quick-fetch disable` persist activation without editing Pi's settings, and take effect on subsequent prompts.

Quick Fetch does **not** execute MCP tools, load full skill text into a prompt automatically, run code mentioned in a skill, or take over tool permissions. Read applicable skills and mandatory references in full using normal Pi tools. Use Pi's tool search or the adapter for schemas, activation and calls. For project workflows follow the repository's actual instructions first. The companion `/skill:quick-fetch` describes how to load progressively and resolve conflicting advice. It also combines the GitHub Skill Finder review workflow and Vercel's find-skills discovery workflow in [External skill discovery for Pi](skills/quick-fetch/references/EXTERNAL-DISCOVERY.md). External discovery is a read-only skill workflow, not an automatic network feature of the `quick_fetch` tool. The standalone `github-skill-finder` remains unchanged.

## Single-agent execution

Quick Fetch runs inside the primary Pi session. It does not start or communicate with agents, invoke LLMs for discovery, or schedule subtasks. Non-LLM work such as filesystem and MCP metadata I/O may still run concurrently. The primary agent breaks down work and executes subtasks sequentially; the catalogue shares cached results and observed skill reads across phases. A branch switch, compaction, or skill change invalidates the read markers rather than assuming instructions still apply. Explicit queries still return all relevant metadata, including likely delegation workflows marked conditional, but those workflows are excluded from automatic recommendations. Their labels are heuristic: the session rule applies even if a workflow is not detected. A user must explicitly request multi-agent execution before the primary agent may delegate using another integration; Quick Fetch itself has no delegation interface and does not globally disable unrelated tools or extensions.

## Configuration and runtime

Requires Pi 1.8's structured prompt hook and Node 22.13+ with SQLite/FTS5. No additional npm install, embedding service, native library build, external database or GPU is required. The index uses one SQLite file per canonical working directory and trust mode under `~/.pi/agent/quick-fetch/`. Each new session reconciles authoritative Pi resources before exposing cached rows. The initial scan runs on the first user prompt or catalogue command; Pi 1.8 supplies the full catalogue via those interfaces, not the earlier resource hook. Later refreshes compare file timestamps and size and reindex changes/removals. Atomic SQLite transactions and per-request admitted IDs prevent stale rows from becoming an alternative skill/tool permission surface. Full skill text is tokenized for local search; referenced paths are indexed, not recursively read. Database files may contain sensitive project documentation: keep them private, do not commit or sync them. The extension has no telemetry and does not copy MCP authentication, commands, or environment fields into the index. Tool schema defaults/examples are omitted from the search copy.

Optional `~/.pi/agent/quick-fetch/settings.json`:

```json
{
  "enabled": true,
  "reducePrompt": true,
  "autoSearch": true,
  "pageTokens": 1400,
  "promptTokens": 460,
  "refreshMs": 15000,
  "nearDuplicates": true
}
```

Pi still handles global/project/package discovery, trust and `/skill:` availability. `reducePrompt` replaces the **global skill-description listing** with compact recommendations in the structured prompt; the companion skill, project/temporary entries, custom/forced prompts and `AGENTS.md` remain under Pi's control. The resolver ignores explicit-only skills in automatic search. Candidate retrieval uses FTS5/BM25 plus a separate weighted metadata ranking, exact matching, deterministic technical aliases, reciprocal-rank fusion, subtask union and cycle-safe relationship expansion. There is no Top-K cutoff. A model-aware estimated **display** budget paginates metadata, reserves output headroom and keeps one replaceable follow-up page when new file types, references, plan cues, or tool failures are detected. The full instructions do not pass through the pager. The active model or user controls when to read an instruction file; no skill-loading or model reranking agent is spawned.

The MCP adapter remains authoritative: its status event and Pi's filtered tool registry supply cached schemas and availability. Before the adapter publishes status, Quick Fetch uses its public config loader when available and labels health unknown, not healthy; it never polls through a tool call. `pi-skills-sh` remains the install/search utility for skills on skills.sh; Pi `tool_search`, codemode and adapter search/describe continue to serve MCP calls. None is replaced or disabled. A first uncached Pi session can still use the adapter's own automatic `tools/list` discovery; Quick Fetch never adds a connection.

## Verified on this Windows installation

Benchmark JSON: [`../quick-fetch/benchmark-1796332422668.json`](../quick-fetch/benchmark-1796332422668.json). Pi 1.8.0, Node 22.23.5, pi-mcp-adapter 7.0.1. Local Windows execution, no network model or dedicated GPU.

| Check | Measured |
|---|---:|
| Catalog | 2,205 skills; 20 configured MCP servers; 619 Pi-visible MCP tools |
| Fresh index / unchanged incremental scan | 4,397 ms / 191 ms |
| First search after SQLite reopen | 56 ms (OS cache not flushed) |
| Warm search, 35 calls | p50 36 ms, p95 124 ms |
| Fresh DB size | 27.4 MiB |
| Benchmark-process RSS | 165.1 MiB before, 174.8 MiB after, 181.0 MiB process peak |
| Benchmark CPU | 3,297 ms user + 797 ms system across the full benchmark |
| Labelled recall | 24/24 expected labels across seven fixtures; not a corpus-wide recall estimate |
| Prompt wire size | 36,071 → 16,347 system bytes (−54.7%); native skill entries 40 → 1; `AGENTS.md` still present |

The seven fixtures cover full-stack, repo architecture, debugging, STM32/CMake/embedded testing, Python, KiCad/FreeCAD and technical docs. S/A *known-label precision* ranged from 0.11 to 1.00; unlabelled suggestions were not human-judged so this is only a lower-bound proxy. The largest measured fixture returned 293 candidates. The unit suite separately recovered 331/331 equally relevant entries with pagination, verified duplicate collapse, conflict hints, incremental refresh and admitted-scope filtering. None of these seven real fixtures had duplicate records collapsed. Byte/3 token estimates in the benchmark are not provider tokenizer measurements.

- `npm test`: seven passing core tests, including conditional delegation discovery.
- `python tests/pi-probe.py`: installed Pi command, companion skill, live catalog, benchmark and explain.
- `python tests/context-probe.py`: actual Pi requests to a loopback OpenAI-compatible fixture at 8K and 128K context sizes, tool retrieval, and a recursive follow-up after a simulated failure. No actual cloud model/provider or Linux host was tested.
- `python tests/mcp-probe.py`: isolated global/project/package skill discovery and MCP cold `initialize`/`tools/list`, no operational calls, no warm-cache spawn, failed-server fallback.

## Troubleshooting and removal

- **Command missing:** Run `pi list` and confirm `./pi-quick-fetch`, then `/reload`. Check Node with `node -e "require('node:sqlite')"` and use `/quick-fetch doctor`. If a snapshot is absent, MCP server availability is explicitly unknown; check the adapter's own panel rather than assuming health.
- **Missing skill or tool:** Check `/skill:` discovery, project trust, package filters, explicit-only frontmatter and the adapter's tool exposure/allowlists. `/reload` and `/quick-fetch refresh` reconcile the resource set. Use normal adapter reconnection/authentication if needed; Quick Fetch cannot show tools the adapter hasn't admitted.
- **Index errors:** Native Pi skill descriptions remain when reconciliation fails. Close other Pi instances if the DB is locked. With sessions closed, rename the named `catalog-*.sqlite` and its matching sidecars if present; the next search builds a fresh database. Use `reducePrompt:false` to retain the legacy skill listing or `autoSearch:false` for manual lookup only.
- **Rollback:** `/quick-fetch disable` for an immediate opt-out. To uninstall, remove only `./pi-quick-fetch` from the user `packages` list (or run `pi remove` with the matching resolved local package path), then reload and optionally remove the package/cache directories after closing Pi. The pre-install backup is `../quick-fetch/backup/settings.before-quick-fetch.json`. Don't overwrite newer settings with the backup if they have changed. Authentication and MCP configuration files were not modified.

### Deliberate limits

Metadata retrieval is deterministic, CPU-only; no embeddings or LLM reranker were implemented. Relevance, related domains and contradiction detection are lexical heuristics; conflicting requirements are flagged, not automatically decided. Exact normalized duplicate bodies and close same-name/description variants are grouped, but arbitrary semantic duplicates or implied dependencies may be missed. Instruction and reference text is opened by Pi as needed, not silently abbreviated by Quick Fetch. Novel domain/error detection is heuristic plus the agent-callable tool; it does not infer every plan change. Huge/malformed/unreadable skills are handled safely; binary files and skill files above 8 MB are skipped. MCP tool coverage can be reduced by unavailable metadata or an adapter configuration that exposes only proxies. Disk caches accumulate by working directory until removed. Platform-neutral APIs are used, but actual Linux execution and compatibility with specific hosted provider adapters beyond the loopback fixture remain unverified.

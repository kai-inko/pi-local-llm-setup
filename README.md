# Pi Local LLM Setup — preview

A separate, user-owned Pi profile for software work and local models. This is a **partial port**, not a certified clone of the Windows environment. The inventory and installation counts are intentionally separate. Nothing in this package changes the Windows Pi installation.

## Quick start

Use native Ubuntu 22.04 or newer, Bash, Python 3.10+, Git, and native Node.js 24 LTS with npm on `PATH`. Obtain Node from a trusted native source and verify its signature/checksums. Its installation is not automated here. Ubuntu 22.04, 24.04 and 26.04 are targets, not runtime-tested releases.

```bash
bash install.sh --all --dry-run
bash install.sh --minimal --verify
bash install.sh --skills-only
bash install.sh --mcp-only       # optional: filesystem sandbox + sequential thinking
```

`--apt` explicitly opts into sudo for system packages. `--all` selects core, skills, MCP and testing tools, not training. `--headless` is accepted; there are no graphical dependencies in the current implementation. `--resume` reruns phases; file changes are journaled, Git objects are reused, and npm may reinstall the pinned runtime. `--skip-optional` skips MCP/testing in `--all`. Use `bash install.sh --help` for scoped modes. The profile defaults to `~/.local/share/pi-local-llm-setup/agent`; installer state and backups live at `~/.local/state/pi-local-llm-setup`.

## Local model

```bash
bash configure-model.sh --base-url http://127.0.0.1:11434/v1 --list-models
bash configure-model.sh --base-url http://127.0.0.1:11434/v1 \
  --model YOUR_EXISTING_MODEL_ID --context-window 8192 --max-tokens 2048 --probe-tools
bash pi-local --provider local --model YOUR_EXISTING_MODEL_ID
```

The interface is OpenAI-compatible, usable with compatible endpoints from llama.cpp, Ollama, vLLM, LM Studio or SGLang. Non-loopback HTTP is rejected; use HTTPS or an authorized SSH tunnel. `--api-key-env VAR_NAME` writes a reference to the variable, not its value. The probes test chat and streaming and optionally one synthetic function call. They do not prove that the model can use real MCP tools or handle the configured context size. The launcher selects an explicit configured provider and sets `PI_OFFLINE=1`; it is not a network sandbox. No cloud authentication or model download is required.

## Inventory and Quick Fetch

The sanitized [skill inventory](manifests/skills-manifest.json) records 2,205 entries and commit-level provenance where available. A metadata-based first pass identified 487 candidates, not 487 verified ports. The installer has an initial selection of nine explicit-only skills from pinned upstream Git trees; it does not carry over every Windows adaptation or install all candidates. It does not commit/download arbitrary skill archives, execute bundled examples, or start agents. Unpinned and unclear entries need review.

Quick Fetch is the actual extension and companion skill copied from the installed implementation, including the GitHub and skills.sh discovery guide. It uses SQLite FTS5, reads capability metadata lazily and runs in one Pi agent, without cloud ranking. Run `/quick-fetch status`, then `/quick-fetch refresh` or `/quick-fetch search Python regression tests`. The extension refreshes during its normal session lifecycle; the installer does not prebuild the index. Nested policy keys previously saved on Windows were unsupported and are not copied. MCP schema availability still depends on the adapter and its discovery state.

## Optional training

```bash
bash configure-training.sh --cpu-only --dry-run
bash configure-training.sh --cpu-only
```

The CPU profile is experimental: Python environment, direct pins, wheels only, no model downloads. GPU and low-VRAM profiles are withheld. See [training](docs/training.md), [compatibility](docs/compatibility.md), [security](docs/security.md), [troubleshooting](docs/troubleshooting.md), and [rollback](docs/rollback.md).

# Compatibility and coverage

Native Ubuntu 22.04, 24.04 and 26.04 are targets; no native Ubuntu host was available for this preview. Windows Git Bash tests exercise configuration and protocol logic only. The installer refuses non-Linux, root, and WSL installation. It does not provision or use containers, virtual machines, or Snap.

Software-only selection is recorded per installed skill in `manifests/skills-manifest.json`. The classifier is conservative and can withhold software skills; it is not a complete port or a substitute for reviewing individual instructions. The older Windows audit decisions remain visible as provenance. The installed Windows audit directory specified for Antigravity was missing. The shared original design was not used to replace actual Quick Fetch code.

CAD/EDA, embedded hardware, flashing, Windows desktop servers, MATLAB/Simulink and Firecrawl are not installed. REA was identified as `rea-agents@7.0.0` (`morluto/rea`) and is not enabled or installed here. agy-fast, GitNexus, Graphify, browser servers, GitHub, SQLite Toolbox, MarkItDown, Context7 and the other existing endpoints were inventoried but not ported. Serena, Repomix and additional AI MCP wrappers are not qualified. billion-context is a candidate Pi compaction integration, not an installed server. No Cloud/OAuth extension is installed.

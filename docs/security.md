# Security

The Windows inventory is read-only. The delivery includes public upstream identifiers and generic templates, not machine config, credential stores, private indexes, snapshots or model data. npm uses a lockfile and ignores lifecycle scripts; do not bypass advisories. The Ed25519 dependency override addresses GHSA-x3ff-w252-2g7j; the Windows Node 24 registry audit found no remaining production findings in the npm lock and verified registry signatures. Training transitive dependencies are not advisory-certified.

The two optional MCP servers use STDIO, lazy startup, no direct tool promotion, and approval requirements. The filesystem server uses a dedicated empty directory under the installer state and a read-only tool allowlist; it does not inherit workspace roots. Do not treat an application-level allowlist as a command sandbox. Test real startup/shutdown on native Ubuntu before trusting it. Do not add unverified REA capabilities, automated offensive tooling, or credentialed services.

Upstream Git skill bundles are external instructions, not trusted executable code. The installer uses fixed object IDs and does not check out or run their code. Review instructions, dependencies and applicable licenses before using or redistributing. Policy prompts are not a hard security boundary.

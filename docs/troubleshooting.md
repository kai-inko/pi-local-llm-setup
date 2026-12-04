# Troubleshooting

- If `node:sqlite` or a Node version check fails, put a trusted native Node.js 24 LTS executable and its npm on `PATH`. The system Ubuntu package may be older.
- Use `bash verify.sh` to inspect dependencies and the managed Pi runtime. Use `/quick-fetch status` inside Pi for discovery state. Use `/reload` after profile changes.
- Inspect `--list-models` before configuring a model. Set the exact endpoint URL, including `/v1` where required. A chat/stream success does not imply tool support; try `--probe-tools`. Use `--no-probe` only when intentionally saving an untested endpoint.
- If `--skills-only` reports a fetch error, verify the pinned upstream commit and network access. Never replace pins with `main` just to make a fetch work.
- Use a separate profile/state path pair to test upgrades. Do not point the installer at the preexisting default Pi profile. Keep backup files private.
- An npm advisory gate failure requires inspecting the lockfile and advisory, not bypassing the gate. CPU training failures should be diagnosed against the wheel matrix for your Python/platform before changing any versions.

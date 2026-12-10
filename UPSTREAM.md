# Upstream

AstraCut is a fork of **Concat**:

- Upstream: https://github.com/jub0t/Concat
- Upstream commit at fork time: `91daf339` (`feat(account): sign in to the Hub from the title bar`)
- Upstream version: `0.2.14`
- Upstream licence: AGPL-3.0-or-later (see `LICENSE`, `LICENSING.md`)

This fork is public at https://github.com/ccc782/astracut.

## Syncing

```bash
git remote add upstream https://github.com/jub0t/Concat.git   # once
git fetch upstream
git merge upstream/main
```

AstraCut's own changes are kept deliberately small and are listed below so a
future sync is a review, not an archaeology project.

## AstraCut changes on top of upstream

1. **Product identity** — window title, taskbar icon, executable name
   (`astracut`), Windows resource strings, app identifier
   (`app.astracut.editor`), welcome/About strings (en, zh-Hans), README,
   `NOTICE`.
2. **AI sidecar** — `tools/astra-ai/` (Node + Python) plus `python/`
   bridges. It drives the existing MCP server; no engine crate was forked
   for it.
3. **Build adaptation** — `ASTRACUT_SKIP_ICON` lets a build without the
   Windows SDK `rc.exe` skip only the `.exe` icon resource; the window icon
   is still the AstraCut artwork.
4. **Documentation** — `docs/concat-audit.md`, `docs/architecture.md`,
   `docs/migration-report.md`, `docs/license-audit.md`,
   `docs/test-report.md`, `docs/round-4-report.md`.

Nothing in `concat-core`, `concat-doc`, `concat-render`, `concat-media`,
`concat-export`, `concat-api`, `concat-server`, `concat-mcp`,
`concat-host`, `concat-speech`, `concat-vision` or `concat-text` was
rewritten. The engine remains upstream's.

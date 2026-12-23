# Loom development tasks. Tool versions come from mise.toml (`mise install`).

# List every recipe
default:
    @just --list

# Install tool versions and dependencies
install:
    mise install
    pnpm install

# Run every test: Go bridge (seam C), main and renderer (seams A and B), Electron smoke tests
test:
    pnpm test
    pnpm test:e2e

# Lint and typecheck the Client, vet the bridge and check its formatting
lint:
    pnpm lint
    pnpm typecheck
    cd bridge && go vet ./...
    @test -z "$(cd bridge && gofmt -l .)" || (echo "gofmt needed on:" && cd bridge && gofmt -l . && exit 1)

# Build the bridge and run the app in dev mode
dev:
    #!/usr/bin/env bash
    set -euo pipefail
    # Electron only picks Wayland when XDG_SESSION_TYPE says so, which some
    # terminals don't pass on; without X it then exits for lack of a $DISPLAY.
    if [[ -n "${WAYLAND_DISPLAY:-}" && -z "${XDG_SESSION_TYPE:-}" ]]; then
        export XDG_SESSION_TYPE=wayland
    fi
    exec pnpm dev

alias start := dev

# Run the app in dev mode reporting to Sentry (environment "development"), to see what a change sends
dev-report:
    LOOM_SENTRY=1 just dev

# Take the README's screenshots again, in the sandbox the drive-loom skill uses (Linux only)
screenshots:
    pnpm bridge:build
    pnpm --filter @loom/client build
    cd apps/client && node e2e/screenshots.ts

# Build this machine's installer (Linux AppImage, Windows NSIS or macOS dmg) into apps/client/dist
package:
    pnpm bridge:build
    pnpm --filter @loom/client package

# Add the tables, columns and indexes the dev database's schema version promises but lacks (backs it up first; --dry-run to only look; --set-version <n> to first set the version to n)
db-repair *args:
    #!/usr/bin/env bash
    set -euo pipefail
    if pgrep -f "electron.*apps/client" >/dev/null; then echo "Quit Loom first."; exit 1; fi
    node scripts/db-repair.mjs {{args}}

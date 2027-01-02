# Mipham Code — macOS App

Native macOS application for Mipham Code.

## Build

```bash
# Version is read from apps/cli/package.json automatically.
# 1. Build the .app bundle
./create-app.sh

# 2. Package as DMG
./create-dmg.sh

# Output: mipham-code-<version>.dmg
```

## Install

### Direct Download

1. Download `mipham-code-0.85.112.dmg` from [mipham.ai/dl](https://mipham.ai/dl)
2. Open the DMG, drag "Mipham Code" to Applications
3. Double-click to launch

### Homebrew

```bash
brew install --cask mipham
```

## Requirements

- macOS 12 (Monterey) or later
- [Mipham Code CLI](https://mipham.ai/code) installed (`mipham` on PATH)

## Code Signing (optional)

`create-dmg.sh` signs the `.app` **before** packaging it into the DMG, notarizes
and staples it, then builds the DMG (app + `Applications` symlink), signs the
DMG and notarizes/staples the DMG itself. All of it is gated on env vars:

```bash
export APPLE_SIGNING_IDENTITY="Developer ID Application: Your Name (TEAMID)"
./create-dmg.sh
```

Optional keychain settings (local dedicated keychain):

```bash
export APPLE_KEYCHAIN="$HOME/Library/Keychains/mipham-signing.keychain-db"
export APPLE_KEYCHAIN_PASSWORD="…"
export APPLE_TIMESTAMP_URL="http://timestamp.apple.com/ts01"   # optional; default is this value
```

Notarization credentials — use **one** of these three:

```bash
# 1. notarytool keychain profile (local)
xcrun notarytool store-credentials "mipham-notary" \
    --apple-id "your@email.com" \
    --team-id "TEAMID" \
    --password "@keychain:AC_PASSWORD"
export APPLE_NOTARY_PROFILE="mipham-notary"

# 2. Apple ID app-specific password
export APPLE_ID="your@email.com" APPLE_TEAM_ID="TEAMID" APPLE_APP_PASSWORD="…"

# 3. App Store Connect API key (base64 .p8)
export APPLE_API_KEY="$(base64 < AuthKey_XXXXXXXXXX.p8 | tr -d '\n')"
export APPLE_API_KEY_ID="XXXXXXXXXX" APPLE_API_ISSUER="…"
```

In CI (`.github/workflows/release.yml` `dmg` job) the same values come from
GitHub Actions secrets: `APPLE_CERTIFICATE` (base64 `.p12`),
`APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, plus one of the
notarization trios above. When the secrets are absent the job still produces an
**unsigned** DMG and prints a warning.

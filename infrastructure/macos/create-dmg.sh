#!/bin/bash
# infrastructure/macos/create-dmg.sh
# Package Mipham Code.app into a .dmg for distribution.
#
# Usage: ./create-dmg.sh [version]
#   version defaults to 0.21.0
#
# Requires: create-app.sh already run (Mipham Code.app exists)
#
# Optional code signing + notarization (enabled by env):
#   APPLE_SIGNING_IDENTITY   "Developer ID Application: … (TEAMID)" or SHA-1 fingerprint
#   APPLE_KEYCHAIN           keychain path holding the identity (optional)
#   APPLE_KEYCHAIN_PASSWORD  password to unlock APPLE_KEYCHAIN (optional)
#   APPLE_TIMESTAMP_URL      codesign timestamp server (default http://timestamp.apple.com/ts01)
#   Notarization credentials — one of:
#     APPLE_API_KEY + APPLE_API_KEY_ID + APPLE_API_ISSUER  (App Store Connect API key; base64 .p8)
#     APPLE_ID + APPLE_TEAM_ID + APPLE_APP_PASSWORD        (Apple ID app-specific password)
#     APPLE_NOTARY_PROFILE                                 (notarytool keychain profile)
#   Without APPLE_SIGNING_IDENTITY the DMG is unsigned and Gatekeeper will warn
#   on other Macs.
#
# Output: mipham-code-{version}.dmg

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
VERSION="${1:-$(node -p "require('$SCRIPT_DIR/../../apps/cli/package.json').version" 2>/dev/null || echo '0.0.0')}"
APP_DIR="$SCRIPT_DIR/Mipham Code.app"
DMG_NAME="mipham-code-${VERSION}.dmg"
DMG_PATH="$SCRIPT_DIR/$DMG_NAME"
VOL_NAME="Mipham Code"

echo "==> Packaging $DMG_NAME"

# Ensure .app exists
if [ ! -d "$APP_DIR" ]; then
    echo "ERROR: $APP_DIR not found. Run create-app.sh first."
    exit 1
fi

# Clean previous DMG
rm -f "$DMG_PATH"

SIGN_IDENTITY="${APPLE_SIGNING_IDENTITY:-}"
TIMESTAMP_URL="${APPLE_TIMESTAMP_URL:-http://timestamp.apple.com/ts01}"

notary_mode() {
    if [ -n "${APPLE_API_KEY:-}" ]; then echo api
    elif [ -n "${APPLE_ID:-}" ]; then echo apple-id
    elif [ -n "${APPLE_NOTARY_PROFILE:-}" ]; then echo profile
    else echo none
    fi
}

# Submit $1 to notarytool and wait. Succeeds only when the status is Accepted.
notarize() {
    local target="$1" out="" key_file=""
    case "$(notary_mode)" in
        api)
            key_file="$(mktemp)"
            python3 -c 'import base64, os, sys; open(sys.argv[1], "wb").write(base64.b64decode(os.environ["APPLE_API_KEY"]))' "$key_file"
            chmod 600 "$key_file"
            out="$(xcrun notarytool submit "$target" --key "$key_file" \
                --key-id "${APPLE_API_KEY_ID:?set APPLE_API_KEY_ID}" \
                --issuer "${APPLE_API_ISSUER:?set APPLE_API_ISSUER}" --wait 2>&1)" || true
            rm -f "$key_file"
            ;;
        apple-id)
            out="$(xcrun notarytool submit "$target" --apple-id "${APPLE_ID:?}" \
                --team-id "${APPLE_TEAM_ID:?set APPLE_TEAM_ID}" \
                --password "${APPLE_APP_PASSWORD:?set APPLE_APP_PASSWORD}" --wait 2>&1)" || true
            ;;
        profile)
            if [ -n "${APPLE_KEYCHAIN:-}" ]; then
                out="$(xcrun notarytool submit "$target" --keychain-profile "${APPLE_NOTARY_PROFILE:?}" \
                    --keychain "$APPLE_KEYCHAIN" --wait 2>&1)" || true
            else
                out="$(xcrun notarytool submit "$target" --keychain-profile "${APPLE_NOTARY_PROFILE:?}" --wait 2>&1)" || true
            fi
            ;;
        none)
            echo "ERROR: no notarization credentials configured" >&2
            return 1
            ;;
    esac
    printf '%s\n' "$out"
    case "$out" in
        *"status: Accepted"*) return 0 ;;
        *) return 1 ;;
    esac
}

# --- Sign + notarize the .app BEFORE it goes into the DMG ---
# The app must be signed first: signing after hdiutil create would only touch
# the local copy, leaving the DMG with the unsigned bundle.
if [ -n "$SIGN_IDENTITY" ]; then
    if [ -n "${APPLE_KEYCHAIN:-}" ] && [ -n "${APPLE_KEYCHAIN_PASSWORD:-}" ] && [ -f "$APPLE_KEYCHAIN" ]; then
        security unlock-keychain -p "$APPLE_KEYCHAIN_PASSWORD" "$APPLE_KEYCHAIN" 2>/dev/null || true
    fi

    echo "==> Signing with identity: $SIGN_IDENTITY"
    codesign --force --options runtime --timestamp="$TIMESTAMP_URL" \
        --entitlements "$SCRIPT_DIR/entitlements.plist" \
        --sign "$SIGN_IDENTITY" \
        "$APP_DIR"
    codesign --verify --deep --strict "$APP_DIR"
    echo "   App signed and verified."

    if [ "$(notary_mode)" != "none" ]; then
        echo "   Notarizing app..."
        NOTARY_TMP="$(mktemp -d)"
        APP_ZIP="$NOTARY_TMP/MiphamCode-app.zip"
        # notarytool accepts only zip/pkg/dmg, never a bare .app.
        ditto -c -k --sequesterRsrc --keepParent "$APP_DIR" "$APP_ZIP"
        if notarize "$APP_ZIP"; then
            xcrun stapler staple "$APP_DIR"
            echo "   App notarization ticket stapled."
        else
            echo "ERROR: notarization of Mipham Code.app failed" >&2
            rm -rf "$NOTARY_TMP"
            exit 1
        fi
        rm -rf "$NOTARY_TMP"
    else
        echo "   (skipping notarization — no notary credentials; set APPLE_API_KEY…, APPLE_ID…, or APPLE_NOTARY_PROFILE)"
    fi
else
    echo "   (skipping code sign — set APPLE_SIGNING_IDENTITY to enable)"
fi

# --- Build DMG from a staging folder: app + /Applications symlink ---
# The symlink is what lets customers drag "Mipham Code" into Applications.
STAGING="$(mktemp -d)"
trap 'rm -rf "$STAGING"' EXIT

echo "   Staging $VOL_NAME..."
ditto "$APP_DIR" "$STAGING/Mipham Code.app"
ln -s /Applications "$STAGING/Applications"

echo "   Creating disk image..."
hdiutil create \
    -volname "$VOL_NAME" \
    -srcfolder "$STAGING" \
    -ov \
    -format UDZO \
    "$DMG_PATH"

echo "==> Done: $DMG_PATH"

# --- Sign + notarize the DMG itself so Gatekeeper accepts it offline ---
if [ -n "$SIGN_IDENTITY" ]; then
    codesign --force --timestamp="$TIMESTAMP_URL" --sign "$SIGN_IDENTITY" "$DMG_PATH"

    if [ "$(notary_mode)" != "none" ]; then
        echo "==> Notarizing DMG..."
        if notarize "$DMG_PATH"; then
            xcrun stapler staple "$DMG_PATH"
            echo "   DMG notarization ticket stapled."
        else
            echo "ERROR: notarization of $DMG_NAME failed" >&2
            exit 1
        fi
    fi
fi

echo "==> Ready for distribution: $DMG_NAME"

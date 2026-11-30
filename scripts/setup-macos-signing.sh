#!/usr/bin/env bash
# Prepare Apple code-signing credentials for the desktop macOS CI job.
#
# What this does:
#   1. walks you through creating a Developer ID Application certificate + ASC API key
#   2. exports the certificate/key to base64
#   3. uploads them as GitHub Actions secrets via `gh secret set`
#
# The CI job (ci.yml / desktop-macos) picks these up automatically on the next build.
# Local machine only — no private key ever leaves this Mac except as an encrypted secret
# in the GitHub repo, and the .p8/.p12 intermediates are deleted at the end.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="zpjio/xiangqix"
WORKDIR="$(mktemp -d)"
trap 'rm -rf "$WORKDIR"' EXIT

echo "==> macOS signing setup for $REPO"
echo "    temporary workdir: $WORKDIR"

if ! command -v gh >/dev/null 2>&1; then
  echo "ERROR: gh CLI not found. Install with: brew install gh" >&2
  exit 1
fi
if ! gh auth status >/dev/null 2>&1; then
  echo "ERROR: gh is not logged in. Run: gh auth login" >&2
  exit 1
fi
ACCOUNT="$(gh api user --jq .login)"
if [[ "$ACCOUNT" != "zpjio" ]]; then
  echo "WARNING: gh is logged in as '$ACCOUNT', secrets will be written to $REPO." >&2
fi

cat <<'EOF'

────────────────────────────────────────────────────────────────────────
STEP 1 — Developer ID Application certificate
────────────────────────────────────────────────────────────────────────
Only the Apple Developer Account Holder can create this certificate.
  1. On this Mac, open "Keychain Access" → Keychain Access menu →
     Certificate Assistant → Request a Certificate From a Certificate Authority.
     Enter your Apple ID email, a common name (e.g. "XiangqiX Developer ID"),
     choose "Saved to disk", and save the .certSigningRequest file.
  2. https://developer.apple.com/account/resources/certificates/list
     → "+" → Developer ID Application → upload the CSR → download the .cer.
  3. Double-click the downloaded .cer to install it into the "login" keychain.
EOF
read -r -p "Drag the downloaded .cer here, then press Enter: " CER_PATH
CER_PATH="${CER_PATH//#/}"
CER_PATH="${CER_PATH% }"
if [[ ! -f "$CER_PATH" ]]; then
  echo "ERROR: not a file: $CER_PATH" >&2
  exit 1
fi
IDENTITY="$(security find-identity -v -p codesigning | grep 'Developer ID Application' | head -1 | awk -F'"' '{print $2}')"
if [[ -z "$IDENTITY" ]]; then
  echo "ERROR: no Developer ID Application identity found in keychain." >&2
  echo "       Make sure the .cer was installed into the 'login' keychain." >&2
  exit 1
fi
echo "==> signing identity: $IDENTITY"

read -r -s -p "Set a password for the exported .p12 (or Enter to generate one): " P12_PASS
echo
if [[ -z "$P12_PASS" ]]; then
  P12_PASS="$(openssl rand -base64 24)"
  echo "==> generated .p12 password (will be stored as a secret, you don't need to remember it)"
fi

P12_PATH="$WORKDIR/cert.p12"
if ! security export -k login.keychain-db -t identities -f pkcs12 -o "$P12_PATH" -P "$P12_PASS" "$IDENTITY" 2>/dev/null; then
  if ! security export -k login.keychain -t identities -f pkcs12 -o "$P12_PATH" -P "$P12_PASS" "$IDENTITY"; then
    echo "ERROR: failed to export the identity to .p12." >&2
    exit 1
  fi
fi
CERT_B64="$(openssl base64 -A -in "$P12_PATH")"
echo "==> certificate exported and base64-encoded"

cat <<'EOF'

────────────────────────────────────────────────────────────────────────
STEP 2 — App Store Connect API key (for notarization)
────────────────────────────────────────────────────────────────────────
  1. https://appstoreconnect.apple.com/access/integrations/api
     → "+" → name it e.g. "XiangqiX CI" → role: Developer (or App Manager).
  2. Copy the Issuer ID shown above the key table.
  3. Download the .p8 private key (only downloadable once — save it now).
EOF
read -r -p "Issuer ID: " ISSUER_ID
read -r -p "Key ID: " KEY_ID
read -r -p "Drag the downloaded .p8 here, then press Enter: " P8_PATH
P8_PATH="${P8_PATH//#/}"
P8_PATH="${P8_PATH% }"
if [[ ! -f "$P8_PATH" ]]; then
  echo "ERROR: not a file: $P8_PATH" >&2
  exit 1
fi
P8_B64="$(openssl base64 -A -in "$P8_PATH")"
echo "==> API key base64-encoded"

cat <<'EOF'

────────────────────────────────────────────────────────────────────────
STEP 3 — upload secrets
────────────────────────────────────────────────────────────────────────
EOF
read -r -s -p "Keychain password for the ephemeral CI keychain (or Enter for default): " KC_PASS
echo
KC_PASS="${KC_PASS:-xiangqix-ci}"

printf '%s' "$CERT_B64"     | gh secret set APPLE_CERTIFICATE          --repo "$REPO"
printf '%s' "$P12_PASS"     | gh secret set APPLE_CERTIFICATE_PASSWORD --repo "$REPO"
printf '%s' "$KC_PASS"      | gh secret set KEYCHAIN_PASSWORD          --repo "$REPO"
printf '%s' "$ISSUER_ID"    | gh secret set APPLE_API_ISSUER           --repo "$REPO"
printf '%s' "$KEY_ID"       | gh secret set APPLE_API_KEY              --repo "$REPO"
printf '%s' "$P8_B64"       | gh secret set APPLE_API_KEY_P8           --repo "$REPO"

echo "==> secrets written to $REPO:"
gh secret list --repo "$REPO"

cat <<EOF

==> Done. Next:
    git push   # any push to main triggers desktop-macos with signing + notarization
    The CI imports the certificate, signs the .app with "$IDENTITY",
    notarizes via ASC API key, and staples the ticket to the DMG.

    If the certificate export or notarization fails, the CI logs will say why.
    Local release: security find-identity -v -p codesigning
                   ./scripts/build-desktop.sh
EOF

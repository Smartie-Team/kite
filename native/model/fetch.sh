#!/bin/sh
# Gets llama.cpp (MIT), the library that runs the language model on the graphics chip of an iPhone or a Mac.
# This is the official build for Apple systems of the stable release v1.2.0. It must match its fingerprint.
set -eu
cd "$(dirname "$0")"
BUILD=b13368
SHA=00ecc2c07b9f3c8fbbc428015e11757b431eec126ef8761b5f67dc18fa40fef6
[ "$(cat llama.xcframework/.build-id 2>/dev/null || true)" = "$SHA" ] && exit 0
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT
curl -fSL --progress-bar -o "$TMP/llama.zip" "https://github.com/ggml-org/llama.cpp/releases/download/$BUILD/llama-$BUILD-xcframework.zip"
echo "$SHA  $TMP/llama.zip" | shasum -a 256 -c - >/dev/null || { echo "llama.cpp: the download doesn't match the official file" >&2; exit 1; }
unzip -q "$TMP/llama.zip" -d "$TMP/out"
FOUND=$(find "$TMP/out" -name "llama.xcframework" -type d | head -1)
[ -n "$FOUND" ] || { echo "llama.cpp: no xcframework in the archive" >&2; exit 1; }
rm -rf llama.xcframework
mv "$FOUND" llama.xcframework
echo "$SHA" > llama.xcframework/.build-id

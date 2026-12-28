#!/bin/sh
# Tests the parts of the notification extension that don't need an iPhone.
set -e
cd "$(dirname "$0")/../.."
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
swiftc -o "$out/test" ios/App/Notify/Megolm.swift ios/App/Notify/MessageText.swift ios/App/Notify/IncomingCall.swift tests/ios/main.swift
node --input-type=module -e "$(cat tests/ios/vectors.mjs)" | "$out/test"

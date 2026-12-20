#!/bin/bash
# Build local CLI packages on a Mac with Command Line Tools and Go. Never edit an installation.
set -euo pipefail
cd "$(dirname "$0")/.."
name="Unofficial IDUN Proxy"
version=${1:-$(sed -n 's/^var version = "\(.*\)"$/\1/p' main.go)}
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[a-z0-9.]+)?$ ]] || { echo "Invalid version" >&2; exit 1; }
numeric=${version%%-*}
out="$PWD/bin/cli-$version"
if [[ -e "$out" ]]; then echo "Already exists: $out" >&2; exit 1; fi
mkdir -p bin
tmp=$(mktemp -d "$PWD/bin/package.XXXXXXXX")
trap 'rm -rf "$tmp"' EXIT
mac="$tmp/build/macos"
mkdir -p "$mac"
export CGO_ENABLED=0
flags="-s -w -X main.version=$version"
for arch in arm64 amd64; do
  GOOS=darwin GOARCH=$arch go build -trimpath -ldflags "$flags" -o "$tmp/cli-$arch" .
  GOOS=linux GOARCH=$arch go build -trimpath -ldflags "$flags" -o "$tmp/build/linux-$arch/idun" .
done
# Keep the descriptive executable name for Login Items and the short command for shells.
lipo -create "$tmp"/cli-* -output "$mac/$name"
codesign --force --sign - --identifier io.github.hakonno.idun-proxy.cli "$mac/$name"
codesign --verify --strict "$mac/$name"
ln -s "$name" "$mac/idun"
"$mac/idun" --version

# Windows resources are build inputs only. Keep generated objects out of the checkout.
sed -e "s/@VERSION@/$version/g" -e "s/@NUMERIC@/$numeric/g" packaging/windows.json > "$tmp/windows.json"
mkdir -p "$tmp/src/examples"
cp go.mod ./*.go "$tmp/src/"
cp examples/opencode.json "$tmp/src/examples/"
sips -s format png packaging/icon.svg --out "$tmp/full.png" >/dev/null
sips -Z 256 "$tmp/full.png" --out "$tmp/icon.png" >/dev/null
GOBIN="$tmp" go install github.com/tc-hib/go-winres@v0.3.3
"$tmp/go-winres" make --in "$tmp/windows.json" --arch amd64,arm64 --out "$tmp/src/resources"
for arch in amd64 arm64; do
  win="$tmp/build/windows-$arch"
  mkdir "$win"
  GOOS=windows GOARCH=$arch go build -C "$tmp/src" -trimpath -ldflags "$flags" -o "$win/idun.exe" .
  "$tmp/go-winres" extract --dir "$tmp/check-$arch" "$win/idun.exe"
  grep -q "$name" "$tmp/check-$arch/winres.json"
  grep -q "RT_GROUP_ICON" "$tmp/check-$arch/winres.json"
done
for dir in "$tmp/build"/*; do
  cp LICENSE "$dir/LICENSE.txt"
  cp "$(go env GOROOT)/LICENSE" "$dir/Go-LICENSE.txt"
done
mv "$tmp/build" "$out"
echo "Local preview: $out"

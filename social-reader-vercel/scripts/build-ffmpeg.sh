#!/usr/bin/env bash
# Builds the reader's two binaries, trimmed and static, from pinned upstream sources.
#   ffmpeg 7.1.6   https://ffmpeg.org/releases/ffmpeg-7.1.6.tar.xz   (signed by the FFmpeg release key
#                  FCF986EA15E6E293A5644F10B4322F04D67658D8; verify the .asc before trusting a new pin)
#   lame 3.100     https://downloads.sourceforge.net/project/lame/lame/3.100/lame-3.100.tar.gz
#                  (same bytes as Debian's lame_3.100.orig.tar.gz)
# Only what the reader's three commands use is compiled in: the mov demuxer, common social video and audio
# decoders, the mjpeg and MP3 encoders, file and pipe protocols. No network code at all.
# Usage: scripts/build-ffmpeg.sh <source-dir-with-both-tarballs> <output-dir>
# The build tree is a fixed path so the result does not depend on where the repository is checked out.
set -euo pipefail
SOURCES=$(cd "$1" && pwd); OUT=$(mkdir -p "$2" && cd "$2" && pwd)
FFMPEG_SHA256=d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f
LAME_SHA256=ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e
echo "$FFMPEG_SHA256  $SOURCES/ffmpeg-7.1.6.tar.xz" | sha256sum -c -
echo "$LAME_SHA256  $SOURCES/lame-3.100.tar.gz" | sha256sum -c -
BUILD=${ORON_FFMPEG_BUILD_DIR:-/tmp/oron-ffmpeg-build}
rm -rf "$BUILD"; mkdir -p "$BUILD"; cd "$BUILD"
export SOURCE_DATE_EPOCH=1700000000 LC_ALL=C TZ=UTC
JOBS=$(nproc)
tar -xzf "$SOURCES/lame-3.100.tar.gz"
(cd lame-3.100 && ./configure --prefix="$BUILD/prefix" --disable-shared --enable-static --disable-frontend --disable-decoder --disable-gtktest >/dev/null && make -j"$JOBS" >/dev/null && make install >/dev/null)
tar -xJf "$SOURCES/ffmpeg-7.1.6.tar.xz"
cd ffmpeg-7.1.6
./configure --prefix="$BUILD/prefix" \
  --disable-everything --disable-autodetect --disable-network --disable-doc --disable-debug --disable-ffplay \
  --disable-asm --disable-shared --enable-static --disable-avdevice \
  --enable-libmp3lame \
  --enable-protocol=file,pipe --enable-demuxer=mov \
  --enable-decoder=h264,hevc,vp9,mpeg4,aac,mp3,opus \
  --enable-parser=h264,hevc,vp9,mpeg4video,aac,mpegaudio,opus \
  --enable-encoder=mjpeg,libmp3lame --enable-muxer=image2,mp3 \
  --enable-filter=scale,format,aresample,aformat,null,anull \
  --extra-cflags="-I$BUILD/prefix/include -ffile-prefix-map=$BUILD=." --extra-ldflags="-L$BUILD/prefix/lib -static" \
  --extra-version=oron-social-reader >/dev/null
make -j"$JOBS" ffmpeg ffprobe >/dev/null
strip ffmpeg ffprobe
cp ffmpeg ffprobe "$OUT/"
cd "$OUT"
{
  echo "sources:"; echo "  ffmpeg-7.1.6.tar.xz sha256 $FFMPEG_SHA256"; echo "  lame-3.100.tar.gz sha256 $LAME_SHA256"
  echo "toolchain: $(gcc --version | head -1); $(ld --version | head -1); $(ldd --version | head -1)"
  echo "binaries:"; for name in ffmpeg ffprobe; do echo "  $name $(stat -c %s "$name") bytes sha256 $(sha256sum "$name" | cut -d' ' -f1)"; done
  echo "linkage: $(file -b ffmpeg | grep -o 'statically linked' || echo dynamic)"
  echo "version: $(./ffmpeg -hide_banner -version | head -1)"
  echo "protocols: $(./ffmpeg -hide_banner -protocols 2>/dev/null | grep -v ':' | tr -s ' \n' ' ')"
  echo "demuxers: $(./ffmpeg -hide_banner -demuxers 2>/dev/null | awk 'NR>4{print $2}' | tr '\n' ' ')"
  echo "muxers: $(./ffmpeg -hide_banner -muxers 2>/dev/null | awk 'NR>4{print $2}' | tr '\n' ' ')"
  echo "decoders: $(./ffmpeg -hide_banner -decoders 2>/dev/null | awk 'NR>10{print $2}' | tr '\n' ' ')"
  echo "encoders: $(./ffmpeg -hide_banner -encoders 2>/dev/null | awk 'NR>10{print $2}' | tr '\n' ' ')"
  echo "filters: $(./ffmpeg -hide_banner -filters 2>/dev/null | awk 'NR>8{print $2}' | tr '\n' ' ')"
} | sed -e 's/[[:space:]]*$//' -e 's/:  */: /' > MANIFEST.txt
cat MANIFEST.txt

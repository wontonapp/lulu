# silk-v3-decoder

WeChat voice clips are SILK v3, which ffmpeg cannot decode. This is the MIT
decoder CLI from [kn007/silk-v3-decoder](https://github.com/kn007/silk-v3-decoder)
(master @ 2026-12-07), compiled from `silk-src.tar.gz`:

    ./build.sh

`decoder` is x86-64 Linux and is called as `decoder in.silk out.pcm`, producing
24 kHz mono s16le; the caller converts that to WAV. Rebuild after an OS/glibc
major change or for another architecture.

`LICENSE` is the upstream MIT licence. The bundled SILK SDK sources carry
Skype's BSD-3-style per-file notice; both keep the binary redistributable.
`pilk` is GPL-3.0 and therefore not linked into the server.

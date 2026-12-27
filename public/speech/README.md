# Speech recognition

`tinyasr.wasm` and `tinyasr-relaxed.wasm` are unchanged builds of [tinyasr](https://github.com/dkaraush/tinyasr) by Telegram,
commit `39021c5372df3d311c9968583c60331e03ab097b`, GPL-3.0-or-later. The source and its build script (`web/build.sh`) are
there. Kite downloads the models from [Hugging Face](https://huggingface.co/TelegramMessenger/TinyASR) (same licence,
trained mostly on YODAS v3, CC BY 3.0). Speech detection is [Silero VAD](https://github.com/snakers4/silero-vad), MIT.

# Stage Notes voice pack

Pre-recorded co-driver clips for the app, generated offline with a neural text-to-speech model.

## Regenerate (after vocab.json changes)

```
python3 voice/make_voice.py
```

That is the whole command. It re-executes itself inside `voice/.venv`, builds both voices, checks them and
exits 0 (1 if a hard check fails: clip length, clipping, silence between clips, loudness spread).

- Runtime on 2 CPU cores: about 6 minutes with the synthesis cache warm (2.5 min build, 3.5 min check),
  roughly 9 minutes when every clip has to be synthesized again. Only new or changed texts are synthesized.
- First run on a fresh checkout also creates `.venv` from `requirements.txt` (needs PyPI) and downloads about
  1.5 GB of models from the k2-fsa/sherpa-onnx GitHub releases into `models/` (sha256 pinned in the script).
- Useful flags: `--voices a`, `--no-qa`, `--qa-only`, `--fresh` (ignore the cache),
  `--audition bf_emma,bm_george@1.2` (writes `auditions/sample-<speaker>.mp3` to try other speakers).

## Files

| File | What |
| --- | --- |
| `voice-a.mp3`, `voice-b.mp3` | Audio sprite: every clip, 300 ms of digital silence before, between and after. MP3, mono, 24 kHz, CBR 56 kbps, no ID3 tag, LAME/Info header kept. |
| `voice-a.json`, `voice-b.json` | `{voice, engine, model, speaker, license, sampleRate, ..., clips: {clipKey: [startSeconds, durationSeconds]}}` |
| `qa-a.json`, `qa-b.json` | Per clip: `expected`, `heard`, `pass`, `how`, duration, peak, RMS, loudness; plus a summary. |
| `sample-a.mp3`, `sample-b.mp3` | About 26 s of realistic calls for a human to listen to, cut from the final sprite with the final table (80 ms between clips of a call, 900 ms between calls). |
| `overrides.json` | `{clipKey: textActuallySynthesized}` spelling tweaks. Two entries: "Right one long." and "Right one very long." are synthesized without their comma, because voice `a` turned "Right one, long" into "Right ones long". Voice `a` was rebuilt with them and passes 189 of 189; voice `b` was built before they were added and passes as it is. |
| `tweaks.json` | `{voiceId: {clipKey: {"speed": 1.0, "take": 1}}}` per-clip speed or another random draw, for clips the check does not recognize. |
| `make_voice.py`, `requirements.txt` | The pipeline and its pinned Python packages. |
| `.venv/`, `models/`, `work/` | Build-time only (Python packages, downloaded models, synthesis cache and build diagnostics). Do not ship. |

## Engine, voices, licences

- Engine: sherpa-onnx 2.0.4 (Apache-2.0) on CPU, model `kokoro-multi-lang-v1_0` = Kokoro-82M v1.0, fp32 ONNX
  (Apache-2.0, hexgrad/Kokoro-82M), from the sherpa-onnx `tts-models` release.
- Voice `a` (female): Kokoro speaker `af_heart`, American English, speed 1.10.
- Voice `b` (male): Kokoro speaker `am_michael`, American English, speed 1.15.
- Both voices ship with the Apache-2.0 model. The generated audio has no licence restriction: free to use and
  redistribute with the app.
- Recognizers used only for checking (not shipped): NVIDIA Parakeet TDT 0.6b v2 int8 (CC-BY-4.0) and
  Whisper small.en int8 (MIT), both from the sherpa-onnx `asr-models` release.

How the voices were chosen (nobody could listen): 18 Kokoro speakers were rendered on 106 clips and scored on
recognition rate, leftover noise after the word, pace and pitch. `af_heart` and `am_michael` had the best
recognition among female and male speakers (99 and 100 of 106 with Parakeet) and clean silence around the speech.
The British speakers add a breath or tick after short words that recognizers hear as an extra syllable.
Change `VOICES` in `make_voice.py` to switch; use `--audition` to hear candidates first.

## What the script does to each clip

1. Text to phonemes with the lexicon that ships with the model, in the layout Kokoro was trained on
   (`lˈɛft fˈɔɹ, tˈIʔnz.`). sherpa-onnx 2.x drops words that are missing from the lexicon without an error
   ("opens" is missing), so the script does the lookup itself, derives "-s" forms from their stem and stops
   if a word has no pronunciation.
2. Synthesis at the voice speed. Raw output is cached in `work/cache` (the vocoder is not deterministic).
3. 40 Hz zero-phase high-pass: Kokoro's output carries a DC offset under voiced speech (about a fifth of the energy).
4. Trim: speech is everything from the first to the last loud frame, extended outwards while the 8 ms level
   stays within 48 dB of the clip's peak, bridging stop closures. 10 ms of margin is kept, with 5 ms fades.
5. Loudness: every clip is set to -14 LUFS, measured as BS.1770 with 50 ms gating blocks (the standard's
   400 ms blocks are longer than some clips). A standard meter reads a run of these clips about 1 LU lower.
   A zero-phase look-ahead limiter holds true peaks at -1 dBTP; decoded MP3 peaks stay below -0.6 dBFS.
6. Sprite, MP3 encode with ffmpeg/libmp3lame, decode again with ffmpeg, and every clip is located in the decoded
   audio by cross-correlation (measured lag: 0 samples). The table adds 15 ms of padding on both sides, so each
   window has 270 ms of silence (below -65 dBFS) to the next one.

## QA method

Every clip is cut from the final decoded MP3 with the JSON offsets, padded with silence and transcribed.
Texts are compared after lowercasing, stripping punctuation, spelling digits out ("120" = "one twenty") and
merging true homophones (four/for, right/write, tightens/Titans, roam/Rome).

1. Parakeet hears every clip on its own.
2. Whisper gives a second opinion on the clips Parakeet missed.
3. Clips neither got are played between two other clips ("Left four. X. Right five.") and tried again.

`how` in `qa-<id>.json` records which step passed; `pass: false` means none did. Also asserted: clip length
0.25 to 4 s, peak below 0.99, loudness spread, 100 ms of silence around every window.

Note for this sandbox: its Python swaps rewritten copies of Whisper model files into sherpa-onnx to save CPU.
The script sets `SANDBOX_SHERPA_ONNX_WHISPER_FILES=0` so the check runs on the published files as downloaded.

## When a clip fails the check

Respell it in `overrides.json`, or give it a slower speed or another take in `tweaks.json`, and run again.
Single short words ("Bump.", "Dip.") are the hard cases for recognizers; step 3 exists for them.

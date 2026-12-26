#!/usr/bin/env python3
"""Stage Notes co-driver voice pack builder.

    python3 voice/make_voice.py            # build + verify both voices (the one command)

For every voice in VOICES it turns voice/vocab.json into

    voice-<id>.mp3    one audio sprite: every clip, 300 ms of silence between clips
    voice-<id>.json   clip table  {clipKey: [startSeconds, durationSeconds]}  for the DECODED mp3
    qa-<id>.json      per-clip speech-recognition check of the final mp3
    sample-<id>.mp3   ~20 s of realistic calls for a human to listen to

Engine: Kokoro-82M v1.0 (Apache-2.0) run offline through sherpa-onnx.  See README.md.

Other invocations:
    --voices a          only some voices
    --no-qa             skip the speech-recognition check (assertions still run)
    --qa-only           re-check the files that are already on disk
    --fresh             ignore the synthesis cache (work/cache) and re-synthesize everything
    --audition X,Y      write auditions/sample-<speaker>.mp3 for other Kokoro speakers
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tarfile
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENV = HERE / ".venv"
MODELS = HERE / "models"
WORK = HERE / "work"
CACHE = WORK / "cache"

# ----------------------------------------------------------------------------------------------
# Configuration
# ----------------------------------------------------------------------------------------------
SR = 24000            # sample rate of the pack (Kokoro's native rate; other engines are resampled)
GAP = 0.300           # silence between clips in the sprite, and before the first / after the last
PAD = 0.015           # safety padding on both sides of every [start, duration] window
MARGIN = 0.010        # silence kept around the trimmed speech inside a clip
FADE = 0.005          # fade-in / fade-out length
HIGHPASS_HZ = 40.0    # removes the DC offset the Kokoro vocoder leaves under voiced speech
TARGET_LUFS = -14.0   # per-clip speech loudness (BS.1770 K-weighting, pauses excluded)
CEILING_DB = -1.0     # true-peak ceiling of the limiter
BITRATE_K = 56        # mp3 constant bitrate, kbit/s (mono)
MIN_CLIP, MAX_CLIP = 0.25, 4.0   # allowed clip length in seconds (QA assertion)

ENGINE = "sherpa-onnx {version} (Kokoro, CPU)"
MODEL = "kokoro-multi-lang-v1_0 (Kokoro-82M v1.0, fp32 ONNX)"
LICENSE = ("Kokoro-82M model and voices: Apache-2.0 (hexgrad/Kokoro-82M); sherpa-onnx: Apache-2.0. "
           "Generated audio carries no licence restriction and is free to use and redistribute.")

# id -> speaker.  "accent" selects the pronunciation lexicon (us / gb), "speed" is Kokoro's speed
# factor (1.0 = model default).  The id is what the app sees ("a" = female, "b" = male).
VOICES = {
    "a": dict(speaker="af_heart", accent="us", speed=1.10, gender="female", desc="American English"),
    "b": dict(speaker="am_michael", accent="us", speed=1.15, gender="male", desc="American English"),
}

# Extra pronunciations (Kokoro/misaki phoneme strings) for words the lexicon lacks or gets wrong.
# Plural / third-person "-s" forms are derived automatically from their stem, so this is rarely needed.
PRONUNCIATIONS: dict[str, dict[str, str]] = {"us": {}, "gb": {}}

# Realistic calls for sample-<id>.mp3: clips of one call are 80 ms apart, calls 900 ms apart.
SAMPLE_CALLS = [
    ["y:ready"],
    ["d:100", "c:L4:t", "k:into", "c:R5"],
    ["d:200", "c:RH"],
    ["h:caution", "c:L2", "k:and", "c:R3:l"],
    ["d:150", "h:bump"],
    ["d:300", "n:junction", "n:turnL"],
    ["h:camera"],
    ["h:gravel"],
    ["n:rbt", "n:exit2"],
    ["d:400", "n:finish"],
]
SAMPLE_CLIP_GAP, SAMPLE_CALL_GAP = 0.080, 0.900

RELEASES = "https://github.com/k2-fsa/sherpa-onnx/releases/download"
# name -> (url, sha256 of the archive, files that must exist after extraction)
ARCHIVES = {
    "kokoro-multi-lang-v1_0": (
        f"{RELEASES}/tts-models/kokoro-multi-lang-v1_0.tar.bz2",
        "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4",
        ["model.onnx", "voices.bin", "tokens.txt", "lexicon-us-en.txt", "lexicon-gb-en.txt"]),
    "sherpa-onnx-whisper-small.en": (
        f"{RELEASES}/asr-models/sherpa-onnx-whisper-small.en.tar.bz2",
        "0cdba2b8aaab69e04847f3427cc9709574112e67913a1a84b7fec3a8729faa9a",
        ["small.en-encoder.int8.onnx", "small.en-decoder.int8.onnx", "small.en-tokens.txt"]),
    "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8": (
        f"{RELEASES}/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8.tar.bz2",
        "32138e576b4f074155bb3c51f3a7c242c741948b5fce2c6e670cfbf43ccd4775",
        ["encoder.int8.onnx", "encoder.int8.weights", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"]),
}
TTS_MODEL = "kokoro-multi-lang-v1_0"
ASR_MODELS = {"whisper": "sherpa-onnx-whisper-small.en", "parakeet": "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8"}

# Speaker ids of the English voices in kokoro-multi-lang-v1_0 (cross-checked against the model's own
# metadata at run time, see speaker_ids()).
SPEAKERS = ("af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky "
            "am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa "
            "bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis").split()


def log(*a):
    print(*a, flush=True)


def die(msg):
    log(f"ERROR: {msg}")
    sys.exit(1)


# ----------------------------------------------------------------------------------------------
# Bootstrap: private virtualenv + model downloads (only does work the first time)
# ----------------------------------------------------------------------------------------------
def _run(cmd):
    log("  $", " ".join(str(c) for c in cmd))
    subprocess.run([str(c) for c in cmd], check=True)


def _pip_install(py):
    req = HERE / "requirements.txt"
    uv = shutil.which("uv")
    if uv:
        _run([uv, "pip", "install", "--python", py, "-r", req])
    else:
        _run([py, "-m", "pip", "install", "-r", req])


def bootstrap():
    """Make sure we run inside voice/.venv (created on first use), isolated from the caller's site."""
    py = VENV / "bin" / "python"
    if Path(sys.prefix).resolve() == VENV.resolve():
        return
    if os.environ.get("STAGENOTES_VOICE_REEXEC") == "1":
        die(f"could not enter the virtualenv at {VENV}; delete it and run again")
    if not py.exists():
        log(f"[setup] creating {VENV}")
        uv = shutil.which("uv")
        if uv:
            _run([uv, "venv", VENV, "--python", f"{sys.version_info.major}.{sys.version_info.minor}"])
        else:
            _run([sys.executable, "-m", "venv", VENV])
        _pip_install(py)
    os.environ["STAGENOTES_VOICE_REEXEC"] = "1"
    os.execv(str(py), [str(py), "-I", str(Path(__file__).resolve()), *sys.argv[1:]])


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def ensure_model(name, allow_unpinned=False):
    """Return the folder of a model, downloading + verifying + extracting its archive if needed."""
    url, sha, needed = ARCHIVES[name]
    dest = MODELS / name
    if all((dest / f).exists() for f in needed):
        return dest
    dl = MODELS / "_dl"
    dl.mkdir(parents=True, exist_ok=True)
    archive = dl / f"{name}.tar.bz2"
    if not archive.exists():
        log(f"[setup] downloading {url}")
        part = archive.with_suffix(".part")
        with urllib.request.urlopen(url, timeout=120) as r, open(part, "wb") as f:
            total = int(r.headers.get("Content-Length") or 0)
            done, t0 = 0, time.time()
            while True:
                block = r.read(1 << 20)
                if not block:
                    break
                f.write(block)
                done += len(block)
                if time.time() - t0 > 5:
                    t0 = time.time()
                    log(f"         {done >> 20} / {total >> 20} MiB")
        part.rename(archive)
    got = _sha256(archive)
    if got != sha:
        msg = (f"{archive.name}: sha256 {got} differs from the pinned {sha}. The upstream archive changed; "
               "check it, then update ARCHIVES in make_voice.py or pass --allow-unpinned.")
        if not allow_unpinned:
            die(msg)
        log("WARNING: " + msg)
    log(f"[setup] extracting {archive.name}")
    tmp = MODELS / f"{name}.part"
    if tmp.exists():
        shutil.rmtree(tmp)
    if dest.exists():
        shutil.rmtree(dest)
    tmp.mkdir(parents=True)
    with tarfile.open(archive, "r:bz2") as tf:
        tf.extractall(tmp, filter="data")          # refuses absolute paths, links out of the tree, devices
    tops = list(tmp.iterdir())
    (tops[0] if len(tops) == 1 and tops[0].is_dir() else tmp).rename(dest)
    if tmp.exists():
        shutil.rmtree(tmp)
    missing = [f for f in needed if not (dest / f).exists()]
    if missing:
        die(f"{name}: archive lacks {missing}")
    archive.unlink()                                # the extracted folder is what we keep
    return dest


if __name__ == "__main__":
    bootstrap()

# This sandbox image can swap rewritten copies of Whisper model files into sherpa_onnx to save CPU.
# The QA below should transcribe with the published files exactly as downloaded, so opt out.
os.environ.setdefault("SANDBOX_SHERPA_ONNX_WHISPER_FILES", "0")

try:
    import numpy as np
    from scipy import signal
    from scipy.ndimage import minimum_filter1d
    import sherpa_onnx
except ImportError as exc:                           # venv exists but is incomplete
    if __name__ == "__main__" and os.environ.get("STAGENOTES_VOICE_PIP") != "1":
        os.environ["STAGENOTES_VOICE_PIP"] = "1"
        log(f"[setup] {exc}; installing requirements")
        _pip_install(VENV / "bin" / "python")
        os.execv(sys.executable, [sys.executable, "-I", str(Path(__file__).resolve()), *sys.argv[1:]])
    raise

FFMPEG = shutil.which("ffmpeg") or next((p for p in ("/usr/local/bin/ffmpeg", "/usr/bin/ffmpeg") if Path(p).exists()), None)
THREADS = max(1, min(4, os.cpu_count() or 1))


def db(v):
    return 20.0 * np.log10(np.maximum(v, 1e-12))


# ----------------------------------------------------------------------------------------------
# Text -> phonemes (Kokoro / misaki phoneme alphabet), using the lexicons shipped with the model
# ----------------------------------------------------------------------------------------------
class Phonemizer:
    """Lexicon lookup with the exact string layout Kokoro was trained on ("lˈɛft fˈɔɹ, tˈIʔnz.").

    sherpa-onnx 2.x has no fallback for words missing from the lexicon (it silently drops them) and
    it removes the space after a comma, so the phoneme string is built here and handed over as is.
    """
    PUNCT = ",.!?;:"

    def __init__(self, model_dir, accent):
        self.accent = accent
        self.tokens = set()
        for line in open(model_dir / "tokens.txt", encoding="utf-8"):
            line = line.rstrip("\n")
            if line:
                self.tokens.add(line.rsplit(" ", 1)[0])
        self.lex = {}
        for line in open(model_dir / f"lexicon-{accent}-en.txt", encoding="utf-8"):
            p = line.rstrip("\n").split(" ")
            if len(p) >= 2 and p[0] not in self.lex:
                self.lex[p[0]] = "".join(p[1:])
        self.derived = {}                           # words that needed the inflection rule

    def word(self, w):
        extra = PRONUNCIATIONS.get(self.accent, {})
        if w in extra:
            return extra[w]
        if w in self.lex:
            return self.lex[w]
        # misaki's "-s" rule: plural / third person of a known stem
        if w.endswith("s") and len(w) > 2:
            for stem in [w[:-1]] + ([w[:-2]] if w.endswith("es") else []):
                p = self.lex.get(stem)
                if p:
                    if p[-1] in "ptkfθ":
                        p += "s"
                    elif p[-1] in "szʃʒʧʤ":
                        p += ("ɪ" if self.accent == "gb" else "ᵻ") + "z"
                    else:
                        p += "z"
                    self.derived[w] = p
                    return p
        raise KeyError(f"no pronunciation for {w!r} in the {self.accent} lexicon: respell it in overrides.json "
                       "or add it to PRONUNCIATIONS in make_voice.py")

    def __call__(self, text):
        out = []
        for m in re.finditer(r"[A-Za-z]+(?:'[A-Za-z]+)*|[,.!?;:]|[\s\-]+|.", text):
            t = m.group(0)
            if re.fullmatch(r"[\s\-]+", t):
                if out and out[-1] != " ":
                    out.append(" ")
            elif t in self.PUNCT:
                if out and out[-1] == " ":
                    out.pop()
                out.append(t)
            elif t[0].isalpha():
                if out and out[-1] != " ":
                    out.append(" ")
                out.append(self.word(t.lower()))
            else:
                raise ValueError(f"unsupported character {t!r} in {text!r} (spell numbers and symbols out)")
        ph = "".join(out).strip()
        bad = sorted({c for c in ph if c not in self.tokens})
        if bad:
            raise ValueError(f"phonemes {bad} of {text!r} are not in the model's token table")
        return ph


# ----------------------------------------------------------------------------------------------
# Synthesis
# ----------------------------------------------------------------------------------------------
def speaker_ids(model_dir):
    """speaker name -> id, read from the metadata at the end of model.onnx (fallback: SPEAKERS)."""
    ids = {n: i for i, n in enumerate(SPEAKERS)}
    try:
        with open(model_dir / "model.onnx", "rb") as f:
            f.seek(0, 2)
            f.seek(max(0, f.tell() - (1 << 16)))
            tail = f.read()
        i = tail.find(b"\x0a\x0dspeaker_names\x12")
        if i >= 0:
            j = i + 16
            n = shift = 0
            while True:                             # protobuf varint length
                b = tail[j]
                j += 1
                n |= (b & 0x7F) << shift
                shift += 7
                if not b & 0x80:
                    break
            names = tail[j:j + n].decode("utf-8").split(",")
            if len(names) > 20:
                ids = {name: k for k, name in enumerate(names)}
    except Exception:
        pass
    return ids


class Kokoro:
    def __init__(self, model_dir):
        self.dir = model_dir
        k = sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=str(model_dir / "model.onnx"), voices=str(model_dir / "voices.bin"),
            tokens=str(model_dir / "tokens.txt"), lexicon=str(model_dir / "lexicon-us-en.txt"))
        mc = sherpa_onnx.OfflineTtsModelConfig(kokoro=k, num_threads=THREADS, debug=False, provider="cpu")
        # silence_scale=1: sherpa-onnx must not "shorten silences" (its 0.01 amplitude gate would eat soft sounds)
        cfg = sherpa_onnx.OfflineTtsConfig(model=mc, max_num_sentences=1, silence_scale=1.0)
        if not cfg.validate():
            die("invalid sherpa-onnx TTS configuration")
        self.tts = sherpa_onnx.OfflineTts(cfg)
        self.sample_rate = self.tts.sample_rate
        self.ids = speaker_ids(model_dir)

    def __call__(self, phonemes, speaker, speed, take=0, fresh=False):
        """Raw model output (float32 at self.sample_rate) for a phoneme string; cached on disk.

        The vocoder draws fresh noise on every run, so the cache also keeps re-runs bit-identical;
        `take` selects another draw of the same clip.
        """
        key = hashlib.sha1(f"{MODEL}|{speaker}|{speed:.4f}|{take}|{phonemes}".encode()).hexdigest()
        f = CACHE / speaker / f"{key}.npy"
        if f.exists() and not fresh:
            return np.load(f)
        gc = sherpa_onnx.GenerationConfig()
        gc.sid = self.ids[speaker]
        gc.speed = float(speed)
        gc.silence_scale = 1.0
        gc.phoneme_codepoints = [[ord(c) for c in phonemes]]
        audio = self.tts.generate("", gc)
        x = np.asarray(audio.samples, dtype=np.float32)
        if len(x) == 0:
            raise RuntimeError(f"no audio for {phonemes!r}")
        f.parent.mkdir(parents=True, exist_ok=True)
        np.save(f, x)
        return x


# ----------------------------------------------------------------------------------------------
# Signal processing
# ----------------------------------------------------------------------------------------------
def moving_mean(p, win):
    """Centered moving average of p over `win` samples (shorter windows at the edges)."""
    n = len(p)
    c = np.concatenate(([0.0], np.cumsum(p, dtype=np.float64)))
    h = win // 2
    i = np.arange(n)
    lo = np.maximum(i - h, 0)
    hi = np.minimum(i + h + 1, n)
    return (c[hi] - c[lo]) / (hi - lo)


def to_rate(x, sr_in, sr_out):
    if sr_in == sr_out:
        return x
    g = np.gcd(int(sr_in), int(sr_out))
    return signal.resample_poly(x, sr_out // g, sr_in // g)


_HP = None


def highpass(x):
    global _HP
    if _HP is None:
        _HP = signal.butter(4, HIGHPASS_HZ, "highpass", fs=SR, output="sos")
    return signal.sosfiltfilt(_HP, x)


# Trimming thresholds, relative to the clip's own peak level (8 ms RMS envelope)
CORE_DB = 25.0        # "certainly speech"
FLOOR_DB = 48.0       # below this it is silence; weak fricatives and decays sit well above it
LEAD_GAP, LEAD_MAX = 0.050, 0.300   # quiet gap that may be bridged / furthest reach before the core
TAIL_GAP, TAIL_MAX = 0.070, 0.400   # same after the core (stop closure before a final release)


def speech_bounds(y):
    """First and last sample of the speech in y, plus diagnostics.

    The core is everything from the first to the last loud frame.  From there the bounds walk
    outwards for as long as the envelope stays above the silence floor, bridging short quiet gaps
    (stop closures), so soft onsets and endings ("f...", "...s", "...th") are kept, while isolated
    blips far from the speech (the vocoder sometimes ticks near the end of its buffer) are not.
    """
    n = len(y)
    env = np.sqrt(moving_mean(y * y, int(0.008 * SR)))
    peak = env.max()
    strong = np.flatnonzero(env > peak * 10 ** (-CORE_DB / 20))
    active = env > peak * 10 ** (-FLOOR_DB / 20)
    idx = np.flatnonzero(active)

    def walk(pos, direction, max_gap, max_reach):
        gap, reach = int(max_gap * SR), int(max_reach * SR)
        if direction > 0:
            cand = idx[(idx > pos) & (idx <= pos + reach)]
        else:
            cand = idx[(idx < pos) & (idx >= pos - reach)][::-1]
        for j in cand:
            if abs(int(j) - pos) > gap:
                break
            pos = int(j)
        return pos

    core0, core1 = int(strong[0]), int(strong[-1])
    s = walk(core0, -1, LEAD_GAP, LEAD_MAX)
    e = walk(core1, +1, TAIL_GAP, TAIL_MAX)
    out_lead = env[:max(0, s - int(0.005 * SR))]
    out_tail = env[min(n, e + int(0.005 * SR)):]
    info = dict(
        lead_ms=round((core0 - s) / SR * 1000, 1), tail_ms=round((e - core1) / SR * 1000, 1),
        dropped_lead_db=round(float(db(out_lead.max() / peak)), 1) if len(out_lead) else -200.0,
        dropped_tail_db=round(float(db(out_tail.max() / peak)), 1) if len(out_tail) else -200.0,
        raw_lead_ms=round(s / SR * 1000, 1), raw_tail_ms=round((n - e) / SR * 1000, 1))
    return s, e, info


def trim(y):
    s, e, info = speech_bounds(y)
    m = int(MARGIN * SR)
    a, b = s - m, e + 1 + m
    clip = np.zeros(b - a)
    lo, hi = max(a, 0), min(b, len(y))
    clip[lo - a:hi - a] = y[lo:hi]
    f = int(FADE * SR)
    ramp = 0.5 - 0.5 * np.cos(np.pi * (np.arange(f) + 0.5) / f)
    clip[:f] *= ramp
    clip[-f:] *= ramp[::-1]
    return clip, info


_KW = None


def k_weight(x):
    """ITU-R BS.1770 K-weighting (shelf + high-pass) designed for SR."""
    global _KW
    if _KW is None:
        f0, G, Q = 1681.974450955533, 3.999843853973347, 0.7071752369554196
        K = np.tan(np.pi * f0 / SR)
        Vh = 10 ** (G / 20)
        Vb = Vh ** 0.4996667741545416
        a0 = 1 + K / Q + K * K
        shelf = [(Vh + Vb * K / Q + K * K) / a0, 2 * (K * K - Vh) / a0, (Vh - Vb * K / Q + K * K) / a0,
                 1.0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]
        f0, Q = 38.13547087602444, 0.5003270373238773
        K = np.tan(np.pi * f0 / SR)
        a0 = 1 + K / Q + K * K
        hp = [1.0, -2.0, 1.0, 1.0, 2 * (K * K - 1) / a0, (1 - K / Q + K * K) / a0]
        _KW = np.array([shelf, hp])
    return signal.sosfilt(_KW, x)


def loudness(x):
    """Loudness of a clip in LUFS: ITU-R BS.1770 integrated loudness with 50 ms gating blocks.

    The standard gates on 400 ms blocks, longer than some clips ("Dip."), so the same two gates
    (absolute -70 LUFS, relative -10 LU) are applied to a sliding 50 ms K-weighted energy instead.
    The relative gate drops pauses and weak consonants, so clips are matched on their voiced parts
    and a word made mostly of "s", "k", "t" is not turned up until its vowel is squashed by the limiter.
    On running speech this reads about 1 LU above a standard meter (see README).
    """
    z = k_weight(x)
    env = moving_mean(z * z, int(0.050 * SR))
    lk = -0.691 + 10 * np.log10(env + 1e-20)
    keep = lk > -70.0
    if not keep.any():
        return -100.0
    rel = -0.691 + 10 * np.log10(env[keep].mean()) - 10.0
    keep &= lk > rel
    return float(-0.691 + 10 * np.log10(env[keep].mean()))


def true_peak(x, os_=4):
    """Per-sample estimate of the inter-sample (4x oversampled) peak around each sample."""
    n = len(x)
    up = np.abs(signal.resample_poly(x, os_, 1))[:n * os_].reshape(n, os_).max(axis=1)
    up[1:] = np.maximum(up[1:], up[:-1])
    return np.maximum(up, np.abs(x))


def limit(x, ceiling, window=0.00075):
    """Zero-phase look-ahead true-peak limiter.  Returns (y, deepest gain reduction in dB).

    Gain = the gain each sample needs to stay under the ceiling, minimum over +-window, smoothed
    with a Hann kernel of the same span.  Every tap of the smoother sees a minimum that includes
    the current sample, so the gain is never above what is needed (no clipping) and never jumps.
    The window is short on purpose: the peaks of a voice are the narrow glottal pulses, and a gain
    dip that is over within a couple of milliseconds takes them down without pumping the vowel
    (a slow release measured 5 to 8 dB less signal-to-distortion ratio at the same loudness).
    """
    req = np.minimum(1.0, ceiling / np.maximum(true_peak(x), 1e-12))
    if req.min() >= 1.0:
        return x.copy(), 0.0
    h = max(1, int(round(window * SR)))
    m = minimum_filter1d(req, size=2 * h + 1, mode="constant", cval=1.0)
    w = np.hanning(2 * h + 3)[1:-1]
    w /= w.sum()
    g = np.convolve(np.concatenate((np.ones(h), m, np.ones(h))), w, mode="valid")
    y = x * g
    over = true_peak(y).max() / ceiling
    if over > 1.0:                                             # numerical safety, normally a no-op
        y /= over
    return y, float(-db(g.min()))


def normalize(clip):
    """Bring a clip to TARGET_LUFS under the true-peak ceiling.  Returns (clip, info)."""
    ceiling = 10 ** (CEILING_DB / 20)
    l0 = loudness(clip)
    gain = 10 ** ((TARGET_LUFS - l0) / 20)
    y, gr = clip * gain, 0.0
    for _ in range(8):
        y, gr = limit(clip * gain, ceiling)
        err = TARGET_LUFS - loudness(y)
        if abs(err) < 0.02:
            break
        gain *= 10 ** (err / 20)
    return y, dict(gain_db=round(float(db(gain)), 2), limiter_db=round(gr, 2), lufs=round(float(loudness(y)), 2))


def process(raw, sr_in):
    """Raw synthesizer output -> finished clip at SR: DC removal, trim, fades, loudness, limiter."""
    y = highpass(to_rate(raw.astype(np.float64), sr_in, SR))
    clip, tinfo = trim(y)
    clip, ninfo = normalize(clip)
    return clip, {**tinfo, **ninfo}


# ----------------------------------------------------------------------------------------------
# Sprite, mp3, clip table
# ----------------------------------------------------------------------------------------------
def encode_mp3(x, path, bitrate_k):
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1", "-i", "pipe:0",
           "-c:a", "libmp3lame", "-b:a", f"{bitrate_k}k", "-ar", str(SR), "-ac", "1", "-compression_level", "0",
           "-map_metadata", "-1", "-id3v2_version", "0", "-write_xing", "1", "-f", "mp3", str(path)]
    subprocess.run(cmd, input=np.asarray(x, dtype="<f4").tobytes(), check=True)


def decode_mp3(path):
    cmd = [FFMPEG, "-hide_banner", "-loglevel", "error", "-i", str(path), "-f", "f32le", "-ac", "1", "-ar", str(SR), "pipe:1"]
    out = subprocess.run(cmd, check=True, capture_output=True).stdout
    return np.frombuffer(out, dtype="<f4").astype(np.float64)


def probe_mp3(path):
    cmd = [FFMPEG.replace("ffmpeg", "ffprobe") if Path(FFMPEG.replace("ffmpeg", "ffprobe")).exists() else "ffprobe",
           "-v", "error", "-show_entries", "stream=codec_name,sample_rate,channels,bit_rate:format=duration,size",
           "-of", "json", str(path)]
    try:
        return json.loads(subprocess.run(cmd, check=True, capture_output=True).stdout)
    except Exception:
        return {}


def build_sprite(clips):
    """Concatenate clips with GAP of digital silence around each.  Returns (samples, {key: (first, end)})."""
    gap = int(round(GAP * SR))
    total = gap + sum(len(c) + gap for c in clips.values())
    out = np.zeros(total)
    pos, cur = {}, gap
    for k, c in clips.items():
        out[cur:cur + len(c)] = c
        pos[k] = (cur, cur + len(c))
        cur += len(c) + gap
    return out, pos


def locate(decoded, sprite, pos):
    """Find every clip in the decoded mp3 by cross-correlation with the PCM sprite.

    Returns ({key: (first, end)} in decoded samples, info).  ffmpeg removes the encoder delay using
    the LAME header, so the lag is normally 0; it is measured rather than assumed.
    """
    n = min(len(decoded), len(sprite), 20 * SR)
    c = signal.correlate(decoded[:n], sprite[:n], mode="full", method="fft")
    lag0 = int(np.argmax(c)) - (n - 1)
    W = 96
    out, lags, sims = {}, [], []
    for k, (s0, s1) in pos.items():
        t = sprite[s0:s1]
        a = s0 + lag0 - W
        if a < 0 or s1 + lag0 + W > len(decoded):
            raise RuntimeError(f"clip {k} falls outside the decoded mp3")
        seg = decoded[a:s1 + lag0 + W]
        cc = np.correlate(seg, t, mode="valid")
        j = int(np.argmax(cc))
        lag = lag0 - W + j
        m = seg[j:j + len(t)]
        sims.append(float(cc[j] / (np.sqrt(np.dot(t, t) * np.dot(m, m)) + 1e-20)))
        lags.append(lag)
        out[k] = (s0 + lag, s1 + lag)
    info = dict(lag_samples=int(np.median(lags)), lag_spread=int(max(lags) - min(lags)),
                min_similarity=round(min(sims), 4), length_diff=int(len(decoded) - len(sprite)))
    return out, info


def write_table(path, meta, clips):
    """voice-<id>.json: small header + one clip per line."""
    head = json.dumps(meta, ensure_ascii=False, indent=1)[:-2]
    rows = ",\n".join(f"  {json.dumps(k)}: [{s:.4f}, {d:.4f}]" for k, (s, d) in clips.items())
    path.write_text(f'{head},\n "clips": {{\n{rows}\n }}\n}}\n', encoding="utf-8")


def build_voice(vid, cfg, vocab, overrides, kokoro, fresh=False, tweaks=None):
    t0 = time.time()
    tweaks = tweaks or {}
    g2p = Phonemizer(kokoro.dir, cfg["accent"])
    texts = {k: overrides.get(k, t) for k, t in vocab.items()}
    phon = {k: g2p(t) for k, t in texts.items()}
    if g2p.derived:
        log(f"[{vid}] derived pronunciations: " + ", ".join(f"{w}={p}" for w, p in sorted(g2p.derived.items())))
    clips, info = {}, {}
    for i, (k, ph) in enumerate(phon.items()):
        tw = tweaks.get(k, {})                      # tweaks.json: per-clip speed / take for this voice
        raw = kokoro(ph, cfg["speaker"], float(tw.get("speed", cfg["speed"])), take=int(tw.get("take", 0)), fresh=fresh)
        clips[k], info[k] = process(raw, kokoro.sample_rate)
        info[k]["phonemes"] = ph
        if (i + 1) % 40 == 0:
            log(f"[{vid}] synthesized {i + 1}/{len(phon)}")
    sprite, pos = build_sprite(clips)
    mp3 = HERE / f"voice-{vid}.mp3"
    encode_mp3(sprite, mp3, BITRATE_K)
    decoded = decode_mp3(mp3)
    where, linfo = locate(decoded, sprite, pos)
    pad = int(round(PAD * SR))
    table = {k: ((a - pad) / SR, (b - a + 2 * pad) / SR) for k, (a, b) in where.items()}
    meta = dict(
        voice=vid, engine=ENGINE.format(version=sherpa_onnx.__version__), model=MODEL, speaker=cfg["speaker"],
        license=LICENSE, sampleRate=SR, speed=cfg["speed"], accent=cfg["accent"], gender=cfg["gender"],
        bitrate=BITRATE_K * 1000, gap=GAP, pad=PAD, duration=round(len(decoded) / SR, 4),
        loudnessLUFS=TARGET_LUFS, vocabSha1=hashlib.sha1((HERE / "vocab.json").read_bytes()).hexdigest())
    write_table(HERE / f"voice-{vid}.json", meta, table)
    WORK.mkdir(exist_ok=True)
    (WORK / f"build-{vid}.json").write_text(json.dumps(dict(locate=linfo, clips=info), ensure_ascii=False, indent=1), encoding="utf-8")
    gr = np.array([v["limiter_db"] for v in info.values()])
    log(f"[{vid}] {cfg['speaker']} x{cfg['speed']}: {len(clips)} clips, sprite {len(sprite) / SR:.1f} s, "
        f"mp3 {mp3.stat().st_size / 1e6:.2f} MB, decoder lag {linfo['lag_samples']} samples (spread {linfo['lag_spread']}), "
        f"min similarity {linfo['min_similarity']}, limiter: {int((gr > 0.1).sum())} clips touched, max {gr.max():.1f} dB "
        f"({time.time() - t0:.0f} s)")
    return meta


# ----------------------------------------------------------------------------------------------
# QA: transcribe every clip sliced from the final decoded mp3
# ----------------------------------------------------------------------------------------------
ONES = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
TENS = "zero ten twenty thirty forty fifty sixty seventy eighty ninety".split()
ORDINALS = {"1st": "first", "2nd": "second", "3rd": "third", "4th": "fourth", "5th": "fifth", "6th": "sixth",
            "7th": "seventh", "8th": "eighth", "9th": "ninth"}
# True homophones and spelling variants only (both sides of the comparison are mapped the same way).
SAME = {"two": "to", "too": "to", "four": "for", "fore": "for", "won": "one", "write": "right", "rite": "right",
        "wright": "right", "bare": "bear", "titans": "tightens", "titan's": "tightens", "root": "route", "rome": "roam",
        "week": "weak", "knew": "new", "ate": "eight", "forth": "fourth", "gps": "g p s", "you": "u", "ok": "okay",
        "metre": "meter", "metres": "meters"}


def number_forms(n):
    """Every usual way of saying the integer n, as tuples of words ("120" -> one twenty / one hundred twenty...)."""
    def two(v):
        if v < 20:
            return [ONES[v]]
        return [TENS[v // 10]] + ([ONES[v % 10]] if v % 10 else [])
    out = set()
    if n < 100:
        out.add(tuple(two(n)))
    elif n < 1000:
        h, r = divmod(n, 100)
        if r == 0:
            out.add((ONES[h], "hundred"))
        else:
            out.add((ONES[h], "hundred", *two(r)))
            out.add((ONES[h], "hundred", "and", *two(r)))
            out.add((ONES[h], *two(r)) if r >= 10 else (ONES[h], "oh", ONES[r]))
    elif n < 10000:
        t, r = divmod(n, 1000)
        if r == 0:
            out.add((ONES[t], "thousand"))
        elif n % 100 == 0:
            out.add((*two(n // 100), "hundred"))
            out.add((ONES[t], "thousand", ONES[r // 100], "hundred"))
    return out or {(str(n),)}


def spoken_forms(text):
    """Normalized candidate readings of a text: lowercase, no punctuation, digits as words, homophones
    merged, spaces removed (so "round about" == "roundabout", "U-turn" == "u turn")."""
    t = text.lower().replace("’", "'")
    t = re.sub(r"(\d),(\d{3})\b", r"\1\2", t)
    t = re.sub(r"[^a-z0-9' ]+", " ", t)
    seqs = [()]
    for w in t.split():
        w = w.strip("'")
        if not w:
            continue
        w = ORDINALS.get(w, w)
        m = re.fullmatch(r"(\d+)(?:st|nd|rd|th)?", w)
        if m:
            digits = m.group(1)
            forms = set(number_forms(int(digits)))
            for i in range(1, len(digits)):         # recognizers glue calls together: "Left 4600" = four + six hundred
                if digits[i] != "0":
                    forms |= {a + b for a in number_forms(int(digits[:i])) for b in number_forms(int(digits[i:]))}
        else:
            forms = {(w,)}
        forms = {tuple(SAME.get(x, x) for x in f) for f in forms}
        seqs = [s + f for s in seqs for f in forms][:256]
    return {"".join(" ".join(s).split()) for s in seqs}


def same_words(expected, heard):
    return bool(spoken_forms(expected) & spoken_forms(heard))


class Listener:
    """Two independent offline recognizers, loaded on first use: NVIDIA Parakeet TDT 0.6b v2 (fast,
    hears every clip) and Whisper small.en (second opinion for the clips Parakeet did not get)."""

    def __init__(self, allow_unpinned=False):
        self.allow, self.rec = allow_unpinned, {}

    def _rec(self, name):
        if name not in self.rec:
            d = ensure_model(ASR_MODELS[name], self.allow)
            if name == "whisper":
                self.rec[name] = sherpa_onnx.OfflineRecognizer.from_whisper(
                    encoder=str(d / "small.en-encoder.int8.onnx"), decoder=str(d / "small.en-decoder.int8.onnx"),
                    tokens=str(d / "small.en-tokens.txt"), language="en", task="transcribe", num_threads=THREADS)
            else:
                self.rec[name] = sherpa_onnx.OfflineRecognizer.from_transducer(
                    encoder=str(d / "encoder.int8.onnx"), decoder=str(d / "decoder.int8.onnx"), joiner=str(d / "joiner.int8.onnx"),
                    tokens=str(d / "tokens.txt"), model_type="nemo_transducer", num_threads=THREADS)
        return self.rec[name]

    def hear(self, x, names=("parakeet", "whisper"), lead=0.25, tail=0.45):
        """Transcripts {recognizer: text} of samples x (at SR), padded with silence."""
        y = np.concatenate((np.zeros(int(lead * SR)), x, np.zeros(int(tail * SR))))
        y16 = to_rate(y, SR, 16000).astype(np.float32)
        out = {}
        for name in names:
            rec = self._rec(name)
            s = rec.create_stream()
            s.accept_waveform(16000, y16)
            rec.decode_stream(s)
            out[name] = s.result.text.strip()
        return out


def load_pack(vid):
    meta = json.loads((HERE / f"voice-{vid}.json").read_text(encoding="utf-8"))
    decoded = decode_mp3(HERE / f"voice-{vid}.mp3")
    return meta, decoded


def cut(decoded, entry):
    a = int(round(entry[0] * SR))
    return decoded[a:a + int(round(entry[1] * SR))]


# carriers for the in-context test: a clip is played between two calls that both recognizers know well
CARRIERS = [("c:L4", "c:R5"), ("c:R3", "c:L2"), ("d:100", "c:L6")]


def qa_voice(vid, vocab, overrides, listener):
    t0 = time.time()
    meta, decoded = load_pack(vid)
    table = meta["clips"]
    problems = []
    if set(table) != set(vocab):
        problems.append(f"clip table and vocab differ: {sorted(set(table) ^ set(vocab))[:8]}")
    if abs(len(decoded) / SR - meta["duration"]) > 0.001:
        problems.append("decoded length differs from the table's duration")
    order = sorted(table, key=lambda k: table[k][0])
    silence = 0.0
    guard = int(0.100 * SR)
    for i, k in enumerate(order):
        a = int(round(table[k][0] * SR))
        b = a + int(round(table[k][1] * SR))
        if a - guard < 0 or b + guard > len(decoded):
            problems.append(f"{k}: less than 100 ms of room around the window")
            continue
        if i and a - guard < int(round((table[order[i - 1]][0] + table[order[i - 1]][1]) * SR)) + guard:
            problems.append(f"{k}: closer than 200 ms to the previous window")
        silence = max(silence, np.abs(decoded[a - guard:a]).max(), np.abs(decoded[b:b + guard]).max())
    if silence > 10 ** (-60 / 20):
        problems.append(f"gaps around windows are not silent: peak {db(silence):.1f} dBFS")
    rows, stats = {}, []
    for k in order:
        x = cut(decoded, table[k])
        d, peak = len(x) / SR, float(np.abs(x).max())
        rms = float(db(np.sqrt(np.mean(x[int(PAD * SR):len(x) - int(PAD * SR)] ** 2))))
        lufs = float(loudness(x))
        stats.append((d, peak, rms, lufs))
        row = dict(expected=vocab[k], heard="", **{"pass": False}, how="", duration=round(d, 3), peak=round(peak, 3),
                   rmsDb=round(rms, 1), lufs=round(lufs, 1))
        if overrides.get(k, vocab[k]) != vocab[k]:
            row["synthesized"] = overrides[k]
        if not MIN_CLIP <= d <= MAX_CLIP:
            problems.append(f"{k}: duration {d:.3f} s outside [{MIN_CLIP}, {MAX_CLIP}]")
        if peak >= 0.99:
            problems.append(f"{k}: peak {peak:.3f} (clipping)")
        rows[k] = row
    if listener:
        for i, k in enumerate(order):               # 1) every clip on its own, Parakeet
            row = rows[k]
            row["asr"] = listener.hear(cut(decoded, table[k]), ("parakeet",))
            row["heard"] = row["asr"]["parakeet"]
            if same_words(vocab[k], row["heard"]):
                row["pass"], row["how"] = True, "parakeet"
            if (i + 1) % 40 == 0:
                log(f"[{vid}] transcribed {i + 1}/{len(order)}")
        for k in order:                             # 2) second opinion on its own, Whisper
            row = rows[k]
            if not row["pass"]:
                row["asr"].update(listener.hear(cut(decoded, table[k]), ("whisper",)))
                if same_words(vocab[k], row["asr"]["whisper"]):
                    row["pass"], row["how"], row["heard"] = True, "whisper", row["asr"]["whisper"]
        # 3) clips neither recognizer got in isolation: hear them inside a call
        gap = np.zeros(int(0.120 * SR))
        for k in order:
            row = rows[k]
            if row["pass"]:
                continue
            row["context"] = []
            for before, after in CARRIERS:
                if k in (before, after):
                    continue
                x = np.concatenate((cut(decoded, table[before]), gap, cut(decoded, table[k]), gap, cut(decoded, table[after])))
                heard = listener.hear(x)
                want = f"{vocab[before]} {vocab[k]} {vocab[after]}"
                ok = [n for n, h in heard.items() if same_words(want, h)]
                row["context"].append(dict(carriers=[before, after], heard=heard, ok=ok))
                if ok:
                    row["pass"], row["how"] = True, "context:" + "+".join(ok)
                    break
    d, peak, rms, lufs = (np.array(v) for v in zip(*stats))
    if lufs.max() - lufs.min() > 1.5:
        problems.append(f"loudness spread {lufs.max() - lufs.min():.1f} LU")
    how = [r["how"] for r in rows.values()]
    summary = dict(
        clips=len(rows),
        asr=dict(passed=sum(r["pass"] for r in rows.values()), parakeet=how.count("parakeet"),
                 whisper=how.count("whisper"), context=sum(h.startswith("context") for h in how),
                 failed=[k for k, r in rows.items() if not r["pass"]]) if listener else None,
        duration=dict(min=round(float(d.min()), 3), median=round(float(np.median(d)), 3), max=round(float(d.max()), 3),
                      mean=round(float(d.mean()), 3), total=round(float(d.sum()), 1)),
        peak=dict(max=round(float(peak.max()), 3), maxDb=round(float(db(peak.max())), 2)),
        rmsDb=dict(min=round(float(rms.min()), 1), median=round(float(np.median(rms)), 1), max=round(float(rms.max()), 1)),
        lufs=dict(min=round(float(lufs.min()), 1), median=round(float(np.median(lufs)), 1), max=round(float(lufs.max()), 1)),
        gapPeakDb=round(float(db(silence)), 1), problems=problems)
    qa = dict(voice=vid, speaker=meta["speaker"], file=f"voice-{vid}.mp3",
              method=("each clip is cut from the decoded mp3 with the table's [start, duration], padded with silence and "
                      "transcribed with sherpa-onnx; texts are compared after lowercasing, removing punctuation, spelling "
                      "digits out and merging homophones. how: 'parakeet' = heard correctly by Parakeet TDT 0.6b v2 (every "
                      "clip is tried), 'whisper' = not by Parakeet but by Whisper small.en, 'context:...' = by neither on "
                      "its own, only when played between two other clips; pass=false = none of these."),
              summary=summary, clips={k: rows[k] for k in vocab if k in rows})
    (HERE / f"qa-{vid}.json").write_text(json.dumps(qa, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    s = summary
    log(f"[{vid}] QA: duration min/median/max {s['duration']['min']}/{s['duration']['median']}/{s['duration']['max']} s, "
        f"peak {s['peak']['maxDb']} dBFS, RMS min/median/max {s['rmsDb']['min']}/{s['rmsDb']['median']}/{s['rmsDb']['max']} dB, "
        f"loudness {s['lufs']['min']}/{s['lufs']['median']}/{s['lufs']['max']} LUFS, gaps {s['gapPeakDb']} dBFS")
    if listener:
        a = s["asr"]
        log(f"[{vid}] ASR: {a['passed']}/{s['clips']} pass (Parakeet {a['parakeet']}, Whisper {a['whisper']}, in context "
            f"{a['context']}), failed: {a['failed'] or 'none'}  ({time.time() - t0:.0f} s)")
        for k in a["failed"]:
            log(f"       {k}: expected {vocab[k]!r}, heard {rows[k]['asr']}")
    for p in problems:
        log(f"[{vid}] PROBLEM: {p}")
    return summary


# ----------------------------------------------------------------------------------------------
# Listening sample
# ----------------------------------------------------------------------------------------------
def join_calls(get):
    parts = []
    for i, call in enumerate(SAMPLE_CALLS):
        if i:
            parts.append(np.zeros(int(SAMPLE_CALL_GAP * SR)))
        for j, k in enumerate(call):
            if j:
                parts.append(np.zeros(int(SAMPLE_CLIP_GAP * SR)))
            parts.append(get(k))
    return np.concatenate([np.zeros(int(0.3 * SR)), *parts, np.zeros(int(0.3 * SR))])


def make_sample(vid):
    """sample-<id>.mp3 is cut from the final mp3 with the final table: it is what the app will play."""
    meta, decoded = load_pack(vid)
    x = join_calls(lambda k: cut(decoded, meta["clips"][k]))
    out = HERE / f"sample-{vid}.mp3"
    encode_mp3(x, out, 96)
    log(f"[{vid}] {out.name}: {len(x) / SR:.1f} s, {out.stat().st_size / 1e3:.0f} kB")


def audition(speakers, vocab, overrides, kokoro):
    out = HERE / "auditions"
    out.mkdir(exist_ok=True)
    keys = [k for call in SAMPLE_CALLS for k in call]
    for spec in speakers:
        name, _, speed = spec.partition("@")
        if name not in kokoro.ids:
            die(f"unknown speaker {name!r}; known: {', '.join(n for n in kokoro.ids if n[:2] in ('af', 'am', 'bf', 'bm'))}")
        speed = float(speed or 1.12)
        g2p = Phonemizer(kokoro.dir, "gb" if name.startswith("b") else "us")
        clips = {k: process(kokoro(g2p(overrides.get(k, vocab[k])), name, speed), kokoro.sample_rate)[0] for k in keys}
        x = join_calls(lambda k: clips[k])
        f = out / f"sample-{name}.mp3"
        encode_mp3(x, f, 96)
        log(f"[audition] {f.relative_to(HERE)}: {name} x{speed}, {len(x) / SR:.1f} s")


# ----------------------------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser(description="Build and verify the Stage Notes voice pack.")
    ap.add_argument("--voices", default=",".join(VOICES), help="comma-separated voice ids (default: all)")
    ap.add_argument("--no-qa", action="store_true", help="skip speech recognition (assertions still run)")
    ap.add_argument("--qa-only", action="store_true", help="only re-check the files on disk")
    ap.add_argument("--fresh", action="store_true", help="ignore the synthesis cache")
    ap.add_argument("--audition", default="", help="speakers to render as auditions/sample-<speaker>.mp3, e.g. bf_emma,bm_george@1.1")
    ap.add_argument("--allow-unpinned", action="store_true", help="accept model archives whose sha256 changed upstream")
    args = ap.parse_args()
    t0 = time.time()
    if not FFMPEG:
        die("ffmpeg not found")
    vids = [v for v in args.voices.split(",") if v]
    for v in vids:
        if v not in VOICES:
            die(f"unknown voice id {v!r}")
    vocab = json.loads((HERE / "vocab.json").read_text(encoding="utf-8"))
    ov = HERE / "overrides.json"
    overrides = json.loads(ov.read_text(encoding="utf-8")) if ov.exists() else {}
    stale = sorted(set(overrides) - set(vocab))
    if stale:
        log(f"note: overrides.json has entries for keys that are not in vocab.json: {stale}")

    if args.audition or not args.qa_only:
        kokoro = Kokoro(ensure_model(TTS_MODEL, args.allow_unpinned))
    if args.audition:
        audition([s for s in args.audition.split(",") if s], vocab, overrides, kokoro)
        return
    tw = HERE / "tweaks.json"
    tweaks = json.loads(tw.read_text(encoding="utf-8")) if tw.exists() else {}
    if not args.qa_only:
        for v in vids:
            build_voice(v, VOICES[v], vocab, overrides, kokoro, fresh=args.fresh, tweaks=tweaks.get(v, {}))
        del kokoro
    listener = None if args.no_qa else Listener(args.allow_unpinned)
    bad = weak = False
    for v in vids:
        s = qa_voice(v, vocab, overrides, listener)
        make_sample(v)
        bad |= bool(s["problems"])
        weak |= bool(s["asr"] and s["asr"]["failed"])
    log(f"done in {time.time() - t0:.0f} s" + ("  (PROBLEM lines above)" if bad else "")
        + ("  (some clips were not recognized: see 'failed' above and qa-<id>.json)" if weak else ""))
    sys.exit(1 if bad else 0)                       # unrecognized clips are reported, not fatal


if __name__ == "__main__":
    main()

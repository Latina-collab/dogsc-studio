#!/usr/bin/env python3
"""
DogSC Windows — 本地离线语音识别推理脚本（F1 / R11）
使用 faster-whisper (CTranslate2 int8) 加载本地模型目录（strictly local_files_only=True，断网可用）。
使用 Python 内置 wave + numpy 读取 FFmpeg 已解码的 16kHz 单声道 PCM WAV，避免 PyAV 版本差异。
"""
import json
import os
import sys
import wave


def load_wav_16k_mono_float32(wav_path: str):
    import numpy as np

    with wave.open(wav_path, "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        framerate = wf.getframerate()
        nframes = wf.getnframes()
        raw = wf.readframes(nframes)

    if sampwidth != 2:
        raise ValueError(f"期望 16-bit PCM WAV，实际采样宽度={sampwidth * 8}-bit")
    pcm = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    if channels > 1:
        pcm = pcm.reshape(-1, channels).mean(axis=1)
    if framerate != 16000 and len(pcm) > 0:
        target_len = int(round(len(pcm) * 16000.0 / framerate))
        x_old = np.linspace(0.0, 1.0, num=len(pcm), endpoint=False)
        x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
        pcm = np.interp(x_new, x_old, pcm).astype(np.float32)
    return pcm


def main():
    if len(sys.argv) < 3:
        print("Usage: local-asr-runner.py <model_dir> <wav_path> [language]", file=sys.stderr)
        sys.exit(2)
    model_dir = sys.argv[1]
    wav_path = sys.argv[2]
    lang = sys.argv[3] if len(sys.argv) >= 4 and sys.argv[3] else None

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"

    if not os.path.isdir(model_dir):
        print(f"离线 ASR 模型目录不存在: {model_dir}", file=sys.stderr)
        sys.exit(3)
    if not os.path.isfile(wav_path):
        print(f"音频文件不存在: {wav_path}", file=sys.stderr)
        sys.exit(4)

    try:
        from faster_whisper import WhisperModel
    except Exception as e:
        print(f"未安装 faster-whisper 运行库: {e}", file=sys.stderr)
        sys.exit(5)

    audio = load_wav_16k_mono_float32(wav_path)
    model = WhisperModel(model_dir, device="cpu", compute_type="int8", local_files_only=True)
    segments, info = model.transcribe(audio, language=lang, vad_filter=False)
    entries = []
    for idx, seg in enumerate(segments):
        text = (seg.text or "").strip()
        if not text:
            continue
        start = round(max(0.0, float(seg.start)), 3)
        end = round(max(start + 0.05, float(seg.end)), 3)
        entries.append({
            "id": f"asr_{idx + 1}",
            "startTime": start,
            "endTime": end,
            "text": text,
        })

    print(json.dumps({
        "ok": True,
        "language": getattr(info, "language", lang or "auto"),
        "entries": entries,
    }, ensure_ascii=False))


if __name__ == "__main__":
    main()

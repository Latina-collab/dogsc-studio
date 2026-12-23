#!/usr/bin/env python3
"""
DogSC Windows — 本地离线中英双向神经翻译脚本（F2 / R11）
直接通过 CTranslate2 + SentencePiece 加载本地 Argos OpenNMT 神经翻译权重包，
严格断网推理、零 Stanza/PyTorch 反序列化依赖、绝不回退任何占位前缀。
"""
import json
import os
import re
import sys


def find_package_dir(packages_root: str, from_code: str, to_code: str):
    if not os.path.isdir(packages_root):
        return None
    for name in sorted(os.listdir(packages_root)):
        candidate = os.path.join(packages_root, name)
        meta_path = os.path.join(candidate, "metadata.json")
        if not os.path.isfile(meta_path):
            continue
        try:
            with open(meta_path, "r", encoding="utf-8") as f:
                meta = json.load(f)
            if meta.get("from_code") == from_code and meta.get("to_code") == to_code:
                model_dir = os.path.join(candidate, "model")
                spm_path = os.path.join(candidate, "sentencepiece.model")
                if os.path.isdir(model_dir) and os.path.isfile(spm_path):
                    return model_dir, spm_path
        except Exception:
            continue
    return None


def split_sentences(text: str):
    parts = [p.strip() for p in re.split(r"(?<=[。！？.!?])\s*", text.strip()) if p.strip()]
    return parts if parts else ([text.strip()] if text.strip() else [])


def translate_line(translator, sp, text: str, to_code: str) -> str:
    sentences = split_sentences(text)
    if not sentences:
        return ""
    tokenized = [sp.encode(s, out_type=str) for s in sentences]
    results = translator.translate_batch(tokenized, beam_size=4, max_decoding_length=256)
    decoded = []
    for res in results:
        hyp = res.hypotheses[0] if res.hypotheses else []
        out = "".join(hyp).replace("\u2581", " ")
        out = re.sub(r"\s+", " ", out).strip()
        if to_code == "zh":
            out = re.sub(r"(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff，。！？；：、])", "", out)
            out = re.sub(r"(?<=[，。！？；：、])\s+(?=[\u4e00-\u9fff])", "", out)
        if out:
            decoded.append(out)
    sep = "" if to_code == "zh" else " "
    return sep.join(decoded).strip()


def main():
    if len(sys.argv) < 2:
        print("Usage: local-translate-runner.py <argos_packages_dir>", file=sys.stderr)
        sys.exit(2)
    pkg_dir = sys.argv[1]
    if not os.path.isdir(pkg_dir):
        print(f"离线翻译模型目录不存在: {pkg_dir}", file=sys.stderr)
        sys.exit(3)

    os.environ["HF_HUB_OFFLINE"] = "1"
    os.environ["TRANSFORMERS_OFFLINE"] = "1"

    try:
        import ctranslate2
        import sentencepiece as spm
    except Exception as e:
        print(f"未安装 ctranslate2/sentencepiece 运行库: {e}", file=sys.stderr)
        sys.exit(4)

    raw_in = sys.stdin.read().lstrip("\ufeff")
    try:
        req = json.loads(raw_in)
    except Exception as e:
        print(f"无效 JSON 输入: {e}", file=sys.stderr)
        sys.exit(5)

    texts = req.get("texts") or []
    direction = req.get("direction") or "zh-en"
    if direction == "zh-en":
        from_code, to_code = "zh", "en"
    elif direction == "en-zh":
        from_code, to_code = "en", "zh"
    else:
        print(f"不支持的翻译方向: {direction}", file=sys.stderr)
        sys.exit(6)

    found = find_package_dir(pkg_dir, from_code, to_code)
    if not found:
        print(f"缺少本地离线翻译语言包 ({from_code}->{to_code})，请先在 {pkg_dir} 安装模型包", file=sys.stderr)
        sys.exit(7)

    model_dir, spm_path = found
    translator = ctranslate2.Translator(model_dir, device="cpu", compute_type="int8")
    sp = spm.SentencePieceProcessor(model_file=spm_path)

    out_texts = []
    for t in texts:
        s = str(t or "").strip()
        if not s:
            out_texts.append("")
            continue
        lines = s.split("\n")
        translated_lines = [translate_line(translator, sp, line, to_code) if line.strip() else "" for line in lines]
        out_texts.append("\n".join(translated_lines))

    print(json.dumps({"ok": True, "direction": direction, "translations": out_texts}, ensure_ascii=False))


if __name__ == "__main__":
    main()

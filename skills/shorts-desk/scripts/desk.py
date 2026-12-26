"""Offline editorial assistant. Reads a brief and optional SRT, never a channel."""

import argparse
import csv
import json
import math
import re
import textwrap
from pathlib import Path
from tempfile import TemporaryDirectory


def require(ok, message):
    if not ok:
        raise ValueError(message)


def field(obj, key):
    value = obj.get(key) if isinstance(obj, dict) else None
    require(isinstance(value, str) and value.strip(), f"Missing or invalid {key}")
    return " ".join(value.split())


def stamp(ms):
    minute, remainder = divmod(ms, 60000)
    return f"00:{minute:02d}:{remainder // 1000:02d},{remainder % 1000:03d}"


def interval_loss(series):
    source = field(series, "source")
    window = field(series, "window")
    pairs = series.get("samples")
    require(isinstance(pairs, list) and len(pairs) >= 2, "Supply two or more samples")
    previous = -1
    previous_percent = 0
    worst = None
    for pair in pairs:
        require(isinstance(pair, list) and len(pair) == 2, "Expected [ms, percent]")
        ms, percent = pair
        require(
            type(ms) is int and ms > previous,
            "Samples must increase from nonnegative times",
        )
        require(
            type(percent) in (int, float) and math.isfinite(percent) and percent >= 0,
            "Invalid percent",
        )
        if previous >= 0:
            drop = previous_percent - percent
            if drop > 0 and (worst is None or drop > worst["points"]):
                worst = {"start_ms": previous, "end_ms": ms, "points": drop}
        previous, previous_percent = ms, percent
    return {"source": source, "window": window, "largest_adjacent_drop": worst}


def caption_wrap(line):
    words = line.split()
    if len(line) <= 42:
        return line
    choices = [(" ".join(words[:i]), " ".join(words[i:])) for i in range(1, len(words))]
    valid = [pair for pair in choices if max(map(len, pair)) <= 42]
    if valid:
        return "\n".join(min(valid, key=lambda pair: abs(len(pair[0]) - len(pair[1]))))
    return textwrap.fill(line, 42, break_long_words=False, break_on_hyphens=False)


def compare(actual, expected):
    blocks = re.split(r"\n[ \t]*\n+", actual.strip()) if actual.strip() else []
    differences = []
    for i in range(max(len(blocks), len(expected))):
        if i >= len(blocks) or i >= len(expected):
            issues = ["extra" if i >= len(expected) else "missing"]
        else:
            lines = blocks[i].splitlines()
            ref = expected[i]
            triple = (
                lines[0],
                lines[1] if len(lines) > 1 else "",
                " ".join(" ".join(lines[2:]).split()),
            )
            issues = [
                key
                for key, got, want in zip(("number", "time", "text"), triple, ref)
                if got != want
            ]
        if issues:
            differences.append({"cue": i + 1, "fields": issues})
    return differences


def spreadsheet_text(text):
    return "'" + text if text.startswith(("=", "+", "-", "@")) else text


def export(brief, dest, actual=None):
    title = field(brief, "title")
    description = field(brief, "description")
    timing = field(brief, "timing")
    require(timing in ("draft", "measured"), "Label timings draft or measured")
    require(
        len(title) <= 100 and len(description) <= 5000, "Shorten title or description"
    )
    scenes = brief.get("scenes")
    require(isinstance(scenes, list) and scenes, "Expected a nonempty scenes list")
    warnings, cues, rows, seen = [], [], [], set()
    previous = 0
    for i, scene in enumerate(scenes, 1):
        line = field(scene, "line")
        shot = field(scene, "shot")
        start, end = scene.get("start_ms"), scene.get("end_ms")
        require(
            type(start) is int
            and type(end) is int
            and previous <= start < end <= 180000,
            f"Cue {i} needs increasing, non-overlapping milliseconds within 180 seconds",
        )
        if i == 1 and start >= 2000:
            warnings.append("Review a silent first two seconds")
        if len(line) * 1000 > (end - start) * 20:
            warnings.append(f"Cue {i} exceeds 20 characters per second")
        if len(line) > 500:
            raise ValueError(f"Cue {i} needs a shorter line")
        wrapped = caption_wrap(line).splitlines()
        if len(wrapped) > 2 or max(map(len, wrapped)) > 42:
            warnings.append(f"Cue {i} needs manual reflow")
        key = line.casefold()
        if key in seen:
            warnings.append(f"Check repeated line at cue {i}")
        seen.add(key)
        cues.append((str(i), stamp(start) + " --> " + stamp(end), line))
        rows.append((i, start, end, spreadsheet_text(line), spreadsheet_text(shot)))
        previous = end
    differences = compare(actual, cues) if actual is not None else None
    report = {
        "timing": timing,
        "cues": len(cues),
        "last_caption_ms": previous,
        "warnings": warnings,
        "srt_differences": differences,
        "retention": interval_loss(brief["retention"])
        if "retention" in brief
        else None,
        "status": "private review",
        "checks": "Supplied text and cue times only",
    }
    require(not dest.exists() and not dest.is_symlink(), "Choose a new output folder")
    with TemporaryDirectory(dir=dest.parent) as tmp:
        work = Path(tmp) / "export"
        work.mkdir()

        def save(name, text):
            (work / name).write_text(text, encoding="utf-8", newline="\n")

        save(
            "English.srt",
            "".join(
                "\n".join((cue[0], cue[1], caption_wrap(cue[2]))) + "\n\n"
                for cue in cues
            ),
        )
        save("Upload.txt", f"TITLE\n{title}\n\nDESCRIPTION\n{description}\n")
        with (work / "Shots.csv").open("w", encoding="utf-8", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(("cue", "start_ms", "end_ms", "line", "shot"))
            writer.writerows(rows)
        save("review.json", json.dumps(report, ensure_ascii=False, indent=2) + "\n")
        work.rename(dest)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("brief", type=Path)
    parser.add_argument("destination", type=Path)
    parser.add_argument("--srt", type=Path)
    args = parser.parse_args()
    try:
        data = json.loads(args.brief.read_text(encoding="utf-8-sig"))
        actual = args.srt.read_text(encoding="utf-8-sig") if args.srt else None
        report = export(data, args.destination, actual)
    except (OSError, ValueError, OverflowError) as exc:
        parser.error(str(exc))
    print(json.dumps(report))
    return 3 if report["srt_differences"] else 0


if __name__ == "__main__":
    raise SystemExit(main())

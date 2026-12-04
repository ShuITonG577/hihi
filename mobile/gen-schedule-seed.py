#!/usr/bin/env python3
"""Generate a local Android schedule seed from timetable cells."""
import argparse
from datetime import date, timedelta
import hashlib
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent
BLOCK = re.compile(r"(?P<title>[^\n]+)\n\[(?P<teacher>[^\]]+)\]\n（(?P<weeks>[^）]+)）\n(?P<location>[^\n]+)")
WEEKS = re.compile(r"(\d+)(?:-(\d+))?周\[([0-9,\-]+)节\]")
PERIOD_TIMES = {1: "08:30", 3: "10:25", 5: "14:00", 7: "16:00", 9: "18:30"}
COLORS = ("sage", "sky", "coral", "violet", "amber")


def periods(text):
    result = []
    for interval in text.split(","):
        first, _, last = interval.partition("-")
        result.extend(range(int(first), int(last or first) + 1))
    return result


def end_for(start, count):
    hour, minute = map(int, start.split(":"))
    total = hour * 60 + minute + count * 45 + (count - 1) * 5
    return f"{total // 60:02d}:{total % 60:02d}"


def events_from_cells(cells, week1):
    events = []
    for cell in cells:
        weekday = int(cell["weekday"])
        if not 1 <= weekday <= 7:
            raise ValueError("weekday 必须在 1–7 之间")
        for block in BLOCK.finditer(cell["text"]):
            rule = WEEKS.fullmatch(block["weeks"])
            if rule is None:
                raise ValueError("周次格式无效")
            first, last = int(rule[1]), int(rule[2] or rule[1])
            lesson_periods = periods(rule[3])
            if not (1 <= first <= last <= 53 and lesson_periods and lesson_periods[0] in PERIOD_TIMES
                    and lesson_periods[-1] <= 10
                    and lesson_periods == list(range(lesson_periods[0], lesson_periods[-1] + 1))):
                raise ValueError("周次或节次无效")
            start = PERIOD_TIMES[lesson_periods[0]]
            title = block["title"].strip()
            period_label = ",".join(map(str, lesson_periods))
            week_label = str(first) if first == last else f"{first}-{last}"
            for week in range(first, last + 1):
                current = week1 + timedelta(days=(week - 1) * 7 + weekday - 1)
                identity = f"{title}|{current}|{period_label}"
                digest = hashlib.sha256(identity.encode()).hexdigest()
                events.append({
                    "id": f"course-{digest[:16]}",
                    "title": title,
                    "date": current.isoformat(),
                    "start": start,
                    "end": end_for(start, len(lesson_periods)),
                    "color": COLORS[int(digest[:4], 16) % len(COLORS)],
                    "notes": f"{block['teacher'].strip()} · {block['location'].strip()} · 第{week_label}周 · 第{period_label}节",
                })
    return sorted(events, key=lambda event: (event["date"], event["start"], event["title"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=ROOT / "schedule_cells.json")
    parser.add_argument("--output", type=Path, default=ROOT / "schedule-seed.js")
    parser.add_argument("--week1", type=date.fromisoformat, required=True, help="first Monday (YYYY-MM-DD)")
    args = parser.parse_args()
    if args.week1.weekday() != 0:
        parser.error("--week1 must be a Monday")
    try:
        cells = json.loads(args.input.read_text(encoding="utf-8-sig"))
        events = events_from_cells(cells, args.week1)
        if not events:
            raise ValueError("未找到课表")
    except (OSError, KeyError, TypeError, ValueError) as error:
        parser.error(str(error))
    payload = {"week1": args.week1.isoformat(), "events": events}
    js = "window.__DAYFLOW_COURSE_SEED = " + json.dumps(payload, ensure_ascii=True, separators=(",", ":")) + ";\n"
    args.output.write_text(js, encoding="utf-8")
    print(f"events={len(events)}")


if __name__ == "__main__":
    main()

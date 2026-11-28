"""Build the push guard's private denylist.

    python tools/denylist.py --words fort-denylist-words.txt [invoices.csv quotes.json ...] \
        > ~/.config/fort/denylist.txt

The words file lives in the owner's Drive, next to the house projects, and holds one entry per line:
names of the people who live there, the street, town and parcel number, contractors, Wi-Fi network
names, device serials, and any other word that identifies a real house. It goes in as it is.

Tables are optional: CSV files, or JSON files of the shape {"values": [[...], ...]} (what the Sheets API
returns for a range), such as a list of quotes or invoices. Every cell that reads as an amount with cents
(at least MIN_AMOUNT, and not a round dollar figure, which a made-up test value could equal) goes in as an
amount, and every whole-dollar figure from MIN_WHOLE up to MAX_WHOLE that is not a multiple of ROUND_WHOLE
goes in as a whole figure.

The output lives outside the repo and must never be committed.
"""

import argparse
import csv
import json
import re
import sys

MIN_AMOUNT = 100.0  # smaller amounts collide with made-up test values too often to be worth it
MONEY = re.compile(r"^\(?-?\$?\s*-?[\d,]*\d\.\d\d\)?$")  # a Sheets cell may read " $ 1,234.00 "; leak-guard: allow
WHOLE = re.compile(r"^-?\$?\s*-?\d{1,3}(?:,\d{3})+(?:\.00)?$|^-?\$?\s*-?\d+(?:\.00)?$")
MIN_WHOLE = 10_000
MAX_WHOLE = 99_999_999  # longer digit strings are ids, not money
ROUND_WHOLE = 10_000


def rows(path):
    with open(path, newline="", encoding="utf-8-sig") as f:
        if path.endswith(".json"):
            return json.load(f).get("values", [])
        return list(csv.reader(f))


def amounts(paths):
    out = set()
    for path in paths:
        for row in rows(path):
            for cell in row:
                text = str(cell).strip()
                if not MONEY.match(text):
                    continue
                value = abs(float(re.sub(r"[^\d.]", "", text)))
                if value >= MIN_AMOUNT and not text.endswith(".00"):
                    out.add(f"{value:.2f}")
    return out


def wholes(paths):
    """Whole-dollar figures: five digits or more, under MAX_WHOLE, not a multiple of ROUND_WHOLE."""
    out = set()
    for path in paths:
        for row in rows(path):
            for cell in row:
                text = str(cell).strip()
                if not WHOLE.match(text):
                    continue
                value = int(float(re.sub(r"[^\d.]", "", text)))
                if MIN_WHOLE <= value <= MAX_WHOLE and value % ROUND_WHOLE:
                    out.add(str(value))
    return out


def main(argv):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--words", help="file of words and phrases, one per line")
    parser.add_argument("tables", nargs="*")
    args = parser.parse_args(argv)
    lines = ["# fort denylist for tools/push_guard.py; never commit this file"]
    if args.words:
        with open(args.words, encoding="utf-8") as f:
            lines += sorted({w.strip() for w in f if w.strip() and not w.startswith("#")})
    lines += sorted(amounts(args.tables), key=float)
    lines += sorted(wholes(args.tables), key=int)
    sys.stdout.write("\n".join(lines) + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))

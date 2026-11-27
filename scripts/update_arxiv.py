#!/usr/bin/env python3
"""Fetch arXiv quant-ph daily listings and write them as static JSON under data/.

- /list/quant-ph/new     -> the latest announcement (new, cross-lists, replacements, with abstracts)
- /list/quant-ph/recent  -> the last ~5 announcement days (IDs only); abstracts filled via the arXiv API

Standard library only. Idempotent: days already on disk are not refetched (except the latest
"new" listing, which is rewritten only when its content changes).
"""

import datetime as dt
import html
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

CATEGORY = os.environ.get("ARXIV_CATEGORY", "quant-ph")
KEEP_DAYS = int(os.environ.get("KEEP_DAYS", "90"))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(ROOT, "data")
USER_AGENT = "quant-ph-digest-filter/1.0 (static site updater; low-volume daily fetch)"
API_URL = "https://export.arxiv.org/api/query"
ATOM = {"a": "http://www.w3.org/2005/Atom"}


def fetch(url, retries=3):
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode("utf-8")
        except Exception as e:  # noqa: BLE001
            if attempt == retries - 1:
                raise
            print(f"  retry {attempt + 1} for {url}: {e}", file=sys.stderr)
            time.sleep(5 * (attempt + 1))


def clean(fragment):
    text = re.sub(r"<[^>]+>", "", fragment)
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def after_descriptor(fragment):
    return clean(re.sub(r"<span class=['\"]descriptor['\"]>.*?</span>", "", fragment, flags=re.S))


SUBJECT_RE = re.compile(r"^(.*)\(([^()]+)\)$")


def parse_subjects(fragment):
    names, codes = {}, []
    for part in after_descriptor(fragment).split(";"):
        m = SUBJECT_RE.match(part.strip())
        if m:
            name, code = m.group(1).strip(), m.group(2).strip()
            codes.append(code)
            names[code] = name
    return codes, names


def div(block, cls):
    m = re.search(r"<div class=['\"]" + cls + r"[^'\"]*['\"]>(.*?)</div>", block, re.S)
    return m.group(1) if m else ""


def parse_listing(page):
    """Yield ('header', text) and ('entry', dict) in document order."""
    token_re = re.compile(r"<h3>(.*?)</h3>|<dt>(.*?)</dt>\s*<dd>(.*?)</dd>", re.S)
    for m in token_re.finditer(page):
        if m.group(1) is not None:
            yield "header", clean(m.group(1))
            continue
        dt_html, dd_html = m.group(2), m.group(3)
        idm = re.search(r'href\s*=\s*"/abs/([^"]+)"', dt_html)
        if not idm:
            continue
        codes, names = parse_subjects(div(dd_html, "list-subjects"))
        prim = re.search(r'class="primary-subject">[^<]*\(([^()]+)\)', dd_html)
        abs_m = re.search(r"<p class=['\"]mathjax['\"]>(.*?)</p>", dd_html, re.S)
        cross = re.search(r"\(cross-list from ([^)]+)\)", dt_html)
        entry = {
            "id": idm.group(1).strip(),
            "title": after_descriptor(div(dd_html, "list-title")),
            "authors": [clean(a) for a in re.findall(r"<a [^>]*>(.*?)</a>", div(dd_html, "list-authors"), re.S)],
            "comments": after_descriptor(div(dd_html, "list-comments")),
            "subjects": codes,
            "primary": prim.group(1).strip() if prim else (codes[0] if codes else ""),
            "abstract": clean(abs_m.group(1)) if abs_m else "",
            "kind": "replace" if "(replaced)" in dt_html else ("cross" if cross else "new"),
            "_names": names,
        }
        yield "entry", entry


def parse_date(text):
    for fmt in ("%A, %d %B %Y", "%a, %d %b %Y"):
        try:
            return dt.datetime.strptime(text, fmt).date()
        except ValueError:
            pass
    return None


def fetch_abstracts(ids):
    out = {}
    for i in range(0, len(ids), 100):
        batch = ids[i:i + 100]
        url = API_URL + "?" + urllib.parse.urlencode({"id_list": ",".join(batch), "max_results": len(batch)})
        root = ET.fromstring(fetch(url))
        for e in root.findall("a:entry", ATOM):
            raw = e.findtext("a:id", "", ATOM).rsplit("/abs/", 1)[-1]
            out[re.sub(r"v\d+$", "", raw)] = re.sub(r"\s+", " ", e.findtext("a:summary", "", ATOM)).strip()
        time.sleep(3)  # arXiv API etiquette
    return out


def day_path(day):
    return os.path.join(DATA_DIR, f"{day.isoformat()}.json")


def write_json(path, obj):
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    os.replace(tmp, path)


def load_names():
    try:
        with open(os.path.join(DATA_DIR, "index.json"), encoding="utf-8") as f:
            return json.load(f).get("categories", {})
    except FileNotFoundError:
        return {}


def strip_private(entries, names):
    for e in entries:
        names.update(e.pop("_names"))
    return entries


def update_latest(names):
    page = fetch(f"https://arxiv.org/list/{CATEGORY}/new?skip=0&show=2000")
    m = re.search(r"Showing new listings for ([^<]+)</h3>", page)
    day = parse_date(m.group(1).strip()) if m else None
    if not day:
        raise RuntimeError("Could not find announcement date on /new page")
    entries = strip_private([e for kind, e in parse_listing(page) if kind == "entry"], names)
    doc = {"date": day.isoformat(), "category": CATEGORY, "source": "new", "papers": entries}
    path = day_path(day)
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            if json.load(f).get("papers") == entries:
                print(f"latest {day}: unchanged ({len(entries)} papers)")
                return day
    write_json(path, doc)
    print(f"latest {day}: wrote {len(entries)} papers")
    return day


def backfill_recent(names):
    page = fetch(f"https://arxiv.org/list/{CATEGORY}/recent?skip=0&show=2000")
    days, current = {}, None
    for kind, val in parse_listing(page):
        if kind == "header":
            current = parse_date(val.split("(")[0].strip())
            if current:
                days.setdefault(current, [])
        elif current:
            days[current].append(val)
    for day, entries in sorted(days.items()):
        if os.path.exists(day_path(day)) or not entries:
            continue
        entries = strip_private(entries, names)
        abstracts = fetch_abstracts([e["id"] for e in entries])
        for e in entries:
            e["abstract"] = abstracts.get(e["id"], "")
        write_json(day_path(day), {"date": day.isoformat(), "category": CATEGORY, "source": "recent", "papers": entries})
        print(f"backfill {day}: wrote {len(entries)} papers")


def rebuild_index(names):
    files = sorted((f for f in os.listdir(DATA_DIR) if re.match(r"\d{4}-\d{2}-\d{2}\.json$", f)), reverse=True)
    for old in files[KEEP_DAYS:]:
        os.remove(os.path.join(DATA_DIR, old))
    dates = []
    for f in files[:KEEP_DAYS]:
        with open(os.path.join(DATA_DIR, f), encoding="utf-8") as fh:
            papers = json.load(fh)["papers"]
        counts = {k: sum(1 for p in papers if p["kind"] == k) for k in ("new", "cross", "replace")}
        dates.append({"date": f[:-5], "total": len(papers), **counts})
    index = {"category": CATEGORY, "dates": dates, "categories": dict(sorted(names.items()))}
    path = os.path.join(DATA_DIR, "index.json")
    if os.path.exists(path):
        with open(path, encoding="utf-8") as f:
            old = json.load(f)
        if {k: v for k, v in old.items() if k != "updated"} == index:
            print("index: unchanged")
            return
    index["updated"] = dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat()
    write_json(path, index)
    print(f"index: {len(dates)} dates")


def main():
    os.makedirs(DATA_DIR, exist_ok=True)
    names = load_names()
    update_latest(names)
    try:
        backfill_recent(names)
    except Exception as e:  # noqa: BLE001 - backfill is best-effort
        print(f"backfill skipped: {e}", file=sys.stderr)
    rebuild_index(names)


if __name__ == "__main__":
    main()

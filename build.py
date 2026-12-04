"""Build voter→film networks for Sight and Sound's annual "best films of the year" polls.

For each year BFI publishes two articles:
  polls/best-films-<year>-all-votes   every ballot, plus every film with "Voted for by"
  polls/50-best-films-<year>          the official top 50 (ties written "=38.")

Each is a single page, so a year is two cached fetches (data/raw/), not a crawl.
The all-votes page describes the same votes twice, from opposite directions:

  "N voters"  voter name (h3 with an anchor), a role/country line, then the ballot:
              2023 on:  <li><strong>Title</strong> (director, countries)</li>
              2021–22:  <li>Title</li>  (no credit on the ballot)
              a few:    a <ul>, or a <br>-separated paragraph instead of an <ol>
  "N films"   film title (h3), credit line, "Voted for by: name, name"

Matching a ballot line to the film list, in order:
  1. same title and compatible credit (same names/countries in any order, or
     one a subset of the other: some years' film list gives the director only);
  2. same loose title (articles and bracketed alternative titles dropped),
     and if several films share it, the one whose "Voted for by" names this voter;
  3. otherwise, among the films whose "Voted for by" names this voter and that
     are still unaccounted for on their ballot, the closest title (this catches
     BFI typos and English vs original titles, e.g. "This House" / "Cette Maison");
  4. otherwise the line becomes a film of its own.
Every film is then cross-checked against "Voted for by" and differences logged.

Voters' comments (extra paragraphs, or a second list after the ballot) are not kept.

Writes data/network-<year>.json, data/years.json and data/build_log.txt.
Stdlib only. Usage: python build.py [--years 2021-2026] [--refresh]
"""

import argparse
import difflib
import html
import json
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RAW = ROOT / "data" / "raw"
OUT = ROOT / "data"
USER_AGENT = "SightSoundNetwork research script (non-commercial; one-time cached crawl)"
SITE = "https://www.bfi.org.uk"
VOTES = "/sight-and-sound/polls/best-films-{y}-all-votes"
TOP = "/sight-and-sound/polls/50-best-films-{y}"

log_lines = []


def load_aliases():
    """film_aliases.csv: year,from_title,to_title,basis — merge one film-list entry into another."""
    import csv
    path = ROOT / "film_aliases.csv"
    out = {}
    if path.exists():
        with path.open(encoding="utf-8", newline="") as fh:
            for row in csv.DictReader(fh):
                out.setdefault(int(row["year"]), []).append(row)
    return out


ALIASES = load_aliases()


def log(year, code, msg):
    log_lines.append(f"{year} {code:<8} {msg}")


# ── Fetch (cached) ───────────────────────────────────────────────────────────
def fetch(path, refresh):
    f = RAW / (path.strip("/").replace("/", "__") + ".html")
    if f.exists() and not refresh:
        return f.read_text(encoding="utf-8")
    req = urllib.request.Request(SITE + path, headers={"User-Agent": USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            text_ = resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        time.sleep(1.5)
        if e.code == 404:
            return None
        sys.exit(f"{path}: HTTP {e.code}")
    RAW.mkdir(parents=True, exist_ok=True)
    f.write_text(text_, encoding="utf-8")
    time.sleep(1.5)
    return text_


def article(page):
    m = re.search(r"var initialPageState\s*=\s*", page)
    if not m:
        sys.exit("Page has no initialPageState; BFI may have changed the layout.")
    state, _ = json.JSONDecoder().raw_decode(page[m.end():])
    cs = state["componentState"]
    return cs["body"]["html"] or "", cs.get("title", ""), cs["header"].get("published", "")


# ── Text helpers ─────────────────────────────────────────────────────────────
def text(s):
    s = re.sub(r"<[^>]+>", "", s)
    s = html.unescape(s).replace(" ", " ").replace(" ", " ").replace(" ", " ")
    return re.sub(r"\s+", " ", s).strip()


def fold(s):
    s = unicodedata.normalize("NFKD", s)
    s = "".join(c for c in s if not unicodedata.combining(c)).lower()
    s = s.replace("’", "'").replace("‘", "'").replace("&", "and")
    return re.sub(r"[^\w]+", " ", s).strip()


LEADING_ARTICLE = re.compile(r"^(the|a|an|la|le|les|el|il|lo|die|der|das) ")
ANY_ARTICLE = re.compile(r"\b(the|a|an)\b")


def title_key(s):
    """Loose title key: folded, bracketed alternative titles and articles dropped."""
    s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
    s = LEADING_ARTICLE.sub("", fold(s))
    return re.sub(r"\s+", " ", ANY_ARTICLE.sub(" ", s)).strip()


def similar(a, b):
    return difflib.SequenceMatcher(None, a, b).ratio()


def credit_key(s):
    return frozenset(p for p in (fold(x) for x in s.split(",")) if p)


def credits_agree(a, b):
    """Same names/countries in any order, or one a subset of the other."""
    a, b = credit_key(a), credit_key(b)
    return not a or not b or a <= b or b <= a


def same_person(a, b):
    """Name match that tolerates BFI typos ("Lllinares")."""
    return a == b or similar(a, b) >= 0.9


def bracketed(s):
    """'(Director, Country)comment…' -> ('Director, Country', True).

    Text after the matching close bracket is a comment run on without a
    paragraph break, and is dropped. If the bracket never closes, returns the
    rest of the string and False.
    """
    s = s.strip()
    if not s.startswith("("):
        return s, True
    depth = 0
    for k, ch in enumerate(s):
        depth += (ch == "(") - (ch == ")")
        if depth == 0:
            return s[1:k].strip(), True
    return s[1:].rstrip(") .").strip(), False


def split_role(line):
    if "," not in line:
        return line, ""
    role, country = line.rsplit(",", 1)
    return role.strip(), country.strip()


# ── Parse one year ───────────────────────────────────────────────────────────
def parse_votes(body, year):
    voters_h2 = re.search(r"<h2[^>]*>\s*\d+(\s|&nbsp;)*voters\s*</h2>", body)
    films_h2 = re.search(r"<h2[^>]*>\s*(<a[^>]*>)?\s*\d+(\s|&nbsp;)*films", body)
    if not (voters_h2 and films_h2):
        sys.exit(f"{year}: could not find the voters / films sections.")
    ballot_part = body[voters_h2.end():films_h2.start()]
    film_part = body[films_h2.start():]

    voters = []
    for chunk in re.split(r"<h3[^>]*>", ballot_part)[1:]:
        name_html, _, rest = chunk.partition("</h3>")
        name = text(name_html)
        anchor = re.search(r'(?:id|name)="([^"]+)"', name_html)
        p = re.search(r"<p[^>]*>(.*?)</p>", rest, re.S)
        # The ballot is the first list after the name: usually <ol>, sometimes
        # <ul>. In 2021–22 a second list after it holds the voter's comments.
        lst = re.search(r"<([ou]l)[^>]*>(.*?)</\1>", rest, re.S)
        role_line = text(p.group(1)) if p and (not lst or p.start() < lst.start()) else ""
        role, country = split_role(role_line)
        items = re.findall(r"<li[^>]*>(.*?)</li>", lst.group(2), re.S) if lst else []
        if not items:
            # No list: a paragraph of titles separated by <br> (Kim Newman, 2021).
            for para in re.findall(r"<p[^>]*>(.*?)</p>", rest, re.S)[1:2]:
                lines = [x for x in re.split(r"<br\s*/?>", para) if text(x)]
                if len(lines) >= 2:
                    items = lines
                    log(year, "BRLIST", f"{name}: ballot is a <br>-separated paragraph ({len(lines)} lines)")
        picks = []
        for li in items:
            first_p = re.match(r"\s*<p[^>]*>(.*?)</p>", li, re.S)
            if first_p:  # <li><p>title (credit)</p><p>comment</p></li>
                li = first_p.group(1)
            m = re.match(r"\s*<strong>(.*?)</strong>(.*)", li, re.S)
            if m:
                title, credit = text(m.group(1)), text(m.group(2))
                # "<strong>Youth</strong> (Homecoming) (Wang Bing, ...)": the
                # first bracket belongs to the title.
                two = re.match(r"^(\([^)]*\))\s*(\(.*\))\s*\.?$", credit)
                if two:
                    title, credit = f"{title} {two.group(1)}", two.group(2)
                credit, closed = bracketed(credit)
                # Bracket never closes and holds another "Title (": two films run
                # together (Kaleem Aftab, 2024: "Zero (Jean Luc Herbulot, US,
                # Eephus (Carson Lund, US)").
                run_on = re.match(r"^(.*?),\s*([^,(]+?)\s*\(([^()]*)\)?$", credit)
                if not closed and run_on:
                    log(year, "SPLIT", f"{name}: '{title} ({credit})' read as two films")
                    picks.append((title, run_on.group(1).strip()))
                    title, credit = run_on.group(2).strip(), run_on.group(3).strip()
            else:
                title, credit = text(li), ""
            # Keep "*****" (an Arthur Jafa film, with a credit); skip blank
            # placeholders such as "(, )".
            if re.search(r"\w", title) or credit:
                picks.append((title, credit))
            elif title:
                log(year, "EMPTY", f"{name}: blank ballot line {title!r} skipped")
        voters.append({"name": name, "anchor": anchor.group(1) if anchor else "",
                       "role": role, "country": country, "picks": picks})

    films = []
    for chunk in re.split(r"<h3[^>]*>", film_part)[1:]:
        title_html, _, rest = chunk.partition("</h3>")
        ps = [text(p) for p in re.findall(r"<p[^>]*>(.*?)</p>", rest, re.S)]
        vi = next((k for k, p in enumerate(ps) if p.startswith("Voted for")), None)
        credit = next((p for k, p in enumerate(ps) if vi is None or k < vi), "")
        voted = ps[vi].split(":", 1)[-1] if vi is not None else ""
        if vi is not None and not voted.strip() and vi + 1 < len(ps):
            voted = ps[vi + 1]  # "Voted for by:" with the names in the next paragraph
        names = [n.strip() for n in voted.split(",") if n.strip()]
        films.append({"title": text(title_html), "credit": credit, "voted_by": names})
    return voters, films


def parse_top(body):
    top = []
    for m in re.finditer(r"<h3[^>]*>(.*?)</h3>\s*<p[^>]*>(.*?)</p>", body, re.S):
        mm = re.match(r"(=)?\s*(\d+)\s*\.\s*(.*)", text(m.group(1)))
        if mm:
            top.append({"rank": int(mm.group(2)), "tie": bool(mm.group(1)),
                        "title": mm.group(3).strip(), "credit": text(m.group(2))})
    return top


# ── Build one year ───────────────────────────────────────────────────────────
def build_year(year, refresh):
    votes_page = fetch(VOTES.format(y=year), refresh)
    if not votes_page:
        log(year, "NOPAGE", VOTES.format(y=year))
        return None
    top_page = fetch(TOP.format(y=year), refresh)
    body, title, published = article(votes_page)
    voters_raw, film_list = parse_votes(body, year)
    top = parse_top(article(top_page)[0]) if top_page else []
    if not top_page:
        log(year, "NOTOP", TOP.format(y=year))

    # Curated merges: the same film listed twice under different titles.
    for a in ALIASES.get(year, []):
        src = next((f for f in film_list if fold(f["title"]) == fold(a["from_title"])), None)
        dst = next((f for f in film_list if fold(f["title"]) == fold(a["to_title"])), None)
        if not (src and dst):
            log(year, "ALIAS?", f"{a['from_title']} → {a['to_title']}: not both in the film list")
            continue
        dst["voted_by"] += src["voted_by"]
        film_list.remove(src)
        log(year, "ALIAS", f"'{src['title']}' merged into '{dst['title']}' ({a['basis']})")

    # Canonical films; duplicate entries in BFI's list are merged.
    films, by_title = [], {}
    for f in film_list:
        tk = title_key(f["title"])
        dup = next((i for i in by_title.get(tk, []) if fold(films[i]["t"]) == fold(f["title"])
                    and credits_agree(films[i]["d"], f["credit"])), None)
        if dup is not None:
            log(year, "DUPFILM", f"{f['title']} ({f['credit']}) listed twice; voter lists merged")
            films[dup]["_voted_by"] |= {fold(n) for n in f["voted_by"]}
            continue
        by_title.setdefault(tk, []).append(len(films))
        films.append({"t": f["title"], "d": f["credit"], "v": 0, "r": None, "tie": False,
                      "_voted_by": {fold(n) for n in f["voted_by"]}})

    def lists(i, voter):
        return any(same_person(fold(voter), n) for n in films[i]["_voted_by"])

    def find(title, credit, voter=None):
        """Steps 1–2. Returns (index or None, how)."""
        cands = by_title.get(title_key(title), [])
        exact = [c for c in cands if fold(films[c]["t"]) == fold(title) and credits_agree(films[c]["d"], credit)]
        if len(exact) == 1:
            return exact[0], "exact"
        pool = exact or cands
        if len(pool) > 1 and credit:
            agree = [c for c in pool if credits_agree(films[c]["d"], credit)]
            if agree:
                pool = agree
        if len(pool) > 1 and voter:
            mine = [c for c in pool if lists(c, voter)]
            if len(mine) == 1:
                return mine[0], "by-voter"
        if len(pool) > 1 and credit:  # e.g. top-50 "Ben Sharrock, UK" vs list "Ben Sharrock"
            ov = [c for c in pool if credit_key(films[c]["d"]) & credit_key(credit)]
            if len(ov) == 1:
                return ov[0], "by-credit"
        if len(pool) == 1:
            return pool[0], "title"
        return None, ("ambiguous" if pool else "none")

    voters = []
    for v in voters_raw:
        if not v["picks"]:
            log(year, "NOBALLOT", f"'{v['name']}' ({v['role']}, {v['country']}) has no film list: skipped")
            continue
        matched, leftovers = {}, []
        for k, (t, c) in enumerate(v["picks"]):
            i, how = find(t, c, v["name"])
            if i is None:
                leftovers.append(k)
            else:
                matched[k] = i
                if how == "by-voter":
                    log(year, "BYVOTER", f"{v['name']}: '{t}' → {films[i]['t']} ({films[i]['d']})")
                elif how == "title" and c and not credits_agree(films[i]["d"], c):
                    log(year, "CREDIT", f"{v['name']}: '{t}' credit '{c}' vs list '{films[i]['d']}'")
        # Step 3: pair leftovers with films that list this voter but are not yet on their ballot.
        spare = [i for i, _ in enumerate(films) if lists(i, v["name"]) and i not in matched.values()]
        pairs = sorted(((similar(title_key(v["picks"][k][0]), title_key(films[i]["t"])), k, i)
                        for k in leftovers for i in spare), reverse=True)
        used_k, used_i = set(), set()
        for score, k, i in pairs:
            if k in used_k or i in used_i:
                continue
            only_pair = len(leftovers) == 1 and len(spare) == 1
            if score >= 0.5 or only_pair:
                matched[k] = i
                used_k.add(k)
                used_i.add(i)
                log(year, "PAIRED", f"{v['name']}: '{v['picks'][k][0]}' → '{films[i]['t']}' "
                                    f"(similarity {score:.2f}{', only candidate' if only_pair and score < 0.5 else ''})")
        # Step 4.
        # A short ballot plus a film whose "Voted for by" names this voter
        # but which is not on the ballot: the vote was dropped from the ballot
        # list (Łukasz Mańkowski, 2021). Add it.
        if len(v["picks"]) < 10:
            unmatched = [i for i in spare if i not in used_i]
            for i in unmatched[: 10 - len(v["picks"])]:
                log(year, "ADDED", f"{v['name']}: '{films[i]['t']}' names them in 'Voted for by' "
                                   f"but is missing from their {len(v['picks'])}-film ballot; added")
                v["picks"].append((films[i]["t"], films[i]["d"]))
                matched[len(v["picks"]) - 1] = i
        idx = []
        for k, (t, c) in enumerate(v["picks"]):
            i = matched.get(k)
            if i is None:
                log(year, "NEWFILM", f"{v['name']}: '{t}' ({c}) not in the film list; kept as its own film")
                i = len(films)
                by_title.setdefault(title_key(t), []).append(i)
                films.append({"t": t, "d": c, "v": 0, "r": None, "tie": False, "_voted_by": set()})
            if i in idx:
                log(year, "DUP", f"{v['name']}: '{t}' listed twice; counted once")
                continue
            idx.append(i)
            films[i]["v"] += 1
        if len(idx) != 10:
            log(year, "SHORT", f"{v['name']}: {len(idx)} films")
        voters.append({"n": v["name"], "a": v["anchor"], "j": v["role"], "co": v["country"], "f": idx})

    # Cross-check every film against its "Voted for by" list.
    mism = 0
    for i, f in enumerate(films):
        ballots = [fold(v["n"]) for v in voters if i in v["f"]]
        only_b = sorted(b for b in ballots if not any(same_person(b, n) for n in f["_voted_by"]))
        only_l = sorted(n for n in f["_voted_by"] if not any(same_person(b, n) for b in ballots))
        if only_b or only_l:
            mism += 1
            log(year, "XCHECK", f"{f['t']}: only on ballots {only_b}, only in 'Voted for by' {only_l}")

    for t in top:
        i, how = find(t["title"], t["credit"])
        label = f"{'=' if t['tie'] else ''}{t['rank']}. {t['title']} ({t['credit']})"
        if i is None:
            # A typo in the film list ("Quo Vadisida?"): closest title with an agreeing credit.
            near = sorted(((similar(title_key(t["title"]), title_key(f["t"])), k) for k, f in enumerate(films)
                           if credits_agree(f["d"], t["credit"])), reverse=True)
            if near and near[0][0] >= 0.8:
                i = near[0][1]
                log(year, "RETITLE", f"'{films[i]['t']}' is #{t['rank']} '{t['title']}' in the top 50; "
                                     f"using the top-50 title (similarity {near[0][0]:.2f})")
                films[i]["t"] = t["title"]
        if i is None:
            log(year, "TOPMISS", f"{label}: {how}")
        else:
            films[i]["r"], films[i]["tie"] = t["rank"], t["tie"]

    ranked = sorted((f for f in films if f["r"]), key=lambda f: (f["r"], -f["v"]))
    for a, b in zip(ranked, ranked[1:]):
        if b["v"] > a["v"] or (a["r"] == b["r"] and a["v"] != b["v"]):
            log(year, "RANKVOTE", f"#{a['r']} {a['t']} ({a['v']} votes) vs #{b['r']} {b['t']} ({b['v']} votes)")
    best_out = max((f["v"] for f in films if not f["r"]), default=0)
    worst_in = min((f["v"] for f in films if f["r"]), default=0)
    if best_out > worst_in:
        log(year, "RANKVOTE", f"a film outside the top 50 has {best_out} votes; the top 50's lowest has {worst_in}")

    for f in films:
        del f["_voted_by"]
        if not f["tie"]:
            del f["tie"]
    stated = re.search(r"<h2[^>]*>\s*(\d+(?:\s|&nbsp;)*voters)\s*</h2>", body)
    out = {"year": year, "title": title, "published": published,
           "source": SITE + VOTES.format(y=year), "results": SITE + TOP.format(y=year) if top_page else None,
           "films": films, "voters": voters}
    (OUT / f"network-{year}.json").write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    summary = {"year": year, "voters": len(voters), "stated_voters": text(stated.group(1)) if stated else "",
               "films": len(films), "listed_films": len(film_list), "votes": sum(len(v["f"]) for v in voters),
               "top50_matched": sum(1 for f in films if f["r"]), "xcheck_mismatches": mism}
    log(year, "DONE", json.dumps(summary, ensure_ascii=False))
    return summary


def main():
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    ap = argparse.ArgumentParser()
    ap.add_argument("--years", default="2021-2026", help="e.g. 2021-2026 or 2024")
    ap.add_argument("--refresh", action="store_true", help="re-fetch pages instead of using the cache")
    args = ap.parse_args()
    a, _, b = args.years.partition("-")
    years = range(int(a), int(b or a) + 1)

    OUT.mkdir(parents=True, exist_ok=True)
    summaries = [s for s in (build_year(y, args.refresh) for y in years) if s]
    (OUT / "years.json").write_text(json.dumps(summaries, indent=1, ensure_ascii=False), encoding="utf-8")
    (OUT / "build_log.txt").write_text("\n".join(log_lines) + "\n", encoding="utf-8")
    for s in summaries:
        print(s)
    counts = {}
    for line in log_lines:
        y, code = line.split()[:2]
        counts.setdefault(code, {}).setdefault(y, 0)
        counts[code][y] += 1
    print("log codes:", json.dumps(counts))


if __name__ == "__main__":
    main()

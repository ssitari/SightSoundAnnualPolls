# Sight and Sound Annual Polls — Network Visualization

Every December, *Sight and Sound* asks a hundred-odd critics, programmers and writers for their ten best films of the year, publishes a top 50, and then publishes every individual ballot. This project turns each year's ballots, from 2021 onward, into a force-directed network linking critics to the films they chose. It is a companion to an all-time version built from the 2022 Greatest Films of All Time poll ([SightSoundNetwork](https://github.com/ssitari/SightSoundNetwork)).

Built with [D3.js](https://d3js.org). No build step for the page: plain HTML, CSS and JavaScript.

## Live demo

[View on GitHub Pages](https://ssitari.github.io/SightSoundAnnualPolls/)

---

## What it does

- **One network per year.** Films are orange, sized by votes on the same scale in every year so years can be compared by eye; critics are blue. Each year is small enough to show every nominated film, not just the top 50.
- **Consensus core, idiosyncratic edge.** Widely chosen films and the critics who chose them pull into the middle. Critics who mostly picked films nobody else did sit at the edge, each with a little cluster of single-vote films.
- **Click a critic** to light up their ballot, with the other critics who chose the same films shown more faintly. The detail card lists their films (with top-50 rank, how many others chose each, or "no one else"), the critics they have most in common with, the other years they voted in, and a link to their ballot on the BFI site.
- **Click a film** to see everyone who voted for it, its top-50 rank, and any other year it was voted for. Festival premieres and later releases mean 240 films appear in two polls; *The Zone of Interest*, for instance, got 38 votes in 2023 and 13 in 2024.
- **Top 50 view.** Shows only the published top 50. Selecting a critic then rings them with their picks outside the top 50, with dashed links to anyone who shared one.
- **Year switching keeps your place.** A selected critic or film stays selected if they also appear in the year you switch to. The year is in the URL (`#2023`), so a view can be linked.

| Action | Effect |
|---|---|
| Click a critic or film | Highlight its connections, open the detail card, zoom to it |
| Click a year in the card | Switch to that year with the same critic or film selected |
| Click the background or ✕ | Clear the selection |
| Scroll / drag | Zoom / pan (film titles appear as you zoom in) |

### Keyboard and screen readers

The chart is a single Tab stop. Arrow keys step through the films on show, most votes first (Page Up / Page Down by ten, Home / End to the ends), with a focus ring and tooltip on the current film; each step is announced to screen readers ("Killers of the Flower Moon, Martin Scorsese. Number 1 in the top 50, 41 votes"). Enter opens the film's card and moves focus to it. The names and years in a card are buttons, so critics, their ballots and other years are reached from there. Escape clears the selection and returns to the chart; + / − / 0 zoom.

The individual circles are hidden from assistive technology. The films on show are also listed in a visually hidden table (top-50 rank, title, credit, votes) that follows the chart.

On phones the controls start collapsed (the legend is collapsible too) and tuck away again when a card opens.

---

## Data

All data comes from two articles BFI publishes for each year:

| Year | Top 50 | All the votes | Critics | Films | Votes | #1 |
|---|---|---|---|---|---|---|
| 2021 | [3 Dec 2021](https://www.bfi.org.uk/sight-and-sound/polls/50-best-films-2021) | [3 Dec 2021](https://www.bfi.org.uk/sight-and-sound/polls/best-films-2021-all-votes) | 111 | 363 | 1,101 | *The Souvenir Part II* |
| 2022 | [19 Dec 2022](https://www.bfi.org.uk/sight-and-sound/polls/50-best-films-2022) | [20 Dec 2022](https://www.bfi.org.uk/sight-and-sound/polls/best-films-2022-all-votes) | 94 | 336 | 935 | *Aftersun* |
| 2023 | [8 Dec 2023](https://www.bfi.org.uk/sight-and-sound/polls/50-best-films-2023) | [11 Dec 2023](https://www.bfi.org.uk/sight-and-sound/polls/best-films-2023-all-votes) | 106 | 361 | 1,037 | *Killers of the Flower Moon* |
| 2024 | [6 Dec 2024](https://www.bfi.org.uk/sight-and-sound/polls/50-best-films-2024) | [10 Dec 2024](https://www.bfi.org.uk/sight-and-sound/polls/best-films-2024-all-votes) | 118 | 394 | 1,152 | *All We Imagine as Light* |
| 2025 | [5 Dec 2025](https://www.bfi.org.uk/sight-and-sound/polls/50-best-films-2025) | [19 Dec 2025](https://www.bfi.org.uk/sight-and-sound/polls/best-films-2025-all-votes) | 121 | 430 | 1,168 | *One Battle After Another* |
| 2026 | [2 Dec 2026](https://www.bfi.org.uk/sight-and-sound/polls/50-best-films-2026) | [2 Dec 2026](https://www.bfi.org.uk/sight-and-sound/polls/best-films-2026-all-votes) | 132 | 411 | 1,297 | *Fatherland* |

The vote data belongs to BFI / *Sight and Sound* and is **not** covered by this repository's licence. Each critic's card links back to their ballot on the BFI site. The repository holds only the derived network files the page needs (`data/network-<year>.json`); there is no separate downloadable dataset.

Voters' comments on their ballots are their own writing and are not kept.

### How the ballots are read

[`build.py`](build.py) (Python standard library only) fetches the two pages for each year once, caches them in `data/raw/` (not committed), and writes `data/network-<year>.json`, `data/years.json` and [`data/build_log.txt`](data/build_log.txt).

Each "all the votes" page lists the same votes twice: once per critic (their ballot) and once per film ("Voted for by: …"). The ballots are read first, then every film is cross-checked against its "Voted for by" list. From 2023 ballots give each film's director and countries; 2021–22 ballots give titles only, and are matched to the film list by title, using the "Voted for by" names to settle titles shared by two films (there are two films called *Limbo* in 2021). Remaining differences between ballot and film list, typos and English versus original titles, are paired using the films whose "Voted for by" names that critic. Every such decision is written to the build log.

The published pages have a handful of irregularities, all handled from the page itself and logged:

- **Ballots not in a numbered list:** Kim Newman (2021, a paragraph of titles) and Nicolas Rapold (2023, 2024, a bulleted list).
- **2022:** The Ferroni Brigade's ballot is on the page, but BFI's film list and its count of 93 voters leave it out; its ten films are kept here, giving 94 critics. Two films are listed twice under English and original titles ("This House" / *Cette Maison*, "A vendredi, Robinson" / *See You Friday, Robinson*, same director each time); these are merged through [`film_aliases.csv`](film_aliases.csv), the only hand-made decisions in the build.
- **Typos and markup slips:** "Quo Vadisida?" for *Quo Vadis, Aida?* (2021), a ballot line reading "ergman Island" (2021), two films run together on one 2024 ballot line, a film missing from one 2021 ballot but present in its "Voted for by" list, and a few films listed twice in the film list (2023, 2025).
- **Short and long ballots are as published.** Some critics chose fewer than ten films (several chose one); Amy Taubin's 2024 ballot has eleven.
- **Ranks.** The published top-50 ranks follow the vote counts on the ballots, with one exception: in 2021 BFI places Ben Sharrock's *Limbo* at #45 with five ballot votes, above films with six. One critic's ballot names Soi Cheang's *Limbo*; BFI's count probably merged the two films, which are kept separate here.

To rebuild from the cached pages: `python build.py`. To re-fetch them: `python build.py --refresh`. A new year can be added with `python build.py --years 2021-2027` once BFI publishes it, if the page layout has not changed. Check the build log for new irregularities.

---

## Running locally

The page loads its data with `fetch()`, so it must be served over HTTP rather than opened as a file:

```bash
python -m http.server 8000
```

Then open `http://localhost:8000`.

---

## Libraries

| Library | Use | License |
|---|---|---|
| [D3.js v7](https://d3js.org) | Visualization, force simulation | ISC |

---

## Acknowledgements

Ballots and rankings from *Sight and Sound* / BFI:

> Sight and Sound. (2021–2026). *The 50 best films of [year]* and *The best films of [year] – all the votes*. British Film Institute. https://www.bfi.org.uk/sight-and-sound (individual articles linked in the table above)

The visual style follows my [Guardian Top 100 Novels network](https://github.com/ssitari/GuardianBookNetwork).

Most of the code written with assistance from [Claude](https://claude.ai) (Anthropic).

---

## License

Visualization and build code is MIT (see [LICENSE](LICENSE)) — free to use, adapt, and redistribute with attribution. The underlying vote data is not covered by that licence; see **Data** above.

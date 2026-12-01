# Design language

The look follows a transit-brand reference (a Pinterest board of a city network identity). We took the style, not its marks or slogans. The idea: a printed city brochure. Flat paper surfaces, one strong colour per way of moving, bold short headlines, and map lines like a transit diagram.

## Tokens (`src/ui/style.css`, `:root`)

| Token | Light | Use |
|---|---|---|
| `--canvas` | `#d3d2cf` | page background, with grain |
| `--card` | `#fdfcfa` | cards: map card, KPI, live panel, pickers |
| `--paper` | `#efece6` | map land, section background |
| `--panel` / `--field` | `#1e2125` / `#2a2e33` | dark control strip, tooltips, popovers (dark in both themes) |
| `--ink` / `--mute` | `#111214` / `#62656b` | text |
| `--rail` | `#7b3fa0` | light rail (the Purple Line's own colour) |
| `--bus` | `#1e9066` | buses, bus lanes, "good" |
| `--bike` | `#007ec6` | bikes, bike lanes, focus ring |
| `--walk` | `#fc6690` | people, pedestrian streets, walking flows |
| `--car` | `#3a3d44` | private cars: graphite, so the other modes stand out |
| `--park` | `#f2a900` | parking, cars looking for a space |
| `--garage` | `#5b3cc4` | the underground garage |
| `--bad` | `#e0321b` | problems only |

The map palette is `C` in `src/ui/basemap.ts`: light tints of the same mode colours for the strips. The agent colours are `COL` in `src/ui/draw.ts`: the full mode colours.

## Shape and type
- **Radius:** 20 px for cards, 12–14 px for controls and the map, pills for tabs, toggles and icons. Surfaces are flat, with no drop shadows; hover lifts a card with one soft shadow.
- **Headlines:** Rubik 800, letter-spacing −0.02em, line-height ~1.
- **Body:** Heebo.
- **Numbers:** Rubik, tabular.
- **Mode icons** (`src/ui/icons.ts`): a solid circle in the mode colour with a white glyph. They appear in the KPI cards and the picker cards.

## Paper
- **Grain:** a 256 px Gaussian-noise tile, generated at start-up (`src/ui/paper.ts`, no image files). A fine layer and a coarse "tooth" layer, multiplied over the page at ~8%. On the map the grain is baked into the cached background at ~6%, so moving agents stay crisp, like ink.
- **Fades instead of hard edges:**
  - outside the block the map fades toward the paper in soft steps;
  - sparklines fade to transparent under their lines;
  - content rises in with a short opacity fade.

## Motion
| Curve | Value | Use |
|---|---|---|
| `--ease-out` | `cubic-bezier(.2,0,0,1)` | things that arrive (decelerate) |
| `--ease-in` | `cubic-bezier(.3,0,1,1)` | things that leave |
| `--ease-io` | `cubic-bezier(.65,0,.35,1)` | moves from one place to another |

- **Durations:** 120 ms for hover, 220 ms for UI changes, about 600 ms for camera moves on the picker map. Camera moves use an eased tween, so they start and stop softly.
- **Stagger:** page content enters in sequence, 40 ms apart.
- **Reduced motion:** `prefers-reduced-motion` shortens everything to an instant change.

## Words
One term per idea, everywhere: question pages, the inspector, KPI cards, hover tips, the method text.

| Idea | Term | Not |
|---|---|---|
| bus lane | נת"צ | תח"צ, נתיב תחבורה ציבורית |
| a street without cars | רחוב להולכי רגל | סגור לרכב |
| a path between buildings | משעול | מעבר, קיצור |
| underground parking / its access / the link between ramps | חניון / רמפה / מנהרה | |
| the central green walk of a boulevard | טיילת | |
| a light-rail stop | תחנה, with the platform as רציף | |

- **Units:** מ', דק', ש' (seconds), "בשעה".
- **Numbers:** people and cars are whole numbers with thousands separators; minutes take one decimal.
- **Page text:** a question page has a title (the question), one "what you can do" line, and one line per scenario saying how it differs from today. Longer explanations go behind the "?" on a card or into "איך זה מחושב".

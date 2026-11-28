# 🏁 Road to HYROX Warsaw: Andrea vs Paw

Season 2. Day 1 is Mon 9 Nov 2026, race day is Sat 10 Apr 2027 (HYROX Men, PGE Narodowy). Season 1 (Budapest, 17 Oct 2026) is frozen in `seasons/budapest-2026.json`: final points, trophies, completed workouts and both race results with every split. The site shows it as the starting snapshot and the Season 1 recap.

Gamified training race. One shared Google Sheet (a tab each) in → points, trophies, and a cartoon race out.

## Architecture
- **Google Sheet** "HYROX Race Log (Paw + Andrea)", tabs `Paw` and `Andrea`: source of truth for workouts.
- **Supabase** (free tier) — Postgres storing workouts, race state, trophies. The site can read only sanitized workout summaries and race results with the publishable key; sheet URLs and raw notes stay private.
- **GitHub Actions** (.github/workflows/sync.yml): the "official situation check" at 14:00 & 23:00 Rome time (winter schedule; switch the cron to 12:00/21:00 UTC when DST starts on 28 Mar 2027): fetches both tabs, scores their explicit `Done`, `RPE`, `Workout min`, and `Cardio min` values, awards weekly medals (Sun 23:00) and monthly belts.
- **index.html** — static race site (GitHub Pages), reads only from Supabase.

## Scoring (tune in `sync/sync.mjs` → `SCORE`)
20 + minutes × effort rate; hard minutes worth more; strength minutes count 60%.

- Formula: `20 + rate(RPE) × min(cardio min + 0.6 × strength min, 120)`, where strength min = workout min minus cardio min
- Rate per minute is `e^(0.3 × (RPE - 5))`:

  | RPE | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
  |---|---|---|---|---|---|---|---|
  | pts/min | 0.74 | 1.00 | 1.35 | 1.82 | 2.46 | 3.32 | 4.48 |

- Examples (a typical full week lands at roughly 450 to 550 pts): 5k time trial (23 min, RPE 9) = 96 pts, threshold 3×2 km (45 min, RPE 8) = 131 pts, 47 min leg strength (RPE 6) = 58 pts, 100 min long run (RPE 5) = 120 pts.
- Missing cardio min counts the whole session as strength. Missing workout min counts cardio min only. Missing or invalid RPE uses RPE 5. At most 120 counted minutes per session.
- Run km is still tracked (monthly km, 100 km club) but no longer scores. Ski, row, bike and swim km, avg and max HR are stored and shown, never scored.
- Non-cardio minutes (strength, padel, football and other team or racket sport) count 60%. Only running, rowing, SkiErg, bike, swim and similar go in Cardio min.
- Planned recovery, skipped, and pending rows score 0 pts, even if a recovery checkbox is ticked.
- Cut-over: sessions from Mon 23 Nov 2026 (`SCORING_V2_START`) use this formula. Earlier sessions keep the old one, `(50 + 7 × KM) × (1 + (RPE - 7) × 0.05)`.
- Workout frequency: completed workouts in finished race weeks divided by the number of finished race weeks; the current partial week is excluded. The public calendar and workout log show completed workouts only, with hover/tap details on calendar dots.
- Finish line = 9,800 pts (~450/week to race day)
- Milestones on the site (25/50 workouts, 100/250 km, 25/50/75/100% of the points road) are computed from the completed workouts; no extra columns needed.
- Warsaw goal times live in `WARSAW_GOAL` in `index.html`.

## Sheet logging
Both athletes log in one shared sheet, "HYROX Race Log (Paw + Andrea)": tab `Paw` (gid 0) and tab `Andrea` (gid 1), with the same header row:

`Done | Date | Session | Type | RPE | Workout min | Cardio min | Run km | Ski km | Row km | Bike km | Swim km | Details | Avg HR | Max HR`

- `Done`: checkbox, ticked once the session is done
- `Date`: the day trained, as `yyyy-mm-dd`
- `Session`: the workout name shown on the site
- `Type`: info only
- `RPE`: effort from 1 to 10 (half points like 4.5 are fine)
- `Workout min`: whole session length in minutes
- `Cardio min`: minutes of cardio in it (run, row, ski, bike, swim; rest inside intervals counts, commutes don't)
- `Run km`: running distance; `0` for a non-running session
- `Ski km`, `Row km`, `Bike km`, `Swim km`, `Avg HR`, `Max HR`: data only, never scored
- `Details`: free text, shown on the site when you hover or tap the ? next to the session in the workout log
- An optional `Strength notes` column (key lifts, e.g. "Trap bar 75×6×2") is stored privately too.

`Done | Run km | RPE` are required: if one is missing, that athlete's sync fails safely without overwriting their stored results. A tab without `Workout min` and `Cardio min` still syncs, but its sessions then only earn the 20 pt base. The `Exercises` tab (gid 3) feeds the HYROX stations section: only rows whose exercise is a HYROX station or burpees are synced (`Walking lunges` counts as sandbag lunges), and its Notes column is never read. `Exercise list` and `How to log` are not synced.

Only the structured columns affect scoring. The public site shows the session name, details, KM, minutes, RPE, points, erg km and HR; strength notes stay private. Rows before 9 Nov 2026 never score.

The sync still reads the two older per-athlete sheet layouts (Paw's checkbox plan, Andrea's coach log), so switching an athlete's sheet URL back is safe.

## One-time setup (remaining)
1. **Database**: Supabase Dashboard → SQL Editor → paste supabase/schema.sql → Run. Rerun it after pulling schema changes; it also applies the privacy grants used by the public site.
2. **Sheet access**: the race log must be readable by the sync job: File → Share → "Anyone with the link: Viewer". Set each athlete's `sheet_csv_url` in the private `athletes` table to its tab's CSV export (`.../export?format=csv&gid=0` for Paw, `gid=1` for Andrea); do not commit the URLs to this repository.
3. **GitHub secrets** (Settings → Secrets and variables → Actions):
   - `SUPABASE_URL` = https://kdeqfsnteprdxeboirus.supabase.co
   - `SUPABASE_SERVICE_KEY` = service_role key (never in code!)
4. Trigger the first sync manually: repo → Actions → "Race sync" → Run workflow. It will recalculate stored workout points from the structured sheet values.

## Local preview
From this repository's root, run `python3 -m http.server 4173`, then open http://localhost:4173.
Shows an empty fallback state with a warning if the database is unavailable.

# Roadmap

## Using it

- [ ] Install it on both phones: the real map is hosted now, so add it to the home screen and check the layout on a real device (iPhone status bar, tap sizes)
- [ ] Finish setting up the nightly backup: its secrets aren't set yet, so it runs but copies nothing (steps in docs/setup.md, "Full backups off the server")

## Data quality

- [ ] Clear the review queue (12 reels): 2 multi-spot reels (Butter & Crumble, Deli Board) need their other spots added, 8 have no location (5 of those no venue either), and 2 came in with a confidence Muse shouldn't send (`name`, `address`)
- [ ] Pin sanity check: compare Muse's coordinates with OpenStreetMap's free geocoder and flag pins more than a few hundred metres from their address

## Getting new reels in

- [ ] Import page, as a fallback to Muse's automatic upload: paste or drop an export in the app (including JSON copied from a chat, in a code block or wrapped as `{"reels": [...]}`) and see the import summary there, still refusing anything else with the error's line and column

## Ideas

- [ ] Which posters to trust: each poster's average rating across the places you've tried
- [ ] Watch the reel in the app: Instagram's embed in the place view (test first; it can be unreliable)
- [ ] Year in food: a stats page with places tried by cuisine, average rating, cities explored, saved vs. visited
- [ ] "Closed" marking: hide permanently closed places without losing their history

## Someday

- [ ] Near me (on hold: not wanted for now, for privacy): sort the list by distance from where you are, with a "you are here" dot on the map
- [ ] Trip extras: start and end dates (past trips below upcoming ones), a hotel pin with the list sorted by distance from it (no live location needed), plan by day (Day 1, Day 2… with a per-day list), per-region food tags (in Tokyo nearly everything is "Japanese")

## Done

- [x] Clean up place-card wording: trim captions to the dish, and only label a location when it's approximate
- [x] Pick for me: one button that picks a random to-try place matching the current filters and flies to it
- [x] Add a place by hand: name, optional link and address, pin from the map, your location or coordinates; warns about duplicates; shows "added by …"
- [x] Friend mode: separate been-here, ratings and favorites per person, plus a "Both want to go" filter
- [x] Logins: username and password per person (no sign-up page), session cookies, lockout after 5 wrong passwords
- [x] Upload endpoint: `POST /api/import` takes a Muse export with a secret token, and the map shows when the last import happened and what it added
- [x] Ready to host: one server for the API and the map, settings from environment variables, a Dockerfile and Fly.io configs
- [x] Public demo at [yums-map-demo.fly.dev](https://yums-map-demo.fly.dev): made-up places, a "Try the demo" button, resets on its own
- [x] Repo made public: personal data kept out of git, README with the demo and screenshots, MIT license
- [x] Food type tags (about a dozen broad ones) with hand editing, food-icon pins, clustering, visit log with stars, dates and notes, and favorites
- [x] Stat chips trimmed to the ones you can tap, colored like the pins they filter
- [x] Muse handoff: Muse sends its end-of-day export straight to the hosted app's upload endpoint, which imports it automatically (no Drive folder or PC needed)
- [x] Real map hosted on Fly.io, with one shared account and a passcode-only login
- [x] Remove from map: take a place off the map (e.g. after unsaving its reel), with Undo; later imports don't bring it back and its log is kept
- [x] Calmer, map-first design: the map fills the screen, the list and each place live in a bottom sheet, filters in one sheet, the review queue and import status in the account menu, color only for status, one drawn icon set
- [x] Trips: a map per trip beyond the Bay Area, made by typing a city, filled from the Muse file of that trip's Instagram collection (imported in the app, or uploaded by Muse to the trip's own address), with a switcher; the Bay Area is the home trip
- [x] Live sync: an open map picks up the other phone's changes and Muse's uploads within about 10 seconds (and right away when you come back to the app), keeping filters, the map view, an open popup and a half-typed note
- [x] Off-server backups: a nightly copy of the database, the log and Muse's uploads in a private GitHub repo (once its secrets are set), plus "Download a backup" in the account menu
- [x] "New" tag on places put on the map in the last week, with a New filter and a newest-first sort
- [x] Design fixes from the second critique: want to go is a bookmark (stars are only ratings), the filters that are on show as chips over the list, a legend of what the pins mean, and the place's name stays in the sheet's header with the address right under it
- [x] Food crawl planner: add places to a shared crawl (one per trip, up to 9 stops), get them in a sensible order, and open the route in Google Maps, starting at the first stop
- [x] Muse upload alerts: a Discord message when an upload fails, comes with a wrong token, or stops arriving for a week
- [x] CI/CD: every push runs the backend tests, the frontend typecheck and a Docker build; passing pushes to main deploy the demo, and the real map deploys with one click

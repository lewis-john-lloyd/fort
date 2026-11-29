# fort

A browser app for mapping a house as it is: walls and levels reconstructed from a blueprint, tape
measurements and photos; outlets, switches, data and phone jacks placed on those walls; and the electrical
panel mapped circuit by circuit, so picking a breaker lights up everything it feeds. It shows a 3D
walkthrough with electrical, plumbing, stud and network overlays, and outbuildings on the same site.
Renovation modeling comes later.

Everything runs on the owner's machine, in Chrome, using its GPU. Projects are saved to the owner's
Google Drive or to a local folder. There is no server.

Milestone 1 (blueprint to plan) is under way: the app shell with its security headers and GPU probe, the
`project.json` schema, and the blueprint dimension parser are in `app/`. Start with:

- [docs/architecture.md](docs/architecture.md): the pieces, the project folder and the data model
- [docs/decisions.md](docs/decisions.md): what was decided, why, and what it costs
- [docs/blueprint-reading.md](docs/blueprint-reading.md): how blueprint text is read, and its eval
- [docs/safety.md](docs/safety.md): how this public repo stays free of a real house's data, and where that
  data lives
- [docs/development.md](docs/development.md): setup, the hooks and CI

## Rules for this public repo

A real house never goes in it: no addresses, coordinates, names, photos, plans, panel schedules, scans,
network names or Drive IDs. Fixtures are made up, and the hooks and CI check every commit
([docs/safety.md](docs/safety.md)).

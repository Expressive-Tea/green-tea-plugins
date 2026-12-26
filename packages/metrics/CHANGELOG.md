# Changelog

## [Unreleased]

## [26.11.0-rc.4] - 2026-12-26

### Changed

- **Versions track core.** This release is 26.11.0-rc.4, the core it is tested against.
- **Core range `^26.11.0-rc.4`.** The floor follows the core the tests run against.

## [26.11.0-rc.3] - 2026-12-22

### Added

- **Mesh series (core #109).** In an app with mesh, the scrape carries `green_tea_mesh_rpc_total`
  (by side, peer, step or route, and outcome), `green_tea_mesh_rpc_duration_seconds`,
  `green_tea_mesh_link_up`, `green_tea_mesh_teacups`, `green_tea_mesh_degraded`,
  `green_tea_mesh_boot_retries_total` and `green_tea_mesh_route_changes_total`, all read from
  `mesh:*` events. Every label is bounded by configuration. An app without mesh scrapes exactly as
  before. `MetricsSnapshot` gains `mesh`.
- **`grafana/mesh.json`**, a Grafana dashboard for those series, published with the package.

### Changed

- **Versions track core.** This release is 26.11.0-rc.3, the core it is tested against.
- **Core range `^26.11.0-rc.3`.** The floor follows the core the tests run against.

## [26.11.0-rc.2] - 2026-11-23

### Changed

- **Versions track core.** This release is 26.11.0-rc.2, the core it is tested against.
- **Core is a range, `^26.11.0-rc.2`, not an exact `26.9.0-beta.2`.** JSR consumers resolve the
  `@green-tea/core` import in `deno.json`, and the exact pin gave an application on a newer core a
  second, older copy whose types `tsc` could pick up. The range starts at the core the tests run
  against (26.11.0-rc.2, which fixes nine security advisories reported against rc.1) and stops at
  the next year, the only core release that may break.

## [26.9.0-beta.0] - 2026-09-23

### Added

- `metrics({ provides? })`: subscribes to the lifecycle stream and publishes a `Metrics` with
  `render()`. Counts `request:end` as requests and `request:failed` separately, labelled on the
  bounded `route` rather than on the caller-controlled `name`. `prometheus` is a `TransformerFn` for
  serving `render()` from a route the application owns. Closes green-tea#68.

[26.11.0-rc.4]: https://jsr.io/@green-tea/metrics@26.11.0-rc.4
[26.11.0-rc.3]: https://jsr.io/@green-tea/metrics@26.11.0-rc.3
[26.11.0-rc.2]: https://jsr.io/@green-tea/metrics@26.11.0-rc.2
[26.9.0-beta.0]: https://jsr.io/@green-tea/metrics@26.9.0-beta.0

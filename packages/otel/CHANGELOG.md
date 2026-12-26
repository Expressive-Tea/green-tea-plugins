# Changelog

## [Unreleased]

## [26.11.0-rc.4] - 2026-12-26

### Changed

- **Versions track core.** This release is 26.11.0-rc.4, the core it is tested against.
- **Core range `^26.11.0-rc.4`.** The floor follows the core the tests run against.

### Fixed

- The span of a mesh call that ends after its request stays in the request's trace. Core 26.11.0-rc.4
  overlaps steps, so a request can fail while a remote step still runs, and that call started a trace of
  its own.

## [26.11.0-rc.3] - 2026-12-23

### Added

- `otel({ tracer?, name? })`: turns the lifecycle stream into OpenTelemetry spans. A server span
  per request, named for its route pattern, a child span per step and a client span per mesh call.
  A W3C `traceparent` on the request makes the request span join the caller's trace. Only
  `@opentelemetry/api` is imported; the app brings the SDK and the exporter.

[26.11.0-rc.4]: https://jsr.io/@green-tea/otel@26.11.0-rc.4
[26.11.0-rc.3]: https://jsr.io/@green-tea/otel@26.11.0-rc.3

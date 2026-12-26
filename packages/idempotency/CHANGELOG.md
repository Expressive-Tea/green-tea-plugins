# Changelog

## [Unreleased]

## [26.11.0-rc.4] - 2026-12-26

### Changed

- **Versions track core.** This release is 26.11.0-rc.4, the core it is tested against.
- **Core range `^26.11.0-rc.4`.** The floor follows the core the tests run against.

## [26.11.0-rc.3] - 2026-12-23

### Added

- `idempotencyStep({ ttlMs?, store?, header?, provides? })`: a step base class that publishes
  `once(fn)` for the `Idempotency-Key` header. A retry with the same key and request returns the
  stored result, a duplicate in flight gets 409, a reused key gets 422, and a call that throws stores
  nothing. `key()` and `fingerprint()` can be overridden. `MemoryStore` is the default store.

[26.11.0-rc.4]: https://jsr.io/@green-tea/idempotency@26.11.0-rc.4
[26.11.0-rc.3]: https://jsr.io/@green-tea/idempotency@26.11.0-rc.3

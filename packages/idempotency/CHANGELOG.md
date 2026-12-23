# Changelog

## [Unreleased]

### Added

- `idempotencyStep({ ttlMs?, store?, header?, provides? })`: a step base class that publishes
  `once(fn)` for the `Idempotency-Key` header. A retry with the same key and request returns the
  stored result, a duplicate in flight gets 409, a reused key gets 422, and a call that throws stores
  nothing. `key()` and `fingerprint()` can be overridden. `MemoryStore` is the default store.

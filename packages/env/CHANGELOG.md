# Changelog

## [Unreleased]

## [26.11.0-rc.4] - 2026-12-26

### Changed

- **Versions track core.** This release is 26.11.0-rc.4, the core it is tested against.
- **Core range `^26.11.0-rc.4`.** The floor follows the core the tests run against.

## [26.11.0-rc.3] - 2026-12-23

### Added

- `envProvider({ schema, source?, provides? })`: a provider base class. Extend it and decorate the
  subclass with `@Provider({ provides: 'env' })` in your module. It validates the environment with a
  Standard Schema while providers boot and returns the parsed result under `provides` (default
  `env`). Invalid configuration fails `app.boot()` listing every failing variable and never its
  value. `source()` defaults to `Deno.env.toObject()` on Deno and `process.env` on Node and Bun; on
  workerd pass `source` explicitly, or override `source()`. `provide()` can be overridden too.
  `EnvOf<typeof schema>` types the handler's argument.

[26.11.0-rc.4]: https://jsr.io/@green-tea/env@26.11.0-rc.4
[26.11.0-rc.3]: https://jsr.io/@green-tea/env@26.11.0-rc.3

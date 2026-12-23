# Changelog

## [Unreleased]

### Added

- `envProvider({ schema, source?, provides? })`: a provider base class. Extend it and decorate the
  subclass with `@Provider({ provides: 'env' })` in your module. It validates the environment with a
  Standard Schema while providers boot and returns the parsed result under `provides` (default
  `env`). Invalid configuration fails `app.boot()` listing every failing variable and never its
  value. `source()` defaults to `Deno.env.toObject()` on Deno and `process.env` on Node and Bun; on
  workerd pass `source` explicitly, or override `source()`. `provide()` can be overridden too.
  `EnvOf<typeof schema>` types the handler's argument.

# Changelog

## [Unreleased]

### Added

- `env({ schema, source?, provides? })`: validates the environment with a Standard Schema while
  providers boot and publishes the parsed result under `provides` (default `env`). Invalid
  configuration fails `app.boot()` listing every failing variable and never its value. `source`
  defaults to `Deno.env.toObject()` on Deno and `process.env` on Node and Bun; on workerd pass it
  explicitly. `EnvOf<typeof schema>` types the handler's argument.

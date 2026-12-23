# Changelog

## [Unreleased]

## [26.11.0-rc.3] - 2026-12-23

### Added

- `typeormProvider({ dataSource?, provides? })`: a provider base class that initializes a TypeORM
  `DataSource` while providers boot and destroys it on `app.close()`. Override `create(ctx)` to build
  it from another provider, such as `env`.
- `repository(Entity, { provides, db? })`: a provider base class that publishes one entity's
  `Repository`, so each table is its own node in the graph.

[26.11.0-rc.3]: https://jsr.io/@green-tea/typeorm@26.11.0-rc.3

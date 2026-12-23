# Changelog

## [Unreleased]

### Added

- `typeormProvider({ dataSource?, provides? })`: a provider base class that initializes a TypeORM
  `DataSource` while providers boot and destroys it on `app.close()`. Override `create(ctx)` to build
  it from another provider, such as `env`.
- `repository(Entity, { provides, db? })`: a provider base class that publishes one entity's
  `Repository`, so each table is its own node in the graph.

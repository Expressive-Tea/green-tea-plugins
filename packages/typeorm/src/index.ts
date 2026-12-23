import type { DataSource, EntityTarget, ObjectLiteral, Repository } from 'typeorm';

/** What the provider's `provide()` receives: the tokens its `@Provider({ needs })` asked for. */
export type ProviderContext = Readonly<Record<string, unknown>>;

export interface TypeormOptions {
  /**
   * The DataSource to initialize. Leave it out and override `create(ctx)` instead when it is built
   * from another provider, such as `env`.
   */
  dataSource?: DataSource;
  /** The token the DataSource is returned under. It must match your `@Provider({ provides })`. Default `db`. */
  provides?: string;
}

/** What `typeormProvider()` returns: extend it, and override any method. */
export interface TypeormProvider {
  /** The DataSource to initialize. Defaults to `options.dataSource`. */
  create(ctx: ProviderContext): DataSource | Promise<DataSource>;
  /** Initializes the DataSource (unless it already is) and returns `{ [provides]: dataSource }`. */
  provide(ctx: ProviderContext): Promise<Record<string, DataSource>>;
  /** Destroys the DataSource. `app.close()` calls it, after every provider that needs it. */
  dispose(): Promise<void>;
}

/**
 * A provider base class for a TypeORM `DataSource`.
 *
 * `initialize()` runs while providers boot, so a wrong URL or a refused connection fails `listen()`
 * and `app.boot()` rather than the first request. `app.close()` destroys it, after the providers
 * that need it. The package applies no decorator: decorate the subclass in your own module.
 *
 * @example
 * ⁣@Provider({ provides: 'db' })
 * export class Db extends typeormProvider({ dataSource: new DataSource({ type: 'postgres', url, entities: [User] }) }) {}
 *
 * @example <caption>Built from the configuration.</caption>
 * ⁣@Provider({ provides: 'db', needs: ['env'] })
 * export class Db extends typeormProvider() {
 *   override create({ env }: { env: Config }) {
 *     return new DataSource({ type: 'postgres', url: env.DATABASE_URL, entities: [User] });
 *   }
 * }
 */
export function typeormProvider(options: TypeormOptions = {}): new () => TypeormProvider {
  const provides = options.provides ?? 'db';

  return class implements TypeormProvider {
    #dataSource?: DataSource;

    create(_ctx: ProviderContext): DataSource | Promise<DataSource> {
      if (!options.dataSource)
        throw new Error(
          `typeorm: '${provides}' has no dataSource. Pass one to typeormProvider(), or override create(ctx).`,
        );

      return options.dataSource;
    }

    async provide(ctx: ProviderContext): Promise<Record<string, DataSource>> {
      const dataSource = await this.create(ctx);
      if (!dataSource.isInitialized) await dataSource.initialize();
      this.#dataSource = dataSource;

      return { [provides]: dataSource };
    }

    async dispose(): Promise<void> {
      if (this.#dataSource?.isInitialized) await this.#dataSource.destroy();
    }
  };
}

export interface RepositoryOptions {
  /** The token the repository is returned under. It must match your `@Provider({ provides })`. */
  provides: string;
  /** The DataSource token, which your `@Provider({ needs })` must list. Default `db`. */
  db?: string;
}

/** What `repository()` returns: extend it, and override `provide()` to return a custom repository. */
export interface RepositoryProvider<T extends ObjectLiteral> {
  provide(ctx: ProviderContext): Record<string, Repository<T>>;
}

/**
 * A provider base class for one entity's `Repository`, so `/__graph__` shows which route reaches
 * which table.
 *
 * @example
 * ⁣@Provider({ provides: 'users', needs: ['db'] })
 * export class Users extends repository(User, { provides: 'users' }) {}
 *
 * @example <caption>In a handler.</caption>
 * ⁣@Get('/:id')
 * get(@needs('users') users: Repository<User>, @param('id') id: string) {
 *   return users.findOneBy({ id });
 * }
 */
export function repository<T extends ObjectLiteral>(
  entity: EntityTarget<T>,
  options: RepositoryOptions,
): new () => RepositoryProvider<T> {
  const db = options.db ?? 'db';

  return class implements RepositoryProvider<T> {
    provide(ctx: ProviderContext): Record<string, Repository<T>> {
      const dataSource = ctx[db] as DataSource | undefined;
      if (!dataSource)
        throw new Error(
          `typeorm: repository '${options.provides}' found no '${db}'. Add it to the decorator: @Provider({ provides: '${options.provides}', needs: ['${db}'] }).`,
        );

      return { [options.provides]: dataSource.getRepository(entity) };
    }
  };
}

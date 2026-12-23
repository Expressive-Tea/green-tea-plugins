<p align="center">
  <img src="https://raw.githubusercontent.com/Expressive-Tea/green-tea/main/assets/logo.png" width="96" alt="Green Tea" />
</p>

<h1 align="center">@green-tea/typeorm</h1>

<p align="center"><b>Your DataSource and repositories as nodes of the graph.</b></p>

<p align="center">
  The connection opens at boot and closes with the app,<br />
  and every route says which table it reaches.
</p>

---

Two **provider** base classes. You extend them and put your own `@Provider` on the subclass, so the
token, the module and any override stay yours:

- `typeormProvider()` initializes a TypeORM `DataSource` while providers boot, so a wrong URL or a
  refused connection fails `app.boot()` and `listen()` instead of the first request. `app.close()`
  destroys it, after every provider that needs it.
- `repository(Entity, { provides })` publishes one entity's `Repository`. Each repository is its own
  node, so `/__graph__` shows which route touches which table.

## Runtimes

| Runtime        | Supported | Why not                                                                                                      |
| -------------- | --------- | ------------------------------------------------------------------------------------------------------------ |
| Node           | ✅        |                                                                                                              |
| Deno           | ✅        |                                                                                                              |
| Bun            | ✅        |                                                                                                              |
| workerd (edge) | ❌        | Most TypeORM drivers need TCP sockets or native modules, and the repository has no workerd test harness yet. |

The tests run on all three with the `sqljs` driver (SQLite in WebAssembly). Other drivers run where
TypeORM and that driver run: a native one such as `better-sqlite3` depends on the runtime's support
for Node addons.

## Install

```bash
npx jsr add @green-tea/typeorm
npm i typeorm pg   # TypeORM and your driver are yours to install
```

Or `deno add jsr:@green-tea/typeorm`, or `bunx jsr add @green-tea/typeorm`. There is no npmjs.org package.

## Usage

```ts
import { Get, Module, Provider, Route, needs, param } from '@green-tea/core';
import { repository, typeormProvider } from '@green-tea/typeorm';
import { DataSource, type Repository } from 'typeorm';

@Provider({ provides: 'db' })
export class Db extends typeormProvider({
  dataSource: new DataSource({ type: 'postgres', url: process.env.DATABASE_URL, entities: [User] }),
}) {}

@Provider({ provides: 'users', needs: ['db'] })
export class Users extends repository(User, { provides: 'users' }) {}

@Route('/users')
class UsersController {
  @Get('/:id')
  get(@needs('users') users: Repository<User>, @param('id') id: string) {
    return users.findOneBy({ id });
  }
}

@Module({ mountpoint: '/', providers: [Db, Users], controllers: [UsersController] })
export class AppModule {}
```

### Built from the configuration

Leave `dataSource` out and override `create(ctx)`. It receives what your decorator `needs`, such as
the parsed environment from [`@green-tea/env`](../env):

```ts
@Provider({ provides: 'db', needs: ['env'] })
export class Db extends typeormProvider() {
  override create({ env }: { env: Config }) {
    return new DataSource({ type: 'postgres', url: env.DATABASE_URL, entities: [User] });
  }
}
```

## Options

`typeormProvider(options?)`:

| Option       | Default | Meaning                                                                       |
| ------------ | ------- | ----------------------------------------------------------------------------- |
| `dataSource` | —       | The DataSource to initialize. Leave it out when `create(ctx)` builds it.      |
| `provides`   | `'db'`  | The token it is returned under. It must match your `@Provider({ provides })`. |

`repository(entity, options)`:

| Option     | Default | Meaning                                                                       |
| ---------- | ------- | ----------------------------------------------------------------------------- |
| `provides` | —       | The token it is returned under. It must match your `@Provider({ provides })`. |
| `db`       | `'db'`  | The DataSource token. Your decorator's `needs` must list it.                  |

If a token does not match the decorator, or a repository's decorator leaves out `needs: ['db']`,
boot fails and the message says what to change.

## Overriding

- `create(ctx)` returns the DataSource. It defaults to `options.dataSource`.
- `provide(ctx)` initializes it, unless it already is, and returns `{ db: dataSource }`.
- `dispose()` destroys it. Call `super.dispose()` if you add your own cleanup.
- A repository's `provide(ctx)` can return a custom repository, for example
  `dataSource.getRepository(User).extend({ ... })`.

There is no transaction per request yet: a plugin cannot wrap a request. Open one in the handler with
`dataSource.transaction(...)`.

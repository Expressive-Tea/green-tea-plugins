import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp, Provider } from '@green-tea/core';
import { DataSource, EntitySchema, type Repository } from 'typeorm';

import { probeModule } from '../../../test/helpers.ts';
import { repository, typeormProvider } from '../src/index.ts';

interface User {
  id: number;
  name: string;
}

const UserEntity = new EntitySchema<User>({
  name: 'user',
  columns: { id: { type: Number, primary: true, generated: true }, name: { type: String } },
});

/** An in-memory SQLite (sql.js, WebAssembly), so the tests need no database server and no native build. */
const memory = () => new DataSource({ type: 'sqljs', entities: [UserEntity], synchronize: true });

test('a handler reaches a repository built on the initialized DataSource', async () => {
  @Provider({ provides: 'db' })
  class Db extends typeormProvider({ dataSource: memory() }) {}
  @Provider({ provides: 'users', needs: ['db'] })
  class Users extends repository(UserEntity, { provides: 'users' }) {}

  const app = createApp({
    modules: [
      probeModule(
        'users',
        async (users: Repository<User>) => {
          await users.save({ name: 'Ada' });
          return users.find();
        },
        [Db, Users],
      ),
    ],
  });

  const res = await app.fetch(new Request('http://localhost/users/probe'));
  assert.deepEqual(await res.json(), { value: [{ id: 1, name: 'Ada' }] });
  await app.close();
});

test('app.close() destroys the DataSource', async () => {
  const dataSource = memory();
  @Provider({ provides: 'db' })
  class Db extends typeormProvider({ dataSource }) {}

  const app = createApp({ modules: [probeModule('db', (db: DataSource) => db.isInitialized, [Db])] });
  assert.deepEqual(await (await app.fetch(new Request('http://localhost/db/probe'))).json(), { value: true });

  await app.close();
  assert.equal(dataSource.isInitialized, false);
});

test('a DataSource that cannot initialize fails boot', async () => {
  const broken = { isInitialized: false, initialize: () => Promise.reject(new Error('connect ECONNREFUSED')) };
  @Provider({ provides: 'db' })
  class Db extends typeormProvider({ dataSource: broken as unknown as DataSource }) {}

  const app = createApp({ modules: [probeModule('db', (v) => v, [Db])] });
  await assert.rejects(app.boot(), /provider 'db' failed: connect ECONNREFUSED/);
});

test('an initialized DataSource is used as it is', async () => {
  const dataSource = await memory().initialize();
  @Provider({ provides: 'db' })
  class Db extends typeormProvider({ dataSource }) {}

  const app = createApp({ modules: [probeModule('db', (db: DataSource) => db === dataSource, [Db])] });
  assert.deepEqual(await (await app.fetch(new Request('http://localhost/db/probe'))).json(), { value: true });
  await app.close();
});

test('create(ctx) can build the DataSource from another provider', async () => {
  @Provider({ provides: 'env' })
  class Env {
    provide() {
      return { env: { DATABASE: 'memory' } };
    }
  }
  let seen = '';
  @Provider({ provides: 'db', needs: ['env'] })
  class Db extends typeormProvider() {
    override create(ctx: { env?: { DATABASE: string } }) {
      seen = ctx.env!.DATABASE;
      return memory();
    }
  }

  const app = createApp({ modules: [probeModule('db', (db: DataSource) => db.isInitialized, [Env, Db])] });
  assert.deepEqual(await (await app.fetch(new Request('http://localhost/db/probe'))).json(), { value: true });
  assert.equal(seen, 'memory');
  await app.close();
});

test('without a dataSource or a create() override, boot says which to add', async () => {
  @Provider({ provides: 'db' })
  class Db extends typeormProvider() {}

  const app = createApp({ modules: [probeModule('db', (v) => v, [Db])] });
  await assert.rejects(app.boot(), /'db' has no dataSource\. Pass one to typeormProvider\(\), or override create/);
});

test('a repository whose decorator forgets needs: [db] says how to fix it', async () => {
  @Provider({ provides: 'users' })
  class Users extends repository(UserEntity, { provides: 'users' }) {}

  const app = createApp({ modules: [probeModule('users', (v) => v, [Users])] });
  await assert.rejects(app.boot(), /needs: \['db'\]/);
});

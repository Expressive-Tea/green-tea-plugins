import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp, Provider } from '@green-tea/core';
import type { StandardSchemaV1 } from '@green-tea/core';

import { probeModule } from '../../../test/helpers.ts';
import { envProvider, EnvError, type EnvOptions, type EnvSource } from '../src/index.ts';

interface Config {
  PORT: number;
  DATABASE_URL: string;
}

/** A hand-written Standard Schema, so the tests need no validation library: PORT is coerced, DATABASE_URL required. */
function configSchema(delay = 0): StandardSchemaV1<Record<string, unknown>, Config> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      async validate(input) {
        if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
        const source = input as Record<string, string | undefined>;
        const issues = [];
        const port = Number(source.PORT ?? '3000');
        if (!Number.isInteger(port)) issues.push({ message: 'must be an integer', path: ['PORT'] });
        if (!source.DATABASE_URL) issues.push({ message: 'is required', path: [{ key: 'DATABASE_URL' }] });

        return issues.length ? { issues } : { value: { PORT: port, DATABASE_URL: source.DATABASE_URL! } };
      },
    },
  };
}

/** A schema whose output is one variable, as a string. */
function oneVar(key: string): StandardSchemaV1<Record<string, unknown>, string> {
  return {
    '~standard': { version: 1, vendor: 'test', validate: (input) => ({ value: String((input as EnvSource)[key]) }) },
  };
}

/** What an app writes: its own decorated subclass, in its own module, probed under `token`. */
function appWith<S extends StandardSchemaV1>(
  options: EnvOptions<S>,
  read: Parameters<typeof probeModule>[1] = (v) => v,
) {
  const token = options.provides ?? 'env';

  @Provider({ provides: token })
  class Env extends envProvider(options) {}

  return createApp({ modules: [probeModule(token, read, [Env])] });
}

const probe = async (app: ReturnType<typeof createApp>, token = 'env') =>
  (await app.fetch(new Request(`http://localhost/${token}/probe`))).json();

test('a handler receives the parsed configuration', async () => {
  const app = appWith({ schema: configSchema(), source: { PORT: '8080', DATABASE_URL: 'postgres://db', EXTRA: 'x' } });
  assert.deepEqual(await probe(app), { value: { PORT: 8080, DATABASE_URL: 'postgres://db' } });
});

test('invalid configuration fails boot, naming every variable and echoing no value', async () => {
  const app = appWith({ schema: configSchema(), source: { PORT: 'hunter2-not-a-port' } });

  // Core rethrows a failed provider as `provider 'env' failed: <message>` without the original as
  // `cause`, so the message is what reaches the deploy log, and it is what this checks.
  await assert.rejects(app.boot(), (error: Error) => {
    assert.match(error.message, /provider 'env' failed: 2 environment variables failed validation/);
    assert.match(error.message, /PORT: must be an integer/);
    assert.match(error.message, /DATABASE_URL: is required/);
    assert.doesNotMatch(error.message, /hunter2/);

    return true;
  });
});

test('EnvError keeps the issues for code that validates by hand', () => {
  const error = new EnvError([{ message: 'is required', path: ['A'] }, { message: 'bad' }]);
  assert.equal(error.issues.length, 2);
  assert.equal(error.message, '2 environment variables failed validation:\n  A: is required\n  (root): bad');
});

test('an asynchronous schema is awaited', async () => {
  const app = appWith({ schema: configSchema(20), source: { DATABASE_URL: 'postgres://db' } }, (c: Config) => c.PORT);
  assert.deepEqual(await probe(app), { value: 3000 });
});

test('without a source it reads the runtime environment', async () => {
  const globals = globalThis as {
    Deno?: { env: { set(k: string, v: string): void } };
    process?: { env: Record<string, string> };
  };
  const key = 'GREEN_TEA_ENV_TEST_URL';
  if (globals.Deno) globals.Deno.env.set(key, 'postgres://from-env');
  else globals.process!.env[key] = 'postgres://from-env';

  assert.deepEqual(await probe(appWith({ schema: oneVar(key) })), { value: 'postgres://from-env' });
});

test('the schema works on a copy and cannot change the source', async () => {
  const source: Record<string, string> = { DATABASE_URL: 'postgres://db' };
  const schema: StandardSchemaV1<Record<string, unknown>, boolean> = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (input) => {
        (input as Record<string, string>).DATABASE_URL = 'changed';
        return { value: true };
      },
    },
  };

  await probe(appWith({ schema, source }));
  assert.equal(source.DATABASE_URL, 'postgres://db');
});

test('two subclasses with different tokens both answer, without colliding', async () => {
  @Provider({ provides: 'a' })
  class A extends envProvider({ schema: oneVar('FLAG'), provides: 'a', source: { FLAG: 'one' } }) {}
  @Provider({ provides: 'b' })
  class B extends envProvider({ schema: oneVar('FLAG'), provides: 'b', source: { FLAG: 'two' } }) {}

  const app = createApp({ modules: [probeModule('a', (v) => v, [A]), probeModule('b', (v) => v, [B])] });
  assert.deepEqual(await probe(app, 'a'), { value: 'one' });
  assert.deepEqual(await probe(app, 'b'), { value: 'two' });
});

test('a subclass can override source() to read the variables from elsewhere', async () => {
  @Provider({ provides: 'env' })
  class Secrets extends envProvider({ schema: oneVar('TOKEN') }) {
    override async source() {
      return { TOKEN: 'from-a-vault' };
    }
  }

  const app = createApp({ modules: [probeModule('env', (v) => v, [Secrets])] });
  assert.deepEqual(await probe(app), { value: 'from-a-vault' });
});

test('a subclass can override provide() and build on the parsed value', async () => {
  @Provider({ provides: 'env' })
  class Derived extends envProvider({ schema: configSchema(), source: { DATABASE_URL: 'postgres://db' } }) {
    override async provide() {
      const { env } = await super.provide();
      return { env: { ...env, PORT: env.PORT + 1 } };
    }
  }

  const app = createApp({ modules: [probeModule('env', (c: Config) => c.PORT, [Derived])] });
  assert.deepEqual(await probe(app), { value: 3001 });
});

test('a token that differs from the decorator fails boot, naming the one core expected', async () => {
  @Provider({ provides: 'config' })
  class Mismatch extends envProvider({ schema: oneVar('X'), source: {} }) {}

  const app = createApp({ modules: [probeModule('config', (v) => v, [Mismatch])] });
  await assert.rejects(app.boot(), /provider 'config' .*return \{ config: <value> \}/);
});

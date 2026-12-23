import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp } from '@green-tea/core';
import type { StandardSchemaV1 } from '@green-tea/core';

import { probeModule } from '../../../test/helpers.ts';
import { env, EnvError } from '../src/index.ts';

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

test('a handler receives the parsed configuration', async () => {
  const app = createApp({
    modules: [probeModule('env', (config: Config) => config)],
    plugins: [env({ schema: configSchema(), source: { PORT: '8080', DATABASE_URL: 'postgres://db', EXTRA: 'x' } })],
  });

  const res = await app.fetch(new Request('http://localhost/env/probe'));
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { value: { PORT: 8080, DATABASE_URL: 'postgres://db' } });
});

test('invalid configuration fails boot, naming every variable and echoing no value', async () => {
  const app = createApp({
    modules: [probeModule('env', (config) => config)],
    plugins: [env({ schema: configSchema(), source: { PORT: 'hunter2-not-a-port' } })],
  });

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
  const app = createApp({
    modules: [probeModule('env', (config: Config) => config.PORT)],
    plugins: [env({ schema: configSchema(20), source: { DATABASE_URL: 'postgres://db' } })],
  });

  const res = await app.fetch(new Request('http://localhost/env/probe'));
  assert.deepEqual(await res.json(), { value: 3000 });
});

test('without a source it reads the runtime environment', async () => {
  const globals = globalThis as {
    Deno?: { env: { set(k: string, v: string): void } };
    process?: { env: Record<string, string> };
  };
  const key = 'GREEN_TEA_ENV_TEST_URL';
  if (globals.Deno) globals.Deno.env.set(key, 'postgres://from-env');
  else globals.process!.env[key] = 'postgres://from-env';

  const schema: StandardSchemaV1<Record<string, unknown>, string> = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (input) => ({ value: String((input as Record<string, string>)[key]) }),
    },
  };
  const app = createApp({ modules: [probeModule('env', (value) => value)], plugins: [env({ schema })] });

  const res = await app.fetch(new Request('http://localhost/env/probe'));
  assert.deepEqual(await res.json(), { value: 'postgres://from-env' });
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
  const app = createApp({ modules: [probeModule('env', (value) => value)], plugins: [env({ schema, source })] });

  await app.fetch(new Request('http://localhost/env/probe'));
  assert.equal(source.DATABASE_URL, 'postgres://db');
});

test('two instances with different provides both answer, without colliding', async () => {
  const flag: StandardSchemaV1<Record<string, unknown>, string> = {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate: (input) => ({ value: String((input as Record<string, string>).FLAG) }),
    },
  };
  const app = createApp({
    modules: [probeModule('a', (value) => value), probeModule('b', (value) => value)],
    plugins: [
      env({ schema: flag, provides: 'a', source: { FLAG: 'one' } }),
      env({ schema: flag, provides: 'b', source: { FLAG: 'two' } }),
    ],
  });

  assert.deepEqual(await (await app.fetch(new Request('http://localhost/a/probe'))).json(), { value: 'one' });
  assert.deepEqual(await (await app.fetch(new Request('http://localhost/b/probe'))).json(), { value: 'two' });
});

test('the plugin is named after what it provides', () => {
  assert.equal(env({ schema: configSchema() }).name, 'env');
  assert.equal(env({ schema: configSchema(), provides: 'config' }).name, 'config');
});

<p align="center">
  <img src="https://raw.githubusercontent.com/Expressive-Tea/green-tea/main/assets/logo.png" width="96" alt="Green Tea" />
</p>

<h1 align="center">@green-tea/env</h1>

<p align="center"><b>Configuration that fails the deploy, not the request.</b></p>

<p align="center">
  Your environment is validated once, at boot, against a schema you already write,<br />
  and handlers ask for the typed result like any other dependency.
</p>

---

A **provider** base class: you extend it and decorate the subclass with `@Provider` in your own
module, so the token, the module and any override stay yours. It reads the environment while
providers boot, validates it with any
[Standard Schema](https://standardschema.dev) (zod, valibot, arktype…) and publishes the parsed
object under `env`. A missing `DATABASE_URL` or a `PORT` that is not a number fails `app.boot()`
and `listen()`, so a bad deploy never starts serving.

## Runtimes

| Runtime        | Supported | Why not                                                                                                                                     |
| -------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Node           | ✅        |                                                                                                                                             |
| Deno           | ✅        |                                                                                                                                             |
| Bun            | ✅        |                                                                                                                                             |
| workerd (edge) | ❌        | The code runs there when you pass `source` (below), but the plugins repository has no workerd test harness yet, so the claim is not tested. |

On Deno, reading the environment needs `--allow-env`.

## Install

```bash
npx jsr add @green-tea/env
```

Or `deno add jsr:@green-tea/env`, or `bunx jsr add @green-tea/env`. There is no npmjs.org package.

## Usage

```ts
import { Get, Module, Provider, needs } from '@green-tea/core';
import { envProvider, type EnvOf } from '@green-tea/env';
import { z } from 'zod';

const schema = z.object({
  PORT: z.coerce.number().default(3000),
  DATABASE_URL: z.url(),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn']).default('info'),
});
export type Config = EnvOf<typeof schema>;

@Provider({ provides: 'env' })
export class Config extends envProvider({ schema }) {}

@Module({ mountpoint: '/', providers: [Config], controllers: [Health] })
export class AppModule {}

// in a controller
@Get('/health')
health(@needs('env') config: Config) {
  return { logLevel: config.LOG_LEVEL };
}
```

A provider that builds a database pool asks for `env` too, so the graph knows the pool depends on
the configuration, and `/__graph__` shows it.

When the schema rejects the environment, boot fails with every variable that failed and why:

```text
provider 'env' failed: 2 environment variables failed validation:
  PORT: Expected number, received nan
  DATABASE_URL: Invalid url
```

**No value is ever printed.** The value that failed is often a secret pasted into the wrong variable,
and the boot error ends up in deploy logs.

## Options

| Option     | Default                                                      | Meaning                                                                                                      |
| ---------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| `schema`   | —                                                            | A Standard Schema. Its output is what handlers receive.                                                      |
| `source`   | `Deno.env.toObject()` on Deno, `process.env` on Node and Bun | The variables to validate. The schema gets a copy, so it cannot change the real environment.                 |
| `provides` | `'env'`                                                      | The token the value is returned under. It must match your `@Provider({ provides })`; core fails boot if not. |

On workerd, bindings are not in `process.env`. Pass them explicitly:
`envProvider({ schema, source: env })` with `import { env } from 'cloudflare:workers'`.

## Overriding

Both methods are yours to override:

- `source()` returns the variables to validate. Read them from a secrets manager or a file instead:

  ```ts
  @Provider({ provides: 'env' })
  export class Config extends envProvider({ schema }) {
    override async source() {
      return { ...process.env, ...(await vault.read('app')) };
    }
  }
  ```

- `provide()` validates and returns `{ env: parsed }`. Call `super.provide()` and derive from it.

Two groups validated separately are two subclasses with two tokens.

`EnvError` is exported for code that wants to validate by hand and keeps the schema's `issues`.

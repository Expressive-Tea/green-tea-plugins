<p align="center">
  <img src="https://raw.githubusercontent.com/Expressive-Tea/green-tea/main/assets/logo.png" width="96" alt="Green Tea" />
</p>

<h1 align="center">@green-tea/idempotency</h1>

<p align="center"><b>A retried write returns the first result, not a second order.</b></p>

<p align="center">
  The client sends an <code>Idempotency-Key</code>; the handler wraps the write that must not run twice.
</p>

---

A **step** base class. You extend it and put your own `@Step` on the subclass, so the token, the
module and any override stay yours. It publishes a function, `once(fn)`:

- No `Idempotency-Key` header: `fn` runs, as if the step were not there.
- A new key: `fn` runs and its result is stored for `ttlMs`.
- The same key and the same request (method, path and body): the stored result comes back and `fn`
  does not run.
- The same key while the first call still runs: **409**.
- The same key for a different request: **422**.
- A key longer than 255 characters: **400**.

A call that throws stores nothing, so the client can retry it. Only the value `fn` returns is
stored, not the response: put inside `once` what must not happen twice.

## Runtimes

| Runtime        | Supported | Why not                                                                                                     |
| -------------- | --------- | ----------------------------------------------------------------------------------------------------------- |
| Node           | ✅        |                                                                                                             |
| Deno           | ✅        |                                                                                                             |
| Bun            | ✅        |                                                                                                             |
| workerd (edge) | ❌        | The code uses only Web Crypto, but the repository has no workerd test harness yet, so it is untested there. |

## Install

```bash
npx jsr add @green-tea/idempotency
```

Or `deno add jsr:@green-tea/idempotency`, or `bunx jsr add @green-tea/idempotency`. There is no npmjs.org package.

## Usage

```ts
import { Module, Post, Route, Step, needs } from '@green-tea/core';
import { idempotencyStep, type Idempotent } from '@green-tea/idempotency';

@Step({ provides: 'idempotency', needs: ['req'] })
export class Idempotency extends idempotencyStep({ ttlMs: 86_400_000 }) {}

@Route('/orders')
class Orders {
  @Post('/')
  create(@needs('idempotency') once: Idempotent, @needs('body') body: NewOrder) {
    return once(() => orders.create(body));
  }
}

@Module({ mountpoint: '/', steps: [Idempotency], controllers: [Orders] })
export class AppModule {}
```

Routes that do not ask for `idempotency` never run the step.

## Options

| Option     | Default             | Meaning                                                                   |
| ---------- | ------------------- | ------------------------------------------------------------------------- |
| `ttlMs`    | 24 hours            | How long a result is kept for retries.                                    |
| `store`    | `new MemoryStore()` | Where results live. See below.                                            |
| `header`   | `'idempotency-key'` | The request header that carries the key.                                  |
| `provides` | `'idempotency'`     | The token it is returned under. It must match your `@Step({ provides })`. |

## Overriding

- `key(ctx)` returns the key, or `undefined` to run without one. Scope keys per user or tenant so
  two clients cannot collide:

  ```ts
  @Step({ provides: 'idempotency', needs: ['req'] })
  export class Idempotency extends idempotencyStep() {
    override key(ctx: IdempotencyContext) {
      const key = super.key(ctx);
      return key && `${ctx.headers?.['x-tenant']}:${key}`;
    }
  }
  ```

- `fingerprint(ctx)` decides what a retry must match. The default is a SHA-256 of the method, the
  path with its query and the parsed body.

## Stores

`MemoryStore` keeps results in the process and sweeps expired keys as new ones arrive, with no timer.
Behind a load balancer a retry can reach another instance, so pass a shared store there. An
`IdempotencyStore` has three methods; `begin` must be atomic (in Redis, `SET key value NX PX ttl`):

```ts
interface IdempotencyStore {
  begin(key, fingerprint, ttlMs): IdempotencyRecord | undefined; // undefined: claimed, run it
  finish(key, value, ttlMs): void;
  abort(key): void;
}
```

A shared store must be able to serialize what `fn` returns.

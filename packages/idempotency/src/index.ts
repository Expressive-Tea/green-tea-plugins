/** Core's error brand, as the public protocol rather than an import (convention rule 8). */
const HTTP_ERROR: unique symbol = Symbol.for('green-tea.http-error');

/** A 4xx that core renders: 400 for a bad key, 409 for a duplicate in flight, 422 for a reused key. */
export class IdempotencyError extends Error {
  readonly [HTTP_ERROR] = true;
  readonly body: { message: string; status: number };

  constructor(
    readonly status: 400 | 409 | 422,
    message: string,
  ) {
    super(message);
    this.name = 'IdempotencyError';
    this.body = { message, status };
  }
}

/** What a store holds for one key. `value` is set once the first call has finished. */
export type IdempotencyRecord =
  { state: 'pending'; fingerprint: string } | { state: 'done'; fingerprint: string; value: unknown };

/**
 * Where results live between retries. `begin` must be atomic: of two concurrent calls for a new
 * key, exactly one gets `undefined`, and that one runs.
 */
export interface IdempotencyStore {
  /** Claims `key` and returns `undefined`, or returns the record that already holds it. */
  begin(
    key: string,
    fingerprint: string,
    ttlMs: number,
  ): IdempotencyRecord | undefined | Promise<IdempotencyRecord | undefined>;
  /** Stores the result of a claimed key for `ttlMs`. */
  finish(key: string, value: unknown, ttlMs: number): void | Promise<void>;
  /** Releases a claimed key whose call threw, so a retry runs again. */
  abort(key: string): void | Promise<void>;
}

/**
 * The default store: one process, one Map. Expired keys are swept when a key is claimed, at most once
 * per TTL, so it holds no timer and needs no shutdown.
 *
 * ponytail: in-process only. Behind a load balancer, retries reach other instances; pass a shared
 * store (Redis `SET NX PX`) for that.
 */
export class MemoryStore implements IdempotencyStore {
  readonly #entries = new Map<string, IdempotencyRecord & { expiresAt: number }>();
  #sweptAt = Date.now();

  begin(key: string, fingerprint: string, ttlMs: number): IdempotencyRecord | undefined {
    const now = Date.now();

    if (now - this.#sweptAt >= ttlMs) {
      for (const [k, entry] of this.#entries) if (entry.expiresAt <= now) this.#entries.delete(k);
      this.#sweptAt = now;
    }

    const existing = this.#entries.get(key);
    if (existing && existing.expiresAt > now) return existing;

    this.#entries.set(key, { state: 'pending', fingerprint, expiresAt: now + ttlMs });
    return undefined;
  }

  finish(key: string, value: unknown, ttlMs: number): void {
    const entry = this.#entries.get(key);
    if (entry)
      this.#entries.set(key, { state: 'done', fingerprint: entry.fingerprint, value, expiresAt: Date.now() + ttlMs });
  }

  abort(key: string): void {
    this.#entries.delete(key);
  }

  get size(): number {
    return this.#entries.size;
  }
}

export interface IdempotencyOptions {
  /** How long a result is kept for retries. Default 24 hours. */
  ttlMs?: number;
  /** Default an in-process `MemoryStore`. */
  store?: IdempotencyStore;
  /** The request header that carries the key. Default `idempotency-key`. */
  header?: string;
  /** The token the step returns its value under. It must match your `@Step({ provides })`. Default `idempotency`. */
  provides?: string;
}

/** What a step's `run()` receives from core: the request seeds. */
export interface IdempotencyContext {
  req?: { method?: string; url?: string };
  body?: unknown;
  headers?: Readonly<Record<string, string | string[] | undefined>>;
}

/** What handlers receive: wrap the write in it. With no key on the request it just runs `fn`. */
export type Idempotent = <T>(fn: () => T | Promise<T>) => Promise<T>;

/** What `idempotencyStep()` returns: extend it, and override any method. */
export interface IdempotencyStep {
  /** The key, or `undefined` to run without one. Override to scope keys per user or tenant. */
  key(ctx: IdempotencyContext): string | undefined;
  /** What a retry must match: method, path and body. Override to compare less, or more. */
  fingerprint(ctx: IdempotencyContext): string | Promise<string>;
  run(ctx: IdempotencyContext): Record<string, Idempotent>;
}

const MAX_KEY = 255;

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Claims `key` in `store` and runs `fn` once, or answers from what the store already holds. */
async function claim<T>(
  store: IdempotencyStore,
  { key, fingerprint, ttlMs, header }: { key: string; fingerprint: string; ttlMs: number; header: string },
  fn: () => T | Promise<T>,
): Promise<T> {
  const existing = await store.begin(key, fingerprint, ttlMs);
  if (existing && existing.fingerprint !== fingerprint)
    throw new IdempotencyError(422, `${header} was already used for a different request`);
  if (existing?.state === 'pending')
    throw new IdempotencyError(409, `a request with this ${header} is still in progress`);
  if (existing) return existing.value as T;

  try {
    const value = await fn();
    await store.finish(key, value, ttlMs);

    return value;
  } catch (error) {
    await store.abort(key);
    throw error;
  }
}

/**
 * A step base class for the `Idempotency-Key` header, so a client that retries a write after a
 * timeout gets the first result instead of a second order.
 *
 * A first call with a key runs and stores its result; a retry with the same key and the same request
 * gets that result without running. A retry that arrives while the first is still running gets 409; a
 * key reused for a different request gets 422. A call that throws stores nothing, so it can be
 * retried. Only the handler's return value is stored, not the response: wrap what must not run twice.
 *
 * @example
 * ⁣@Step({ provides: 'idempotency', needs: ['req'] })
 * export class Idempotency extends idempotencyStep({ ttlMs: 86_400_000 }) {}
 *
 * @example <caption>In a handler.</caption>
 * ⁣@Post('/orders')
 * create(@needs('idempotency') once: Idempotent, @needs('body') body: NewOrder) {
 *   return once(() => orders.create(body));
 * }
 */
export function idempotencyStep(options: IdempotencyOptions = {}): new () => IdempotencyStep {
  const provides = options.provides ?? 'idempotency';
  const header = (options.header ?? 'idempotency-key').toLowerCase();
  const ttlMs = options.ttlMs ?? 86_400_000;
  const store = options.store ?? new MemoryStore();

  return class implements IdempotencyStep {
    key(ctx: IdempotencyContext): string | undefined {
      const value = ctx.headers?.[header];
      const key = Array.isArray(value) ? value[0] : value;
      if (key === undefined || key === '') return undefined;
      if (key.length > MAX_KEY) throw new IdempotencyError(400, `${header} is longer than ${MAX_KEY} characters`);

      return key;
    }

    fingerprint(ctx: IdempotencyContext): Promise<string> {
      return sha256(JSON.stringify([ctx.req?.method, ctx.req?.url, ctx.body ?? null]));
    }

    run(ctx: IdempotencyContext): Record<string, Idempotent> {
      const once: Idempotent = async (fn) => {
        const key = this.key(ctx);
        if (key === undefined) return fn();

        const fingerprint = await this.fingerprint(ctx);
        return claim(store, { key, fingerprint, ttlMs, header }, fn);
      };

      return { [provides]: once };
    }
  };
}

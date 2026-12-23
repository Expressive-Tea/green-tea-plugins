import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp, Module, needs, Post, Route, Step } from '@green-tea/core';

import {
  IdempotencyError,
  idempotencyStep,
  MemoryStore,
  type IdempotencyContext,
  type Idempotent,
} from '../src/index.ts';

/** An app whose `POST /orders` creates an order through `once`, counting how often it really ran. */
function ordersApp(Base: new () => object, work: (n: number) => Promise<unknown> | unknown = (n) => ({ order: n })) {
  let runs = 0;

  @Step({ provides: 'idempotency', needs: ['req'] })
  class Idempotency extends (Base as new () => { run(ctx: unknown): Record<string, Idempotent> }) {}

  @Route('/')
  class Orders {
    @Post('/orders')
    create(@needs('idempotency') once: Idempotent) {
      return once(() => work(++runs));
    }
  }

  @Module({ mountpoint: '/', controllers: [Orders], steps: [Idempotency] })
  class App {}

  const app = createApp({ modules: [App] });
  const post = (key?: string, body: unknown = { item: 'tea' }) =>
    app.fetch(
      new Request('http://localhost/orders', {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {}) },
        body: JSON.stringify(body),
      }),
    );

  return { post, runs: () => runs };
}

test('a retry with the same key gets the first result without running again', async () => {
  const { post, runs } = ordersApp(idempotencyStep());

  assert.deepEqual(await (await post('k1')).json(), { order: 1 });
  assert.deepEqual(await (await post('k1')).json(), { order: 1 });
  assert.equal(runs(), 1);
});

test('without a key every call runs', async () => {
  const { post, runs } = ordersApp(idempotencyStep());

  await post();
  await post();
  assert.equal(runs(), 2);
});

test('different keys run separately', async () => {
  const { post, runs } = ordersApp(idempotencyStep());

  assert.deepEqual(await (await post('a')).json(), { order: 1 });
  assert.deepEqual(await (await post('b')).json(), { order: 2 });
  assert.equal(runs(), 2);
});

test('a key reused for a different body gets 422', async () => {
  const { post } = ordersApp(idempotencyStep());

  await post('k', { item: 'tea' });
  const res = await post('k', { item: 'coffee' });
  assert.equal(res.status, 422);
  assert.match(((await res.json()) as { message: string }).message, /different request/);
});

test('a duplicate that arrives while the first still runs gets 409', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  const { post, runs } = ordersApp(idempotencyStep(), async (n) => {
    await gate;
    return { order: n };
  });

  const first = post('k');
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await post('k');
  assert.equal(second.status, 409);

  release();
  assert.deepEqual(await (await first).json(), { order: 1 });
  assert.equal(runs(), 1);
});

test('a call that throws stores nothing, so a retry runs again', async () => {
  const { post, runs } = ordersApp(idempotencyStep(), (n) => {
    if (n === 1) throw new Error('payment provider down');
    return { order: n };
  });

  assert.equal((await post('k')).status, 500);
  assert.deepEqual(await (await post('k')).json(), { order: 2 });
  assert.equal(runs(), 2);
});

test('a key longer than 255 characters gets 400', async () => {
  const { post, runs } = ordersApp(idempotencyStep());

  assert.equal((await post('x'.repeat(256))).status, 400);
  assert.equal(runs(), 0);
});

test('an expired result runs again', async () => {
  const { post, runs } = ordersApp(idempotencyStep({ ttlMs: 20 }));

  await post('k');
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.deepEqual(await (await post('k')).json(), { order: 2 });
  assert.equal(runs(), 2);
});

test('a subclass can override key() to scope keys per tenant', async () => {
  class PerTenant extends idempotencyStep() {
    override key(ctx: IdempotencyContext) {
      const key = super.key(ctx);
      return key && `${String(ctx.headers?.['x-tenant'] ?? 'none')}:${key}`;
    }
  }
  const { post, runs } = ordersApp(PerTenant);

  await post('k');
  await post('k');
  assert.equal(runs(), 1);
});

test('the header name is configurable', async () => {
  const { post, runs } = ordersApp(idempotencyStep({ header: 'X-Request-Key' }));

  await post('k');
  await post('k');
  assert.equal(runs(), 2, 'idempotency-key is not the configured header');
});

test('MemoryStore sweeps expired keys when a key is claimed', async () => {
  const store = new MemoryStore();
  store.begin('old', 'f', 10);
  await new Promise((resolve) => setTimeout(resolve, 20));
  store.begin('new', 'f', 10);
  assert.equal(store.size, 1);
});

test("IdempotencyError carries core's error brand", () => {
  const error = new IdempotencyError(409, 'busy');
  assert.equal((error as unknown as Record<symbol, unknown>)[Symbol.for('green-tea.http-error')], true);
  assert.deepEqual(error.body, { message: 'busy', status: 409 });
});

import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp, Get, Module, Route, Step, Transformer, needs } from '@green-tea/core';
import type { App } from '@green-tea/core';

import { Metrics } from '../src/collector.ts';
import { metrics, prometheus } from '../src/index.ts';
import { renderMesh, type MeshEvent } from '../src/mesh.ts';

const A = 'ws://10.0.0.1:4000/__mesh__/control';
const B = 'ws://10.0.0.2:4000/__mesh__/control';
const feed = (m: Metrics, event: MeshEvent, payload: object) => m.mesh.observe(event, payload as never);

test('counts teacup RPCs per member, name and outcome, and sums their latency', () => {
  const m = new Metrics();
  feed(m, 'mesh:rpc', { name: 'auth', url: A, durationMs: 4 });
  feed(m, 'mesh:rpc', { name: 'auth', url: A, durationMs: 6 });
  feed(m, 'mesh:rpc:error', { name: 'auth', url: B, status: 504, durationMs: 100 });

  const { rpc, duration } = m.snapshot().mesh;
  assert.deepEqual(
    rpc.map((r) => [r.side, r.peer, r.name, r.outcome, r.value]),
    [
      ['teacup', A, 'auth', 'ok', 2],
      ['teacup', B, 'auth', '504', 1],
    ],
  );
  assert.deepEqual(
    duration.find((d) => d.peer === A),
    { peer: A, name: 'auth', sum: 0.01, count: 2 },
  );
});

test('counts teapot-side failures by teacup identity, without a latency series', () => {
  const m = new Metrics();
  feed(m, 'mesh:rpc:error', { name: 'billing', scope: 'shop', status: 503, durationMs: 1 });
  feed(m, 'mesh:rpc:error', { name: 'billing', status: 499 });

  const { rpc, duration } = m.snapshot().mesh;
  assert.deepEqual(
    rpc.map((r) => [r.side, r.peer, r.outcome]),
    [
      ['teapot', 'shop', '503'],
      ['teapot', 'shared', '499'],
    ],
  );
  assert.equal(duration.length, 0);
});

test('tracks links, connected teacups, degraded tokens, boot retries and route changes', () => {
  const m = new Metrics();
  feed(m, 'mesh:connect', { name: A, url: A });
  feed(m, 'mesh:connect', { name: B, url: B });
  feed(m, 'mesh:disconnect', { name: B, url: B });
  feed(m, 'mesh:connect', { name: 'teapot', scope: 'shop' });
  feed(m, 'mesh:connect', { name: 'teapot', scope: 'shop' });
  feed(m, 'mesh:disconnect', { name: 'teapot', scope: 'shop' });
  feed(m, 'mesh:connect', { name: 'teapot' });
  feed(m, 'mesh:degraded', { name: 'shipment' });
  feed(m, 'mesh:degraded', { name: 'tax' });
  feed(m, 'mesh:restored', { name: 'tax' });
  feed(m, 'mesh:boot:retry', { name: 'attempt 1' });
  feed(m, 'mesh:routes', { name: A, url: A, added: [], removed: [] });

  const s = m.snapshot().mesh;
  assert.deepEqual(s.links, { [A]: 1, [B]: 0 });
  assert.deepEqual(s.teacups, { shop: 1, shared: 1 });
  assert.deepEqual(s.degraded, { shipment: 1, tax: 0 });
  assert.equal(s.bootRetries, 1);
  assert.deepEqual(s.routeChanges, { [A]: 1 });
});

test('an app without mesh scrapes exactly as before: no mesh series at all', () => {
  const m = new Metrics();
  m.observeEnd({ name: '/x', route: '/x', method: 'GET', status: 200, durationMs: 1 } as never);
  assert.equal(renderMesh(m.snapshot().mesh), '');
  assert.ok(!m.render().includes('green_tea_mesh'));
});

test('renders the mesh series in the text format, with label values escaped', () => {
  const m = new Metrics();
  feed(m, 'mesh:rpc', { name: 'GET /a/"q"', url: A, durationMs: 2 });
  feed(m, 'mesh:connect', { name: A, url: A });
  const text = m.render();

  assert.match(text, /# TYPE green_tea_mesh_rpc_total counter/);
  assert.ok(text.includes(`green_tea_mesh_rpc_total{side="teacup",peer="${A}",name="GET /a/\\"q\\"",outcome="ok"} 1`));
  assert.ok(text.includes(`green_tea_mesh_rpc_duration_seconds_count{peer="${A}",name="GET /a/\\"q\\""} 1`));
  assert.ok(text.includes(`green_tea_mesh_link_up{peer="${A}"} 1`));
  assert.ok(text.includes('green_tea_mesh_boot_retries_total 0'));
});

// Against a real teapot and teacup: the plugin reads what core emits, not a payload shape guessed here.
@Step({ provides: 'auth', needs: [], export: true })
class Auth {
  run() {
    return { auth: { ok: true } };
  }
}
@Route('/ops')
class ScrapeCtl {
  @Get('/metrics')
  @Transformer(prometheus)
  scrape(@needs('metrics') collector: Metrics) {
    return collector.render();
  }
}
@Module({ mountpoint: '/api', steps: [Auth], controllers: [ScrapeCtl] })
class TeapotModule {}
@Route('/local')
class LocalCtl {
  @Get('/who')
  who(@needs('auth') auth: unknown) {
    return { auth };
  }
}
@Module({ mountpoint: '/api', controllers: [LocalCtl, ScrapeCtl] })
class TeacupModule {}

const quiet = { debug() {}, info() {}, warn() {}, error() {} };
const scrape = async (app: App) => (await app.fetch(new Request('http://x/api/ops/metrics'))).text();

test('a real mesh: the teacup sees its link up, the teapot counts the teacup', async () => {
  const teapot = createApp({
    modules: [TeapotModule],
    experimental: true,
    logger: quiet,
    plugins: [metrics()],
    mesh: { secret: 's' },
  });
  const server = await teapot.listen(0);
  const url = `ws://127.0.0.1:${(server.address() as { port: number }).port}/__mesh__/control`;
  const teacup = createApp({
    modules: [TeacupModule],
    experimental: true,
    logger: quiet,
    plugins: [metrics()],
    mesh: { teapots: [{ url, secret: 's' }] },
  });

  try {
    assert.equal((await teacup.fetch(new Request('http://x/api/local/who'))).status, 200);
    assert.ok((await scrape(teacup)).includes(`green_tea_mesh_link_up{peer="${url}"} 1`));
    assert.ok((await scrape(teapot)).includes('green_tea_mesh_teacups{identity="shared"} 1'));
  } finally {
    await teacup.close();
    await teapot.close();
    server.close();
  }
});

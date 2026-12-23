import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp, Get, Module, needs, Route, Step } from '@green-tea/core';
import { SpanKind, SpanStatusCode } from '@opentelemetry/api';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';

import { otel, Tracing } from '../src/index.ts';

function recorder() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

  return { tracer: provider.getTracer('test'), spans: () => exporter.getFinishedSpans() };
}

/** `GET /shop/orders/:id`, behind a step `user` that throws when the id is `boom`. */
function shopApp(tracer: ReturnType<typeof recorder>['tracer']) {
  @Step({ provides: 'user', needs: ['req', 'params'] })
  class User {
    run(ctx: { params: { id: string } }) {
      if (ctx.params.id === 'boom') throw new Error('user lookup failed');
      return { user: 'ada' };
    }
  }

  @Route('/orders')
  class Orders {
    @Get('/:id')
    get(@needs('user') user: string) {
      return { user };
    }
  }

  @Module({ mountpoint: '/shop', controllers: [Orders], steps: [User] })
  class Shop {}

  return createApp({ modules: [Shop], plugins: [otel({ tracer })] });
}

const PARENT = '00-0af7651916cd43dd8448eb211c80319c-b7ad6b7169203331-01';

test('a request becomes a server span named for its route, with a child span per step', async () => {
  const { tracer, spans } = recorder();
  const res = await shopApp(tracer).fetch(new Request('http://localhost/shop/orders/1'));
  assert.equal(res.status, 200);

  const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
  const step = spans().find((span) => span.name === 'step user')!;
  assert.equal(request.name, 'GET /shop/orders/:id');
  assert.equal(request.attributes['http.route'], '/shop/orders/:id');
  assert.equal(request.attributes['http.response.status_code'], 200);
  assert.equal(step.parentSpanContext?.spanId, request.spanContext().spanId);
  assert.equal(step.spanContext().traceId, request.spanContext().traceId);
});

test("a traceparent joins the caller's trace", async () => {
  const { tracer, spans } = recorder();
  await shopApp(tracer).fetch(new Request('http://localhost/shop/orders/1', { headers: { traceparent: PARENT } }));

  const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
  assert.equal(request.spanContext().traceId, '0af7651916cd43dd8448eb211c80319c');
  assert.equal(request.parentSpanContext?.spanId, 'b7ad6b7169203331');
});

test('a malformed traceparent starts a new trace', async () => {
  const { tracer, spans } = recorder();
  await shopApp(tracer).fetch(new Request('http://localhost/shop/orders/1', { headers: { traceparent: 'garbage' } }));

  const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
  assert.equal(request.parentSpanContext, undefined);
});

test('a step that throws marks its span and the request span as errors', async () => {
  const { tracer, spans } = recorder();
  const res = await shopApp(tracer).fetch(new Request('http://localhost/shop/orders/boom'));
  assert.equal(res.status, 500);

  const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
  const step = spans().find((span) => span.name === 'step user')!;
  assert.equal(step.status.code, SpanStatusCode.ERROR);
  assert.equal(step.events[0]?.name, 'exception');
  assert.equal(request.status.code, SpanStatusCode.ERROR);
  assert.equal(request.attributes['http.response.status_code'], 500);
});

test('an unmatched request keeps the bare method as its name', async () => {
  const { tracer, spans } = recorder();
  await shopApp(tracer).fetch(new Request('http://localhost/nowhere/at/all'));

  const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
  assert.equal(request.name, 'GET');
  assert.equal(request.attributes['http.route'], undefined);
});

test('a mesh call is a client span under its request, and a failed one is an error', () => {
  const { tracer, spans } = recorder();
  const tracing = new Tracing(tracer);
  const url = 'ws://10.0.0.1:4000/__mesh__/control';

  tracing.observe('request:start', { name: '/checkout', method: 'POST', requestId: 'r1' });
  tracing.observe('mesh:rpc', { name: 'tax', url, durationMs: 12, requestId: 'r1' });
  tracing.observe('mesh:rpc:error', { name: 'shipping', url, status: 504, requestId: 'r1' });
  tracing.observe('request:end', {
    name: '/checkout',
    route: '/checkout',
    method: 'POST',
    status: 200,
    requestId: 'r1',
  });

  const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
  const [tax, shipping] = spans().filter((span) => span.kind === SpanKind.CLIENT);
  assert.equal(tax!.name, 'mesh tax');
  assert.equal(tax!.parentSpanContext?.spanId, request.spanContext().spanId);
  assert.equal(tax!.attributes['server.address'], url);
  assert.equal(shipping!.status.code, SpanStatusCode.ERROR);
  assert.equal(shipping!.attributes['http.response.status_code'], 504);
  assert.equal(tracing.open, 0);
});

test('every span is closed once its request ends', async () => {
  const { tracer } = recorder();
  const tracing = new Tracing(tracer);
  tracing.observe('request:start', { name: '/a', method: 'GET', requestId: 'r1' });
  tracing.observe('request:step:enter', { name: 'user', requestId: 'r1' });
  tracing.observe('request:step:leave', { name: 'user', requestId: 'r1' });
  tracing.observe('request:end', { name: '/a', route: '/a', status: 200, requestId: 'r1' });
  assert.equal(tracing.open, 0);
});

test('with no SDK registered the plugin is a no-op', async () => {
  @Route('/')
  class Ping {
    @Get('/ping')
    ping() {
      return 'pong';
    }
  }
  @Module({ mountpoint: '/', controllers: [Ping] })
  class App {}

  const res = await createApp({ modules: [App], plugins: [otel()] }).fetch(new Request('http://localhost/ping'));
  assert.equal(res.status, 200);
});

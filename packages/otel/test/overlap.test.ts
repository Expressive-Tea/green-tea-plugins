import { strict as assert } from 'node:assert';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { createApp, Get, HttpError, Module, needs, Route, Step } from '@green-tea/core';
import { SpanKind } from '@opentelemetry/api';
import { BasicTracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace-base';

import { otel } from '../src/index.ts';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const quiet = { debug() {}, info() {}, warn() {}, error() {} };

function recorder() {
  const exporter = new InMemorySpanExporter();
  const provider = new BasicTracerProvider({ spanProcessors: [new SimpleSpanProcessor(exporter)] });

  return { tracer: provider.getTracer('test'), spans: () => exporter.getFinishedSpans() };
}

const ms = ([seconds, nanos]: [number, number]) => seconds * 1000 + nanos / 1e6;

test('steps that overlap get their own spans, each under its own request', async () => {
  @Step({ provides: 'a', needs: [] })
  class A {
    async run() {
      await wait(40);
      return { a: 1 };
    }
  }

  @Step({ provides: 'b', needs: [] })
  class B {
    async run() {
      await wait(5);
      return { b: 1 };
    }
  }

  @Route('/')
  class R {
    @Get('/')
    get(@needs('a') a: number, @needs('b') b: number) {
      return { a, b };
    }
  }

  @Module({ mountpoint: '/', controllers: [R], steps: [A, B] })
  class M {}

  const { tracer, spans } = recorder();
  const app = createApp({ modules: [M], plugins: [otel({ tracer })], logger: quiet });
  await Promise.all([1, 2, 3].map(() => app.fetch(new Request('http://localhost/'))));

  const requests = spans().filter((span) => span.kind === SpanKind.SERVER);
  assert.equal(requests.length, 3);

  for (const request of requests) {
    const steps = spans().filter((span) => span.parentSpanContext?.spanId === request.spanContext().spanId);
    assert.deepEqual(steps.map((span) => span.name).sort(), ['step a', 'step b']);
    const b = steps.find((span) => span.name === 'step b')!;
    assert.ok(ms(b.duration) < 35, `step b took ${ms(b.duration)} ms: it was charged for step a`);
  }
});

test('a remote step still running when its request fails stays in the trace', async () => {
  @Step({ provides: 'remote', needs: [], export: true })
  class Remote {
    async run() {
      await wait(40);
      return { remote: 1 };
    }
  }

  @Module({ mountpoint: '/', steps: [Remote] })
  class Teapot {}

  @Step({ provides: 'local', needs: [] })
  class Local {
    async run(): Promise<never> {
      await wait(5);
      throw new HttpError(409, 'taken');
    }
  }

  @Route('/')
  class R {
    @Get('/')
    get(@needs('remote') remote: number, @needs('local') local: number) {
      return { remote, local };
    }
  }

  @Module({ mountpoint: '/', controllers: [R], steps: [Local] })
  class Teacup {}

  const { tracer, spans } = recorder();
  const teapot = createApp({ modules: [Teapot], experimental: true, mesh: { secret: 's' }, logger: quiet });
  const server = await teapot.listen(0);
  const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/__mesh__/control`;
  const app = createApp({
    modules: [Teacup],
    plugins: [otel({ tracer })],
    experimental: true,
    mesh: { teapots: [{ url, secret: 's' }] },
    logger: quiet,
  });

  try {
    await app.ready();
    const res = await app.fetch(new Request('http://localhost/'));
    assert.equal(res.status, 409);
    await wait(100);

    const request = spans().find((span) => span.kind === SpanKind.SERVER)!;
    const names = spans().map((span) => span.name);
    assert.deepEqual([...names].sort(), ['GET /', 'mesh remote', 'step local', 'step remote']);
    for (const span of spans())
      assert.equal(span.spanContext().traceId, request.spanContext().traceId, `${span.name} left the trace`);
  } finally {
    await app.close();
    await teapot.close();
    server.close();
  }
});

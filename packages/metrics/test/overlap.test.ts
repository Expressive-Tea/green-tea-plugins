import { strict as assert } from 'node:assert';
import { test } from 'node:test';

import { createApp, Get, HttpError, Module, needs, Route, Step } from '@green-tea/core';

import { metrics, type Metrics } from '../src/index.ts';

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

test('a request whose overlapping steps both fail counts as one request and one error', async () => {
  @Step({ provides: 'a', needs: [] })
  class A {
    async run(): Promise<never> {
      await wait(5);
      throw new HttpError(409, 'first');
    }
  }

  @Step({ provides: 'b', needs: [] })
  class B {
    async run(): Promise<never> {
      await wait(15);
      throw new HttpError(500, 'second');
    }
  }

  @Route('/')
  class R {
    @Get('/both')
    both(@needs('a') a: number, @needs('b') b: number) {
      return { a, b };
    }

    @Get('/metrics')
    scrape(@needs('metrics') collector: Metrics) {
      return { text: collector.render() };
    }
  }

  @Module({ mountpoint: '/', controllers: [R], steps: [A, B] })
  class M {}

  const app = createApp({
    modules: [M],
    plugins: [metrics()],
    logger: { debug() {}, info() {}, warn() {}, error() {} },
  });
  assert.equal((await app.fetch(new Request('http://localhost/both'))).status, 409);
  await wait(40);

  const { text } = (await (await app.fetch(new Request('http://localhost/metrics'))).json()) as { text: string };
  assert.match(text, /green_tea_requests_total\{route="\/both",method="GET",status="409"\} 1\n/);
  assert.match(text, /green_tea_request_errors_total\{route="\/both",method="GET"\} 1\n/);
  assert.doesNotMatch(text, /route="\/both"[^\n]*status="500"/);
});

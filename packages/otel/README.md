<p align="center">
  <img src="https://raw.githubusercontent.com/Expressive-Tea/green-tea/main/assets/logo.png" width="96" alt="Green Tea" />
</p>

<h1 align="center">@green-tea/otel</h1>

<p align="center"><b>The graph, as traces.</b></p>

<p align="center">
  A span per request, a child span per step, a client span per mesh call,<br />
  joined to the caller's trace by its <code>traceparent</code>.
</p>

---

A **plugin**: it listens to the lifecycle bus, which only a plugin can do. It imports only
`@opentelemetry/api`; your app registers the SDK and the exporter it wants. With no SDK registered,
the API is a no-op, and so is this plugin.

| Span                              | Kind   | From                                     |
| --------------------------------- | ------ | ---------------------------------------- |
| `GET /users/:id`                  | server | `request:start` … `request:end`          |
| `step user`, child of the request | —      | `request:step:enter` … `leave` / `error` |
| `mesh auth`, child of the request | client | `mesh:rpc` / `mesh:rpc:error`            |

The request span carries `http.request.method`, `http.route` (the pattern, never the concrete
path) and `http.response.status_code`. It is an error when the status is 5xx or the handler threw.
A step span records the exception it threw. A request that arrives with a W3C `traceparent` joins
that trace, and the mesh forwards it, so a teapot's spans join the teacup's trace.

## Runtimes

| Runtime        | Supported | Why not                                                                                                       |
| -------------- | --------- | ------------------------------------------------------------------------------------------------------------- |
| Node           | ✅        |                                                                                                               |
| Deno           | ✅        |                                                                                                               |
| Bun            | ✅        |                                                                                                               |
| workerd (edge) | ❌        | `@opentelemetry/api` runs there, but the repository has no workerd test harness yet, so it is untested there. |

## Install

```bash
npx jsr add @green-tea/otel
npm i @opentelemetry/api @opentelemetry/sdk-node   # or the SDK and exporter you already use
```

Or `deno add jsr:@green-tea/otel`, or `bunx jsr add @green-tea/otel`. There is no npmjs.org package.

## Usage

```ts
import { createApp } from '@green-tea/core';
import { otel } from '@green-tea/otel';

// Register your SDK first, as its docs describe (NodeSDK, a BasicTracerProvider…).
const app = createApp({ modules: [AppModule], plugins: [otel()] });
```

## Options

| Option   | Default                              | Meaning                                                                          |
| -------- | ------------------------------------ | -------------------------------------------------------------------------------- |
| `tracer` | `trace.getTracer('@green-tea/otel')` | A tracer of your own, for example from a provider you did not register globally. |
| `name`   | `'otel'`                             | The plugin's name.                                                               |

## Limits

Spans are built from events after the fact. Calls your handler makes itself, with `fetch` or a
database client, do not become children of the step span: that needs a context hook that core does
not have.
`Tracing` is exported too, for tests or an app that feeds it events from elsewhere.

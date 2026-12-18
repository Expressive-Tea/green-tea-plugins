<p align="center">
  <img src="https://raw.githubusercontent.com/Expressive-Tea/green-tea/main/assets/logo.png" width="96" alt="Green Tea" />
</p>

<h1 align="center">@green-tea/metrics</h1>

<p align="center"><b>Count the lifecycle. Render Prometheus.</b></p>

<p align="center">
  Reads the event stream green-tea already emits, so nothing in your<br />
  handlers has to know it is being measured.
</p>

---

Subscribes to green-tea's lifecycle stream and counts what happened. You expose it on a route you
own, with the transformer this package ships.

## Runtimes

| Runtime        | Supported | Why not                                                                                                                                                      |
| -------------- | --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Node           | ✅        |                                                                                                                                                              |
| Deno           | ✅        |                                                                                                                                                              |
| Bun            | ✅        |                                                                                                                                                              |
| workerd (edge) | ❌        | Counters live in one isolate, and an edge deployment has many, so a scrape reports whichever isolate answered it. Supported once the counters can be shared. |

## Install

```bash
npx jsr add @green-tea/metrics
```

Or `deno add jsr:@green-tea/metrics`, or `bunx jsr add @green-tea/metrics`. Under npm, yarn and pnpm
`jsr add` installs through `npm.jsr.io`, so the import below stays `@green-tea/metrics`.
There is no npmjs.org package — `npm i @green-tea/metrics` will not find one.

## Usage

```ts
import { createApp } from '@green-tea/core';
import { metrics } from '@green-tea/metrics';

const app = createApp({ modules: [ApiModule], plugins: [metrics()] });
```

```ts
import { prometheus, type Metrics } from '@green-tea/metrics';

@Get('/metrics')
@Transformer(prometheus)
scrape(@needs('metrics') metrics: Metrics) {
  return metrics.render();
}
```

The route is yours, so its path, its auth and whether it is exposed at all stay your decisions.

## What it counts, and what it refuses to

One failed request emits **three** lifecycle events, and a collector that counts them as three
outcomes reports one request as several. The division this package follows:

| Series                               | From             | Meaning                                                                          |
| ------------------------------------ | ---------------- | -------------------------------------------------------------------------------- |
| `green_tea_requests_total`           | `request:end`    | Every dispatched request. Terminal and universal — this is _the_ request counter |
| `green_tea_request_errors_total`     | `request:failed` | Handler code threw. **Additional** to the request above, never a second request  |
| `green_tea_request_duration_seconds` | `request:end`    | Sum and count, so an average is available without buckets                        |

Labels are `route`, `method` and `status` — never the event's `name`. `route` is the matched
_pattern_ and is bounded by your route table (`<unmatched>` when nothing matched); `name` carries the
path that arrived, which is bounded by nothing, so a scanner walking `/aaa`, `/aab`, `/aac` would
mint a label per URL. That is a memory leak with a metrics backend attached.

## Mesh

In an app with [mesh](https://expressive-tea.io/docs/guides/mesh/), the same scrape carries the mesh,
read from its `mesh:*` events. An app without mesh scrapes exactly as before: no mesh series at all.

| Series                                | Side   | Meaning                                                                                                                                |
| ------------------------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `green_tea_mesh_rpc_total`            | both   | RPCs by `side`, `peer`, `name` and `outcome` (`ok`, or the failing status: 504 timeout, 503 link down or in-flight cap, 499 cancelled) |
| `green_tea_mesh_rpc_duration_seconds` | teacup | Round trip per `peer` and `name`, answered and failed, as sum and count                                                                |
| `green_tea_mesh_link_up`              | teacup | 1 while the link to a teapot member is up, 0 once it went down                                                                         |
| `green_tea_mesh_teacups`              | teapot | Open control connections per teacup `identity` (`shared` for the one-secret form)                                                      |
| `green_tea_mesh_degraded`             | teacup | 1 while a `token` is served 503 because no connected teapot exports it                                                                 |
| `green_tea_mesh_boot_retries_total`   | teacup | Boot-time attempts to reach a teapot that failed and were retried                                                                      |
| `green_tea_mesh_route_changes_total`  | teacup | Times a member's remote routes changed after boot                                                                                      |

`peer` is a member's control url on a teacup and the teacup's identity on a teapot; `name` is a step
token or a route _pattern_. Both are bounded by configuration, not by traffic. A pool found in DNS
adds a `peer` per address it resolves, so a rolling deploy adds series as pods are replaced, like any
per-pod metric.

`grafana/mesh.json` is a dashboard for these series: links up and down, degraded tokens, connected
teacups, RPC rate and error ratio per member, mean latency per member and the slowest steps and
routes, teapot-side refusals, boot retries and route changes. Import it in Grafana and pick the
Prometheus data source.

Successful RPCs (`mesh:rpc`), and degraded and restored tokens, are reported by core releases after
26.11.0-rc.2. Against rc.2 those series stay empty, and an RPC failure on a teacup carries neither the
member url nor the status, so it is counted as `side="teapot"`, `outcome="error"`.

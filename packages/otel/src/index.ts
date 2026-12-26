import type { EventPayload, Plugin } from '@green-tea/core';
import {
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Context,
  type Span,
  type Tracer,
} from '@opentelemetry/api';

export interface OtelOptions {
  /** Default `trace.getTracer('@green-tea/otel')`, from the provider your SDK registered. */
  tracer?: Tracer;
  /** The plugin's name. Default `otel`. */
  name?: string;
}

/** The events this plugin listens to. */
export type TracedEvent =
  | 'request:start'
  | 'request:failed'
  | 'request:end'
  | 'request:step:enter'
  | 'request:step:leave'
  | 'request:step:error'
  | 'mesh:rpc'
  | 'mesh:rpc:error';

const TRACEPARENT = /^[\da-f]{2}-([\da-f]{32})-([\da-f]{16})-([\da-f]{2})$/;

/** The caller's span, from a W3C `traceparent` that core passed through verbatim. */
function parentOf(traceparent: string | undefined): Context {
  const match = traceparent && TRACEPARENT.exec(traceparent.trim().toLowerCase());
  if (!match || /^0+$/.test(match[1]!) || /^0+$/.test(match[2]!)) return ROOT_CONTEXT;

  return trace.setSpanContext(ROOT_CONTEXT, {
    traceId: match[1]!,
    spanId: match[2]!,
    traceFlags: parseInt(match[3]!, 16) & 1,
    isRemote: true,
  });
}

function fail(span: Span, error: unknown): void {
  if (error instanceof Error) span.recordException(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : undefined });
}

/**
 * Builds spans from lifecycle events. `otel()` feeds it from the bus; it is exported so a test, or an
 * app with its own event source, can feed it too.
 *
 * Spans are keyed by `requestId`, which every request event carries, and live only between a
 * request's `request:start` and its `request:end`, which core always pairs.
 */
export class Tracing {
  readonly #requests = new Map<string, Span>();
  readonly #steps = new Map<string, Span>();

  constructor(readonly tracer: Tracer) {}

  observe(event: TracedEvent, payload: EventPayload): void {
    const id = payload.requestId;
    if (id === undefined) return;

    if (event === 'request:start') return this.#start(id, payload);
    if (event === 'request:end') return this.#end(id, payload);
    if (event === 'request:failed')
      return void (this.#requests.get(id) && fail(this.#requests.get(id)!, payload.error));
    if (event === 'mesh:rpc' || event === 'mesh:rpc:error') return this.#rpc(id, event, payload);

    this.#step(id, event, payload);
  }

  /** Open spans, for tests and leak checks. */
  get open(): number {
    return this.#requests.size + this.#steps.size;
  }

  #start(id: string, payload: EventPayload): void {
    const span = this.tracer.startSpan(
      payload.method ?? 'request',
      { kind: SpanKind.SERVER, attributes: { 'http.request.method': payload.method, 'green_tea.request_id': id } },
      parentOf(payload.traceId),
    );
    this.#requests.set(id, span);
  }

  #end(id: string, payload: EventPayload): void {
    const span = this.#requests.get(id);
    if (!span) return;
    this.#requests.delete(id);

    // The route is known only now; the span was named for the method at start, as semconv asks
    // when there is no low-cardinality route yet. An unmatched request keeps the bare method.
    if (payload.route && payload.route !== '<unmatched>') {
      span.updateName(`${payload.method ?? ''} ${payload.route}`.trim());
      span.setAttribute('http.route', payload.route);
    }

    if (payload.status !== undefined) {
      span.setAttribute('http.response.status_code', payload.status);
      if (payload.status >= 500) span.setStatus({ code: SpanStatusCode.ERROR });
    }

    span.end();
  }

  #step(id: string, event: TracedEvent, payload: EventPayload): void {
    const key = `${id} ${payload.name}`;

    if (event === 'request:step:enter') {
      const parent = this.#requests.get(id);
      const ctx = parent ? trace.setSpan(ROOT_CONTEXT, parent) : ROOT_CONTEXT;
      const attributes = { 'green_tea.step': payload.name, 'green_tea.module': payload.scope };
      this.#steps.set(key, this.tracer.startSpan(`step ${payload.name}`, { attributes }, ctx));
      return;
    }

    const span = this.#steps.get(key);
    if (!span) return;
    this.#steps.delete(key);
    if (event === 'request:step:error') fail(span, payload.error);
    span.end();
  }

  #rpc(id: string, event: TracedEvent, payload: EventPayload): void {
    // Steps overlap, so a request can fail and end while a remote step still runs. That step's own span
    // is still open then, and keeps the late call in the trace.
    const parent = this.#requests.get(id) ?? this.#steps.get(`${id} ${payload.name}`);
    const ctx = parent ? trace.setSpan(ROOT_CONTEXT, parent) : parentOf(payload.traceId);
    const end = Date.now();
    const span = this.tracer.startSpan(
      `mesh ${payload.name}`,
      {
        kind: SpanKind.CLIENT,
        startTime: end - (payload.durationMs ?? 0),
        attributes: { 'green_tea.mesh.target': payload.name, 'server.address': payload.url },
      },
      ctx,
    );

    if (event === 'mesh:rpc:error') {
      if (payload.status !== undefined) span.setAttribute('http.response.status_code', payload.status);
      fail(span, payload.error ?? new Error(`mesh call failed with ${payload.status ?? 'no status'}`));
    }

    span.end(end);
  }
}

const EVENTS: TracedEvent[] = [
  'request:start',
  'request:failed',
  'request:end',
  'request:step:enter',
  'request:step:leave',
  'request:step:error',
  'mesh:rpc',
  'mesh:rpc:error',
];

/**
 * Turns the lifecycle stream into OpenTelemetry spans: a server span per request, a child span per
 * step, and a client span per mesh call. A request that arrives with a `traceparent` joins the
 * caller's trace, and the mesh forwards it, so a teapot's spans join the teacup's.
 *
 * Only `@opentelemetry/api` is imported. The app registers the SDK and exporter it wants; with none
 * registered the API is a no-op and so is this plugin. There is no `onShutdown` (rule 7): a bus
 * subscription holds nothing, and flushing the exporter belongs to the SDK the app owns.
 *
 * Spans are built from events, after the fact, so a handler's own outgoing calls do not become
 * children of the step span: that needs a context hook core does not have.
 *
 * @example
 * const app = createApp({ modules: [ApiModule], plugins: [otel()] });
 *
 * @example <caption>With a tracer of your own.</caption>
 * const app = createApp({ modules: [ApiModule], plugins: [otel({ tracer: provider.getTracer('api') })] });
 */
export function otel(options: OtelOptions = {}): Plugin {
  return {
    name: options.name ?? 'otel',
    mount({ bus }) {
      const tracing = new Tracing(options.tracer ?? trace.getTracer('@green-tea/otel'));
      // `mesh:rpc` is newer than the event union some cores in range declare; see metrics.
      for (const event of EVENTS)
        bus.on(event as Parameters<typeof bus.on>[0], (payload) => tracing.observe(event, payload));
    },
  };
}

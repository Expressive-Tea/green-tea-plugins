import type { EventPayload } from '@green-tea/core';

/**
 * Mesh series (core #109), from the `mesh:*` events alone: the plugin needs nothing from core beyond
 * the stream it already reads, so the production view of a mesh is the same scrape as the rest.
 *
 * Every label is bounded by configuration, never by traffic. `peer` is a teapot member's control url
 * on a teacup (one per configured or discovered member) or the teacup's identity on a teapot; `name`
 * is a step token or a route *pattern*, both fixed by the manifest. A pool found in DNS mints a
 * `peer` per address it has resolved, so a rolling deploy adds series as pods are replaced: the same
 * churn any per-pod metric has, and the reason a dead member's link gauge stays at 0 instead of going.
 */

/** One RPC outcome, counted. `outcome` is `ok`, or the status the call failed with. */
export interface MeshRpcSeries {
  side: 'teacup' | 'teapot';
  peer: string;
  name: string;
  outcome: string;
  value: number;
}

export interface MeshSnapshot {
  rpc: MeshRpcSeries[];
  /** Teacup side, answered and failed calls alike: seconds summed and counted per member and name. */
  duration: Array<{ peer: string; name: string; sum: number; count: number }>;
  /** Teacup side: 1 while the link to a member is up, 0 once it went down. */
  links: Record<string, number>;
  /** Teapot side: open control connections per teacup identity (`shared` for the one-secret form). */
  teacups: Record<string, number>;
  /** Tokens served 503 because no connected teapot exports them: 1 while degraded, 0 once restored. */
  degraded: Record<string, number>;
  bootRetries: number;
  /** Times a member's remote routes changed after boot, per member. */
  routeChanges: Record<string, number>;
}

/** The core events this collector reads. Three of them are newer than the core this package builds against. */
export const MESH_EVENTS = [
  'mesh:connect',
  'mesh:disconnect',
  'mesh:rpc',
  'mesh:rpc:error',
  'mesh:boot:retry',
  'mesh:routes',
  'mesh:degraded',
  'mesh:restored',
] as const;

export type MeshEvent = (typeof MESH_EVENTS)[number];

const SHARED = 'shared';

export class MeshMetrics {
  private readonly rpc = new Map<string, MeshRpcSeries>();
  private readonly duration = new Map<string, { peer: string; name: string; sum: number; count: number }>();
  private readonly links: Record<string, number> = {};
  private readonly teacups: Record<string, number> = {};
  private readonly degraded: Record<string, number> = {};
  private readonly routeChanges: Record<string, number> = {};
  private bootRetries = 0;

  observe(event: MeshEvent, p: EventPayload): void {
    switch (event) {
      case 'mesh:connect':
      case 'mesh:disconnect':
        return this.link(event === 'mesh:connect', p);
      case 'mesh:rpc':
      case 'mesh:rpc:error':
        return this.call(event === 'mesh:rpc' ? 'ok' : String(p.status ?? 'error'), p);
      case 'mesh:boot:retry':
        this.bootRetries += 1;
        return;
      case 'mesh:routes':
        if (p.url) this.routeChanges[p.url] = (this.routeChanges[p.url] ?? 0) + 1;
        return;
      case 'mesh:degraded':
      case 'mesh:restored':
        this.degraded[p.name] = event === 'mesh:degraded' ? 1 : 0;
    }
  }

  /**
   * A teapot names its side of a connection `teapot` and carries the teacup's identity in `scope`; a
   * teacup names its link by the member url (and, since core #97, carries it in `url` as well).
   */
  private link(up: boolean, p: EventPayload): void {
    if (p.name !== 'teapot') {
      this.links[p.url ?? p.name] = up ? 1 : 0;

      return;
    }

    const who = p.scope ?? SHARED;
    this.teacups[who] = Math.max(0, (this.teacups[who] ?? 0) + (up ? 1 : -1));
  }

  private call(outcome: string, p: EventPayload): void {
    const side = p.url ? 'teacup' : 'teapot';
    const peer = p.url ?? p.scope ?? SHARED;
    const key = `${side}\u0000${peer}\u0000${p.name}\u0000${outcome}`;
    const series = this.rpc.get(key) ?? { side, peer, name: p.name, outcome, value: 0 };
    series.value += 1;
    this.rpc.set(key, series);

    if (side !== 'teacup' || p.durationMs === undefined) return;
    const dkey = `${peer}\u0000${p.name}`;
    const seen = this.duration.get(dkey) ?? { peer, name: p.name, sum: 0, count: 0 };
    seen.sum += p.durationMs / 1000;
    seen.count += 1;
    this.duration.set(dkey, seen);
  }

  snapshot(): MeshSnapshot {
    return {
      rpc: [...this.rpc.values()].map((s) => ({ ...s })),
      duration: [...this.duration.values()].map((d) => ({ ...d })),
      links: { ...this.links },
      teacups: { ...this.teacups },
      degraded: { ...this.degraded },
      bootRetries: this.bootRetries,
      routeChanges: { ...this.routeChanges },
    };
  }
}

/** Escapes a label value: backslash, double quote and newline are the three the format reserves. */
const esc = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

const labels = (pairs: Record<string, string>) =>
  `{${Object.entries(pairs)
    .map(([k, v]) => `${k}="${esc(v)}"`)
    .join(',')}}`;

function gauge(lines: string[], metric: string, help: string, label: string, values: Record<string, number>): void {
  lines.push(`# HELP ${metric} ${help}`, `# TYPE ${metric} gauge`);
  for (const [k, v] of Object.entries(values)) lines.push(`${metric}${labels({ [label]: k })} ${v}`);
}

/** The mesh series in the Prometheus text format. Empty when the app has no mesh, so a scrape is unchanged. */
export function renderMesh(s: MeshSnapshot): string {
  const seen = s.rpc.length + Object.keys(s.links).length + Object.keys(s.teacups).length;
  if (!seen && !s.bootRetries && !Object.keys(s.degraded).length) return '';

  const lines = [
    '# HELP green_tea_mesh_rpc_total Mesh RPCs by side, peer, step or route, and outcome (ok, or the failing status).',
    '# TYPE green_tea_mesh_rpc_total counter',
    ...s.rpc.map(
      (r) =>
        `green_tea_mesh_rpc_total${labels({ side: r.side, peer: r.peer, name: r.name, outcome: r.outcome })} ${r.value}`,
    ),
    '# HELP green_tea_mesh_rpc_duration_seconds Teacup-side round trip of mesh RPCs, answered and failed.',
    '# TYPE green_tea_mesh_rpc_duration_seconds summary',
  ];

  for (const d of s.duration) {
    lines.push(`green_tea_mesh_rpc_duration_seconds_sum${labels({ peer: d.peer, name: d.name })} ${d.sum}`);
    lines.push(`green_tea_mesh_rpc_duration_seconds_count${labels({ peer: d.peer, name: d.name })} ${d.count}`);
  }

  gauge(lines, 'green_tea_mesh_link_up', 'Teacup side: 1 while the link to a teapot member is up.', 'peer', s.links);
  gauge(
    lines,
    'green_tea_mesh_teacups',
    'Teapot side: open control connections per teacup identity.',
    'identity',
    s.teacups,
  );
  gauge(
    lines,
    'green_tea_mesh_degraded',
    'Tokens served 503 because no connected teapot exports them.',
    'token',
    s.degraded,
  );
  lines.push(
    '# HELP green_tea_mesh_boot_retries_total Boot-time attempts to reach a teapot that failed and were retried.',
    '# TYPE green_tea_mesh_boot_retries_total counter',
    `green_tea_mesh_boot_retries_total ${s.bootRetries}`,
    "# HELP green_tea_mesh_route_changes_total Times a teapot member's remote routes changed after boot.",
    '# TYPE green_tea_mesh_route_changes_total counter',
    ...Object.entries(s.routeChanges).map(([peer, n]) => `green_tea_mesh_route_changes_total${labels({ peer })} ${n}`),
  );

  return `${lines.join('\n')}\n`;
}

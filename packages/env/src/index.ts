import type { Plugin, StandardIssue, StandardSchemaV1 } from '@green-tea/core';

/** What `env()` reads: variable name to value. `process.env`, `Deno.env.toObject()` and a workerd `env` all fit. */
export type EnvSource = Readonly<Record<string, string | undefined>>;

export interface EnvOptions<S extends StandardSchemaV1> {
  /** Any Standard Schema (zod, valibot, arktype…). Its output is what handlers receive. */
  schema: S;
  /**
   * Where the variables come from. Defaults to `Deno.env.toObject()` on Deno and `process.env` on
   * Node and Bun. workerd has neither at module scope, so pass `env` from `cloudflare:workers`.
   */
  source?: EnvSource;
  /** The token handlers ask for, and the plugin's name. Default `env`. */
  provides?: string;
}

/** The parsed configuration a schema produces: write `@needs('env') env: EnvOf<typeof schema>`. */
export type EnvOf<S extends StandardSchemaV1> = NonNullable<S['~standard']['types']>['output'];

/** A variable failed the schema. The message names each variable and why, never its value. */
export class EnvError extends Error {
  constructor(readonly issues: ReadonlyArray<StandardIssue>) {
    super(
      `${issues.length} environment variable${issues.length === 1 ? '' : 's'} failed validation:\n` +
        issues.map((issue) => `  ${pathOf(issue) || '(root)'}: ${issue.message}`).join('\n'),
    );
    this.name = 'EnvError';
  }
}

function pathOf(issue: StandardIssue): string {
  return (issue.path ?? [])
    .map((segment) =>
      String(typeof segment === 'object' && segment !== null && 'key' in segment ? segment.key : segment),
    )
    .join('.');
}

interface RuntimeGlobals {
  Deno?: { env: { toObject(): Record<string, string> } };
  process?: { env: EnvSource };
}

function defaultSource(): EnvSource {
  const globals = globalThis as RuntimeGlobals;
  if (globals.Deno) return globals.Deno.env.toObject();
  if (globals.process?.env) return globals.process.env;

  throw new Error(
    'env: this runtime has no process.env or Deno.env. Pass the variables as `source` ' +
      "(on workerd: import { env } from 'cloudflare:workers').",
  );
}

/**
 * Validates the environment once, while providers boot, and publishes the parsed result.
 *
 * Invalid configuration fails `app.boot()` and `listen()` with every failing variable listed, so a
 * missing `DATABASE_URL` is a deploy that never starts rather than a request that fails an hour
 * later. The error names variables and the schema's reasons only: a value is never echoed, because
 * the value that failed is often the secret someone pasted into the wrong variable.
 *
 * @example
 * const schema = z.object({ PORT: z.coerce.number().default(3000), DATABASE_URL: z.url() });
 * const app = createApp({ modules: [AppModule], plugins: [env({ schema })] });
 *
 * @example <caption>In a handler.</caption>
 * ⁣@Get('/health')
 * health(@needs('env') config: EnvOf<typeof schema>) {
 *   return { port: config.PORT };
 * }
 */
export function env<S extends StandardSchemaV1>(options: EnvOptions<S>): Plugin {
  const provides = options.provides ?? 'env';

  return {
    name: provides,
    mount({ scope }) {
      scope.add({
        kind: 'provider',
        name: provides,
        needs: [],
        provides: [provides],
        run: async () => {
          // A copy: the schema sees a plain object, and nothing it does reaches the real environment.
          const result = await options.schema['~standard'].validate({ ...(options.source ?? defaultSource()) });
          if (result.issues) throw new EnvError(result.issues);

          return { [provides]: result.value };
        },
      });
    },
  };
}

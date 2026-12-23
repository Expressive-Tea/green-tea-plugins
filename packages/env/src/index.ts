import type { StandardIssue, StandardSchemaV1 } from '@green-tea/core';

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
  /**
   * The token the provider returns its value under. It must match the `provides` of your
   * `@Provider`; core fails boot naming both if they differ. Default `env`.
   */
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

/** What `envProvider()` returns: extend it, and override either method. */
export interface EnvProvider<S extends StandardSchemaV1> {
  /** The variables to validate. Override to read them from somewhere else, such as a secrets manager. */
  source(): EnvSource | Promise<EnvSource>;
  /** Validates a copy of `source()` and returns `{ [provides]: parsed }`, or throws `EnvError`. */
  provide(): Promise<Record<string, EnvOf<S>>>;
}

/**
 * A provider base class that validates the environment once, while providers boot, and publishes
 * the parsed result.
 *
 * The package applies no decorator: you decorate the subclass in your own module, so the token, the
 * module it lives in and any override are yours. Invalid configuration fails `app.boot()` and
 * `listen()` with every failing variable listed, so a missing `DATABASE_URL` is a deploy that never
 * starts rather than a request that fails an hour later. The error names variables and the schema's
 * reasons only: a value is never echoed, because the value that failed is often the secret someone
 * pasted into the wrong variable.
 *
 * @example
 * const schema = z.object({ PORT: z.coerce.number().default(3000), DATABASE_URL: z.url() });
 *
 * ⁣@Provider({ provides: 'env' })
 * export class Config extends envProvider({ schema }) {}
 *
 * ⁣@Module({ mountpoint: '/', providers: [Config], controllers: [Health] })
 * export class AppModule {}
 *
 * @example <caption>In a handler.</caption>
 * ⁣@Get('/health')
 * health(@needs('env') config: EnvOf<typeof schema>) {
 *   return { port: config.PORT };
 * }
 */
export function envProvider<S extends StandardSchemaV1>(options: EnvOptions<S>): new () => EnvProvider<S> {
  const provides = options.provides ?? 'env';

  return class implements EnvProvider<S> {
    source(): EnvSource | Promise<EnvSource> {
      return options.source ?? defaultSource();
    }

    async provide(): Promise<Record<string, EnvOf<S>>> {
      // A copy: the schema sees a plain object, and nothing it does reaches the real environment.
      const result = await options.schema['~standard'].validate({ ...(await this.source()) });
      if (result.issues) throw new EnvError(result.issues);

      return { [provides]: result.value as EnvOf<S> };
    }
  };
}

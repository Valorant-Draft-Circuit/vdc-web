/**
 * Telemetry settings from the standard OTEL_* variables. No dependencies, so
 * instrumentation.ts can check them without loading the SDK.
 */
type Env = Record<string, string | undefined>;

/** On only with an OTLP endpoint, and not when OTEL_SDK_DISABLED=true. */
export function telemetryConfigured(env: Env = process.env): boolean {
  return Boolean(env.OTEL_EXPORTER_OTLP_ENDPOINT) && !/^true$/i.test(env.OTEL_SDK_DISABLED ?? "");
}

function resourceAttribute(env: Env, key: string): string | undefined {
  for (const pair of (env.OTEL_RESOURCE_ATTRIBUTES ?? "").split(",")) {
    const separator = pair.indexOf("=");
    if (separator > 0 && pair.slice(0, separator).trim() === key) {
      return decodeURIComponent(pair.slice(separator + 1).trim());
    }
  }
  return undefined;
}

export function serviceName(env: Env = process.env): string {
  return env.OTEL_SERVICE_NAME || resourceAttribute(env, "service.name") || "vdc-web";
}

/** dev unless OTEL_RESOURCE_ATTRIBUTES says otherwise, so a stray local run never shows up as prod. */
export function deploymentEnvironment(env: Env = process.env): string {
  return resourceAttribute(env, "deployment.environment.name") || "dev";
}

/** The build's commit, 7 characters like `git log --oneline`. */
export function serviceVersion(env: Env = process.env): string | undefined {
  return env.GIT_SHA ? env.GIT_SHA.slice(0, 7) : undefined;
}

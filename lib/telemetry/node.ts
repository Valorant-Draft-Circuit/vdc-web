import { DiagLogLevel, context, diag, logs, metrics, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { CompositePropagator, W3CBaggagePropagator, W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPLogExporter } from "@opentelemetry/exporter-logs-otlp-proto";
import { OTLPMetricExporter } from "@opentelemetry/exporter-metrics-otlp-proto";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-proto";
import { registerInstrumentations } from "@opentelemetry/instrumentation";
import { RuntimeNodeInstrumentation } from "@opentelemetry/instrumentation-runtime-node";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import {
  defaultResource,
  detectResources,
  envDetector,
  processDetector,
  resourceFromAttributes,
} from "@opentelemetry/resources";
import { BatchLogRecordProcessor, LoggerProvider } from "@opentelemetry/sdk-logs";
import { MeterProvider, PeriodicExportingMetricReader } from "@opentelemetry/sdk-metrics";
import { BatchSpanProcessor, TracerProvider } from "@opentelemetry/sdk-trace";
import { PrismaInstrumentation } from "@prisma/instrumentation";
import { hostname } from "node:os";
import { SCOPE, getMeter } from "./api";
import { CfRayPropagator } from "./cloudflare";
import { deploymentEnvironment, serviceName, serviceVersion } from "./config";
import { installConsoleBridge } from "./consoleBridge";
import { registerMemoryMetrics } from "./memoryMetrics";
import { redactSecrets } from "./redact";
import { clientSpanName } from "./routes";
import { createRequestSampler } from "./sampler";
import { RequestSpanProcessor } from "./spanProcessor";

/**
 * OpenTelemetry for the web server: traces, logs and metrics over OTLP to
 * vdc-observability (Grafana). instrumentation.ts calls startTelemetry() in
 * the Node.js runtime, outside `next build`, and only when
 * OTEL_EXPORTER_OTLP_ENDPOINT is set; otherwise this module is never loaded.
 */

// Semantic-convention buckets for http.server.request.duration, in seconds
const REQUEST_DURATION_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];
// Share of image optimizer requests that keep their trace
const IMAGE_SAMPLE_RATIO = 0.1;
const SHUTDOWN_TIMEOUT_MS = 5_000;

const state = globalThis as unknown as { vdcTelemetryStarted?: boolean };

function ownHosts(): Set<string> {
  const hosts = new Set<string>();
  const url = process.env.MEILISEARCH_URL ?? process.env.NEXT_PUBLIC_MEILISEARCH_URL;
  try {
    if (url) hosts.add(new URL(url).hostname);
  } catch {
    // an invalid URL fails loudly in the Meilisearch client instead
  }
  return hosts;
}

export async function startTelemetry(): Promise<void> {
  if (state.vdcTelemetryStarted) return;
  state.vdcTelemetryStarted = true;

  // Exporter errors go straight to the console, never back into the log exporter
  const original = { info: console.info, warn: console.warn, error: console.error };
  diag.setLogger(
    {
      error: (...args) => original.error("[otel]", ...args),
      warn: (...args) => original.warn("[otel]", ...args),
      info: () => {},
      debug: () => {},
      verbose: () => {},
    },
    DiagLogLevel.WARN,
  );

  const name = serviceName();
  const environment = deploymentEnvironment();
  const version = serviceVersion();
  const resource = defaultResource()
    .merge(detectResources({ detectors: [processDetector, envDetector] }))
    .merge(
      resourceFromAttributes({
        "service.name": name,
        "deployment.environment.name": environment,
        // the container, so restarts and redeploys are visible
        "host.name": hostname(),
        ...(version && { "service.version": version }),
      }),
    );

  const meterProvider = new MeterProvider({
    resource,
    readers: [
      new PeriodicExportingMetricReader({ exporter: new OTLPMetricExporter(), exportIntervalMillis: 30_000 }),
    ],
  });
  metrics.setGlobalMeterProvider(meterProvider);
  const meter = getMeter();

  const requestDuration = meter.createHistogram("http.server.request.duration", {
    unit: "s",
    description: "Duration of HTTP requests, every request including untraced static files",
    advice: { explicitBucketBoundaries: REQUEST_DURATION_BUCKETS },
  });

  const tracerProvider = new TracerProvider({
    resource,
    sampler: createRequestSampler({ imageSampleRatio: IMAGE_SAMPLE_RATIO }),
    spanProcessors: [
      new RequestSpanProcessor((seconds, attributes) => requestDuration.record(seconds, attributes)),
      new BatchSpanProcessor({ exporter: new OTLPTraceExporter() }),
    ],
  });
  trace.setGlobalTracerProvider(tracerProvider);
  // AsyncLocalStorage carries the active span through awaits, which ties log lines to their request.
  // traceparent goes out on fetch calls; cf-ray is only read, for cloudflare.ray_id on request spans.
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(
    new CompositePropagator({
      propagators: [new W3CTraceContextPropagator(), new W3CBaggagePropagator(), new CfRayPropagator()],
    }),
  );

  const loggerProvider = new LoggerProvider({
    resource,
    processors: [new BatchLogRecordProcessor({ exporter: new OTLPLogExporter() })],
  });
  logs.setGlobalLoggerProvider(loggerProvider);

  const hosts = ownHosts();
  registerInstrumentations({
    instrumentations: [
      // fetch: Discord, Meilisearch, Riot, Google, the image optimizer's downloads
      new UndiciInstrumentation({
        requestHook: (span, request) => {
          const url = new URL(request.path, request.origin);
          span.setAttribute("url.full", redactSecrets(url.toString()));
          span.setAttribute("url.path", redactSecrets(url.pathname));
          if (url.search) span.setAttribute("url.query", redactSecrets(url.search));
          span.updateName(clientSpanName(request.method, url, hosts));
        },
      }),
      // keep the operation and the SQL; serialization and connection spans are half of every trace
      new PrismaInstrumentation({ ignoreSpanTypes: [/serializ/, "prisma:engine:connection"] }),
      new RuntimeNodeInstrumentation(), // event loop delay and utilization, GC
    ],
  });

  const stopMemoryMetrics = registerMemoryMetrics(meter);

  // Next names its own fetch spans `fetch GET <full URL>`; the undici spans above replace them
  process.env.NEXT_OTEL_FETCH_DISABLED ??= "1";

  const logger = logs.getLogger(SCOPE);
  const uninstallConsoleBridge = installConsoleBridge((record) => {
    logger.emit({
      severityNumber: record.severityNumber,
      severityText: record.severityText,
      body: record.body,
      attributes: record.attributes,
    });
    const span = trace.getActiveSpan();
    if (record.error && span?.isRecording()) {
      span.recordException({
        name: record.error.name,
        message: record.attributes["exception.message"],
        stack: record.attributes["exception.stacktrace"],
      });
    }
  });

  // Flush what's buffered when App Platform stops the container, then exit the way Node would have
  process.once("SIGTERM", () => {
    uninstallConsoleBridge();
    stopMemoryMetrics();
    const flushed = Promise.allSettled([
      tracerProvider.shutdown(),
      loggerProvider.shutdown(),
      meterProvider.shutdown(),
    ]);
    const timeout = new Promise((resolve) => setTimeout(resolve, SHUTDOWN_TIMEOUT_MS).unref());
    void Promise.race([flushed, timeout]).finally(() => process.kill(process.pid, "SIGTERM"));
  });

  original.info(`[otel] telemetry on (service=${name}, env=${environment}, version=${version ?? "unknown"})`);
}

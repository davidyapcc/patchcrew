// Registers the OpenTelemetry SDK for a CLI process: async context for parent/child spans, W3C
// trace context so a step run by another worker process joins the run's trace, and an exporter.
// Nothing is registered unless asked, so tracing costs nothing by default.
import { context, propagation, trace } from "@opentelemetry/api";
import { AsyncLocalStorageContextManager } from "@opentelemetry/context-async-hooks";
import { W3CTraceContextPropagator } from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { resourceFromAttributes } from "@opentelemetry/resources";
import {
  BatchSpanProcessor,
  SimpleSpanProcessor,
  type SpanExporter,
  TracerProvider,
} from "@opentelemetry/sdk-trace";

export interface Tracing {
  shutdown(): Promise<void>;
}

const NONE: Tracing = { shutdown: async () => {} };

/** Registers a tracer provider that sends spans to `exporter`. */
export function setupTracing(
  exporter: SpanExporter,
  options: { serviceName?: string; batch?: boolean } = {},
): Tracing {
  context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
  propagation.setGlobalPropagator(new W3CTraceContextPropagator());
  const provider = new TracerProvider({
    resource: resourceFromAttributes({ "service.name": options.serviceName ?? "patchcrew" }),
    spanProcessors: [
      options.batch === false
        ? new SimpleSpanProcessor({ exporter })
        : new BatchSpanProcessor({ exporter }),
    ],
  });
  trace.setGlobalTracerProvider(provider);
  return {
    shutdown: async () => {
      await provider.shutdown();
      trace.disable();
      propagation.disable();
      context.disable();
    },
  };
}

/**
 * Tracing for the CLIs: on when OTEL_EXPORTER_OTLP_ENDPOINT is set (for example a local Jaeger or
 * Grafana Alloy at http://localhost:4318), off otherwise.
 */
export function setupTracingFromEnv(serviceName: string): Tracing {
  if (!process.env.OTEL_EXPORTER_OTLP_ENDPOINT) return NONE;
  return setupTracing(new OTLPTraceExporter(), { serviceName });
}

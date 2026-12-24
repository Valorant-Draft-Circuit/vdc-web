import { describe, expect, it } from "vitest";
import { deploymentEnvironment, serviceName, serviceVersion, telemetryConfigured } from "../config";

describe("telemetryConfigured", () => {
  it("is off without an endpoint", () => {
    expect(telemetryConfigured({})).toBe(false);
    expect(telemetryConfigured({ OTEL_EXPORTER_OTLP_ENDPOINT: "" })).toBe(false);
  });

  it("is on with an endpoint", () => {
    expect(telemetryConfigured({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318" })).toBe(true);
  });

  it("honours OTEL_SDK_DISABLED", () => {
    expect(
      telemetryConfigured({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://localhost:4318", OTEL_SDK_DISABLED: "TRUE" }),
    ).toBe(false);
  });
});

describe("resource values", () => {
  it("reads the environment from OTEL_RESOURCE_ATTRIBUTES, defaulting to dev", () => {
    expect(
      deploymentEnvironment({ OTEL_RESOURCE_ATTRIBUTES: "foo=bar,deployment.environment.name=prod" }),
    ).toBe("prod");
    expect(deploymentEnvironment({})).toBe("dev");
  });

  it("shortens GIT_SHA to 7 characters", () => {
    expect(serviceVersion({ GIT_SHA: "1943009abcdef" })).toBe("1943009");
    expect(serviceVersion({})).toBeUndefined();
  });

  it("names the service vdc-web unless told otherwise", () => {
    expect(serviceName({})).toBe("vdc-web");
    expect(serviceName({ OTEL_SERVICE_NAME: "vdc-web-test" })).toBe("vdc-web-test");
  });
});

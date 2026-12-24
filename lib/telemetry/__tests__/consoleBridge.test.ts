import { afterEach, describe, expect, it, vi } from "vitest";
import { installConsoleBridge, toLogRecord, type BridgedLogRecord } from "../consoleBridge";

describe("toLogRecord", () => {
  it("maps console.log to INFO and reads the [tag]", () => {
    const record = toLogRecord("log", ["[search] daily rebuild queued: 12 documents, 0 removed, 840 ms"]);
    expect(record.severityNumber).toBe(9);
    expect(record.severityText).toBe("INFO");
    expect(record.body).toBe("[search] daily rebuild queued: 12 documents, 0 removed, 840 ms");
    expect(record.attributes["vdc.log.tag"]).toBe("search");
  });

  it("takes the first word of a compound tag", () => {
    expect(toLogRecord("log", ["[ws - m42] joined. (room=3)"]).attributes["vdc.log.tag"]).toBe("ws");
    expect(toLogRecord("info", ["no tag here"]).attributes["vdc.log.tag"]).toBeUndefined();
  });

  it("puts an Error's stack in exception attributes, not the body", () => {
    const error = new Error("boom");
    const record = toLogRecord("error", ["[search] deploy rebuild failed", error]);
    expect(record.severityNumber).toBe(17);
    expect(record.severityText).toBe("ERROR");
    expect(record.body).toBe("[search] deploy rebuild failed");
    expect(record.attributes["exception.type"]).toBe("Error");
    expect(record.attributes["exception.message"]).toBe("boom");
    expect(record.attributes["exception.stacktrace"]).toContain("\n    at ");
    expect(record.error).toBe(error);
  });

  it("uses the error itself as the body when nothing else was logged", () => {
    expect(toLogRecord("error", [new TypeError("bad")]).body).toBe("TypeError: bad");
  });

  it("adds the error when the text is only a symbol, as Next logs request errors", () => {
    const record = toLogRecord("error", ["\u2a2f", new TypeError("bad body")]);
    expect(record.body).toBe("\u2a2f TypeError: bad body");
    expect(record.attributes["exception.message"]).toBe("bad body");
  });

  it("formats other arguments like console does", () => {
    const record = toLogRecord("warn", ["x", { a: 1 }]);
    expect(record.severityNumber).toBe(13);
    expect(record.body).toBe("x { a: 1 }");
    expect(toLogRecord("debug", ["%d items", 3]).body).toBe("3 items");
    expect(toLogRecord("debug", []).severityNumber).toBe(5);
  });

  it("survives cyclic objects", () => {
    const cyclic: Record<string, unknown> = { name: "loop" };
    cyclic.self = cyclic;
    expect(() => toLogRecord("log", [cyclic])).not.toThrow();
  });

  it("strips colours, redacts secrets and caps the size", () => {
    expect(toLogRecord("log", ["\u001b[31mred\u001b[39m"]).body).toBe("red");
    expect(toLogRecord("log", ["callback /cb?code=abc&state=xyz"]).body).toBe(
      "callback /cb?code=REDACTED&state=REDACTED",
    );
    const error = new Error("GET https://x.test/v?key=AIzaX failed");
    const record = toLogRecord("error", [error]);
    expect(record.attributes["exception.message"]).toBe("GET https://x.test/v?key=REDACTED failed");
    expect(record.attributes["exception.stacktrace"]).not.toContain("AIzaX");
    expect(toLogRecord("log", ["a".repeat(20_000)]).body).toHaveLength(16_384);
  });
});

describe("installConsoleBridge", () => {
  const originalLog = console.log;
  let uninstall: (() => void) | undefined;

  afterEach(() => {
    uninstall?.();
    uninstall = undefined;
    console.log = originalLog;
  });

  it("keeps writing to the console and emits once per call", () => {
    const write = vi.fn();
    console.log = write;
    const emitted: BridgedLogRecord[] = [];
    uninstall = installConsoleBridge((record) => emitted.push(record));

    console.log("hi", 1);
    expect(write).toHaveBeenCalledWith("hi", 1);
    expect(emitted.map((record) => record.body)).toEqual(["hi 1"]);
  });

  it("restores the original functions", () => {
    const write = vi.fn();
    console.log = write;
    installConsoleBridge(() => {})();
    expect(console.log).toBe(write);
  });

  it("never lets telemetry break logging", () => {
    const write = vi.fn();
    console.log = write;
    uninstall = installConsoleBridge(() => {
      throw new Error("exporter down");
    });
    expect(() => console.log("still here")).not.toThrow();
    expect(write).toHaveBeenCalledWith("still here");
  });

  it("does not loop when emitting logs to the console itself", () => {
    const write = vi.fn();
    console.log = write;
    const emit = vi.fn(() => console.log("from inside emit"));
    uninstall = installConsoleBridge(emit);

    console.log("outer");
    expect(emit).toHaveBeenCalledTimes(1);
    expect(write).toHaveBeenCalledTimes(2);
  });
});

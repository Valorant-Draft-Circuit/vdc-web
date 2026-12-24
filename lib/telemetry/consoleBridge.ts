import { SeverityNumber } from "@opentelemetry/api";
import { formatWithOptions, types } from "node:util";
import { redactSecrets } from "./redact";

export type ConsoleLevel = "debug" | "log" | "info" | "warn" | "error";

export type BridgedLogRecord = {
  severityNumber: SeverityNumber;
  severityText: "DEBUG" | "INFO" | "WARN" | "ERROR";
  body: string;
  attributes: Record<string, string>;
  /** The first Error logged, so the caller can attach it to the active span */
  error?: Error;
};

const LEVELS: ConsoleLevel[] = ["debug", "log", "info", "warn", "error"];

const SEVERITY: Record<ConsoleLevel, [SeverityNumber, BridgedLogRecord["severityText"]]> = {
  debug: [SeverityNumber.DEBUG, "DEBUG"],
  log: [SeverityNumber.INFO, "INFO"],
  info: [SeverityNumber.INFO, "INFO"],
  warn: [SeverityNumber.WARN, "WARN"],
  error: [SeverityNumber.ERROR, "ERROR"],
};

const MAX_TEXT = 16_384;
const ANSI = /\u001b\[[0-9;]*[A-Za-z]/g;
// [search] ..., [ws - m42] ..., [player-search] ...
const TAG = /^\[([a-z][a-z0-9-]*)(?=[\]\s])/i;
const HAS_WORDS = /[\p{L}\p{N}]/u;

function isError(value: unknown): value is Error {
  return value instanceof Error || types.isNativeError(value);
}

function clean(text: string): string {
  return redactSecrets(text.replace(ANSI, "")).slice(0, MAX_TEXT);
}

/** Turns one console call into a log record: body text, severity, tag and exception. */
export function toLogRecord(level: ConsoleLevel, args: unknown[]): BridgedLogRecord {
  const [severityNumber, severityText] = SEVERITY[level];
  const error = args.find(isError);
  // Errors other than the first are shown by name and message; stacks stay out of the body
  const rest = args
    .filter((arg) => arg !== error)
    .map((arg) => (isError(arg) ? `${arg.name}: ${arg.message}` : arg));

  let body = clean(rest.length > 0 ? formatWithOptions({ colors: false }, ...rest) : "");
  const attributes: Record<string, string> = {};

  if (error) {
    // Next logs request errors as console.error("⨯", error), which says nothing without the error
    if (!HAS_WORDS.test(body)) body = clean(`${body} ${error.name}: ${error.message}`.trim());
    attributes["exception.type"] = error.name;
    attributes["exception.message"] = clean(error.message);
    if (error.stack) attributes["exception.stacktrace"] = clean(error.stack);
  }

  const tag = TAG.exec(body)?.[1];
  if (tag) attributes["vdc.log.tag"] = tag.toLowerCase();

  return { severityNumber, severityText, body, attributes, ...(error && { error }) };
}

/**
 * Sends every console.debug/log/info/warn/error call to `emit` as well as to
 * the console, so existing output (the [search] and [ws] lines, Next's own
 * errors) reaches Loki without changing any call site. Returns a function
 * that undoes it. A failing emit never breaks logging, and logging from
 * inside emit isn't sent again.
 */
export function installConsoleBridge(emit: (record: BridgedLogRecord) => void): () => void {
  const originals = new Map<ConsoleLevel, (...args: unknown[]) => void>();
  const bridged = new Map<ConsoleLevel, (...args: unknown[]) => void>();
  let emitting = false;
  let active = true;

  for (const level of LEVELS) {
    const original = console[level];
    const wrapper = (...args: unknown[]) => {
      original.apply(console, args);
      if (!active || emitting) return;
      emitting = true;
      try {
        emit(toLogRecord(level, args));
      } catch {
        // telemetry must never break logging
      } finally {
        emitting = false;
      }
    };
    originals.set(level, original);
    bridged.set(level, wrapper);
    console[level] = wrapper;
  }

  return () => {
    active = false;
    for (const level of LEVELS) {
      // leave anything that wrapped console after us in place; our wrapper is now a pass-through
      if (console[level] === bridged.get(level)) console[level] = originals.get(level)!;
    }
  };
}

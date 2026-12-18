/**
 * Secrets that ride in URLs: OAuth callback codes and state, API keys in
 * query strings (YouTube, Ghost, Meilisearch), and Discord webhook /
 * interaction tokens in paths. Applied to span attributes and log records
 * before they leave the process; Alloy's scrub transform is the backstop.
 */
const SECRET_PARAMS = [
  "code",
  "state",
  "key",
  "api_key",
  "apikey",
  "token",
  "access_token",
  "refresh_token",
  "id_token",
  "client_secret",
  "password",
  "meiliauth",
  "hm",
];

const QUERY_SECRET = new RegExp(`([?&](?:${SECRET_PARAMS.join("|")}))=[^&#\\s]*`, "gi");
const PATH_TOKEN = /\/(webhooks|interactions)\/(\d+)\/[^/?#\s]+/g;

/** Replaces secret values in a URL or in free text with REDACTED, keeping names and IDs. */
export function redactSecrets(text: string): string {
  if (!text.includes("=") && !text.includes("/webhooks/") && !text.includes("/interactions/")) {
    return text;
  }
  return text.replace(QUERY_SECRET, "$1=REDACTED").replace(PATH_TOKEN, "/$1/$2/REDACTED");
}

/** For a query string stored without its leading "?" (OpenTelemetry's url.query). */
export function redactQuery(query: string): string {
  return query.startsWith("?") ? redactSecrets(query) : redactSecrets(`?${query}`).slice(1);
}

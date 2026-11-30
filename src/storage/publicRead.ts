import { DATA_REPO } from "../config.js";
import type { Db } from "../core/types.js";

/**
 * The dashboard's read path: one function, no token, no credential of any kind
 * (#28). The data repo is public (ADR 0003), so there is nothing to
 * authenticate with and deliberately nowhere for a token to be read from —
 * this module must never import anything that touches `localStorage`.
 *
 * Two sources, measured rather than guessed:
 *
 * - The **Contents API**, unauthenticated: immediate, capped at 60 requests
 *   per hour per IP. Primary, because an in-progress session is visible on the
 *   dashboard and a dozen players behind one hall wifi want the live score,
 *   not a five-minute-old one.
 * - **raw.githubusercontent**: `Cache-Control: max-age=300`, so up to five
 *   minutes stale, but no meaningful rate limit. The fallback, because a
 *   slightly stale read beats an error — and the whole pool shares one NAT
 *   address at the hall, which is exactly where 60/hour could run out.
 *
 * Both send `Access-Control-Allow-Origin: *`, so neither needs a proxy.
 */

const CONTENTS_URL = `https://api.github.com/repos/${DATA_REPO.owner}/${DATA_REPO.repo}/contents/${DATA_REPO.path}?ref=${DATA_REPO.branch}`;
const RAW_URL = `https://raw.githubusercontent.com/${DATA_REPO.owner}/${DATA_REPO.repo}/${DATA_REPO.branch}/${DATA_REPO.path}`;

export type PublicSource = "api" | "raw";

export interface PublicDb {
  db: Db;
  source: PublicSource;
  /** When this page fetched it. The dashboard says so, because "live" here
   *  means "as of a moment", and a stale number with no timestamp is a lie. */
  fetchedAt: Date;
}

export class PublicReadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PublicReadError";
  }
}

/** UTF-8 safe, because the names are not ASCII. Same as the write path's. */
const decodeBase64 = (content: string): string => {
  const binary = atob(content.replace(/\s/g, ""));
  return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
};

const parse = (text: string): Db => {
  let parsed: Db;
  try {
    parsed = JSON.parse(text) as Db;
  } catch {
    throw new PublicReadError("The data file could not be read. It may have been edited by hand.");
  }
  if (parsed.schemaVersion !== 1) {
    throw new PublicReadError(
      `This page is older than the data it is reading (schema ${String(parsed.schemaVersion)}). Reload to pick up the new version.`,
    );
  }
  if (!Array.isArray(parsed.players) || !Array.isArray(parsed.sessions)) {
    throw new PublicReadError("The data file is missing players or sessions.");
  }
  return parsed;
};

/**
 * Read the public document.
 *
 * Switching the primary source is a one-line change: swap the order of the two
 * attempts below.
 */
export async function loadPublicDb(fetchImpl: typeof fetch = fetch): Promise<PublicDb> {
  let apiFailure: string | null = null;

  try {
    const response = await fetchImpl(CONTENTS_URL, {
      headers: { Accept: "application/vnd.github+json" },
    });
    if (response.ok) {
      const payload = (await response.json()) as { content?: string };
      if (typeof payload.content === "string") {
        return { db: parse(decodeBase64(payload.content)), source: "api", fetchedAt: new Date() };
      }
      apiFailure = "the API returned no content";
    } else if (response.status === 403 || response.status === 429) {
      // Rate limited: expected, not exceptional. Fall through to raw.
      apiFailure = "hourly API limit reached";
    } else if (response.status === 404) {
      throw new PublicReadError("There is no data to show yet.");
    } else {
      apiFailure = `GitHub returned ${String(response.status)}`;
    }
  } catch (error) {
    if (error instanceof PublicReadError) throw error;
    apiFailure = "GitHub could not be reached";
  }

  try {
    const response = await fetchImpl(RAW_URL);
    if (response.status === 404) throw new PublicReadError("There is no data to show yet.");
    if (!response.ok) {
      throw new PublicReadError(`Could not load the standings — ${apiFailure}, and the backup read returned ${String(response.status)}.`);
    }
    return { db: parse(await response.text()), source: "raw", fetchedAt: new Date() };
  } catch (error) {
    if (error instanceof PublicReadError) throw error;
    throw new PublicReadError("Could not load the standings. Check the connection and try again.");
  }
}

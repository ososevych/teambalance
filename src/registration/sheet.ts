/**
 * Reading the Registration — the organizer's booking sheet — so that
 * attendance starts from who signed up instead of from the whole pool.
 *
 * The Registration owns who is *expected*; the app still owns who actually
 * turned up (GLOSSARY.md). So nothing here writes anything: an import only
 * pre-ticks the attendance screen, and the organizer confirms it as before.
 *
 * WHY THE LINK IS NOT IN THIS REPO. The sheet also carries the organizer's
 * bank details, per-player balances and pilkanahali.pl access tokens. This repo
 * is public and so is the bundle, so the sheet's id must never be committed
 * here. The organizer pastes the link once; it stays in their browser's
 * localStorage, exactly like the write token (#10).
 *
 * HOW THE SHEET IS READ. The Google Visualization endpoint (`gviz/tq`) serves a
 * link-shared sheet without credentials and with CORS for this origin. Only
 * columns A:C are requested — place, player, pay-by — so the hidden balances
 * and the pilkanahali.pl links in column D never reach the browser. Two
 * properties of gviz shape the parser:
 *  - It skips hidden rows. The organizer hides past Sundays, so the first
 *    block that comes back is the next Sunday.
 *  - It types each column by majority, and drops the minority values. Column A
 *    is mostly place numbers, so the "Sunday 6 Dec" headings and the
 *    "Reserve N" labels arrive as nulls. Blocks are therefore found by the
 *    "Player" header in column B, and a reserve is a named row with no place.
 */

import type { Player, PlayerId } from "../core/types.js";

const STORAGE_KEY = "teambalance.registrationSheet";

export const getSheetLink = (): string | null => localStorage.getItem(STORAGE_KEY);
export const setSheetLink = (link: string): void => localStorage.setItem(STORAGE_KEY, link.trim());

/** The sheet id from a pasted Google Sheets link, or a bare id. */
export function sheetIdOf(link: string): string | null {
  const trimmed = link.trim();
  const fromUrl = /\/spreadsheets\/d\/([A-Za-z0-9_-]{20,})/.exec(trimmed);
  if (fromUrl) return fromUrl[1] as string;
  return /^[A-Za-z0-9_-]{20,}$/.test(trimmed) ? trimmed : null;
}

export const SIGN_UP_TAB = "Sign-up";

export const gvizUrl = (sheetId: string): string =>
  `https://docs.google.com/spreadsheets/d/${encodeURIComponent(sheetId)}/gviz/tq?` +
  new URLSearchParams({ tqx: "out:json", sheet: SIGN_UP_TAB, headers: "0", range: "A:C" }).toString();

export type Row = Array<string | null>;

interface GvizCell {
  v?: unknown;
  f?: string;
}

/** The rows of a gviz JSON response, each cell as display text or null. */
export function parseGviz(body: string): Row[] {
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("The sheet did not answer with data — is it shared by link?");
  const payload = JSON.parse(body.slice(start, end + 1)) as {
    status?: string;
    errors?: Array<{ detailed_message?: string; message?: string }>;
    table?: { rows?: Array<{ c?: Array<GvizCell | null> }> };
  };
  if (payload.status !== "ok") {
    const why = payload.errors?.[0]?.detailed_message ?? payload.errors?.[0]?.message ?? "unknown error";
    throw new Error(`The sheet refused the read: ${why}`);
  }
  return (payload.table?.rows ?? []).map((row) =>
    (row.c ?? []).map((cell) => {
      if (!cell || cell.v === null || cell.v === undefined) return null;
      const shown = cell.f ?? String(cell.v);
      return shown.trim() === "" ? null : shown;
    }),
  );
}

export interface Registration {
  /** Names holding a numbered place, in place order. */
  booked: string[];
  /** Names on the reserve list, in order. */
  reserves: string[];
}

/** The first Sunday block in the rows — the next Sunday, as past ones are hidden. */
export function nextRegistration(rows: Row[]): Registration | null {
  const header = rows.findIndex((row) => row[1]?.trim() === "Player");
  if (header === -1) return null;

  const booked: string[] = [];
  const reserves: string[] = [];
  for (const row of rows.slice(header + 1)) {
    // The next block starts with its "PNH link:" row or its own header.
    if (row[2]?.trim() === "PNH link:" || row[1]?.trim() === "Player") break;
    const name = row[1]?.trim();
    if (!name) continue;
    const place = Number(row[0]);
    if (row[0] !== null && row[0] !== undefined && Number.isFinite(place)) booked.push(name);
    else reserves.push(name);
  }
  return { booked, reserves };
}

const normalise = (name: string): string =>
  name.normalize("NFC").trim().replace(/\s+/g, " ").toLocaleLowerCase();

export interface Matched {
  ids: PlayerId[];
  /** Names with no player in the pool: new faces, or spelled differently. */
  unknown: string[];
}

/**
 * The most players a session takes: two sides of seven, the seventh rotating
 * through. Also the largest pool the balancer is tested to enumerate.
 */
export const MAX_ATTENDEES = 14;

export interface Expected {
  /** Who should be ticked: booked places first, then reserves moving up. */
  playing: string[];
  /** Reserves left over once the session is full. */
  waiting: string[];
}

/**
 * Apply the group's rule: the first fourteen on the Registration play. Booked
 * places come first in place order; if fewer than fourteen are booked, the
 * reserves move up in their own order until the session is full.
 */
export function expectedPlayers({ booked, reserves }: Registration, max = MAX_ATTENDEES): Expected {
  const queue = [...booked, ...reserves];
  return { playing: queue.slice(0, max), waiting: queue.slice(max) };
}

/** Map sheet names onto pool players, forgiving spacing and case only. */
export function matchNames(names: string[], players: Player[]): Matched {
  const byName = new Map(players.map((p) => [normalise(p.name), p.id]));
  const ids: PlayerId[] = [];
  const unknown: string[] = [];
  for (const name of names) {
    const id = byName.get(normalise(name));
    if (id === undefined) unknown.push(name);
    else if (!ids.includes(id)) ids.push(id);
  }
  return { ids, unknown };
}

/** Fetch and parse the next Sunday from the Registration. */
export async function fetchRegistration(link: string): Promise<Registration> {
  const id = sheetIdOf(link);
  if (!id) throw new Error("That does not look like a Google Sheets link.");
  let response: Response;
  try {
    response = await fetch(gvizUrl(id));
  } catch {
    throw new Error("Could not reach Google Sheets.");
  }
  if (!response.ok) {
    throw new Error(`Google Sheets answered ${String(response.status)} — is the sheet shared by link?`);
  }
  const registration = nextRegistration(parseGviz(await response.text()));
  if (!registration) throw new Error(`No sign-up block found on the "${SIGN_UP_TAB}" tab.`);
  return registration;
}

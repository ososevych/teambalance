/**
 * Where the data lives.
 *
 * Deliberately a SEPARATE repo from this one: GitHub Pages soft-limits builds
 * to 10/hour, so committing scores into the site's own repo would throttle
 * deploys mid-session (ADR 0001).
 *
 * Owned by an ORG rather than by a person, so that each organizer can hold
 * their own token scoped to this one repo. A fine-grained PAT can only target
 * repos owned by the token's resource owner, so while this lived under a
 * personal account a second organizer's only option was a classic token
 * carrying blanket `repo` scope across everything they could push to.
 *
 * None of this is secret. The write credential is pasted by the organizer at
 * runtime and kept in localStorage — never in this bundle (#10).
 */
export const DATA_REPO = {
  owner: "krakow-volleyball",
  repo: "teambalance-data",
  /** The single document holding players and sessions. */
  path: "db.json",
  /** Avatars, kept separate so they are never part of a write (#9). */
  avatarsPath: "avatars.json",
  /**
   * Scratch file for the write-path self-check. Deliberately not `db.json`:
   * proving the write path should not put a diagnostic marker in the real data.
   */
  diagnosticsPath: "diagnostics.json",
  branch: "main",
} as const;

export const TOKEN_STORAGE_KEY = "teambalance.token";
export const AVATAR_CACHE_KEY = "teambalance.avatars";

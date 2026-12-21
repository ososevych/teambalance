import { generateSplits, movedPlayers, type Candidate } from "../core/balance.js";
import { TOLERANCE } from "../core/constants.js";
import { effectiveStrength, expectedScore, mean, missingPlayers, onCourt } from "../core/rating.js";
import { starString } from "../core/stars.js";
import type { Db, Player, PlayerId, Session, Standings } from "../core/types.js";
import { replay } from "../core/replay.js";
import {
  expectedPlayers,
  fetchRegistration,
  getSheetLink,
  matchNames,
  planSignUps,
  setSheetLink,
} from "../registration/sheet.js";
import type { Avatars } from "../storage/github.js";
import { runConflictCheck, runWriteCheck, type CheckResult } from "../storage/selfcheck.js";
import type { CommitOutcome, Store } from "../storage/store.js";
import { avatarHtml } from "./avatar.js";
import { button, el, text } from "./dom.js";
import {
  addPlayers,
  admitSignUps,
  NEW_PLAYER_STARS,
  parseRoster,
  removePlayer,
  renamePlayer,
  seedStarsOf,
  setPlayerActive,
  setSeedStars,
  setsPlayedBy,
} from "./roster.js";
import { teamNames, type Season } from "./season.js";
import {
  appendLineup,
  closeSession,
  currentLineupOf,
  deleteLastSet,
  deleteSession,
  openSessionOf,
  reopenLastSession,
  sessionTime,
  PLAYERS_ON_COURT,
  recordSet,
  replaceCurrentLineup,
  setAttendance,
  setsForLineup,
  startSession,
} from "./session.js";

/**
 * Variant C, as settled on #5: the screen is the court, with tabs.
 *
 * Exact ratings are never rendered for a player — the organizer sees a balance
 * gap and rating moves, and the per-player display is stars only. That is a
 * product invariant (CLAUDE.md), not a display preference.
 */

interface UiState {
  tab: "court" | "pool" | "tonight";
  /** Player management sits outside the session tabs. */
  view: "session" | "players" | "add-players" | "sessions";
  /** Session awaiting a delete confirmation, so one mis-tap cannot wipe results. */
  confirmDelete: string | null;
  /** The player whose detail panel is open, if any. */
  editing: PlayerId | null;
  /** Starting stars chosen for a pending paste. */
  pasteStars: number;
  pasteText: string;
  query: string;
  draft: { a: number; b: number };
  /** Attendance is picked locally, then committed in one write. */
  picking: Set<PlayerId> | null;
  shortlist: Candidate[];
  shortlistIndex: number;
  busy: string | null;
  error: string | null;
  /** Set after ending a session, so the summary can be shown once. */
  endedSessionId: string | null;
  /** The Registration link as typed; saved to this browser on a good import. */
  sheetLink: string;
  /** What the last Registration import did, shown on the attendance screen. */
  importNote: ImportNote | null;
}

/** What an import did, a line each; `ask` lines need the organizer's eye. */
interface ImportNote {
  lines: string[];
  ask: string[];
}

/** "Label: A, B." without doubling the full stop after "Ola W.". */
const listed = (label: string, names: string[]): string => {
  const list = names.join(", ");
  return `${label}: ${list}${list.endsWith(".") ? "" : "."}`;
};

export interface MountOptions {
  root: HTMLElement;
  store: Store;
  avatars: Avatars;
  token: string;
  onForgetToken: () => void;
  season?: Season;
}

export function mountApp({ root, store, avatars, token, onForgetToken, season = "normal" }: MountOptions): void {
  const [teamA, teamB] = teamNames(season);
  const ui: UiState = {
    tab: "court",
    view: "session",
    confirmDelete: null,
    editing: null,
    pasteStars: NEW_PLAYER_STARS,
    pasteText: "",
    query: "",
    draft: { a: 25, b: 20 },
    picking: null,
    shortlist: [],
    shortlistIndex: 0,
    busy: null,
    error: null,
    endedSessionId: null,
    sheetLink: getSheetLink() ?? "",
    importNote: null,
  };

  const playerById = (db: Db): Map<PlayerId, Player> => new Map(db.players.map((p) => [p.id, p]));
  const nameOf = (db: Db, id: PlayerId): string => playerById(db).get(id)?.name ?? id;

  /** Run a write, keeping the screen honest about what is actually stored. */
  const commit = async (label: string, mutate: (draft: Db) => void, message: string): Promise<boolean> => {
    ui.busy = label;
    ui.error = null;
    render();
    let outcome: CommitOutcome;
    try {
      outcome = await store.commit(mutate, message);
    } catch (error) {
      ui.busy = null;
      ui.error = error instanceof Error ? error.message : "Something went wrong.";
      render();
      return false;
    }
    ui.busy = null;
    // A change kept on this phone counts as made: it is on screen, and the
    // sync strip below says plainly that it is not stored yet.
    ui.error = outcome.ok ? null : outcome.message;
    render();
    return outcome.ok;
  };

  /** Send what is waiting, or re-read after opening from the phone's copy. */
  const sync = async (resolve?: "mine" | "stored"): Promise<void> => {
    if (ui.busy !== null) return;
    ui.busy = resolve === "stored" ? "Loading the stored data" : "Syncing";
    render();
    try {
      if (resolve !== undefined) await store.resolve(resolve);
      else await store.sync();
    } finally {
      ui.busy = null;
      render();
    }
  };

  // Changes kept on this phone go out as soon as there is a connection: when
  // the browser says it is back online, and every half minute meanwhile,
  // because a hall wifi with no internet behind it still counts as "online".
  const needsSync = (): boolean => store.unsynced > 0 || store.syncProblem !== null;
  const onOnline = (): void => {
    if (!root.isConnected) {
      window.removeEventListener("online", onOnline);
      return;
    }
    if (needsSync() && !store.diverged) void sync();
  };
  window.addEventListener("online", onOnline);
  const timer = setInterval(() => {
    if (!root.isConnected) clearInterval(timer);
    else if (ui.busy === null && needsSync() && !store.diverged) void sync();
  }, 30_000);

  const splitsFor = (
    attendees: PlayerId[],
    standings: Standings,
    current?: { sideA: PlayerId[] },
    session?: Session,
  ) =>
    generateSplits({
      attendees,
      standings,
      playersOnCourt: PLAYERS_ON_COURT,
      pastSessions: store.snapshot().sessions.filter((s) => s.closedAt !== null),
      ...(current ? { currentLineup: current } : {}),
      ...(session ? { currentSession: session } : {}),
    });

  // ---------------------------------------------------------------- chrome

  const banner = (): HTMLElement | null => {
    if (ui.busy !== null) return el(`<div class="banner">${text(ui.busy)}…</div>`);
    if (ui.error !== null) return el(`<div class="banner bad"><strong>${text(ui.error)}</strong></div>`);
    return null;
  };

  /** The "not synced yet" strip: shown whenever the phone and GitHub differ. */
  const syncStrip = (): HTMLElement | null => {
    const count = store.unsynced;
    const changes = `${String(count)} change${count === 1 ? "" : "s"}`;
    if (store.diverged) {
      const strip = el<HTMLElement>(`<div class="banner unsynced" role="status">
          <strong>The stored data changed somewhere else while ${changes} waited on this phone.</strong>
          <div class="actions"></div>
        </div>`);
      strip.querySelector(".actions")!.append(
        button(`<button>Keep this phone's version</button>`, () => void sync("mine")),
        button(`<button>Use the stored data</button>`, () => void sync("stored")),
      );
      return strip;
    }
    if (count === 0 && store.syncProblem === null) return null;
    const headline = count > 0 ? `Not synced yet — ${changes} kept on this phone` : "Offline";
    const strip = el<HTMLElement>(`<div class="banner unsynced" role="status">
        <strong>${headline}</strong>
        ${store.syncProblem !== null ? `<div class="why">${text(store.syncProblem)}</div>` : ""}
        <div class="actions"></div>
      </div>`);
    strip
      .querySelector(".actions")!
      .append(button(`<button>${count > 0 ? "Sync now" : "Try again"}</button>`, () => void sync()));
    return strip;
  };

  const header = (session: Session | undefined): HTMLElement => {
    const head = el<HTMLElement>(`<div class="shead">
        <span class="t">${session ? text(session.label) : "teambalance"}</span>
        ${session ? `<span class="live">session open</span>` : ""}
      </div>`);
    if (session) {
      head.append(
        button(`<button>End session</button>`, () => {
          void (async () => {
            const id = session.id;
            if (await commit("Ending the session", closeSession(), `Close session ${session.label}`)) {
              ui.endedSessionId = id;
              render();
            }
          })();
        }),
      );
    }
    return head;
  };

  const tabs = (session: Session): HTMLElement => {
    const bar = el<HTMLElement>(`<div class="tabs" role="tablist"></div>`);
    const items: Array<[UiState["tab"], string]> = [
      ["court", "Court"],
      ["pool", "Pool"],
      ["tonight", session.sets.length > 0 ? `Tonight (${String(session.sets.length)})` : "Tonight"],
    ];
    for (const [key, label] of items) {
      bar.append(
        button(`<button role="tab" aria-selected="${String(ui.tab === key)}">${label}</button>`, () => {
          ui.tab = key;
          ui.query = "";
          render();
        }),
      );
    }
    return bar;
  };

  const searchField = (): HTMLElement => {
    const wrap = el<HTMLElement>(`<label class="search">
        <span aria-hidden="true" style="color:var(--ink-3)">&#8981;</span>
        <input type="search" placeholder="Search players" value="${text(ui.query)}" aria-label="Search players" />
      </label>`);
    const input = wrap.querySelector("input") as HTMLInputElement;
    input.addEventListener("input", () => {
      ui.query = input.value;
      render({ refocusSearch: true });
    });
    return wrap;
  };

  const matches = (player: Player): boolean => {
    const q = ui.query.trim().toLowerCase();
    return q.length === 0 || player.name.toLowerCase().includes(q);
  };

  // ------------------------------------------------------------- screens

  const screenIdle = (db: Db): HTMLElement => {
    const { screen, pad } = shell();
    pad.append(
      el(`<div><div class="eyebrow">teambalance</div><h1>No session running</h1></div>`),
      el(`<p class="muted" style="margin:0">Starting a session opens the evening. Ending it is what
          moves everyone's stars.</p>`),
      el(`<div class="statline"><span class="big num">${String(db.players.length)}</span>
          <span class="muted">players in the pool<br /><span class="eyebrow">${
            db.sessions.length > 0 ? `${String(db.sessions.length)} sessions recorded` : "no sessions yet"
          }</span></span></div>`),
    );

    if (db.players.length < 4) {
      pad.append(
        el(`<div class="notice">The pool needs at least four players before a session can start.</div>`),
        button(`<button class="cta">Add players</button>`, () => {
          ui.view = "add-players";
          ui.pasteText = "";
          render();
        }),
      );
      pad.append(tools());
      return screen;
    }

    pad.append(
      button(`<button class="cta">Start a session</button>`, () => {
        ui.picking = new Set(db.players.filter((p) => p.active).map((p) => p.id));
        ui.query = "";
        render();
        // With the Registration link already saved in this browser, tick who
        // signed up straight away — no extra tap on a Sunday.
        if (getSheetLink() !== null) void importRegistration();
      }),
    );
    pad.append(
      button(`<button class="cta ghost">Manage players</button>`, () => {
        ui.view = "players";
        ui.query = "";
        render();
      }),
    );
    if (db.sessions.length > 0) {
      pad.append(
        button(
          `<button class="cta ghost">Sessions (${String(db.sessions.length)})</button>`,
          () => {
            ui.view = "sessions";
            ui.confirmDelete = null;
            render();
          },
        ),
      );
    }
    pad.append(tools());
    return screen;
  };

  /**
   * Kept out of the way but kept: the Saturday dry run (#16) needs to prove
   * persistence and the no-token path on the actual phone.
   */
  const tools = (): HTMLElement => {
    const box = el<HTMLElement>(`<details class="tools"><summary>Storage check</summary></details>`);
    const result = el<HTMLElement>(`<div></div>`);
    const run = (label: string, check: () => Promise<CheckResult>, btn: HTMLButtonElement) => {
      btn.disabled = true;
      result.replaceChildren(el(`<div class="muted">${label}…</div>`));
      void check()
        .then((outcome) => {
          result.replaceChildren(
            el(`<div class="notice ${outcome.ok ? "ok" : ""}"><strong>${text(outcome.headline)}</strong><br />
                <span class="muted">${text(outcome.detail)}</span></div>`),
          );
        })
        .catch((error: unknown) => {
          result.replaceChildren(
            el(`<div class="notice"><strong>Check failed</strong><br /><span class="muted">${text(
              error instanceof Error ? error.message : "Something went wrong.",
            )}</span></div>`),
          );
        })
        .finally(() => {
          btn.disabled = false;
        });
    };

    const writeBtn = el<HTMLButtonElement>(`<button class="cta ghost">Write and read back</button>`);
    writeBtn.addEventListener("click", () => run("Writing", () => runWriteCheck(token), writeBtn));
    const conflictBtn = el<HTMLButtonElement>(`<button class="cta ghost">Force a stale write</button>`);
    conflictBtn.addEventListener("click", () => run("Sending a stale write", () => runConflictCheck(token), conflictBtn));

    box.append(
      el(`<p class="muted" style="margin:0;font-size:var(--step--1)">Writes to a scratch file, never your real data.</p>`),
      writeBtn,
      conflictBtn,
      result,
      button(`<button class="cta ghost">Forget this token</button>`, onForgetToken),
    );
    return box;
  };

  /**
   * Pre-tick attendance from the Registration (the booking sheet): the first
   * fourteen play — booked places, then reserves moving up. Runs by itself
   * when a session is started and the link is saved; the button re-reads.
   *
   * Everyone in the first fourteen gets ticked, so nobody silently takes a
   * place from the next reserve: a newcomer is added to the pool at the
   * default starting level, and an inactive player is made active again. Until
   * 2026-12-08 nobody was ever added from here; the organizer asked for this
   * to be fully automatic (ADR 0006). The pool change goes through `commit`,
   * like a manual add, and is idempotent, so a re-read adds nobody twice.
   */
  const importRegistration = async (): Promise<void> => {
    if (ui.busy !== null) return;
    ui.busy = "Reading the registration";
    ui.error = null;
    render();
    try {
      const registration = await fetchRegistration(ui.sheetLink);
      setSheetLink(ui.sheetLink);
      const { playing, waiting } = expectedPlayers(registration);
      const movedUp = playing.filter((name) => registration.reserves.includes(name));
      // The session may have been cancelled while the sheet was loading.
      if (ui.picking === null) return;

      const plan = planSignUps(playing, store.snapshot().players);
      if (plan.newcomers.length > 0 || plan.returning.length > 0) {
        const changes = [
          ...plan.newcomers.map((n) => `add ${n.name}`),
          ...plan.returning.map((p) => `reactivate ${p.name}`),
        ];
        ui.busy = null;
        await commit(
          "Adding who signed up",
          admitSignUps(playing, NEW_PLAYER_STARS),
          `Registration: ${changes.join(", ")}`,
        );
        ui.busy = "Reading the registration";
        if (ui.picking === null) return;
      }

      const pool = store.snapshot().players;
      const known = matchNames(playing, pool);
      const added = plan.newcomers.filter((n) => !known.unknown.includes(n.name));
      const plain = added.filter((n) => n.lookalike === null).map((n) => n.name);
      ui.picking = new Set(known.ids);
      const level = "★".repeat(NEW_PLAYER_STARS);
      ui.importNote = {
        lines: [
          `Ticked ${String(known.ids.length)} who signed up.`,
          plain.length > 0 ? `New in the pool: ${plain.join(", ")} (${level}, change in Manage players).` : "",
          plan.returning.length > 0 ? listed("Active again", plan.returning.map((p) => p.name)) : "",
          movedUp.length > 0 ? listed("Moved up from reserve", movedUp) : "",
          waiting.length > 0 ? listed("Still on reserve", waiting) : "",
        ].filter((line) => line !== ""),
        ask: [
          ...added
            .filter((n) => n.lookalike !== null)
            .map(
              (n) =>
                `New: ${n.name} (${level}) — same person as ${n.lookalike ?? ""}? Rename or delete in Manage players.`,
            ),
          ...(known.unknown.length > 0 ? [listed("Could not add to the pool", known.unknown)] : []),
        ],
      };
    } catch (error) {
      ui.error = error instanceof Error ? error.message : "Could not read the registration.";
    } finally {
      ui.busy = null;
      render();
    }
  };

  const registrationImport = (): HTMLElement => {
    const box = el<HTMLElement>(`<div class="import"></div>`);
    const input = el<HTMLInputElement>(
      `<input type="url" inputmode="url" placeholder="Registration sheet link" aria-label="Registration sheet link" />`,
    );
    input.value = ui.sheetLink;
    input.addEventListener("input", () => {
      ui.sheetLink = input.value;
    });
    box.append(
      input,
      button(`<button>Tick who signed up</button>`, () => {
        void importRegistration();
      }),
    );
    if (ui.importNote !== null) {
      const note = el<HTMLElement>(`<div class="muted"></div>`);
      for (const line of ui.importNote.lines) note.append(el(`<div>${text(line)}</div>`));
      for (const line of ui.importNote.ask) note.append(el(`<div class="ask"><strong>${text(line)}</strong></div>`));
      box.append(note);
    }
    return box;
  };

  const screenAttendance = (db: Db, standings: Standings): HTMLElement => {
    const picking = ui.picking as Set<PlayerId>;
    const { screen } = shell();
    screen.replaceChildren();
    screen.append(header(undefined));

    const scroll = el<HTMLElement>(`<div class="scroll"><div class="pad"></div></div>`);
    const pad = scroll.firstElementChild as HTMLElement;
    const here = picking.size;

    pad.append(
      el(`<div><h1>Who turned up?</h1>
          <div class="muted" style="font-size:var(--step--1)">Set this once now. Late arrivals go in from the Pool tab.</div></div>`),
      registrationImport(),
      searchField(),
      el(`<div class="eyebrow">${String(here)} here · ${
        here % 2 === 0 ? "even sides" : "odd, so one side plays a player down"
      }</div>`),
    );

    for (const player of db.players.filter(matches)) {
      const on = picking.has(player.id);
      pad.append(
        button(
          `<button class="prow" aria-pressed="${String(on)}">
            ${avatarHtml(player, avatars)}
            <span><span class="nm">${text(player.name)}</span><br />
              <span class="stars">${starString(standings.get(player.id)?.stars ?? 3)}</span></span>
            <span class="rt">${on ? "here" : ""}</span>
          </button>`,
          () => {
            if (on) picking.delete(player.id);
            else picking.add(player.id);
            render();
          },
        ),
      );
    }

    screen.append(scroll);

    const foot = el<HTMLElement>(`<div class="sticky"></div>`);
    foot.append(
      button(
        `<button class="cta" ${here < 4 ? "disabled" : ""}>Make the teams · ${String(here)} here</button>`,
        () => {
          void (async () => {
            const attendees = [...picking];
            const { shortlist } = splitsFor(attendees, standings);
            const best = shortlist[0];
            if (!best) {
              ui.error = "Could not make teams from that many players.";
              render();
              return;
            }
            ui.shortlist = shortlist;
            ui.shortlistIndex = 0;
            if (await commit("Starting the session", startSession(attendees, best), "Start session")) {
              ui.picking = null;
              ui.importNote = null;
              ui.tab = "court";
              render();
            }
          })();
        },
      ),
      button(`<button class="cta ghost">Cancel</button>`, () => {
        ui.picking = null;
        ui.importNote = null;
        render();
      }),
    );
    screen.append(foot);
    return screen;
  };

  /**
   * One side of the court.
   *
   * Rosters are ordered by star band, then alphabetically. Sorting by rating
   * would be more useful to the organizer but would leak the within-band
   * ordering that stars exist to hide, and ordering by stars reveals nothing a
   * player cannot already see.
   */
  const half = (
    db: Db,
    label: string,
    side: PlayerId[],
    other: PlayerId[],
    session: Session,
    moved: PlayerId[],
    cls: string,
    standings: Standings,
    favoured: boolean,
  ): HTMLElement => {
    const ownCourt = onCourt(side.length, session.playersOnCourt);
    const otherCourt = onCourt(other.length, session.playersOnCourt);
    const short = missingPlayers(ownCourt, otherCourt) > 0;

    const notes: string[] = [];
    if (favoured) notes.push(`<span class="fav-badge">stronger</span>`);
    if (short) notes.push(`<span class="short-badge">a player down</span>`);
    else if (side.length > ownCourt) notes.push(`<span class="muted">${String(side.length)} rotating</span>`);

    const starsOf = (id: PlayerId): number => standings.get(id)?.stars ?? 3;
    const ordered = [...side].sort(
      (x, y) => starsOf(y) - starsOf(x) || nameOf(db, x).localeCompare(nameOf(db, y)),
    );

    return el(`<div class="half ${cls}">
        <div class="label"><span>${label}</span><span class="notes">${notes.join(" ")}</span></div>
        <ul class="roster">${ordered
          .map(
            (id) => `<li>
              <span class="n">${text(nameOf(db, id))}${
                moved.includes(id) ? ' <span class="moved">moved</span>' : ""
              }</span>
              <span class="stars">${starString(starsOf(id))}</span>
            </li>`,
          )
          .join("")}</ul>
      </div>`);
  };

  const tabCourt = (db: Db, session: Session, standings: Standings): HTMLElement => {
    const lineup = currentLineupOf(session);
    const wrap = el<HTMLElement>(`<div class="flexcol"></div>`);
    if (!lineup) return wrap;

    const played = setsForLineup(session, lineup.seq).length;
    const previous = session.lineups[session.lineups.length - 2];
    const moved = previous ? movedPlayers(previous, { sideA: lineup.sideA }, session.attendees) : [];

    const ratingsOf = (side: PlayerId[]) => side.map((id) => standings.get(id)?.rating ?? 1500);
    const strength = (side: PlayerId[], other: PlayerId[]) =>
      effectiveStrength(
        mean(ratingsOf(side)),
        missingPlayers(onCourt(side.length, session.playersOnCourt), onCourt(other.length, session.playersOnCourt)),
      );
    const strengthA = strength(lineup.sideA, lineup.sideB);
    const strengthB = strength(lineup.sideB, lineup.sideA);
    const gap = Math.abs(strengthA - strengthB);

    // "Even" means even by the balancer's own standard: inside the tolerance
    // band from #8, which is less than one set's rating movement, so calling it
    // a difference would be claiming more precision than the ratings have.
    const even = gap <= TOLERANCE;
    const goldFavoured = !even && strengthA > strengthB;
    const navyFavoured = !even && strengthB > strengthA;
    const chance = Math.round(100 * Math.max(expectedScore(strengthA, strengthB), expectedScore(strengthB, strengthA)));
    const verdict = even
      ? "even match"
      : `${goldFavoured ? teamA : teamB} stronger · ${String(chance)}%`;

    const court = el<HTMLElement>(`<div class="court"></div>`);
    court.append(half(db, teamA, lineup.sideA, lineup.sideB, session, moved, "side-gold", standings, goldFavoured));
    court.append(
      el(`<div class="net">
          <span class="sc">${String(ui.draft.a)} &ndash; ${String(ui.draft.b)}</span>
          <span class="meta">${verdict}<br />
            teams ${String(lineup.seq)} · ${String(played)} ${played === 1 ? "set" : "sets"}</span>
        </div>`),
    );
    court.append(half(db, teamB, lineup.sideB, lineup.sideA, session, moved, "side-navy", standings, navyFavoured));
    wrap.append(court);

    const sheet = el<HTMLElement>(`<div class="sheet"></div>`);
    const big = el<HTMLElement>(`<div class="bigscore"></div>`);
    const column = (key: "a" | "b", label: string): HTMLElement => {
      const col = el<HTMLElement>(`<div>
          <div class="eyebrow" style="text-align:center">${label}</div>
          <div class="n">${String(ui.draft[key])}</div>
          <div class="ctrls"></div>
        </div>`);
      const ctrls = col.querySelector(".ctrls") as HTMLElement;
      ctrls.append(
        button(`<button aria-label="one fewer point for ${label}">&minus;</button>`, () => {
          ui.draft[key] = Math.max(0, ui.draft[key] - 1);
          render();
        }),
        button(`<button aria-label="one more point for ${label}">+</button>`, () => {
          ui.draft[key] += 1;
          render();
        }),
      );
      return col;
    };
    big.append(column("a", teamA), el(`<div class="muted num" style="align-self:center">&ndash;</div>`), column("b", teamB));
    sheet.append(big);

    const row = el<HTMLElement>(`<div class="row"></div>`);
    // Shuffle and rebalance answer different moments, so only one is ever
    // offered: the pair side by side read as the same button (#5).
    if (played === 0) {
      row.append(
        button(`<button>Try another split</button>`, () => {
          void (async () => {
            if (ui.shortlist.length === 0) ui.shortlist = splitsFor(session.attendees, standings).shortlist;
            if (ui.shortlist.length < 2) {
              ui.error = "No equally fair alternative exists for this group.";
              render();
              return;
            }
            ui.shortlistIndex = (ui.shortlistIndex + 1) % ui.shortlist.length;
            const next = ui.shortlist[ui.shortlistIndex] as Candidate;
            await commit("Swapping the split", replaceCurrentLineup(next.sideA, next.sideB), "Try another split");
          })();
        }),
      );
    } else {
      row.append(
        button(`<button>Rebalance</button>`, () => {
          void (async () => {
            const { shortlist } = splitsFor(session.attendees, standings, { sideA: lineup.sideA }, session);
            const next = shortlist[0];
            if (!next) {
              ui.error = "No different split is possible for this group.";
              render();
              return;
            }
            ui.shortlist = shortlist;
            ui.shortlistIndex = 0;
            const who = movedPlayers({ sideA: lineup.sideA }, next, session.attendees)
              .map((id) => nameOf(db, id))
              .join(" and ");
            await commit("Rebalancing", appendLineup(next.sideA, next.sideB, `swapped ${who}`), "Rebalance teams");
          })();
        }),
      );
    }
    row.append(
      button(`<button class="primary">Save set</button>`, () => {
        void (async () => {
          if (ui.draft.a === ui.draft.b) {
            ui.error = "A set cannot be a draw.";
            render();
            return;
          }
          if (await commit("Saving the set", recordSet(ui.draft.a, ui.draft.b), `Set ${String(ui.draft.a)}-${String(ui.draft.b)}`)) {
            ui.draft = { a: 25, b: 20 };
            render();
          }
        })();
      }),
    );
    sheet.append(row);
    sheet.append(
      el(`<div class="hint">${
        played === 0
          ? "Same ratings, a different split — every option is within 15 pts of fairest."
          : "New teams from ratings as they are now, moving at least two players."
      }</div>`),
    );
    wrap.append(sheet);
    return wrap;
  };

  const tabPool = (db: Db, session: Session, standings: Standings): HTMLElement => {
    const scroll = el<HTMLElement>(`<div class="scroll"><div class="pad"></div></div>`);
    const pad = scroll.firstElementChild as HTMLElement;
    pad.append(searchField(), el(`<div class="eyebrow">Tap to add a late arrival or remove someone who left</div>`));

    for (const player of db.players.filter(matches)) {
      const here = session.attendees.includes(player.id);
      const standing = standings.get(player.id);
      pad.append(
        button(
          `<button class="prow" aria-pressed="${String(here)}">
            ${avatarHtml(player, avatars)}
            <span><span class="nm">${text(player.name)}</span><br />
              <span class="stars">${starString(standing?.stars ?? 3)}</span></span>
            <span class="rt">${String(standing?.setsPlayed ?? 0)} sets</span>
          </button>`,
          () => {
            void commit(
              here ? "Removing from tonight" : "Adding to tonight",
              setAttendance(player.id, !here),
              `${here ? "Remove" : "Add"} ${player.name}`,
            );
          },
        ),
      );
    }
    pad.append(
      button(`<button class="cta ghost">Manage players</button>`, () => {
        ui.view = "players";
        ui.query = "";
        render();
      }),
      el(`<div class="muted" style="font-size:var(--step--1)">Stars are all a player is ever
        shown. Changing who is here does not re-make the teams on its own.</div>`),
    );
    return scroll;
  };

  const tabTonight = (db: Db, session: Session): HTMLElement => {
    const scroll = el<HTMLElement>(`<div class="scroll"><div class="pad"></div></div>`);
    const pad = scroll.firstElementChild as HTMLElement;

    if (session.sets.length === 0) {
      pad.append(el(`<div class="muted">No sets yet. Save one from the Court tab and it appears here
          under the teams that played it.</div>`));
      return scroll;
    }

    // Grouped under the lineup that played them, named by its actual rosters.
    for (const lineup of session.lineups) {
      const sets = setsForLineup(session, lineup.seq);
      if (sets.length === 0) continue;
      const card = el<HTMLElement>(`<div class="lineupcard">
          <header>
            <span class="eyebrow">Teams ${String(lineup.seq)}${lineup.note ? ` · ${text(lineup.note)}` : ""}</span>
            <span class="vs"><span class="g">${lineup.sideA.map((id) => text(nameOf(db, id))).join(", ")}</span><br />
              <span class="n">${lineup.sideB.map((id) => text(nameOf(db, id))).join(", ")}</span></span>
          </header><ul></ul>
        </div>`);
      const list = card.querySelector("ul") as HTMLElement;
      for (const set of sets) {
        list.append(
          el(`<li><span class="sc">${String(set.sideA.points)}&ndash;${String(set.sideB.points)}</span>
              <span class="who">${set.sideA.points > set.sideB.points ? teamA : teamB}</span></li>`),
        );
      }
      pad.append(card);
    }

    pad.append(
      button(`<button class="cta ghost">Undo the last set</button>`, () => {
        void commit("Removing the last set", deleteLastSet(), "Undo last set");
      }),
      el(`<div class="muted" style="font-size:var(--step--1)">Rating moves are organizer-only. Stars
          move when you end the session.</div>`),
    );
    return scroll;
  };

  const screenEnded = (db: Db, id: string): HTMLElement => {
    const session = db.sessions.find((s) => s.id === id);
    const { screen, pad } = shell();
    if (!session) return screen;

    // Stars "before" come from replaying the log up to but NOT including this
    // session, so the comparison is exact rather than remembered.
    //
    // This used to replay with the session merely left *open*, which worked
    // only because closing was what evaluated bands. Since ADR 0004 a band
    // follows the rating immediately, so leaving the session open would give
    // the identical standing and this screen would report that nobody ever
    // changed band.
    const index = db.sessions.findIndex((s) => s.id === id);
    const before = replay({ ...db, sessions: db.sessions.slice(0, index) });
    const after = replay(db);
    const changed = session.attendees
      .map((playerId) => ({
        id: playerId,
        from: before.get(playerId)?.stars ?? 3,
        to: after.get(playerId)?.stars ?? 3,
      }))
      .filter((row) => row.from !== row.to);

    pad.append(
      el(`<div><div class="eyebrow">${text(session.label)}</div><h1>That's the evening</h1></div>`),
      el(`<div class="statline"><span class="big num">${String(session.sets.length)}</span>
          <span class="muted">sets across ${String(session.lineups.length)} ${
            session.lineups.length === 1 ? "lineup" : "lineups"
          }<br /><span class="eyebrow">${String(session.attendees.length)} players</span></span></div>`),
    );

    if (changed.length === 0) {
      pad.append(el(`<div class="statline"><span class="muted">Nobody changed star band tonight. That
          is the normal outcome — bands are 150 points wide and a set moves about 12.</span></div>`));
    } else {
      const byId = playerById(db);
      for (const row of changed) {
        const player = byId.get(row.id);
        if (!player) continue;
        pad.append(
          el(`<div class="statline">${avatarHtml(player, avatars)}
              <span><span class="nm">${text(player.name)}</span><br />
                <span class="stars">${starString(row.to)}</span></span>
              <span class="${row.to > row.from ? "up" : "down"}" style="margin-left:auto">
                ${row.to > row.from ? "&#9650;" : "&#9660;"} ${String(row.from)} &rarr; ${String(row.to)}</span>
            </div>`),
        );
      }
    }

    pad.append(
      button(`<button class="cta">Done</button>`, () => {
        ui.endedSessionId = null;
        render();
      }),
      button(`<button class="cta ghost">Delete this session</button>`, () => {
        ui.endedSessionId = null;
        ui.view = "sessions";
        ui.confirmDelete = id;
        render();
      }),
    );
    return screen;
  };

  // ------------------------------------------------------- player management

  /** 1–5 stars, tappable. The only level control a person ever sees. */
  const starPicker = (current: number, onPick: (stars: number) => void): HTMLElement => {
    const row = el<HTMLElement>(`<div class="starpick" role="group" aria-label="Starting level"></div>`);
    for (let stars = 1; stars <= 5; stars += 1) {
      const chosen = stars === current;
      row.append(
        button(
          `<button aria-pressed="${String(chosen)}" aria-label="${String(stars)} stars">${"★".repeat(stars)}</button>`,
          () => onPick(stars),
        ),
      );
    }
    return row;
  };

  const screenPlayers = (db: Db, standings: Standings): HTMLElement => {
    const screen = el<HTMLElement>(`<div class="phone"></div>`);
    const head = el<HTMLElement>(`<div class="shead"><span class="t">Players</span></div>`);
    head.append(
      button(`<button>Done</button>`, () => {
        ui.view = "session";
        ui.editing = null;
        ui.query = "";
        render();
      }),
    );
    screen.append(head);

    const scroll = el<HTMLElement>(`<div class="scroll"><div class="pad"></div></div>`);
    const pad = scroll.firstElementChild as HTMLElement;
    pad.append(
      el(`<div class="eyebrow">${String(db.players.length)} in the pool · ${String(
        db.players.filter((p) => p.active).length,
      )} active</div>`),
      searchField(),
    );

    for (const player of db.players.filter(matches)) {
      const standing = standings.get(player.id);
      const played = setsPlayedBy(db, player.id);
      const row = button(
        `<button class="prow" aria-pressed="${String(player.active)}">
          ${avatarHtml(player, avatars)}
          <span><span class="nm">${text(player.name)}</span><br />
            <span class="stars">${starString(standing?.stars ?? 3)}</span>
            <span class="muted" style="font-size:var(--step--1)">${
              player.active ? "" : " · inactive"
            }</span></span>
          <span class="rt">${String(played)} sets</span>
        </button>`,
        () => {
          ui.editing = ui.editing === player.id ? null : player.id;
          render();
        },
      );
      pad.append(row);

      if (ui.editing === player.id) pad.append(editPanel(player, played));
    }

    screen.append(scroll);

    const foot = el<HTMLElement>(`<div class="sticky"></div>`);
    foot.append(
      button(`<button class="cta">Add players</button>`, () => {
        ui.view = "add-players";
        ui.pasteText = "";
        ui.query = "";
        render();
      }),
    );
    screen.append(foot);
    return screen;
  };

  const editPanel = (player: Player, played: number): HTMLElement => {
    const panel = el<HTMLElement>(`<div class="card"></div>`);

    const nameField = el<HTMLElement>(`<label class="field">
        <span class="eyebrow">Name</span>
        <input type="text" value="${text(player.name)}" aria-label="Name" />
      </label>`);
    const nameInput = nameField.querySelector("input") as HTMLInputElement;
    panel.append(nameField);
    panel.append(
      button(`<button class="cta ghost">Save name</button>`, () => {
        const next = nameInput.value.trim();
        if (next.length === 0) {
          ui.error = "A player needs a name.";
          render();
          return;
        }
        void commit("Renaming", renamePlayer(player.id, next), `Rename to ${next}`);
      }),
    );

    panel.append(el(`<div><span class="eyebrow">Starting level</span>
        <div class="muted" style="font-size:var(--step--1)">This is where their rating
        <em>began</em>. Changing it re-settles their whole history, which is how a wrong
        first guess gets fixed.</div></div>`));
    panel.append(
      starPicker(seedStarsOf(player), (stars) => {
        void commit("Changing starting level", setSeedStars(player.id, stars), `Seed ${player.name} at ${String(stars)} stars`);
      }),
    );

    panel.append(
      button(
        `<button class="cta ghost">${player.active ? "Mark inactive" : "Mark active"}</button>`,
        () => {
          void commit(
            player.active ? "Marking inactive" : "Marking active",
            setPlayerActive(player.id, !player.active),
            `${player.active ? "Deactivate" : "Activate"} ${player.name}`,
          );
        },
      ),
    );

    if (played === 0) {
      panel.append(
        button(`<button class="cta ghost">Delete</button>`, () => {
          void (async () => {
            if (await commit("Deleting", removePlayer(player.id), `Delete ${player.name}`)) {
              ui.editing = null;
              render();
            }
          })();
        }),
      );
    } else {
      panel.append(el(`<div class="muted" style="font-size:var(--step--1)">${text(player.name)} has
          played ${String(played)} ${played === 1 ? "set" : "sets"}, so they cannot be deleted —
          their results are part of everyone's ratings. Mark them inactive instead.</div>`));
    }

    return panel;
  };

  const screenAddPlayers = (db: Db): HTMLElement => {
    const screen = el<HTMLElement>(`<div class="phone"></div>`);
    const head = el<HTMLElement>(`<div class="shead"><span class="t">Add players</span></div>`);
    head.append(
      button(`<button>Back</button>`, () => {
        ui.view = "players";
        render();
      }),
    );
    screen.append(head);

    const scroll = el<HTMLElement>(`<div class="scroll"><div class="pad"></div></div>`);
    const pad = scroll.firstElementChild as HTMLElement;
    pad.append(el(`<p class="muted" style="margin:0">Paste names — one per line, or straight out of
        the booking sheet. Numbering, reserve labels, prices and payment columns are thrown away.</p>`));

    const area = el<HTMLElement>(`<label class="field">
        <span class="eyebrow">Names</span>
        <textarea rows="8" aria-label="Names to add" placeholder="Maria Sz.&#10;Vadim&#10;Cheba"></textarea>
      </label>`);
    const textarea = area.querySelector("textarea") as HTMLTextAreaElement;
    textarea.value = ui.pasteText;
    textarea.addEventListener("input", () => {
      ui.pasteText = textarea.value;
      render({ refocusPaste: true });
    });
    pad.append(area);

    const parsed = parseRoster(ui.pasteText, db.players);

    pad.append(el(`<div><span class="eyebrow">Starting level for all of these</span>
        <div class="muted" style="font-size:var(--step--1)">Set it per player afterwards if they
        differ — that is the usual case.</div></div>`));
    pad.append(
      starPicker(ui.pasteStars, (stars) => {
        ui.pasteStars = stars;
        render();
      }),
    );

    if (parsed.additions.length > 0) {
      pad.append(
        el(`<div class="card"><h2>Will add ${String(parsed.additions.length)}</h2>
            <div>${parsed.additions.map((n) => text(n)).join(" · ")}</div></div>`),
      );
    }
    if (parsed.duplicates.length > 0) {
      pad.append(
        el(`<div class="card"><h2>Already in the pool</h2>
            <div class="muted">${parsed.duplicates.map((n) => text(n)).join(" · ")}</div></div>`),
      );
    }
    if (parsed.ignored.length > 0) {
      pad.append(
        el(`<details class="tools"><summary>Ignored ${String(parsed.ignored.length)} lines</summary>
            <div class="muted" style="font-size:var(--step--1)">${parsed.ignored
              .slice(0, 30)
              .map((n) => text(n))
              .join(" · ")}</div></details>`),
      );
    }

    screen.append(scroll);

    const foot = el<HTMLElement>(`<div class="sticky"></div>`);
    foot.append(
      button(
        `<button class="cta" ${parsed.additions.length === 0 ? "disabled" : ""}>Add ${String(
          parsed.additions.length,
        )} ${parsed.additions.length === 1 ? "player" : "players"}</button>`,
        () => {
          void (async () => {
            const names = parsed.additions;
            if (
              await commit(
                "Adding players",
                addPlayers(names, ui.pasteStars),
                `Add ${String(names.length)} players`,
              )
            ) {
              ui.pasteText = "";
              ui.view = "players";
              render();
            }
          })();
        },
      ),
    );
    screen.append(foot);
    return screen;
  };

  /**
   * Every session, with delete and reopen.
   *
   * Deleting is safe in a way that is worth stating: ratings are replayed from
   * the set log, so a deleted session leaves nothing behind — which is what
   * makes a practice run genuinely throwaway.
   */
  const screenSessions = (db: Db, standings: Standings): HTMLElement => {
    const screen = el<HTMLElement>(`<div class="phone"></div>`);
    const head = el<HTMLElement>(`<div class="shead"><span class="t">Sessions</span></div>`);
    head.append(
      button(`<button>Done</button>`, () => {
        ui.view = "session";
        ui.confirmDelete = null;
        render();
      }),
    );
    screen.append(head);

    const scroll = el<HTMLElement>(`<div class="scroll"><div class="pad"></div></div>`);
    const pad = scroll.firstElementChild as HTMLElement;

    if (db.sessions.length === 0) {
      pad.append(el(`<div class="muted">No sessions yet.</div>`));
      screen.append(scroll);
      return screen;
    }

    pad.append(
      el(`<p class="muted" style="margin:0;font-size:var(--step--1)">Deleting a session removes its
          results completely — every rating and star goes back to exactly what it was. That is how
          a practice run is thrown away.</p>`),
    );

    const totalSets = db.sessions.reduce((t, s2) => t + s2.sets.length, 0);
    pad.append(
      el(`<div class="eyebrow">${String(db.sessions.length)} ${
        db.sessions.length === 1 ? "session" : "sessions"
      } · ${String(totalSets)} sets · ${String(standings.size)} players</div>`),
    );

    for (const session of [...db.sessions].reverse()) {
      const time = sessionTime(session);
      const card = el<HTMLElement>(`<div class="lineupcard">
          <header>
            <span class="eyebrow">${text(session.label)}${time ? ` · ${time}` : ""} ${
              session.closedAt === null ? "· OPEN" : ""
            }</span>
            <span class="vs">${String(session.sets.length)} ${
              session.sets.length === 1 ? "set" : "sets"
            } · ${String(session.lineups.length)} ${
              session.lineups.length === 1 ? "lineup" : "lineups"
            } · ${String(session.attendees.length)} players</span>
          </header>
        </div>`);

      const actions = el<HTMLElement>(`<div class="row" style="padding:10px 12px"></div>`);

      const isLast = db.sessions[db.sessions.length - 1]?.id === session.id;
      if (session.closedAt !== null && isLast && !openSessionOf(db)) {
        actions.append(
          button(`<button>Reopen</button>`, () => {
            void (async () => {
              if (await commit("Reopening", reopenLastSession(), `Reopen ${session.label}`)) {
                ui.view = "session";
                ui.tab = "court";
                render();
              }
            })();
          }),
        );
      }

      if (ui.confirmDelete === session.id) {
        actions.append(
          button(`<button class="primary">Really delete</button>`, () => {
            void (async () => {
              if (await commit("Deleting the session", deleteSession(session.id), `Delete ${session.label}`)) {
                ui.confirmDelete = null;
                render();
              }
            })();
          }),
          button(`<button>Keep</button>`, () => {
            ui.confirmDelete = null;
            render();
          }),
        );
      } else {
        actions.append(
          button(`<button>Delete</button>`, () => {
            ui.confirmDelete = session.id;
            render();
          }),
        );
      }

      card.append(actions);
      pad.append(card);
    }

    screen.append(scroll);
    return screen;
  };

  const shell = (): { screen: HTMLElement; pad: HTMLElement } => {
    const screen = el<HTMLElement>(`<div class="phone"><div class="pad"></div></div>`);
    return { screen, pad: screen.firstElementChild as HTMLElement };
  };

  // ------------------------------------------------------------- render

  function render(options?: { refocusSearch?: boolean; refocusPaste?: boolean }): void {
    const db = store.snapshot();
    const standings = replay(db);
    const session = openSessionOf(db);

    let screen: HTMLElement;
    if (ui.view === "sessions") {
      screen = screenSessions(db, standings);
    } else if (ui.view === "add-players") {
      screen = screenAddPlayers(db);
    } else if (ui.view === "players") {
      screen = screenPlayers(db, standings);
    } else if (ui.endedSessionId !== null) {
      screen = screenEnded(db, ui.endedSessionId);
    } else if (ui.picking !== null) {
      screen = screenAttendance(db, standings);
    } else if (!session) {
      screen = screenIdle(db);
    } else {
      screen = el<HTMLElement>(`<div class="phone"></div>`);
      screen.append(header(session), tabs(session));
      screen.append(
        ui.tab === "court"
          ? tabCourt(db, session, standings)
          : ui.tab === "pool"
            ? tabPool(db, session, standings)
            : tabTonight(db, session),
      );
    }

    const strip = syncStrip();
    if (strip) screen.prepend(strip);
    const note = banner();
    if (note) screen.prepend(note);

    root.replaceChildren(screen);

    if (options?.refocusSearch === true) {
      const input = root.querySelector<HTMLInputElement>(".search input");
      if (input) {
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
      }
    }
    if (options?.refocusPaste === true) {
      const area = root.querySelector<HTMLTextAreaElement>("textarea");
      if (area) {
        area.focus();
        area.setSelectionRange(area.value.length, area.value.length);
      }
    }
  }

  render();
}

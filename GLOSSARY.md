# teambalance

Balancing recreational indoor volleyball teams by a hidden per-player rating, and updating that rating from recorded set results.

## Language

### The people

**Player**:
Someone known to the system, identified by a stable id and carrying an editable display name. Never deleted — a player who stops attending is deactivated, because their past sets must keep replaying.
_Avoid_: user, member, account

**Pool**:
Every player known to the system, active or not. Currently 19 people, drawn from the registration sheet.
_Avoid_: roster, squad, team list

**Attendee**:
A player marked as present for a particular session. Typically 10–14 of the pool.
_Avoid_: participant, signup

**Credited player**:
A player recorded on one side of a set, whose rating moves as a result of it. In a side of seven, all seven are credited: the seventh rotates in rather than sitting out.

**Organizer**:
The single person who operates the app. There is exactly one writer and there are no player accounts.
_Avoid_: admin, owner

### The play

**Session**:
One booked slot of play — in practice a Sunday 11:00–13:00 court booking. Carries its attendees, its lineups and its sets.
_Avoid_: event, game night, evening, meetup

**Registration**:
The organizer's booking sheet, where players sign up for a slot and are listed as places 1–12 plus reserves. It owns who is *expected*; the app owns who actually turned up. Payment and MultiSport status live there and are deliberately not modelled here. Reading it adds newcomers to the pool and reactivates returning players (ADR 0006).
_Avoid_: signup sheet, attendance list

**Lineup**:
A generated team assignment — the *plan*. A session has a sequence of them, because a rebalance appends the next one rather than editing the current one.
_Avoid_: split, teams, draft

**Set**:
One scored game to 25, win by two. The rated event: the unit a rating reacts to. A set snapshots its own rosters and point totals — the *record*, which may legitimately differ from the lineup that planned it.
_Avoid_: game, match, round

**Rebalance**:
Ending the current lineup mid-session and generating the next one from the players' current ratings. Must move at least two players.
_Avoid_: reshuffle, re-draft, swap

**Short-handed**:
Playing with fewer than the session's on-court count, as a side of five against six. Costs the side effective strength in both the rating expectation and the balancer.
_Avoid_: a man down, undermanned

**Mate**:
Another player credited with the same set on the same side. Counted from the set records, so a lineup that was planned and never played makes nobody anybody's mate. An opponent is not a mate, and the two are deliberately never summed into one "connection" figure — that would leave a strong number ambiguous between always together and always opposed.
_Avoid_: teammate, partner, connection

**Played week**:
One week of a player's record, keyed by the Monday of its ISO week. The grain the profile's week chart is drawn at, because the pool books one slot a week. Two sessions in one calendar week are one played week, and a week with no sets is still a played week — an absence is part of the record, not a gap in it.
_Avoid_: gameweek, matchweek, round

### The numbers

**Rating**:
A player's hidden numeric strength, starting at 1500. Never shown to players. Derived by replaying the set log, never stored.
_Avoid_: Elo, score, level, points

**Star band**:
The coarse 1–5 display a player is actually shown, derived from their rating at session boundaries. Everyone starts at three stars.
_Avoid_: level, tier, rank, grade

**Provisional**:
A player with fewer than twelve sets played, whose rating moves faster because it is still converging from the uniform starting value.
_Avoid_: unranked, new, calibrating

**Pin**:
A manual constraint on the balancer: two players forced onto the same side, or forced apart. The organizer's escape hatch for what the ratings cannot see.
_Avoid_: lock, constraint, override

**Tie**:
How much two players have played together: the sets they shared a side in, and that count as a share of one of them. The share is **asymmetric** — a newcomer's only session alongside a regular is most of the newcomer's record and little of the regular's — so a tie is always read from one player's side, and the profile shows the subject's.
_Avoid_: bond, affinity, link strength

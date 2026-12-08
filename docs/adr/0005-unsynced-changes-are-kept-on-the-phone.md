# Unsynced changes are kept on the phone

When a write to GitHub fails after the retries in `github.ts`, the change is no longer thrown away. It stays on screen, is saved to the phone's `localStorage` together with the rest of the document, and is marked **not synced yet** until GitHub accepts it. This reverses the v1 position, stated in `github.ts` and `store.ts`, that there is no offline queue and a failed write leaves the screen exactly as it was.

Night one (#25) is the reason. The hall wifi and GitHub's 500s are worst at exactly the moment a set's score has just been typed in, and the v1 rule turned every one of those moments into "type it again later, if you remember the score". A score on a phone that is honestly marked unsynced is better than a score nobody kept.

## Consequences

- **"Never pretend it saved" still holds, in a different way.** v1 kept it by refusing to show an unstored change. Now the change is shown, and a strip saying *Not synced yet — N changes kept on this phone* stays up until GitHub has stored it. The screen can now be ahead of GitHub, but it always says so.
- **The queue holds a document, not a list of operations.** The phone keeps the whole document, the sha it was built on, and the commit messages of the waiting changes. A flush is one ordinary write of that document with that sha, so the blob-sha precondition (ADR 0001) still guards it, and the commit message lists every change it carries. Nothing about the stored data format changes.
- **A flush that meets a conflict does not merge.** If the stored document already equals the phone's, the earlier write landed and only its response was lost, so the change counts as stored. Otherwise the organizer chooses between *Keep this phone's version* and *Use the stored data*. That should only happen when two people drive one session at once, which ADR 0001 already rules out socially. Merging two documents automatically would be guessing.
- **A change that is not waiting on others is re-applied on a conflict.** Here the operation is still in hand, so it is applied once more on top of the fresher document (#27). This is the case of a write that landed but lost its answer, met on the retry.
- **The phone's copy is used to open the app when GitHub cannot be read.** It is never used when no copy exists or the copy is empty, so a failed read is still never shown as an empty pool. A rejected token still goes to the token screen.
- **There is no service worker.** If the page itself cannot load, nothing here helps. The tab already open at the hall is the case that matters.

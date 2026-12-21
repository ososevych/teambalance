import { DATA_REPO } from "./config.js";
import {
  clearAvatarCache,
  clearToken,
  getToken,
  isCredentialProblem,
  loadAvatars,
  setToken,
  StorageError,
} from "./storage/github.js";
import { Store } from "./storage/store.js";
import { mountApp } from "./ui/app.js";
import { el, text } from "./ui/dom.js";
import { applySeason, resolveSeason } from "./ui/season.js";

const season = resolveSeason();
applySeason(season);

const app = document.getElementById("app");
if (!app) throw new Error("missing #app");

function renderTokenScreen(error?: string): void {
  app!.replaceChildren();
  const screen = el<HTMLElement>(`<div class="phone"><div class="pad"></div></div>`);
  const pad = screen.firstElementChild as HTMLElement;

  pad.append(
    el(`<div><div class="eyebrow">teambalance · hosting</div><h1>Paste your access token</h1></div>`),
    el(`<p class="muted" style="margin:0">This is the <strong>organizer</strong> side — recording
        attendance, teams and scores. It writes straight into the data repo, so it needs a token
        of your own. The token is stored only on this phone and never leaves it except to talk
        to GitHub.</p>`),
    el(`<p class="muted" style="margin:0">Just here to look at ratings? That is the
        <a href="./dashboard.html">players' dashboard</a> — no token needed.</p>`),
  );

  if (error !== undefined) pad.append(el(`<div class="notice">${text(error)}</div>`));

  const field = el<HTMLElement>(`<label class="field">
      <span class="eyebrow">Fine-grained personal access token</span>
      <input type="password" inputmode="text" autocomplete="off" spellcheck="false"
             placeholder="github_pat_..." aria-label="Access token" />
    </label>`);
  const input = field.querySelector("input") as HTMLInputElement;
  pad.append(field);

  const save = el<HTMLButtonElement>(`<button class="cta" disabled>Connect</button>`);
  input.addEventListener("input", () => {
    save.disabled = input.value.trim().length === 0;
  });
  save.addEventListener("click", () => {
    setToken(input.value);
    void boot();
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !save.disabled) save.click();
  });
  pad.append(save);

  pad.append(el(`<div class="card">
      <h2>Getting a token — about two minutes</h2>
      <p class="muted" style="margin:0 0 10px">
        Open <a href="https://github.com/settings/personal-access-tokens/new" target="_blank"
        rel="noopener noreferrer">github.com/settings/personal-access-tokens/new</a>
        and fill in four fields. Everything else can stay as it is.</p>
      <ol class="steps">
        <li><strong>Resource owner:</strong> <code>${DATA_REPO.owner}</code> — not your own
          account. The data lives in the organization, and a fine-grained token can only reach
          repos owned by whoever you pick here.</li>
        <li><strong>Repository access:</strong> only selected repositories &rarr;
          <code>${DATA_REPO.repo}</code>.</li>
        <li><strong>Permissions:</strong> Repository permissions &rarr; <code>Contents</code>
          &rarr; <strong>Read and write</strong>. Nothing else is needed.</li>
        <li><strong>Expiration:</strong> 1 year, and put a reminder in your calendar a week
          before — otherwise it expires on a Sunday morning.</li>
      </ol>
      <p class="muted" style="margin:10px 0 0">Press <strong>Generate token</strong>, copy it,
        paste it above. Save a copy in your password manager: that is the recovery plan when this
        phone forgets it. If it ever leaks, revoke it on the same page — the worst anyone can do
        with it is edit volleyball scores.</p>
    </div>`));

  app!.append(screen);
  input.focus();
}

/**
 * A load that failed for a reason other than the token: GitHub hiccuped or the
 * hall wifi dropped. The token is fine, so the way out is to try again, not to
 * re-paste it (#25).
 */
function renderLoadFailed(message: string): void {
  app!.replaceChildren();
  const screen = el<HTMLElement>(`<div class="phone"><div class="pad"></div></div>`);
  const pad = screen.firstElementChild as HTMLElement;
  pad.append(
    el(`<div><div class="eyebrow">teambalance · hosting</div><h1>Could not load the data</h1></div>`),
    el(`<div class="notice">${text(message)}</div>`),
    el(`<p class="muted" style="margin:0">Nothing has been lost — the data is safe in the repo.
        This screen only means this phone could not read it just now.</p>`),
  );
  const retry = el<HTMLButtonElement>(`<button class="cta">Try again</button>`);
  retry.addEventListener("click", () => void boot());
  const other = el<HTMLButtonElement>(`<button class="cta ghost">Use a different token</button>`);
  other.addEventListener("click", () => forgetToken());
  pad.append(retry, other);
  app!.append(screen);
}

const forgetToken = (): void => {
  clearToken();
  clearAvatarCache();
  renderTokenScreen();
};

async function boot(): Promise<void> {
  const token = getToken();
  if (token === null) {
    renderTokenScreen();
    return;
  }

  app!.replaceChildren(el(`<div class="phone"><div class="pad"><p class="muted">Loading…</p></div></div>`));

  try {
    // Independent reads, so neither waits on the other. `loadAvatars` already
    // degrades to no photos on its own, so only the document can fail boot.
    const [store, avatars] = await Promise.all([Store.open(token), loadAvatars(token)]);
    mountApp({ root: app!, store, avatars, token, onForgetToken: forgetToken, season });
  } catch (error) {
    // Never fail quietly. An app that looks empty when it is actually broken is
    // the one thing that must not happen at the hall. And only a rejected
    // token belongs on the token screen — a 500 is not a credential problem.
    const message =
      error instanceof StorageError ? error.message : "Could not reach GitHub. Check the connection and try again.";
    if (isCredentialProblem(error)) renderTokenScreen(message);
    else renderLoadFailed(message);
  }
}

void boot();

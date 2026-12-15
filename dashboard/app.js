// Bedrock console — shell, auth and routing.
//
// Vanilla ES modules on purpose. The viewer is a single static file with no
// build step; splitting the product across a bundled framework app and an
// unbundled viewer would mean maintaining two toolchains for one thing.

import {
  db, state, CONFIGURED, $, esc, fmtT, fmtOz, fmtInt, fmtDate, slugify,
  toast, fail, modal, closeModal, skeleton, wire,
} from "./lib/ui.js";
import { CONFIG } from "./config.js";

/* The IRis eye, inline. IRis is a different product on a different
   domain, so a <img src> here would make this table depend on that
   site being up to draw a 17px button -- and a broken image where an
   action should be is worse than no action at all. The red pupil is
   IRis's own mark colour; everything else takes the button's. */
const IRIS_MARK = `<svg width="17" height="17" viewBox="0 0 32 32" aria-hidden="true"
  style="display:block">
  <path d="M2.5 16C7 8.6 12 6.5 16 6.5S25 8.6 29.5 16C25 23.4 20 25.5 16 25.5S7 23.4 2.5 16Z"
    fill="none" stroke="currentColor" stroke-width="2.3" stroke-linejoin="round"/>
  <circle cx="16" cy="16" r="5.6" fill="none" stroke="currentColor" stroke-width="2.3"/>
  <circle cx="16" cy="16" r="2.5" fill="#B3382A"/>
</svg>`;

import { ingestWizard, uploadAux, putAux, routeFiles, purgeDatasetFiles } from "./ingest.js";
import { sniff } from "./lib/formats.js";
import { renderDeck, copyCardFor, copyIrisLinkFor } from "./deck.js";
import { renderDrilling, syncFromUpload } from "./drilling.js";
import { renderStudio, teardownStudio } from "./studio.js";
import { STAGES, stageEvidence } from "./lib/stage.js";
import { paletteFrom, BRAND_FALLBACK } from "./lib/palette.js";

const view = $("view");

// ------------------------------------------------------------------ boot ---
let booted = false;
async function boot() {
  if (!CONFIGURED) return renderSetup();
  view.innerHTML = skeleton(4);

  // Render from the auth listener so the first paint reflects a restored
  // session rather than the moment before it lands. Worth being precise about
  // the failure this guards against: RLS answers an unauthenticated read with an
  // empty set, not an error, so anything that queries too early looks like a
  // brand new account rather than a broken one.
  // Read the fragment BEFORE the client does. supabase-js is on implicit flow,
  // so a successful Google sign-in comes back as "#access_token=…" and it
  // consumes that itself. A refusal comes back as "#error=access_denied…" with
  // no session, which it has no reason to keep — so if we do not take it here
  // it is gone, and a cancelled sign-in looks identical to never having tried.
  const frag = new URLSearchParams(location.hash.replace(/^#/, ""));
  if (frag.get("error")) {
    const why = (frag.get("error_description") || frag.get("error") || "")
      .replace(/\+/g, " ");
    state.authError = /access_denied/.test(frag.get("error") || "")
      ? "Google sign-in was cancelled. Nothing was shared."
      : why || "Google sign-in did not complete.";
    // Strip it, or a reload re-shows an error about something already resolved.
    history.replaceState(null, "", location.pathname + location.search);
  }

  db.auth.onAuthStateChange((event) => {
    booted = true;
    // A reset link arrives as a real session, so this is the only moment the
    // console can tell "they came here to set a password" from "they signed in".
    // Latched rather than handled inline: route() runs straight after and would
    // otherwise render Projects over the top of it.
    if (event === "PASSWORD_RECOVERY") state.recovery = true;
    route();
  });

  // INITIAL_SESSION always fires, but never leave the console on a skeleton if
  // it somehow does not.
  setTimeout(() => { if (!booted) route(); }, 2000);
}

function chromeOff() {
  document.querySelector("#rail nav").innerHTML = "";
  $("who").textContent = "";
  $("signout").style.display = "none";
}

function renderSetup() {
  chromeOff();
  view.innerHTML = `
    <header class="page">
      <span class="eyebrow">Setup</span>
      <h1>Connect a Supabase project</h1>
      <p>The console needs somewhere to keep projects, decks and view analytics.
         Create a Supabase project, apply the migrations in
         <code>supabase/migrations</code>, then paste its URL and anon key below.
         Step-by-step instructions are in <code>docs/BACKEND.md</code>.</p>
    </header>
    <div class="panel" style="max-width:560px">
      <div class="field">
        <label for="su">Project URL</label>
        <input type="text" id="su" placeholder="https://xxxxxxxx.supabase.co" spellcheck="false">
      </div>
      <div class="field">
        <label for="sk">Anon key</label>
        <input type="text" id="sk" placeholder="eyJhbGciOi…" spellcheck="false">
      </div>
      <p class="hintline">The anon key belongs in a browser — every table denies
         it by default. Never paste the service role key here.</p>
      <button class="btn primary" id="sv" style="margin-top:12px">Connect</button>
    </div>`;
  $("sv").onclick = () => {
    const u = $("su").value.trim(), k = $("sk").value.trim();
    if (!u || !k) return toast("Both fields are required.", true);
    window.bedrockUse(u, k);
  };
}

/* Sign in, create an account, or ask for a reset — one screen, three modes.
 *
 * Email + password, not a magic link. A link every single time is a mailbox
 * round trip to read your own deck, and it puts mail delivery in the path of
 * every login. Email now appears exactly once, to prove the address.
 *
 * "Forgot password" replaces the magic link rather than sitting beside it: both
 * were the same gesture — mail me something that signs me in — and offering two
 * doors to one room only makes the room harder to describe.
 *
 * The minimum length is the server's (10). Stating it up front beats letting
 * somebody choose, submit, and be refused by GoTrue in language written for a
 * developer. */
const PW_MIN = 10;
function renderAuth(mode = "in") {
  chromeOff();
  const H = {
    in:     ["Sign in", "Your email and password."],
    up:     ["Create an account", `Pick a password of at least ${PW_MIN} characters. We email you once to confirm the address.`],
    forgot: ["Reset your password", "We email you a link to set a new one."],
  }[mode];
  view.innerHTML = `
    <header class="page">
      <span class="eyebrow">Bedrock</span>
      <h1>${H[0]}</h1>
      <p>${H[1]}</p>
    </header>
    <div class="panel" style="max-width:420px">
      ${mode === "forgot" ? "" : `
      <button class="btn google authbtn" id="goog">
        <svg width="16" height="16" viewBox="0 0 18 18" aria-hidden="true">
          <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62z"/>
          <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18z"/>
          <path fill="#FBBC05" d="M3.97 10.72a5.4 5.4 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33z"/>
          <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.9 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58z"/>
        </svg>
        Continue with Google
      </button>
      <p class="hintline orsplit">or</p>`}
      <div class="field">
        <label for="em">Work email</label>
        <input type="email" id="em" autocomplete="email" placeholder="you@company.com">
      </div>
      ${mode === "forgot" ? "" : `
      <div class="field">
        <label for="pw">Password</label>
        <input type="password" id="pw" placeholder="${mode === "up" ? `At least ${PW_MIN} characters` : ""}"
               autocomplete="${mode === "up" ? "new-password" : "current-password"}">
      </div>`}
      <button class="btn primary authbtn" id="go">${
        mode === "in" ? "Sign in" : mode === "up" ? "Create account" : "Email me a reset link"}</button>
      <p class="hintline" id="authmsg"></p>
      <p class="hintline" style="margin-top:12px">${
        mode === "in"
          ? `<a href="#" id="toup">Create an account</a> · <a href="#" id="tofg">Forgot password?</a>`
          : `<a href="#" id="toin">Back to sign in</a>`}</p>
      <p class="hintline">How we handle your email and your data:
        <a href="/privacy/" target="_blank" rel="noopener">privacy policy</a>.</p>
    </div>`;

  const msg = (t) => { $("authmsg").textContent = t; };
  // Deliberately NOT cleared on render. boot() can route more than once — the
  // auth listener and the two-second safety timeout both call route() — so a
  // message that clears itself on first paint is wiped by the second pass. That
  // is not hypothetical: it silently swallowed provider errors while the
  // cancelled-sign-in case survived on timing alone. It is cleared when the
  // person does something instead, which is the only moment it stops being true.
  if (state.authError) msg(state.authError);

  if ($("goog")) $("goog").onclick = async () => {
    state.authError = null;
    $("goog").disabled = true;
    const { error } = await db.auth.signInWithOAuth({
      provider: "google",
      options: {
        // Back to whichever origin we started from, so the same build works on
        // localhost and in production without a second baked-in URL. Both are
        // in Supabase's allow list; anything not in it is refused by GoTrue.
        redirectTo: location.origin + location.pathname,
        // Without this Google silently reuses whichever account the browser is
        // already signed into — wrong person entirely on a shared machine.
        queryParams: { prompt: "select_account" },
      },
    });
    // Reached only if the redirect never happened.
    if (error) { $("goog").disabled = false; msg(error.message); }
  };
  const go = async () => {
    state.authError = null;            // they have moved on from that trip
    const email = $("em").value.trim().toLowerCase();
    const pw = $("pw") ? $("pw").value : "";
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      return toast("That does not look like an email address.", true);
    }
    if (mode !== "forgot" && pw.length < (mode === "up" ? PW_MIN : 1)) {
      return toast(mode === "up"
        ? `A password needs at least ${PW_MIN} characters.`
        : "Enter your password.", true);
    }
    const btn = $("go"); const label = btn.textContent;
    btn.disabled = true; btn.textContent = "…";
    const done = () => { btn.disabled = false; btn.textContent = label; };
    const back = location.origin + location.pathname;

    if (mode === "in") {
      const { error } = await db.auth.signInWithPassword({ email, password: pw });
      done();
      // GoTrue answers a wrong password and an unknown address identically, on
      // purpose — telling them apart is how an address list gets enumerated. So
      // the message covers both rather than implying which.
      if (error) return msg(/invalid login/i.test(error.message || "")
        ? "That email and password do not match. If you have not set a password yet, use Forgot password."
        : error.message);
      return;                                   // onAuthStateChange routes on
    }
    if (mode === "up") {
      const { data, error } = await db.auth.signUp({
        email, password: pw, options: { emailRedirectTo: back },
      });
      done();
      if (error) return msg(error.message);
      // A session here would mean confirmations are off. They are not, and
      // redeem_invites refuses an unconfirmed address, so this is the path.
      if (!data.session) {
        return msg(`Check ${email} and click the link to confirm. Then sign in with your password.`);
      }
      return;
    }
    const { error } = await db.auth.resetPasswordForEmail(email, { redirectTo: back });
    done();
    // Never say whether the address exists.
    msg(error ? error.message
              : `If ${email} has an account, a reset link is on its way. It expires in an hour.`);
  };

  $("go").onclick = go;
  for (const id of ["em", "pw"]) {
    if ($(id)) $(id).onkeydown = (e) => { if (e.key === "Enter") go(); };
  }
  const swap = (m) => (e) => { e.preventDefault(); state.authError = null; renderAuth(m); };
  if ($("toup")) $("toup").onclick = swap("up");
  if ($("tofg")) $("tofg").onclick = swap("forgot");
  if ($("toin")) $("toin").onclick = swap("in");
}

/* Where a reset link lands. The link has already signed them in, so this is not
 * a gate — it is the one screen that must be shown before the console, because
 * otherwise they are inside with a password they still do not know. */
function renderSetPassword() {
  chromeOff();
  view.innerHTML = `
    <header class="page">
      <span class="eyebrow">Bedrock</span>
      <h1>Set a password</h1>
      <p>Choose one of at least ${PW_MIN} characters. You will use it to sign in from now on.</p>
    </header>
    <div class="panel" style="max-width:420px">
      <div class="field">
        <label for="np">New password</label>
        <input type="password" id="np" autocomplete="new-password"
               placeholder="At least ${PW_MIN} characters">
      </div>
      <button class="btn primary" id="setpw">Save it and continue</button>
      <p class="hintline" id="pwmsg"></p>
    </div>`;
  const save = async () => {
    const pw = $("np").value;
    if (pw.length < PW_MIN) return toast(`At least ${PW_MIN} characters.`, true);
    $("setpw").disabled = true; $("setpw").textContent = "Saving…";
    const { error } = await db.auth.updateUser({ password: pw });
    $("setpw").disabled = false; $("setpw").textContent = "Save it and continue";
    if (error) { $("pwmsg").textContent = error.message; return; }
    // Drop the latch before routing, or route() sends us straight back here.
    state.recovery = false;
    toast("Password saved");
    location.hash = "#/";
    route();
  };
  $("setpw").onclick = save;
  $("np").onkeydown = (e) => { if (e.key === "Enter") save(); };
}

$("signout").onclick = async () => { await db.auth.signOut(); location.hash = ""; };

// ---------------------------------------------------------------- router ---
// No re-entrancy guard. Collapsing overlapping runs behind a flag was tried and
// removed: a run that never settles leaves the flag raised and freezes the
// console on whatever rendered last, which is a far worse failure than the brief
// double render it avoids. Renders here are a handful of DOM writes.
// Redeeming is per page load, not per route: it is a write, and running it on
// every hash change would fire it a dozen times a session for no gain.
let redeemed = false;

async function route() {
  if (!CONFIGURED) return renderSetup();
  // The client is the authority on whether we are signed in, not a cached copy.
  const { data: sess } = await db.auth.getSession();
  state.session = sess.session;
  if (!state.session) return renderAuth();
  // A reset link signs you in first, so this has to come before anything that
  // renders the console proper — otherwise they land on Projects and the
  // password they came to set never gets set.
  if (state.recovery) return renderSetPassword();
  $("signout").style.display = "";
  $("who").textContent = state.session.user.email;

  // Auth redirects come back as "#access_token=…", which is not a route. Only
  // a hash that starts with "#/" is one; anything else is home. Without this the
  // console renders a blank page the first time a user ever signs in, which is
  // the worst possible moment for it.
  teardownStudio();

  // An invited client has NO organization until the invitation is redeemed,
  // and it can only be redeemed by them, signed in, holding a verified address.
  // So it happens here, once, before anything tries to list their projects —
  // otherwise their first sign-in shows "create your first organization" and
  // the deck we built for them is nowhere.
  //
  // Failure is swallowed on purpose: on a deployment where the migration has
  // not been applied the function does not exist, and a missing RPC must not
  // take the whole console down for everyone who does not need it.
  if (!redeemed) {
    redeemed = true;
    try {
      const { data: n, error } = await db.rpc("redeem_invites");
      if (!error && n > 0) {
        toast(n === 1 ? "You have been added to an organization"
                      : `You have been added to ${n} organizations`);
      }
    } catch { /* no such function yet */ }
  }

  const raw = location.hash.startsWith("#/") ? location.hash.slice(2) : "";
  const h = raw.split("/");                        // "#/p/<id>" -> ["p", id]
  await loadOrgs();
  // Every route in the console — a project, a deck, the studio — lives inside
  // Projects, so the one nav item reads active throughout rather than only on
  // the list, where the highlight would be telling you what the page already is.
  // People is the exception because it is not inside a project.
  // The studio is a working surface, not a page you browse. The app rail costs
  // 240px that the 16:9 preview wants, and everything on it — Projects, People,
  // sign out — is one click away up the breadcrumb. Hidden here, restored
  // everywhere else.
  document.body.classList.toggle("instudio", h[0] === "s" && !!h[1]);

  const onPeople = h[0] === "people";
  // The switcher only appears when there is something to switch between. One
  // company is the common case and it should not pay for the other one with a
  // dropdown that never changes anything.
  const org = currentOrg();
  const all = viewingAll();
  const switcher = state.orgs.length > 1
    ? `<span class="sec">Organization</span>
       <select id="orgsel" class="orgsel" aria-label="Which organization">
         <option value="${ALL_ORGS}"${all ? " selected" : ""}>All organizations</option>
         ${state.orgs.map((o) => `<option value="${esc(o.id)}"${
           !all && org && o.id === org.id ? " selected" : ""}>${esc(o.name)}</option>`).join("")}
       </select>`
    : "";
  // People is per-organization by construction — `org_people` takes one org, the
  // invites query filters on one, and a role means nothing across three. So it
  // leaves the rail in All mode rather than offering a page that cannot answer
  // "whose people?".
  document.querySelector("#rail nav").innerHTML = switcher +
    `<a href="#/" class="${onPeople ? "" : "on"}">Projects</a>` +
    (!all && isAdmin() ? `<a href="#/people" class="${onPeople ? "on" : ""}">People</a>` : "");
  const sel = document.querySelector("#orgsel");
  if (sel) sel.onchange = () => setOrg(sel.value);
  try {
    if (h[0] === "people") return await renderPeople();
    if (h[0] === "p" && h[1]) return await renderProject(h[1]);
    if (h[0] === "s" && h[1]) return await renderStudio(h[1], view);
    if (h[0] === "d" && h[1]) return await renderDeck(h[1], view);
    return await renderHome();
  } catch (e) { fail("Load", e); }
}
addEventListener("hashchange", route);

async function loadOrgs() {
  const { data, error } = await db.from("orgs").select("id, name, slug").order("name");
  // Assign either way. Returning early on error left the previous value in
  // place, so a single failed load could strand the console showing "create
  // your first organization" to someone who already had one.
  state.orgs = data || [];
  if (error) fail("Organizations", error);

  // Which hat the signed-in person wears. A client sees their deck and edits
  // it; they do not see People, and the database will refuse the writes the
  // console does not offer them either way — this only decides what to draw.
  //
  // Filtered to this user explicitly. `member_read` lets you see EVERY member
  // row of an org you belong to, so an unfiltered select returns your
  // colleagues too and the last row wins — an owner who had invited one client
  // was handed that client's role and lost the whole Build-the-deck panel.
  const uid = state.session?.user?.id;
  state.roles = {};
  if (uid) {
    const { data: mine } = await db.from("org_members")
      .select("org_id, role").eq("user_id", uid);
    for (const m of mine || []) state.roles[m.org_id] = m.role;
  }
}

/** The organization the console is currently showing.
 *
 *  Everything used to read `orgs[0]`, which is the alphabetically first company
 *  because `loadOrgs` orders by name. With one org that was invisible; with
 *  three it meant the People page, every invitation and New project all attached
 *  to whichever company sorted first, regardless of what was on screen.
 *
 *  The stored id is verified against the orgs actually loaded before it is
 *  trusted: an org that was left, revoked or deleted would otherwise strand the
 *  console pointing at something the database will not return. */
const ORG_KEY = "bedrock.console.org";
/* "All organizations" is a VIEW, not a permission.
 *
 * Holding several companies, you already reach every one of them — membership
 * is what grants access and you are a member of each. What was missing was
 * seeing them at once, which the switcher took away by scoping to one. So this
 * is a sentinel the selector understands, NOT a super-admin role: no RLS bypass,
 * no privilege that outlives the session, nothing that could show an org you are
 * not in. RLS still decides what comes back; this only stops the console
 * narrowing it further. */
const ALL_ORGS = "__all__";
export const viewingAll = () => state.orgId === ALL_ORGS && state.orgs.length > 1;

export function currentOrg() {
  if (!state.orgs.length) return null;
  const stored = state.orgId ||
    (() => { try { return localStorage.getItem(ORG_KEY); } catch { return null; } })();
  // Null means "all" — every caller that writes (New project, invitations) must
  // therefore check, because "which company?" has no answer in this mode and
  // guessing one is the exact bug the switcher was built to fix.
  if (stored === ALL_ORGS && state.orgs.length > 1) { state.orgId = ALL_ORGS; return null; }
  const found = state.orgs.find((o) => o.id === stored);
  const org = found || state.orgs[0];
  state.orgId = org.id;
  return org;
}
function setOrg(id) {
  if (id !== ALL_ORGS && !state.orgs.some((o) => o.id === id)) return;
  state.orgId = id;
  try { localStorage.setItem(ORG_KEY, id); } catch { /* private window: this session only */ }
  // Back to the list: the project you were looking at belongs to the company you
  // just switched away from, and a project page that 404s is a worse answer than
  // the list of what the new one holds.
  if (location.hash.startsWith("#/") && location.hash !== "#/") location.hash = "#/";
  else route();
}

/** Role in the org the console is currently showing. */
export function myRole() {
  return state.roles?.[currentOrg()?.id] || null;
}
const isAdmin = () => ["owner", "admin"].includes(myRole());

// ---------------------------------------------------------------- people ---
// Inviting is by email because that is the only handle we have: a person has
// no user id until they have signed in at least once, so the invitation is a
// row keyed by address that attaches itself the first time they arrive.

const ROLE_NOTE = {
  client: "Edits their decks — slides, captions, cameras, running order. Cannot delete the project, its data, or share links.",
  member: "Full access to projects and data. Can delete both.",
  admin: "Everything a member can do, plus inviting and removing people.",
  owner: "The organization's owner.",
};

async function renderPeople() {
  view.innerHTML = `<header class="page"><span class="eyebrow">Bedrock</span>
    <h1>People</h1></header>${skeleton(3)}`;

  const org = currentOrg();
  // A null org here means "All organizations", NOT "you have none". Sending
  // somebody who owns three companies to "create your organization" would be
  // both wrong and alarming. People is per-org — org_people() takes one, the
  // invites query filters on one — so ask which, rather than guessing.
  if (!org && state.orgs.length) {
    view.innerHTML = `<header class="page"><h1>People</h1></header>
      <div class="empty"><h3>Which organization?</h3>
      <p>Access is granted per organization, so this page needs one. Pick a
         company in the sidebar — you are viewing all ${state.orgs.length}.</p>
      <a class="btn" href="#/">Back to projects</a></div>`;
    return;
  }
  if (!org) return renderFirstOrg();
  if (!isAdmin()) {
    view.innerHTML = `<div class="empty"><h3>Admins only</h3>
      <p>Managing access is an owner and admin job.</p>
      <a class="btn" href="#/">Back to projects</a></div>`;
    return;
  }

  // The org's projects come along so the invitation can say what it grants
  // rather than naming an organization and leaving the reader to guess.
  const [{ data: people, error: pe }, { data: invites, error: ie }, { data: projs }] =
    await Promise.all([
      db.rpc("org_people", { p_org: org.id }),
      db.from("invites").select("*").eq("org_id", org.id)
        .is("accepted_at", null).order("created_at", { ascending: false }),
      db.from("projects").select("name").eq("org_id", org.id).order("name"),
    ]);
  const projectNames = (projs || []).map((p) => p.name);

  // The one error worth stopping for: both of these arrive together only when
  // the migration has been applied, and saying so beats an empty page.
  if (pe || ie) {
    view.innerHTML = `<header class="page"><h1>People</h1></header>
      <div class="empty"><h3>Not available yet</h3>
      <p>Invitations need the <code>client_editor</code> migration. Run
         <code>supabase db push</code> and reload.</p>
      <a class="btn" href="#/">Back to projects</a></div>`;
    return;
  }

  const me = state.session?.user?.id;
  view.innerHTML = `
    <header class="page"><div class="row">
      <div class="grow">
        <span class="eyebrow">${esc(org.name)}</span>
        <h1>People</h1>
      </div>
      <button class="btn primary" id="inv">Invite someone</button>
    </div></header>

    <div class="panel">
      <div class="panel-hd"><h2>Has access</h2></div>
      <div class="rows" id="plist">
        ${(people || []).map((p) => `
          <div class="rowline">
            <div class="grow">
              <b>${esc(p.email)}${p.user_id === me ? " (you)" : ""}</b>
              <span class="sub">${esc(ROLE_NOTE[p.role] || "")}</span>
            </div>
            <span class="pill ${esc(p.role)}">${esc(p.role)}</span>
            ${p.user_id === me || p.role === "owner" ? ""
              : `<button class="btn sm danger" data-drop="${esc(p.user_id)}">Remove</button>`}
          </div>`).join("")}
      </div>
    </div>

    <div class="panel">
      <div class="panel-hd"><h2>Invited, not yet signed in</h2></div>
      ${!(invites || []).length
        ? `<div class="empty sm"><p>No outstanding invitations.</p></div>`
        : `<div class="rows">${invites.map((i) => `
          <div class="rowline">
            <div class="grow">
              <b>${esc(i.email)}</b>
              <span class="sub">Invited ${fmtDate(i.created_at)} ·
                expires ${fmtDate(i.expires_at)}</span>
            </div>
            <span class="pill ${esc(i.role)}">${esc(i.role)}</span>
            <button class="btn sm" data-resend="${esc(i.id)}"
              title="Email this invitation again">Resend</button>
            <button class="btn sm" data-copy-text="${esc(location.origin + location.pathname)}"
              title="They sign in with this address at the console">Copy link</button>
            <button class="btn sm danger" data-void="${esc(i.id)}">Revoke</button>
          </div>`).join("")}</div>`}
      <p class="hintline" style="padding:0 16px 14px">Invitations are emailed
         when you create them. If mail is not configured the invitation still
         stands — forward the console link and tell them to sign in with the
         address you invited. Either way it attaches on their first sign-in.</p>
    </div>`;

  wire(view);
  $("inv").onclick = () => inviteModal(org, projectNames);
  view.querySelectorAll("[data-resend]").forEach((b) => b.onclick = async () => {
    b.disabled = true;
    await sendInvite(b.dataset.resend);
    b.disabled = false;
  });
  view.querySelectorAll("[data-void]").forEach((b) => b.onclick = async () => {
    const { error } = await db.from("invites").delete().eq("id", b.dataset.void);
    if (error) return fail("Revoke invitation", error);
    toast("Invitation revoked");
    route();
  });
  view.querySelectorAll("[data-drop]").forEach((b) => b.onclick = async () => {
    if (!confirm("Remove this person's access?")) return;
    const { error } = await db.from("org_members").delete()
      .eq("org_id", org.id).eq("user_id", b.dataset.drop);
    if (error) return fail("Remove", error);
    toast("Access removed");
    route();
  });
}

/** @param {{id:string,name:string}} org
 *  @param {string[]} projectNames  what this organization actually holds */
function inviteModal(org, projectNames = []) {
  /* Say what the invitation grants, in the words of the thing being granted.
     Access is per ORGANISATION — there is no project-level membership in the
     schema — so an invitation reaches every project the org holds. Today that
     is one project each, which makes "invite them to Williams" true; naming the
     projects keeps it true if an org ever holds two, instead of quietly
     granting more than the sentence implies. */
  const what = projectNames.length === 1
    ? `They will be able to reach <b>${esc(projectNames[0])}</b>.`
    : projectNames.length > 1
      ? `They will be able to reach all ${projectNames.length} of this
         organization's projects — ${esc(projectNames.join(", "))}.`
      : `This organization has no projects yet — they will see whatever it holds
         when it has one.`;
  modal(`<h2>Invite someone to ${esc(org.name)}</h2>
    <p class="sub">They sign in at this console with the address you enter. The
       invitation attaches itself the first time they do.</p>
    <p class="hintline" style="margin:-8px 0 16px">${what}</p>
    <div class="field"><label for="ivmail">Email</label>
      <input type="email" id="ivmail" placeholder="name@company.com"></div>
    <div class="field"><label for="ivrole">Role</label>
      <select id="ivrole">
        <option value="client" selected>Client — edits their decks</option>
        <option value="member">Member — full access to projects</option>
        <option value="admin">Admin — full access, and manages people</option>
      </select></div>
    <p class="hintline" id="ivnote">${esc(ROLE_NOTE.client)}</p>
    <div class="row-actions" style="margin-top:16px">
      <button class="btn primary" id="ivgo">Send invitation</button>
      <button class="btn" id="ivno">Cancel</button>
    </div>`);
  $("ivno").onclick = closeModal;
  $("ivrole").onchange = () => { $("ivnote").textContent = ROLE_NOTE[$("ivrole").value] || ""; };
  $("ivgo").onclick = async () => {
    const email = $("ivmail").value.trim().toLowerCase();
    if (!email || email.indexOf("@") < 1) return toast("That is not an email address", true);
    const { data, error } = await db.from("invites").insert({
      org_id: org.id, email, role: $("ivrole").value,
      invited_by: state.session?.user?.id || null,
    }).select("id").single();
    if (error) {
      // The partial unique index is the likely one, and "duplicate key" is not
      // a sentence anybody should have to read.
      return fail(/duplicate|unique/i.test(error.message || "")
        ? "That address already has an outstanding invitation" : "Invite", error);
    }
    closeModal();
    // Created and sent are two different things, and the console used to
    // conflate them by saying "Invitation created" and leaving the sending to
    // a human who mostly did not do it.
    toast("Invitation created — sending…");
    await sendInvite(data?.id);
    route();
  };
}

/** Ask the edge function to email the invitation.
 *
 *  Never fatal. The row is the invitation; the email is a convenience, and a
 *  Postmark outage or an unconfigured environment must leave you with a working
 *  invitation you can forward by hand — which is exactly what the People page
 *  still offers. */
async function sendInvite(id) {
  if (!id) return;
  try {
    const { data: sess } = await db.auth.getSession();
    const jwt = sess?.session?.access_token;
    if (!jwt) return;
    const res = await fetch(`${CONFIG.url.replace(/\/$/, "")}/functions/v1/invite`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${jwt}` },
      body: JSON.stringify({ inviteId: id }),
    });
    const body = await res.json().catch(() => ({}));
    if (res.ok) return toast(`Invitation emailed to ${body.to || "them"}`);
    toast(res.status === 501
      ? "Invitation created, but email is not set up yet — forward the link"
      : `Invitation created, but the email did not send: ${body.detail || res.statusText}`,
      true);
  } catch {
    toast("Invitation created, but the email did not send — forward the link", true);
  }
}

// ------------------------------------------------------------------ home ---
async function renderHome() {
  view.innerHTML = `<header class="page"><span class="eyebrow">Bedrock</span>
    <h1>Projects</h1></header>${skeleton(4)}`;

  if (!state.orgs.length) return renderFirstOrg();
  const org = currentOrg();
  const all = viewingAll();

  // Scoped to the org on screen, unless you have asked for all of them. The
  // query had no org filter at all once, so RLS returned every organization's
  // projects under one organization's name — which is the state this mode makes
  // deliberate and legible instead of accidental.
  let q = db.from("projects")
    .select("id, name, commodity, location, stage, created_at, org_id, decks(id)")
    .order("created_at", { ascending: false });
  if (!all) q = q.eq("org_id", org.id);
  const { data: projects, error } = await q;
  if (error) return fail("Projects", error);
  const orgName = Object.fromEntries(state.orgs.map((o) => [o.id, o.name]));

  view.innerHTML = `
    <header class="page"><div class="row">
      <div class="grow">
        <span class="eyebrow">${all
          ? `All organizations · ${state.orgs.length}`
          : esc(org.name)}</span>
        <h1>Projects</h1>
      </div>
      ${all
        // No New project here on purpose: it writes `org_id`, and in this mode
        // there is no answer to which company it belongs to. Offering it and
        // picking one for you is how a project lands in the wrong company.
        ? `<span class="hint">Pick an organization to add a project</span>`
        : `<button class="btn primary" id="newp">New project</button>`}
    </div></header>
    ${!projects.length ? `
      <div class="empty">
        <h3>No projects yet</h3>
        <p>A project holds one deposit: its block model, its drilling, and the
           decks you build from them.</p>
        ${all
          // Same reason as the header: this button writes an org_id, and in All
          // mode there is none to write. It would throw on currentOrg().id.
          ? `<p class="hintline">Pick an organization in the sidebar to create one.</p>`
          : `<button class="btn primary" id="newp2">Create the first one</button>`}
      </div>` : `
      <div class="panel"><div class="tablewrap"><table>
        <thead><tr>${all ? "<th>Organization</th>" : ""}
          <th>Project</th><th>Commodity</th><th>Stage</th><th>Location</th>
          <th class="n">Decks</th><th class="n">Created</th></tr></thead>
        <tbody>${projects.map((p) => `
          <tr style="cursor:pointer" data-go="#/p/${p.id}">
            ${all
              // Whose project this is, said outright. A merged list without this
              // column is the bug the switcher fixed, wearing a different hat.
              ? `<td class="mono" style="color:var(--ink-mute)">${esc(orgName[p.org_id] || "—")}</td>`
              : ""}
            <td><b>${esc(p.name)}</b></td>
            <td>${esc(p.commodity || "—")}</td>
            <td>${p.stage ? `<span class="chip">${esc(p.stage)}</span>` : "—"}</td>
            <td>${esc(p.location || "—")}</td>
            <td class="n mono">${p.decks?.length || 0}</td>
            <td class="n mono">${fmtDate(p.created_at)}</td>
          </tr>`).join("")}</tbody>
      </table></div></div>`}`;

  wire(view);
  for (const id of ["newp", "newp2"]) if ($(id)) $(id).onclick = newProject;
}

function renderFirstOrg() {
  view.innerHTML = `
    <header class="page">
      <span class="eyebrow">Welcome</span>
      <h1>Create your organization</h1>
      <p>Projects, decks, share links and view analytics all belong to an
         organization. You will be its owner.</p>
    </header>
    <div class="panel" style="max-width:460px">
      <div class="field">
        <label for="on">Organization name</label>
        <input type="text" id="on" placeholder="Northern Gold Corp">
      </div>
      <button class="btn primary" id="mk">Create organization</button>
    </div>`;
  $("mk").onclick = async () => {
    const name = $("on").value.trim();
    if (!name) return toast("Give it a name first.", true);
    $("mk").disabled = true;
    // Slugs are globally unique; suffix rather than make the user resolve a
    // collision with a company they cannot see.
    const { error } = await db.from("orgs").insert({
      name, slug: slugify(name) + "-" + Math.random().toString(36).slice(2, 6),
    });
    $("mk").disabled = false;
    if (error) return fail("Create organization", error);
    await loadOrgs();
    route();
  };
}

function newProject() {
  /* Which company this belongs to, resolved ONCE here rather than at the insert.
     A project is owned by an organization from the moment it exists, and in
     "All organizations" there is no answer — so refuse rather than pick one.
     The button is not drawn in that mode, so this is the second line of
     defence; it exists because the UI being unable to reach a write is not the
     same as the write being safe. */
  const org = currentOrg();
  if (!org) return toast("Pick an organization in the sidebar first", true);
  modal(`
    <h2>New project</h2>
    <p class="sub">A project holds one or more zones — add the first after it
       is created.</p>
    <div class="field"><label for="pn">Name</label>
      <input type="text" id="pn" placeholder="North Zone"></div>
    <div class="grid two">
      <div class="field"><label for="pc">Commodity</label>
        <input type="text" id="pc" placeholder="Gold"></div>
      <div class="field"><label for="pl">Location</label>
        <input type="text" id="pl" placeholder="Cariboo, British Columbia"></div>
    </div>
    <div class="field"><label for="pstage">Stage</label>
      <select id="pstage">
        <option value="" selected>— not set —</option>
        ${STAGES.map((st) => `<option value="${st.key}">${esc(st.label)} — ${esc(st.blurb)}</option>`).join("")}
      </select></div>
    <div class="field"><label for="pe">Coordinate system (EPSG)</label>
      <input type="number" id="pe" value="26910">
      <p class="hintline">The projection your block model is in — 26910 is UTM
         zone 10N (NAD83). Data is stored in its native system and reprojected
         for display, so this is not a conversion you can lose precision to.</p>
    </div>
    <div class="row-actions" style="margin-top:16px">
      <button class="btn primary" id="pgo">Create project</button>
      <button class="btn" id="pcancel">Cancel</button>
    </div>`);
  $("pcancel").onclick = closeModal;
  $("pgo").onclick = async () => {
    const name = $("pn").value.trim();
    if (!name) return toast("A project needs a name.", true);
    $("pgo").disabled = true;
    const { data, error } = await db.from("projects").insert({
      // The org on screen, not the alphabetically first one. This line is why a
      // project created while looking at one company landed in another.
      // (Client names deliberately not written here: this file is served to
      // anyone who asks for /dashboard/app.js, comments and all.)
      // Guarded below before we get here — the button is not drawn in All mode
      // — but this is a WRITE of ownership, and "the UI cannot reach it" is the
      // reasoning that shipped a ReferenceError on every deck page earlier
      // today. A wrong org_id here is a project in another company's console.
      org_id: org.id, name, slug: slugify(name),
      commodity: $("pc").value.trim() || null,
      location: $("pl").value.trim() || null,
      stage: $("pstage").value || null,
      epsg: Number($("pe").value) || 26910,
    }).select("id").single();
    $("pgo").disabled = false;
    if (error) return fail("Create project", error);
    closeModal();
    location.hash = `#/p/${data.id}`;
  };
}

// --------------------------------------------------------------- project ---
async function renderProject(id) {
  view.innerHTML = skeleton(5);
  const { data: p, error } = await db.from("projects")
    .select("id, name, commodity, location, epsg, org_id, holders, brand, stage").eq("id", id).maybeSingle();
  if (error) return fail("Project", error);
  if (!p) {
    view.innerHTML = `<div class="empty"><h3>Project not found</h3>
      <p>It may have been deleted, or it belongs to an organization you are not
         a member of.</p>
      <a class="btn" href="#/">Back to projects</a></div>`;
    return;
  }

  const [{ data: zones }, { data: datasets }, { data: decks }] = await Promise.all([
    db.from("zones").select("*").eq("project_id", id)
      .order("ord").order("created_at"),
    db.from("datasets").select("*").eq("project_id", id).order("created_at"),
    db.from("decks").select("id, title, status, updated_at, chapters(id)")
      .eq("project_id", id).order("updated_at", { ascending: false }),
  ]);

  const zs = zones || [];
  // The stage is the author's claim; the datasets are the evidence. Computed
  // here so the page can say when the two disagree.
  const ev = stageEvidence(p, datasets || []);
  // Keyed by zone, with "project" holding the datasets that belong to the whole
  // property rather than to any one deposit. A null key would stringify to
  // "null" and work by accident; naming it is the difference between a lookup
  // that reads as deliberate and one that reads as a bug.
  const dsByZone = {};
  (datasets || []).forEach((d) => { (dsByZone[d.zone_id ?? "project"] ||= []).push(d); });
  const dsAt = (z) => dsByZone[(z && z.id) || "project"] || [];
  const zoneKind = (z, k) => dsAt(z).find((d) => d.kind === k);
  const zonesWithBlocks = zs.filter((z) => zoneKind(z, "blocks"));
  // What makes a zone presentable is having ANY data, not having a resource.
  // Gating deck creation on a block model meant an exploration project — the
  // common case — could load its claims, magnetics and drilling and still be
  // told it had nothing to show.
  const zonesWithData = zs.filter((z) => dsAt(z).length);
  // And a deck needs DATA, not zones. Gating on zonesWithData told a company
  // that had loaded its claim block and its magnetics — at project level,
  // because it has one undivided package and never named a zone — that it had
  // nothing to present.
  const anyData = (datasets || []).length > 0;
  const fabricated = (datasets || []).filter((d) => d.synthetic);

  // Project totals sum every zone's block model. Grade is tonnage-weighted —
  // backed out of the summed ounces and tonnes — so a small high-grade zone
  // does not drag the headline the way a plain average of grades would.
  let T = 0, OZ = 0, B = 0;
  zonesWithBlocks.forEach((z) => {
    const s = zoneKind(z, "blocks").stats?.total;
    if (s) { T += s.tonnes || 0; OZ += s.oz || 0; B += s.blocks || 0; }
  });
  const grade = T ? (OZ * 31.10348) / T : 0;

  // TRACKING.md #1. Nothing here is required. Most projects are pure
  // exploration — drilling, magnetics and geochem, no resource — and marking
  // the block model mandatory told the majority of users their project was
  // incomplete because they had not finished defining it yet. The viewer
  // renders an exploration deck properly; the console had to stop asking.
  //
  // Order is exploration-first for the same reason: the property outline and
  // the magnetics are what an early-stage project actually has.
  //
  // WHERE A DATASET HANGS is not a filing decision, it is a fact about the
  // data. Tenure is registered against the PROPERTY and a topographic survey
  // covers it: one claim block and one ground surface, however many deposits
  // sit inside them. Loading those per zone meant a three-zone project uploaded
  // the same tenure file three times with nothing making the three agree — and
  // that file is what the district slide, the neighbouring-ground lookup and
  // the claim colour-pop are all read from, so three copies meant three answers
  // to "where is this company's ground".
  const PROPERTY_KINDS = [
    { key: "site", label: "Property & claims" },
    { key: "topography", label: "Topography", note: "DEM or LiDAR surface" },
  ];
  // Everything else describes one body of rock.
  const ZONE_KINDS = [
    { key: "geophysics", label: "Geophysics" },
    { key: "geochem", label: "Geochemistry" },
    { key: "drills", label: "Drill holes" },
    { key: "surfaces", label: "Surfaces" },
    { key: "blocks", label: "Block model", note: "resource stage" },
  ];
  // The project standing in for a zone. Zones are OPTIONAL: a company with a
  // single undivided land package should not have to invent a deposit in order
  // to describe a property that has none. `zone_id is null` means the whole
  // project, and this is the object every zone-shaped path takes when that is
  // where the data lives.
  const PROJECT_ZONE = { id: null, name: p.name };
  const zoneOf = (key) => (key ? zs.find((x) => x.id === key) : PROJECT_ZONE) || null;

  const slot = (z, k) => {
    const ds = zoneKind(z, k.key);
    // Empty, not "null" — the project-level slots carry no zone id, and the
    // handlers read a missing value as "the whole project".
    const zk = z.id || "";
    // What a loaded geochemistry slot is OF. One sample medium is kept per
    // zone, so "Loaded" alone left the one fact that decides whether the next
    // upload destroys this one off the screen entirely.
    const med = ds?.stats?.medium;
    return `<div class="slot ${ds ? "on" : ""}">
      <span class="k">${k.label}${med ? ` <em class="opt">${esc(med)}</em>`
        : k.note ? ` <em class="opt">${k.note}</em>` : ""}</span>
      <span class="acts">
      ${ds ? `<span class="chip ${ds.synthetic ? "warn" : "live"}">${ds.synthetic ? "Fabricated" : "Loaded"}</span>
        <button class="btn sm" data-load="${k.key}" data-zone="${zk}">Replace</button>
        <button class="btn sm danger" data-del="${ds.id}">Remove</button>`
       : `<button class="btn sm" data-load="${k.key}" data-zone="${zk}">Add</button>`}
      </span>
    </div>`;
  };

  view.innerHTML = `
    <header class="page"><div class="row">
      <div class="grow">
        <span class="eyebrow"><a href="#/">Projects</a> / ${esc(p.commodity || "Project")}</span>
        <h1>${esc(p.name)}</h1>
        <p>${esc(p.location || "No location set")} · EPSG ${p.epsg}${
             zs.length ? ` · ${zs.length} zone${zs.length === 1 ? "" : "s"}` : ""}${
             ev.label ? ` · ${esc(ev.label)}` : ""}</p>
      </div>
      <div class="row-actions">
        <button class="btn" id="editproj">Project settings</button>
        <button class="btn primary" id="newdeck" ${anyData ? "" : "disabled"}>New deck</button>
      </div>
    </div></header>

    ${ev.overreach ? `<div class="note warn" style="margin-bottom:16px">
      <b>${esc(ev.label)} stage is not demonstrated by what is loaded.</b>
      ${esc(ev.note)} You can still present it — a model sitting with a
      consultant is a real situation — but the deck's audit trail will say the
      same thing, so it is better said by you first.
    </div>` : ""}
    ${fabricated.length ? `<div class="note warn" style="margin-bottom:16px">
      <b>This project contains fabricated data.</b>
      ${esc([...new Set(fabricated.map((d) => d.kind))].join(", "))} —
      ${esc(fabricated[0].synthetic_note || "not real")}.
      Every deck built from it carries the warning on screen and in exports.
    </div>` : ""}

    ${T ? `<div class="stats3">
      <div class="stat"><span class="l">Tonnage</span><b>${fmtT(T)}</b>
        <span class="sub">${fmtInt(B)} blocks · ${zonesWithBlocks.length} zone${zonesWithBlocks.length === 1 ? "" : "s"}</span></div>
      <div class="stat"><span class="l">Grade</span><b>${grade.toFixed(2)} g/t</b>
        <span class="sub">tonnage-weighted across zones</span></div>
      <div class="stat"><span class="l">Contained metal</span><b>${fmtOz(OZ)}</b>
        <span class="sub">summed over all zones</span></div>
    </div>` : ""}

    <div class="panel">
      <div class="row"><h2 class="grow">The property</h2></div>
      <p class="lead" style="margin:0 0 14px">Tenure is registered against the
         property, not against a deposit, and one survey covers the ground. These
         are loaded once, and every zone and every deck reads the same boundary.</p>
      <div class="slots">${PROPERTY_KINDS.map((k) => slot(PROJECT_ZONE, k)).join("")}</div>
    </div>

    <div class="panel">
      <div class="row"><h2 class="grow">${zs.length ? "Zones" : "Project data"}</h2>
        <button class="btn" id="addzone" data-newzonedrop="1">${
          zs.length ? "Add zone" : "Split into zones"}</button></div>
      <p class="hintline" style="margin:-8px 0 14px">Drop files on a zone to
         load them, or drop them on <b>${zs.length ? "Add zone" : "Split into zones"
         }</b> to name a new zone and load them straight into it.</p>
      ${zs.length ? zs.map((z) => {
        const s = zoneKind(z, "blocks")?.stats?.total;
        const nk = dsAt(z).length;
        return `<div class="zone" data-zonekey="${z.id}">
          <div class="row"><div class="grow"><b>${esc(z.name)}</b>
            ${s ? `<span class="zsub">${fmtT(s.tonnes)} · ${s.grade_gt} g/t · ${fmtOz(s.oz)}</span>`
                : nk ? `<span class="zsub">Exploration stage — ${nk} dataset${nk === 1 ? "" : "s"} · no resource estimate</span>`
                : `<span class="zsub">Empty — add whatever this zone has</span>`}</div>
            <button class="btn sm" data-renamezone="${z.id}"
              data-zname="${esc(z.name)}">Rename</button>
            <button class="btn sm danger" data-delzone="${z.id}">Delete zone</button></div>
          <div class="slots">${ZONE_KINDS.map((k) => slot(z, k)).join("")}</div>
        </div>`;
      }).join("") : (() => {
        // No zones, and that is a normal shape for a property rather than an
        // unfinished one. The project itself takes the zone's place, so a
        // company with one undivided package loads its drilling and its
        // magnetics here and never has to name a deposit it does not have.
        const nk = dsAt(PROJECT_ZONE).filter(
          (d) => ZONE_KINDS.some((k) => k.key === d.kind)).length;
        return `<div class="zone" data-zonekey="">
          <div class="row"><div class="grow"><b>${esc(p.name)}</b>
            ${nk ? `<span class="zsub">${nk} dataset${nk === 1 ? "" : "s"} across the whole project</span>`
                 : `<span class="zsub">Empty — load whatever this project has</span>`}</div></div>
          <p class="hintline" style="margin:-8px 0 14px">One undivided package.
             Split it into zones when the property has more than one deposit
             worth talking about separately; until then this is where its data
             lives. Files are read in this browser and never leave your machine,
             and a block model is only needed once there is a resource.</p>
          <div class="slots">${ZONE_KINDS.map((k) => slot(PROJECT_ZONE, k)).join("")}</div>
        </div>`;
      })()}
    </div>

    <!-- Drilling. Between the data and the deck because that is where it sits
         in the work: the datasets are what has been measured, a programme is
         what is being measured now, and both feed the deck below. Filled by
         drilling.js, and hidden until that query comes back — on a console
         deployed ahead of its migration there is nothing to show. -->
    <div class="panel" id="drillpanel" hidden></div>

    <div class="panel">
      <div class="row"><h2 class="grow">How this project introduces itself</h2></div>
      <p class="lead" style="margin:0 0 14px">Every deck opens the same way: the
         district and who else holds ground there, then this property, then its
         zones. These two are the only parts of that a database cannot derive.</p>
      <div class="brandrow">
        <div class="nblogo lg" id="brandlogo">${p.brand?.logo
          ? `<img src="${esc(p.brand.logo)}" alt="">`
          : `<span>${esc(initials(p.name))}</span>`}</div>
        <div class="grow">
          <label for="bsum">Property description</label>
          <textarea id="bsum" rows="3" placeholder="One paragraph. This is read aloud on the second slide, and it is the only sentence most people will remember.">${esc(p.brand?.summary || "")}</textarea>
          <div class="row-actions" style="margin-top:8px">
            <label class="btn sm">${p.brand?.logo ? "Replace logo" : "Upload logo"}<input type="file" accept="image/*" hidden id="blogo"></label>
            ${p.brand?.logo ? `<button class="btn sm danger" id="brmlogo">Remove logo</button>` : ""}
            <button class="btn sm primary" id="bsave">Save description</button>
          </div>
        </div>
      </div>

      ${p.brand?.logo ? `
      <div class="brandcolours">
        <div class="row" style="margin-bottom:10px">
          <div class="grow">
            <h3 style="margin:0">Deck colours</h3>
            <p class="sub" style="margin:2px 0 0">Read off your logo. These colour the
               chapter labels, the transport arrows, the progress bar and your own
               ground on the claim map.</p>
          </div>
          <button class="btn sm" id="bpick">${p.brand?.colors?.length ? "Take them again" : "Take them from the logo"}</button>
        </div>
        ${p.brand?.colors?.length ? `
          <div class="swatches">
            ${p.brand.colors.map((c, i) => `
              <label class="swatch">
                <input type="color" id="bcol${i}" value="${esc(c)}">
                <span class="chipc" style="background:${esc(c)}"></span>
                <span class="lab">${i === 0 ? "Primary" : "Secondary"}</span>
                <span class="hex">${esc(c)}</span>
              </label>`).join("")}
            <button class="btn sm" id="bcolsave">Save colours</button>
            <button class="btn sm danger" id="bcolclear">Use Bedrock gold</button>
          </div>
          <p class="hintline" style="margin-top:8px">Anything too dark to read on the
             deck's near-black background is lifted until it clears contrast, keeping
             its hue. Override either one above if the automatic pick is wrong.</p>`
        : `<p class="hintline" style="margin:0">No colours taken yet — the deck is using
             Bedrock's gold.</p>`}
      </div>` : ""}
    </div>

    <div class="panel" id="nbpanel" hidden>
      <div class="row"><h2 class="grow">Neighbouring ground</h2></div>
      <!-- The register controls sit with the list they act on rather than out
           at the right edge of the heading, where they read as page chrome. -->
      <div class="row" style="margin-bottom:14px">
        <select id="nbjur" class="nbjur" title="Which public register to ask">
          <option value="bc">British Columbia</option>
          <option value="sk">Saskatchewan</option>
          <option value="yt">Yukon</option>
        </select>
        <button class="btn sm" id="nbfetch">Fetch from the register</button>
        <span class="hint" id="nbcount"></span>
      </div>
      <p class="lead" style="margin:0 0 12px">Companies whose tenure surrounds
         this project, read from the register in your uploaded boundary file.
         A logo is the difference between a name a generalist has never heard
         and one they recognize, which is most of why this layer is worth a
         slide. Companies are listed first because they are what appears on the
         map; everyone else is behind the count at the foot of the list, and on
         the deck they are one anonymous group.</p>
      <div id="nblist"></div>
    </div>

    <div class="panel">
      <h2>Decks</h2>
      ${!decks?.length ? `
        <div class="empty">
          <h3>No decks yet</h3>
          <p>${anyData ? "A deck is the walkthrough you present, share and embed — one deck flies across the whole property."
                      : "Load whatever this project has — a property outline, magnetics, drilling. A block model is only needed once there is a resource."}</p>
          ${anyData ? `<button class="btn primary" id="newdeck2">Create a deck</button>` : ""}
        </div>` : `
        <div class="tablewrap"><table>
          <thead><tr><th>Deck</th><th>Status</th><th class="n">Chapters</th>
            <th class="n">Updated</th><th></th></tr></thead>
          <tbody>${decks.map((d) => `
            <tr style="cursor:pointer" data-go="#/d/${d.id}">
              <td><b>${esc(d.title)}</b></td>
              <td><span class="chip ${d.status === "published" ? "live" : "draft"}">${esc(d.status)}</span></td>
              <td class="n mono">${d.chapters?.length || 0}</td>
              <td class="n mono">${fmtDate(d.updated_at)}</td>
              <td class="n" style="white-space:nowrap">
                <button class="btn sm iris" data-iris="${esc(d.id)}"
                  data-irisname="${esc(d.title)}"
                  aria-label="Copy the IRis link for ${esc(d.title)}"
                  title="Copy the IRis link \u2014 paste this into IRis"
                  >${IRIS_MARK}</button>
                <button class="btn sm" data-card="${esc(d.id)}"
                data-cardname="${esc(d.title)}"
                data-cardch="${d.chapters?.length || 0}">Copy card</button></td>
            </tr>`).join("")}</tbody>
        </table></div>`}
    </div>`;

  // Every upload that goes through a modal or a slot comes back here. Only a
  // drills upload has anywhere else to go; everything else just re-renders.
  const afterUpload = (res) => {
    if (res && res.kind === "drills") syncFromUpload(p, zs, datasets || [], res, route);
    else route();
  };

  wire(view);
  /* The row navigates, so the button has to stop the click reaching it
     -- otherwise pressing Copy card opens the deck and the copy is
     thrown away with the page. */
  /* Same reason as Copy card below: the row navigates, so without
     stopPropagation the press opens the deck and the clipboard write
     is thrown away with the page. */
  view.querySelectorAll("[data-iris]").forEach((b) =>
    b.onclick = (e) => {
      e.stopPropagation();
      copyIrisLinkFor({ id: b.dataset.iris, name: b.dataset.irisname });
    });
  view.querySelectorAll("[data-card]").forEach((b) =>
    b.onclick = (e) => {
      e.stopPropagation();
      copyCardFor({
        id: b.dataset.card,
        name: b.dataset.cardname,
        slug: p.slug,
        chapters: Number(b.dataset.cardch) || 0,
      });
    });
  $("editproj").onclick = () => editProject(p);
  view.querySelectorAll("[data-renamezone]").forEach((b) => {
    b.onclick = async () => {
      const name = prompt("Zone name", b.dataset.zname);
      if (name === null) return;
      if (!name.trim()) return toast("A zone needs a name.", true);
      const { error } = await db.from("zones")
        .update({ name: name.trim(), slug: slugify(name.trim()) })
        .eq("id", b.dataset.renamezone);
      if (error) return fail("Rename zone", error);
      toast("Zone renamed");
      route();
    };
  });
  renderHolders(p, datasets || []);
  renderDrilling(p, zs, datasets || [], $("drillpanel"));
  $("bsave").onclick = () => saveBrand(p, { summary: $("bsum").value.trim() });
  $("blogo").onchange = async () => {
    const f = $("blogo").files?.[0];
    if (!f) return;
    try {
      const logo = await shrinkLogo(f, 256);
      // Colours come off the logo in the same action that uploads it. Making
      // it a second, separate button means most decks would never get branded.
      let colors, monochrome = false;
      try { ({ colors, monochrome } = await paletteFrom(logo)); }
      catch { colors = undefined; }
      await saveBrand(p, { logo, colors });
      toast(monochrome
        ? "Logo saved — it is black and white, so the deck keeps Bedrock's gold"
        : "Logo saved, and the deck now uses its colours");
    } catch (e) { fail("Logo", e); }
  };
  if ($("brmlogo")) $("brmlogo").onclick = () => saveBrand(p, { logo: null, colors: null });

  if ($("bpick")) $("bpick").onclick = async () => {
    if (!p.brand?.logo) return;
    try {
      const { colors, monochrome } = await paletteFrom(p.brand.logo);
      if (monochrome) return toast("That logo is black and white — nothing to take", true);
      await saveBrand(p, { colors });
    } catch (e) { fail("Colours", e); }
  };
  if ($("bcolsave")) $("bcolsave").onclick = () => saveBrand(p, {
    colors: [$("bcol0").value.toUpperCase(), $("bcol1").value.toUpperCase()],
  });
  if ($("bcolclear")) $("bcolclear").onclick = () => saveBrand(p, { colors: null });
  view.querySelectorAll(".swatch input[type=color]").forEach((inp) => {
    inp.oninput = () => {
      const w = inp.closest(".swatch");
      w.querySelector(".chipc").style.background = inp.value;
      w.querySelector(".hex").textContent = inp.value.toUpperCase();
    };
  });
  view.querySelectorAll("[data-del]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Remove this dataset and its uploaded files? Decks that use it will stop rendering it.")) return;
      // Files first: once the row is gone nothing says where they were. If the
      // files cannot be removed the row stays, so the removal can be retried.
      try {
        const { data: rows } = await db.from("datasets")
          .select("storage_path").eq("id", b.dataset.del);
        await purgeDatasetFiles(rows);
      } catch (e) { return fail("Remove files", e); }
      const { error: e2 } = await db.from("datasets").delete().eq("id", b.dataset.del);
      if (e2) return fail("Remove", e2);
      toast("Dataset removed");
      route();
    };
  });
  view.querySelectorAll("[data-delzone]").forEach((b) => {
    b.onclick = async () => {
      if (!confirm("Delete this zone and every dataset in it? This cannot be undone.")) return;
      try {
        const { data: rows } = await db.from("datasets")
          .select("storage_path").eq("zone_id", b.dataset.delzone);
        await purgeDatasetFiles(rows);
      } catch (e) { return fail("Remove files", e); }
      const { error: e2 } = await db.from("zones").delete().eq("id", b.dataset.delzone);
      if (e2) return fail("Delete zone", e2);
      toast("Zone deleted");
      route();
    };
  });
  view.querySelectorAll("[data-load]").forEach((b) => {
    b.onclick = () => {
      const kind = b.dataset.load;
      const z = zoneOf(b.dataset.zone);
      if (!z) return;
      if (kind === "blocks") ingestWizard(p, z, route);
      else uploadAux(p, z, kind, afterUpload);
    };
  });

  // Drop a file straight onto the slot. This is the gesture everyone tries
  // first, and until now the boxes ignored it — you had to click Add, wait for
  // a modal, and drop into that instead. The modal still opens, because a
  // block model needs its columns confirmed and drills need three files, but
  // the file you dropped is already answered when it does.
  // Drop files anywhere on a zone and they are sorted into slots by what they
  // are. This is the actual gesture: a geologist has a folder of exports, not
  // a form to fill in five times.
  //
  // What is NOT inferred is whether anything is fabricated. That is a claim
  // about provenance rather than a property of the bytes, and it stays a
  // decision the person uploading makes — so a routed upload records real, and
  // the slot's chip is how you say otherwise.
  view.querySelectorAll(".zone").forEach((zel) => {
    // The card carries its own key: a real zone id, or empty for the card that
    // stands in for the whole project. Reading it off the Delete button, as
    // this did, meant the project card — which has nothing to delete — routed
    // no drops at all.
    const z = zoneOf(zel.dataset.zonekey);
    if (!z) return;
    ["dragenter", "dragover"].forEach((t) => zel.addEventListener(t, (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault(); zel.classList.add("dropping");
    }));
    ["dragleave", "drop"].forEach((t) => zel.addEventListener(t, (e) => {
      e.preventDefault(); zel.classList.remove("dropping");
    }));
    zel.addEventListener("drop", async (e) => {
      // A slot handles its own drop; do not also route it at the zone level.
      if (e.target.closest?.(".slot")) return;
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      const { byKind, unknown } = routeFiles(files);
      const kinds = Object.keys(byKind);
      // Name what we cannot take. "Unrecognized" for a file we can identify
      // precisely as a Vulcan block model is a worse answer than telling the
      // user to export CSV — they came here to get their data in, not to be
      // told it is unfamiliar.
      const named = unknown.map((f) => sniff(f)).filter((x) => x.label && x.advice);
      if (!kinds.length) {
        if (named.length) return toast(`${named[0].label}: ${named[0].advice}`, true);
        return toast(`Could not tell what ${files.length === 1 ? "that file is" : "those files are"}. Use Add on the right slot.`, true);
      }
      const done = [];
      let drills = null;
      for (const kind of kinds) {
        const chosen = byKind[kind];
        // The block model is never routed silently: its column mapping has to
        // be confirmed before any tonnage is computed from it.
        if (kind === "blocks") { ingestWizard(p, z, route, chosen[0].file); return; }
        try {
          const res = await putAux(p, z, kind, chosen, false, "");
          if (kind === "drills") drills = res;
          done.push(`${kind} (${chosen.length})`);
        } catch (err) { fail(`Save ${kind}`, err); return; }
      }
      const miss = unknown.length ? `, ${unknown.length} not recognized` : "";
      toast(`Loaded ${done.join(", ")} into ${z.name}${miss}`);
      // A collar file is not just a file: it carries the metres this project's
      // drilling programme reports. Hand it on before re-rendering, or the
      // issuer types a number the server already has.
      if (drills) return syncFromUpload(p, zs, datasets || [], drills, route);
      route();
    });
  });

  view.querySelectorAll(".slot").forEach((el) => {
    const btn = el.querySelector("[data-load]");
    if (!btn) return;
    const kind = btn.dataset.load;
    const z = zoneOf(btn.dataset.zone);
    if (!z) return;
    ["dragenter", "dragover"].forEach((t) => el.addEventListener(t, (e) => {
      e.preventDefault(); el.classList.add("dropping");
    }));
    ["dragleave", "drop"].forEach((t) => el.addEventListener(t, (e) => {
      e.preventDefault(); el.classList.remove("dropping");
    }));
    el.addEventListener("drop", (e) => {
      const f = e.dataTransfer?.files?.[0];
      if (!f) return;
      if (kind === "blocks") ingestWizard(p, z, route, f);
      else uploadAux(p, z, kind, afterUpload, f);
    });
  });
  for (const k of ["addzone", "addzone2"]) if ($(k)) $(k).onclick = () => addZone(p);

  // Files dropped on "Add zone": name the zone, then load them into it. The
  // same routing a zone card does, so a multi-file drop of collars, surveys and
  // assays fills all three parts of a zone that did not exist a moment ago.
  view.querySelectorAll("[data-newzonedrop]").forEach((btn) => {
    ["dragenter", "dragover"].forEach((t) => btn.addEventListener(t, (e) => {
      if (!e.dataTransfer?.types?.includes("Files")) return;
      e.preventDefault(); btn.classList.add("dropping");
    }));
    ["dragleave", "drop"].forEach((t) => btn.addEventListener(t, (e) => {
      e.preventDefault(); btn.classList.remove("dropping");
    }));
    btn.addEventListener("drop", async (e) => {
      const files = [...(e.dataTransfer?.files || [])];
      if (!files.length) return;
      const { byKind, unknown } = routeFiles(files);
      const kinds = Object.keys(byKind);
      // Refuse BEFORE creating the zone. Making a zone and then failing to put
      // anything in it leaves the project with an empty zone the user did not
      // ask for and has to go and delete.
      if (!kinds.length) {
        const named = unknown.map((f) => sniff(f)).filter((x) => x.label && x.advice);
        return toast(named.length ? `${named[0].label}: ${named[0].advice}`
          : `Could not tell what ${files.length === 1 ? "that file is" : "those files are"}.`, true);
      }
      if (kinds.includes("blocks")) {
        return toast("A block model needs its columns confirmed, so it cannot create a zone on the way in. Add the zone, then drop it on the zone's Block model slot.", true);
      }
      const name = prompt("Name the new zone", "");
      if (name === null) return;
      if (!name.trim()) return toast("A zone needs a name.", true);
      const z = await createZone(p, name.trim());
      if (!z) return;
      const done = [];
      let drills = null;
      for (const kind of kinds) {
        try {
          const res = await putAux(p, z, kind, byKind[kind], false, "");
          if (kind === "drills") drills = res;
          done.push(`${kind} (${byKind[kind].length})`);
        } catch (err) { fail(`Save ${kind}`, err); return; }
      }
      const miss = unknown.length ? `, ${unknown.length} not recognized` : "";
      toast(`Created ${z.name} and loaded ${done.join(", ")}${miss}`);
      if (drills) return syncFromUpload(p, zs.concat(z), datasets || [], drills, route);
      route();
    });
  });
  // Every zone that HAS DATA, not every zone that has a block model. The viewer
  // loads a deck's side artifacts from the zones the deck records, so a deck
  // created for an exploration project used to record no zones and then
  // silently load none of its own drilling, geochemistry or geophysics. It
  // rendered: terrain, chapters, captions, and no data. Found importing a real
  // client's project.
  //
  // An empty list is now a legitimate answer rather than that bug: a project
  // with no zones keeps everything at project level, and the viewer reads those
  // through its own project-level fallback.
  for (const k of ["newdeck", "newdeck2"]) if ($(k)) $(k).onclick = () => newDeck(p, zonesWithData);
}

// ------------------------------------------------------------------ zones ---
function addZone(p) {
  modal(`
    <h2>Add a zone</h2>
    <p class="sub">One deposit — its own block model, drills, surfaces and
       geophysics. The property boundary stays with the project, because tenure
       is registered against the ground rather than the deposit. A single deck
       flies across every zone.</p>
    <div class="field"><label for="zn">Zone name</label>
      <input type="text" id="zn" placeholder="North Zone"></div>
    <div class="row-actions" style="margin-top:16px">
      <button class="btn primary" id="zgo">Add zone</button>
      <button class="btn" id="zcancel">Cancel</button>
    </div>`);
  $("zcancel").onclick = closeModal;
  $("zn").onkeydown = (e) => { if (e.key === "Enter") $("zgo").click(); };
  $("zgo").onclick = async () => {
    const name = $("zn").value.trim();
    if (!name) return toast("A zone needs a name.", true);
    $("zgo").disabled = true;
    const z = await createZone(p, name);
    $("zgo").disabled = false;
    if (!z) return;
    closeModal();
    route();
  };
}

/**
 * Create one zone and return the row.
 *
 * Separate from the modal because a drop has to create a zone and then put
 * files in it, and `putAux` needs the row — the id for the storage path and
 * the name for what it tells the user. Returns null on failure, having already
 * said why.
 */
async function createZone(p, name) {
  // Order after the last existing zone, and make the slug unique within the
  // project by suffixing if the base is taken.
  const { data: existing } = await db.from("zones")
    .select("slug, ord").eq("project_id", p.id);
  const taken = new Set((existing || []).map((z) => z.slug));
  let slug = slugify(name), n = 2;
  while (taken.has(slug)) slug = `${slugify(name)}-${n++}`;
  const ord = (existing || []).reduce((m, z) => Math.max(m, z.ord + 1), 0);
  // `select().single()` rather than a bare insert: the caller needs the id, and
  // re-reading by name would pick the wrong row on a project with two zones
  // called the same thing.
  const { data, error } = await db.from("zones")
    .insert({ project_id: p.id, name, slug, ord }).select().single();
  if (error) { fail("Add zone", error); return null; }
  return data;
}

async function newDeck(p, zonesInDeck = []) {
  // A deck spans zones: it records which ones are in play so the viewer's
  // deposit switcher can offer them, AND so the viewer knows whose artifacts to
  // load. Every zone with data is included by default — the presenter can
  // narrow it later in the editor.
  const zoneIds = zonesInDeck.map((z) => z.id);
  const { data, error } = await db.from("decks")
    .insert({
      project_id: p.id, title: p.name, status: "draft",
      settings: { zones: zoneIds },
    })
    .select("id").single();
  if (error) return fail("Create deck", error);
  // A deck with no chapters cannot be previewed at all, so seed one.
  await db.from("chapters").insert({
    deck_id: data.id, ord: 0, kind: "scene", section: "Overview",
    title: p.name, body: "Set the scene here.", camera: {}, layers: { blocks: true },
  });
  location.hash = `#/d/${data.id}`;
}

$("modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
addEventListener("keydown", (e) => { if (e.key === "Escape") closeModal(); });

export { route };
boot();

// ------------------------------------------------- neighbouring holders ----
// The register names whoever holds the ground around a project, and the viewer
// draws the companies among them as their own assets — colour, parcel, name.
// The one thing it cannot derive is a logo, and the logo is most of the value:
// "Vizsla Copper Corp." means nothing to a generalist investor and its mark
// means a great deal.
//
// Supplied here, never fetched. A company's mark is its trademark, and pulling
// one off the web to put beside real tenure on an investor slide is not a
// thing to do automatically.

// Same rule as the viewer's, and the same reason: ten of the sixteen holders
// around the demo property are private individuals. They are not listed in
// this panel at all — there is nothing to brand, and a console that invites
// you to upload a logo for a named private citizen is asking a strange
// question.
const CORP_RE =
  /\b(CORP|CORPORATION|INC|INCORPORATED|LTD|LIMITED|LLC|LLP|PLC|COMPANY|RESOURCES|MINERALS|METALS|MINING|EXPLORATION|VENTURES|HOLDINGS|GROUP|PARTNERSHIP|TRUST|SOCIETY|NATION|BAND|MUNICIPALITY|PROVINCE|CROWN)\b/i;
const normOwner = (x) => (x || "").trim().toUpperCase().replace(/\s+/g, " ");
const isCorporate = (n) => !!n && (CORP_RE.test(n.trim()) || n.indexOf(",") < 0);

// Whether the tail of individual holders is open. Module-level so a repaint
// after a save does not silently collapse a list somebody had expanded.
let holdersExpanded = false;

async function renderHolders(project, datasets) {
  const site = datasets.find((d) => d.kind === "site");
  const owners = site?.stats?.owners;
  const panel = $("nbpanel");
  if (!panel || !site) return;
  panel.hidden = false;
  $("nbfetch").onclick = () =>
    fetchNeighbours(project, site, $("nbjur").value);
  $("nbfetch").disabled = !site.stats?.bbox;
  if (!Array.isArray(owners) || !owners.length) {
    $("nblist").innerHTML = `<div class="empty sm"><p>No holders read from the
      boundary file yet. If it carries owner names they appear here; otherwise
      fetch the surrounding ground from the register.</p></div>`;
    return;
  }

  const subject = normOwner(site.stats.subject_owner || "");
  // Everyone, not just the companies. Which neighbours are worth featuring is
  // the author's call — a numbered company can be the interesting one and a
  // named individual can be a vendor with a royalty. The default follows the
  // company/person split; the toggle is how you disagree with it.
  const corps = owners
    .filter((o) => normOwner(o.owner) !== subject)
    .sort((a, b) => (b.ha || 0) - (a.ha || 0));
  if (!corps.length) return;

  const stored = project.holders || {};
  const logoOf = (name) => {
    const v = stored[name] ?? stored[normOwner(name)];
    return (v && typeof v === "object" ? v.logo : v) || "";
  };

  const metaOf = (name) => {
    const v = stored[name] ?? stored[normOwner(name)];
    return (v && typeof v === "object") ? v : {};
  };
  const featured = (o) => {
    const m = metaOf(o.owner);
    return typeof m.feature === "boolean" ? m.feature : isCorporate(o.owner);
  };

  // Show the ones that end up on the map, and hide the tail behind a count.
  //
  // Listing every holder was right in principle — a numbered company can be
  // the interesting one — and wrong on screen: after a registry fetch this is
  // sixty-odd rows, nearly all private individuals, and the panel ran seven
  // thousand pixels down the page and buried everything under it. The people
  // are still reachable; they are just not the first thing you have to scroll
  // past.
  const on = corps.filter(featured).length;
  const lead = corps.filter((o) => featured(o) || isCorporate(o.owner));
  const rest = corps.filter((o) => !lead.includes(o));
  const shown = holdersExpanded ? corps : lead;
  $("nbcount").textContent = `${on} of ${corps.length} featured`;
  $("nblist").innerHTML = shown.map((o) => {
    const logo = logoOf(o.owner), m = metaOf(o.owner), f = featured(o);
    return `<div class="nbrow ${f ? "" : "off"}" data-owner="${esc(o.owner)}">
      <div class="nblogo">${logo
        ? `<img src="${esc(logo)}" alt="">`
        : `<span>${esc(initials(o.owner))}</span>`}</div>
      <div class="grow">
        <b>${esc(o.owner)}</b>
        <span class="mono hint">${o.claims || 0} claim${o.claims === 1 ? "" : "s"}
          · ${Math.round(o.ha || 0).toLocaleString()} ha${
            isCorporate(o.owner) ? "" : " · individual"}</span>
        <input type="text" class="nbnote" data-note="${esc(o.owner)}"
          value="${esc(m.note || "")}" ${f ? "" : "disabled"}
          placeholder="Extra line on the card — e.g. 1.2 Moz Au · TSXV:XYZ">
      </div>
      <div class="row-actions">
        <button class="btn sm ${f ? "primary" : ""}" data-feat="${esc(o.owner)}"
          title="${f ? "Shown as its own asset with a card" : "Folded into the anonymous group"}"
        >${f ? "Featured" : "Hidden"}</button>
        <label class="btn sm">Logo<input type="file" accept="image/*" hidden
          data-logo="${esc(o.owner)}"></label>
        ${logo ? `<button class="btn sm danger" data-rmlogo="${esc(o.owner)}">Remove</button>` : ""}
      </div>
    </div>`;
  }).join("") + (rest.length ? `
    <button class="btn sm" id="nbmore" style="margin-top:10px">${
      holdersExpanded
        ? `Hide the other ${rest.length}`
        : `Show ${rest.length} more holder${rest.length === 1 ? "" : "s"} — ` +
          `individuals and unfeatured`}</button>` : "");
  if ($("nbmore")) {
    $("nbmore").onclick = () => {
      holdersExpanded = !holdersExpanded;
      renderHolders(project, datasets);
    };
  }

  const initialsOf = initials;
  $("nblist").querySelectorAll("[data-logo]").forEach((inp) => {
    inp.onchange = async () => {
      const f = inp.files?.[0];
      if (!f) return;
      try {
        await saveHolder(project, inp.dataset.logo, { logo: await shrinkLogo(f) });
      } catch (e) { fail("Logo", e); }
    };
  });
  $("nblist").querySelectorAll("[data-rmlogo]").forEach((b) => {
    b.onclick = () => saveHolder(project, b.dataset.rmlogo, { logo: null });
  });
  $("nblist").querySelectorAll("[data-feat]").forEach((b) => {
    b.onclick = () => {
      const o = corps.find((x) => x.owner === b.dataset.feat);
      saveHolder(project, b.dataset.feat, { feature: !featured(o) });
    };
  });
  // Saved on blur rather than per keystroke: this writes a row and re-renders,
  // and doing that on every character would fight the cursor.
  $("nblist").querySelectorAll("[data-note]").forEach((inp) => {
    inp.onblur = () => {
      const was = metaOf(inp.dataset.note).note || "";
      if (inp.value.trim() === was) return;
      saveHolder(project, inp.dataset.note, { note: inp.value.trim() });
    };
  });
  void initialsOf;
}

function initials(name) {
  const stop = /^(CORP|CORPORATION|INC|INCORPORATED|LTD|LIMITED|LLC|LLP|PLC|CO|COMPANY|THE|AND|OF)\.?$/i;
  const w = (name || "").split(/[\s.,]+/).filter((x) => x && !stop.test(x));
  return (w.slice(0, 2).map((x) => x[0]).join("") || "?").toUpperCase();
}

// Downscaled here rather than stored as uploaded. These live in a jsonb column
// that ships inside the deck payload on every open, so a 900 KB press-kit PNG
// would be paid for by every viewer, every time, to draw a 40 px square.
function shrinkLogo(file, max = 160) {
  return new Promise((res, rej) => {
    if (!/^image\//.test(file.type)) return rej(new Error("That is not an image."));
    if (file.size > 8 * 1024 * 1024) return rej(new Error("That image is over 8 MB."));
    const fr = new FileReader();
    fr.onerror = () => rej(new Error("Could not read that file."));
    fr.onload = () => {
      const im = new Image();
      im.onerror = () => rej(new Error("Could not decode that image."));
      im.onload = () => {
        const s = Math.min(1, max / Math.max(im.width, im.height));
        const cv = document.createElement("canvas");
        cv.width = Math.max(1, Math.round(im.width * s));
        cv.height = Math.max(1, Math.round(im.height * s));
        // PNG, not JPEG: a logo on a dark card needs its transparency, and a
        // white JPEG box around a wordmark looks like a mistake.
        cv.getContext("2d").drawImage(im, 0, 0, cv.width, cv.height);
        res(cv.toDataURL("image/png"));
      };
      im.src = fr.result;
    };
    fr.readAsDataURL(file);
  });
}

// Patch, not replace. Uploading a logo must not clear the note somebody wrote,
// and hiding a holder must not throw away the logo they will want back when
// they unhide it.
async function saveHolder(project, owner, patch) {
  const holders = { ...(project.holders || {}) };
  const key = normOwner(owner);
  // Fold any duplicate spelling of the same holder into one entry — a public
  // register's spacing is not consistent, and two entries would fight.
  let cur = {};
  Object.keys(holders).forEach((k) => {
    if (normOwner(k) !== key) return;
    const v = holders[k];
    cur = { ...cur, ...(v && typeof v === "object" ? v : { logo: v }) };
    delete holders[k];
  });
  const next = { ...cur };
  if (patch.logo === null) delete next.logo;
  else if (patch.logo !== undefined) next.logo = patch.logo;
  if (patch.note !== undefined) { if (patch.note) next.note = patch.note; else delete next.note; }
  if (patch.feature !== undefined) next.feature = patch.feature;
  if (Object.keys(next).length) holders[key] = next;

  const { error } = await db.from("projects").update({ holders }).eq("id", project.id);
  if (error) return fail("Save", error);
  project.holders = holders;
  toast(patch.feature === false ? "Hidden from the map"
      : patch.feature === true ? "Featured on the map"
      : patch.logo === null ? "Logo removed" : "Saved");
  route();
}

async function saveBrand(project, patch) {
  const brand = { ...(project.brand || {}) };
  if (patch.logo === null) delete brand.logo;
  else if (patch.logo !== undefined) brand.logo = patch.logo;
  if (patch.summary !== undefined) {
    if (patch.summary) brand.summary = patch.summary; else delete brand.summary;
  }
  // null clears, undefined leaves alone — the same contract as the logo, so
  // saving a description cannot silently drop the colours.
  if (patch.colors === null) delete brand.colors;
  else if (patch.colors !== undefined) brand.colors = patch.colors;
  const { error } = await db.from("projects").update({ brand }).eq("id", project.id);
  if (error) return fail("Save", error);
  project.brand = brand;
  toast("Saved");
  route();
}

// ---------------------------------------------------- registry lookup ------
// "Who holds the ground next to us" is the most persuasive thing on an
// early-stage deck and the one claim an issuer cannot make about itself. Until
// now it meant the customer exporting their NEIGHBOURS' boundaries from a
// registry and uploading them, which nobody was ever going to do.
//
// British Columbia only, and the console says so rather than offering a button
// that silently returns nothing elsewhere. Every jurisdiction publishes tenure
// differently and there is no endpoint to generalise to.
// No zone is threaded through here. The boundary belongs to the property, and
// this only ever edits the boundary dataset that already exists — it never
// creates one, so there is nothing that would need to be told where to hang.
async function fetchNeighbours(project, site, jurisdiction = "bc") {
  const box = site?.stats?.bbox;
  if (!box) {
    return fail("Fetch", new Error(
      "This boundary file was loaded before extents were recorded. Re-upload it and try again."));
  }
  const btn = $("nbfetch");
  btn.disabled = true; btn.textContent = "Fetching…";
  // Falls back to the raw code, so a jurisdiction added to the function and not
  // to this map tells the user "the yt register shows no other holders".
  const jname = { bc: "British Columbia", sk: "Saskatchewan", yt: "Yukon" }[jurisdiction] ||
                jurisdiction.toUpperCase();
  try {
    // Widen to a neighbourhood. A property's own bbox returns its own claims
    // and nothing else, which is not what anybody pressed this for.
    const pad = 0.045;                       // ~5 km
    const [w, s, e, n] = box;
    const q = [w - pad, s - pad, e + pad, n + pad].join(",");
    const { data: sess } = await db.auth.getSession();
    const r = await fetch(
      `${CONFIG.url.replace(/\/$/, "")}/functions/v1/tenure?bbox=${encodeURIComponent(q)}` +
      `&jurisdiction=${encodeURIComponent(jurisdiction)}`,
      { headers: { apikey: CONFIG.anonKey,
                   Authorization: `Bearer ${sess.session.access_token}` } });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error || `The lookup failed (${r.status}).`);

    const subject = normOwner(site.stats.subject_owner || "");
    const mine = new Set();
    // Whatever we already hold stays exactly as uploaded. The register is used
    // to find the NEIGHBOURS, never to overwrite the customer's own boundary —
    // their file is the one they will be asked to stand behind.
    const cur = await (await fetch(await signedUrl(site.storage_path))).json();
    (cur.rings || []).forEach((g) => {
      const t = g.props?.TENURE_NUMBER_ID;
      if (t != null) mine.add(String(t));
    });

    let added = 0;
    const extra = [];
    (body.features || []).forEach((f) => {
      const pr = f.properties || {};
      if (mine.has(String(pr.TENURE_NUMBER_ID))) return;
      if (normOwner(pr.OWNER_NAME) === subject) return;   // ours, just not in the file
      const g = f.geometry || {};
      const polys = g.type === "Polygon" ? [g.coordinates]
                  : g.type === "MultiPolygon" ? g.coordinates : [];
      polys.forEach((poly) => (poly || []).forEach((ring) => {
        if (!Array.isArray(ring) || ring.length < 3) return;
        extra.push({ ring: ring.map((c) => [c[0], c[1]]),
                     props: { ...pr, _subject: false, _neighbour: true } });
        added++;
      }));
    });
    if (!added) {
      toast(`The ${jname} register shows no other holders around this property`);
      return;
    }
    await mergeClaims(project, site, cur, extra, body, added);
    // mergeClaims re-renders the route deliberately: the boundary dataset
    // itself changed, so the zone list and its dataset rows are stale too.
  } catch (e) {
    fail("Fetch neighbours", e);
  } finally {
    btn.disabled = false; btn.textContent = "Fetch from the register";
  }
}

async function signedUrl(path) {
  const { data, error } = await db.storage.from("artifacts").createSignedUrl(path, 300);
  if (error || !data?.signedUrl) throw new Error("Could not read the boundary file.");
  return data.signedUrl;
}

async function mergeClaims(project, site, cur, extra, body, added) {
  const rings = [...(cur.rings || []), ...extra];
  const payload = { ...cur, rings,
    // Provenance travels with the data. Half this file came from the customer
    // and half from a government register, and the audit trail has to be able
    // to say which.
    neighbours_source: body.data_source, neighbours_licence: body.licence,
    attribution: body.attribution, subject_owner: cur.subject_owner ||
      site.stats.subject_owner };
  const path = site.storage_path;
  const { error: upErr } = await db.storage.from("artifacts")
    .upload(path, new Blob([JSON.stringify(payload)], { type: "application/json" }),
            { contentType: "application/json", upsert: true });
  if (upErr) return fail("Save boundaries", upErr);

  // Recompute the rollup from the merged set rather than patching the old one.
  const by = new Map(), seen = new Set();
  rings.forEach((g, i) => {
    const owner = String(g.props?.OWNER_NAME || g.props?.owner || "").trim();
    if (!owner) return;
    const k = normOwner(owner);
    const h = by.get(k) || { owner, claims: 0, ha: 0 };
    const t = g.props?.TENURE_NUMBER_ID ?? `r${i}`;
    if (!seen.has(`${k}|${t}`)) {
      seen.add(`${k}|${t}`);
      h.claims++;
      h.ha += Number(g.props?.AREA_IN_HECTARES || 0) || 0;
    }
    by.set(k, h);
  });
  const owners = [...by.values()].map((h) => ({ ...h, ha: Math.round(h.ha * 10) / 10 }))
    .sort((a, b) => b.ha - a.ha);

  const { error } = await db.from("datasets").update({
    stats: { ...site.stats, rings: rings.length, owners },
    provenance: { ...(site.provenance || {}), neighbours_added: added,
                  neighbours_source: body.data_source,
                  neighbours_truncated: !!body.truncated },
  }).eq("id", site.id);
  if (error) return fail("Save", error);

  toast(body.truncated
    ? `Added ${added} boundaries — the register capped the result, so there may be more`
    : `Added ${added} neighbouring boundaries`);
  route();
}

// ----------------------------------------------------- project settings ----
// Everything the create form asks for was, until now, permanent. A typo in the
// name lived on every slide; a wrong location put the wrong place in the
// opening slide's own title; and a wrong EPSG put the entire deposit somewhere
// else on earth with no way back short of deleting the project and re-loading
// every file.
function editProject(p) {
  modal(`
    <h2>Project settings</h2>
    <div class="field"><label for="epn">Name</label>
      <input type="text" id="epn" value="${esc(p.name)}"></div>
    <div class="grid two">
      <div class="field"><label for="epc">Commodity</label>
        <input type="text" id="epc" value="${esc(p.commodity || "")}" placeholder="Gold"></div>
      <div class="field"><label for="epl">Location</label>
        <input type="text" id="epl" value="${esc(p.location || "")}"
               placeholder="Coast Mountains, British Columbia">
        <p class="hintline">Used in the opening slide's own title, so it is read
          aloud as often as the project name.</p></div>
    </div>
    <div class="field"><label for="eps">Stage</label>
      <select id="eps">
        <option value=""${p.stage ? "" : " selected"}>— not set —</option>
        ${STAGES.map((st) => `<option value="${st.key}"${p.stage === st.key ? " selected" : ""}>${esc(st.label)}</option>`).join("")}
      </select>
      <p class="hintline" id="epshint"></p></div>
    <div class="field"><label for="epe">Coordinate system (EPSG)</label>
      <input type="number" id="epe" value="${p.epsg}">
      <p class="hintline">Every coordinate already loaded was read as being in
        this system. Changing it does not move the data — it changes where the
        same numbers are understood to be, so a model that was in the right
        place will move.</p></div>
    <div class="note warn" id="epsgwarn" hidden>
      <b>Changing the coordinate system moves everything already loaded.</b>
      Block models, drilling and surfaces are stored in the project's own
      system and reprojected for display. Only change this if the current value
      is wrong; if the data was exported in a different system, re-export it.
    </div>
    <div class="row-actions" style="margin-top:16px">
      <button class="btn primary" id="epgo">Save</button>
      <button class="btn" id="epno">Cancel</button>
    </div>`);
  // The stage is the one thing here an author asserts rather than derives, so
  // the form says what each one is taken to mean and what it will be checked
  // against — before it is chosen, not after.
  const stHint = () => {
    const st = STAGES.find((x) => x.key === $("eps").value);
    $("epshint").textContent = st
      ? `${st.blurb} A deck at this stage is expected to show ${
          st.expects.join(", ")}; if it cannot, the deck says so.`
      : "Optional. Sets which part of the story a generated deck leads with.";
  };
  $("eps").onchange = stHint; stHint();
  $("epno").onclick = closeModal;
  // The warning appears only when the value actually changes, so it reads as a
  // consequence of what they just did rather than as boilerplate.
  $("epe").oninput = () => {
    $("epsgwarn").hidden = Number($("epe").value) === p.epsg;
  };
  $("epgo").onclick = async () => {
    const name = $("epn").value.trim();
    if (!name) return toast("A project needs a name.", true);
    const epsg = Number($("epe").value) || p.epsg;
    if (epsg !== p.epsg &&
        !confirm(`Change the coordinate system from EPSG ${p.epsg} to ${epsg}?\n\n` +
                 "Everything already loaded will be understood as being in the " +
                 "new system, which will move it.")) return;
    const { error } = await db.from("projects").update({
      name, slug: slugify(name),
      commodity: $("epc").value.trim() || null,
      location: $("epl").value.trim() || null,
      stage: $("eps").value || null,
      epsg,
    }).eq("id", p.id);
    if (error) return fail("Save project", error);
    closeModal();
    toast("Project saved");
    route();
  };
}

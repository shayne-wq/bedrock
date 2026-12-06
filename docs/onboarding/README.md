# Client onboarding playbook

From a signed client to a live deck in about a week. Every stage has one
owner, one output, and a check that says it is done. If a check fails, the
stage is not done, whatever the calendar says.

> **This repo is public.** Client names, contacts, data and the live tracker
> never go in it. Only these templates do. Keep the filled-in tracker
> privately (see [`tracker-template.csv`](tracker-template.csv)).

## The kit

| File | Who reads it | Use it at |
|---|---|---|
| [`data-request.md`](data-request.md) | Client | Stage 1. Send with the welcome email. |
| [`emails.md`](emails.md) | Client | Every stage. Six short templates. |
| [`kickoff-agenda.md`](kickoff-agenda.md) | Both | Stage 1. A 30 minute call. |
| [`handoff.md`](handoff.md) | Client | Stage 5. How to use, share and read the deck. |
| [`tracker-template.csv`](tracker-template.csv) | Us | All stages. One row per client. |

## Before the first client (one time)

Run these once and tick them off. Each one has failed silently before.

- [ ] **Invite emails send.** The `invite` edge function needs its own
      `POSTMARK_TOKEN` and `POSTMARK_FROM` secrets. Auth SMTP being set up does
      not cover it. Invite a test address and confirm the email arrives.
- [ ] **Sign-up confirmation arrives.** Auth SMTP is Postmark at 30 emails an
      hour. Create a throwaway account end to end.
- [ ] **A share link opens the deck, not the homepage.** Create one on a test
      deck, open it in a private window, then revoke it and confirm it stops.
- [ ] **Analytics land.** Watch the test deck for a minute, then check
      Audience shows the session.
- [ ] **Deploys are CLI-only.** `vercel --prod --yes` from the repo root. A git
      push deploys nothing, by design.

## The stages

| # | Stage | Day | Owner | Output | Done when |
|---|---|---|---|---|---|
| 0 | Signed | −1 | Shayne | Agreement + first invoice ($3,500 build) | Signed, invoice sent |
| 1 | Kickoff | 0 | Shayne | Org + project in console, data request sent, call held | Client has the data request and a date for data |
| 2 | Data in | 0–2 | Shayne | Data room received and triaged | Every layer marked *usable*, *re-export* or *n/a*; coordinate system confirmed in writing |
| 3 | First draft | 3 | Shayne | Full chapter deck on real terrain | Client has a private preview link |
| 4 | Refine | 4–8 | Shayne + client | Feedback round, ledger, logs, no-3D fallback | Client approves in writing |
| 5 | Live | 8 | Shayne | Share links + embed issued, client account invited, handoff sent | Client has signed in and opened their own deck |
| 6 | Steady state | 30+ | Shayne | $99/mo billing, updates per drill result | First monthly invoice paid |

### 0. Signed

- Price: $3,500 one-time build, $99/month, month to month. All CAD.
- Agree the named client contact (one person) and their technical contact
  (whoever can export from Leapfrog, Vulcan and so on). Often two people.

### 1. Kickoff (day 0)

1. In the console: **Create organisation** with the client's legal name, then
   **New project** for the property. The coordinate system (EPSG) has no
   default and is required; the form reads it back in words (e.g. "NAD83 / UTM
   zone 9N") and refuses grids the viewer can't draw. If the client hasn't
   confirmed it yet, create the project once they have.
2. Send **Email 1** with [`data-request.md`](data-request.md) attached.
3. Hold the [kickoff call](kickoff-agenda.md). Leave it with a date for the
   data and the coordinate system named, or an owner for finding it out.
4. In BC, pull their claims from the Mineral Titles register now. It needs
   nothing from them and is the first thing that appears in their deck.

### 2. Data in (days 0–2)

1. Send **Email 2** the same day the data lands.
2. Triage every file into one of three buckets:
   - **Usable**: a format in the data request, georeferenced, readable.
   - **Re-export**: a proprietary binary (`.dm`, `.bmf/.bdf`, `.mdl`, Deswik
     or Micromine native, `.grd/.gxf`). Never parse these by guesswork. Ask for
     the export named in the data request.
   - **n/a**: not needed for this stage of project.
3. **Confirm the coordinate system in writing.** It is the biggest single
   cause of delay. A guessed one puts the property in the wrong valley.
   NAD83(CSRS) is common in Canadian data and the viewer can't draw it yet:
   use the matching NAD83 UTM code (about a metre apart), and the console
   says which.
4. Block model: if they have one, it is extracted in the browser and only the
   derived artifacts upload. The raw file never leaves the machine. Tell them.
5. No block model means **exploration mode**: no tonnage, grade or economics
   anywhere, and the deck says "Exploration stage". That is normal, not missing.

### 3. First draft (day 3)

1. Build the full chapter deck: holes desurveyed, geophysics draped, claims
   live from the register.
2. **Check the headline numbers against their own news releases.** If a
   composited intercept does not match what they published, find out why
   before they see it. A deck that disagrees with their press release loses
   the room.
3. Issue a **private preview link** with an expiry 14 days out and a passcode.
4. Send **Email 3**.

### 4. Refine (days 4–8)

- One consolidated feedback round, not a drip. Ask for it in one reply.
- Add the hole ledger, downhole logs and the no-3D fallback.
- Get approval in writing (a reply to Email 3 or 4 is enough).

### 5. Live (day 8)

1. Revoke the preview link. Issue the real share links: one per use (website
   embed, investor email, conference). Separate links give separate analytics.
2. Generate the embed snippet for their website.
3. Invite the client contact from **People** with the `client` role. They can
   edit captions, titles, cameras and slide order. They cannot delete data or
   create links. That is enforced by the database, not the buttons.
4. Send **Email 4** with [`handoff.md`](handoff.md).
5. Done when they have signed in and opened their deck. Check People.

### 6. Steady state

- Start the $99/month billing from the go-live date.
- New drill result: they send the assay file, the deck updates, every embed
  and link updates with it. No rebuild, no new invoice. Send **Email 5**.
- Check in at day 30 with their Audience numbers (**Email 6**).

## What we say, consistently

- "About a week from a complete data room." Not "a week from signing."
  The clock starts when the data is complete.
- Analytics are **engagement figures, not audited ones**.
- A domain restriction on a link is a **deterrent, not a guarantee**. Expiry,
  passcode and revocation are the controls that hold.
- Anything fabricated is labelled, always. Client decks contain none.

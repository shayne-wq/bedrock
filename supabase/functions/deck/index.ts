// Bedrock — token-gated deck read.
//
// This is the only way an anonymous viewer obtains a deck. RLS denies the anon
// key everything; this function runs on the service role and hands back exactly
// what a valid, live, unrevoked share token entitles the caller to — and
// nothing that would let them enumerate the tenant it belongs to.
//
// GET /functions/v1/deck?t=<token>[&passcode=…][&ref=<embedding page url>]

import { createClient } from "https://esm.sh/@supabase/supabase-js@2.45.0";
import { CORS, json, preflight, passcodeHash, safeEqual, splitReferrer } from "../_shared/http.ts";

const SIGNED_URL_TTL = 60 * 60; // an hour: long enough for a presentation

const db = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  { auth: { persistSession: false } },
);

Deno.serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  const url = new URL(req.url);
  const token = url.searchParams.get("t");
  if (!token) return json({ error: "missing token" }, 400);

  const { data: link } = await db
    .from("share_links")
    .select("id, deck_id, token, expires_at, passcode_hash, allow_embed, domains, revoked_at")
    .eq("token", token)
    .maybeSingle();

  // One message for every failure mode. Distinguishing "no such token" from
  // "revoked" would turn this into an oracle for guessing tokens.
  const dead = !link || link.revoked_at ||
    (link.expires_at && new Date(link.expires_at) < new Date());
  if (dead) return json({ error: "This link is not available." }, 404);

  if (link.passcode_hash) {
    const given = url.searchParams.get("passcode");
    if (!given) return json({ error: "passcode required", needs_passcode: true }, 401);
    const h = await passcodeHash(link.token, given);
    if (!safeEqual(h, link.passcode_hash)) {
      return json({ error: "Incorrect passcode.", needs_passcode: true }, 401);
    }
  }

  // Embedding restrictions.
  //
  // Be straight about what this is: `ref` is the embedding page as reported by
  // the viewer, and a viewer can report anything. Framing genuinely cannot be
  // policed from here — the request an iframe makes carries the iframe's own
  // origin, not its parent's. Real enforcement would need a per-deck
  // `frame-ancestors` CSP on the viewer document, which a static host cannot
  // vary per token.
  //
  // So this stops a link being casually re-pasted onto another site, and does
  // not stop anyone determined. Expiry, passcode and revocation are the
  // controls that actually hold. The dashboard says so rather than implying a
  // guarantee this cannot make.
  const ref = splitReferrer(url.searchParams.get("ref"));
  const framed = url.searchParams.get("embed") === "1";
  if (framed && !link.allow_embed) {
    return json({ error: "This deck may not be embedded." }, 403);
  }
  if (framed && link.domains?.length && ref.host) {
    const ok = link.domains.some((d: string) => {
      const want = d.toLowerCase().replace(/^\*\./, "");
      return ref.host === want || ref.host!.endsWith(`.${want}`);
    });
    if (!ok) return json({ error: "This deck is not permitted on this site." }, 403);
  }

  const { data: deck } = await db
    .from("decks")
    .select("id, title, subtitle, status, theme, settings, inclusion, project_id")
    .eq("id", link.deck_id)
    .maybeSingle();
  if (!deck || deck.status === "archived") {
    return json({ error: "This link is not available." }, 404);
  }

  // Note the absent org_id: a viewer needs the project's name and projection to
  // render it, and nothing about the tenancy that owns it. Selecting the whole
  // row and passing it through handed every anonymous visitor the org's UUID.
  const { data: project } = await db
    .from("projects")
    .select("org_id, name, commodity, location, epsg, holders, brand, stage")
    .eq("id", deck.project_id)
    .maybeSingle();

  /* THE COMPANY'S NAME, AND ONLY THE NAME.
   *
   * The viewer puts the issuer above the project on the title card, the
   * nameplate and the no-3D fallback, and until now it had no way to learn
   * it: those three places were the literal "Omega Pacific Resources",
   * baked in when the viewer was Williams' own page. Any other client's
   * deck opened on a share link wearing Omega's name.
   *
   * org_id is read here and deliberately not forwarded. The rule the
   * comment above sets — a visitor gets what is needed to draw the deck and
   * nothing about the tenancy — is kept by sending the display name alone.
   * The name is on the slide the moment the deck opens; the UUID addresses
   * every other project the tenant owns. */
  let company = "";
  if (project?.org_id) {
    const { data: org } = await db
      .from("orgs").select("name").eq("id", project.org_id).maybeSingle();
    company = org?.name ?? "";
  }
  if (project) delete (project as Record<string, unknown>).org_id;

  const { data: chapters } = await db
    .from("chapters")
    .select("ord, kind, section, title, body, camera, camera_portrait, layers, slide, dwell_ms, areas")
    .eq("deck_id", deck.id)
    .order("ord");

  // Zones. A project holds one or more; a zone owns the block model, drills,
  // surfaces, property and geophysics describing that one deposit.
  //
  // Datasets were being selected by project alone and handed over as a flat
  // list, so a two-zone project returned two block models with nothing to say
  // which belonged to which. The viewer took the first — rendering one zone's
  // geometry under a deck that spans both, and reporting its tonnage, with no
  // symptom. Emitting zone_id is what makes the multi-zone authoring path
  // already in the console mean anything downstream.
  const { data: allZones } = await db
    .from("zones")
    .select("id, name, slug, ord")
    .eq("project_id", deck.project_id)
    .order("ord");

  // A deck may span a subset of its project's zones, and in a chosen order.
  const picked = Array.isArray((deck.settings as Record<string, unknown> | null)?.zones)
    ? ((deck.settings as Record<string, unknown>).zones as string[])
    : null;
  const zones = picked
    ? picked.map((id) => (allZones ?? []).find((z) => z.id === id)).filter(Boolean)
    : (allZones ?? []);

  const { data: datasets } = await db
    .from("datasets")
    .select("id, zone_id, kind, label, storage_path, bytes, stats, provenance, synthetic, synthetic_note")
    .eq("project_id", deck.project_id);

  // Artifacts live in a private bucket, so hand out short-lived signed URLs
  // rather than making the bucket public. A leaked deck link expires; a public
  // bucket does not.
  //
  // Two artifacts, not one. A block model is useless to the viewer without its
  // share-weighted bucket rollups — the readout sums those, never the pixels —
  // and ingest.js writes them beside blocks.bin, recording the path under
  // provenance.buckets_path. That path was being passed through unsigned, so a
  // viewer received a location it could not fetch and no way to total anything.
  //
  // Storage paths are also SCRUBBED from the provenance that goes out. Every
  // path begins `<org_id>/<project_id>/…`, so passing provenance through whole
  // handed every anonymous visitor the tenant UUID that the `project` select
  // above deliberately omits — the same leak, through a second door.
  const sign = async (path: string | null | undefined) => {
    if (!path) return null;
    const { data } = await db.storage.from("artifacts")
      .createSignedUrl(path, SIGNED_URL_TTL);
    return data?.signedUrl ?? null;
  };
  /* A geophysics artifact names its rasters but cannot address them.
   *
   * `derived.json` lists products as `{file: "mag_rtp.png"}` — the name the
   * survey arrived under. The image itself sits beside it in the same private
   * bucket under the flattened upload path (`images__mag_rtp.png`), which no
   * viewer can guess and could not fetch if it did. A bare filename resolves
   * against the VIEWER's own origin instead, so seven flown surveys 404'd
   * against the page they were meant to be drawn on and the chapter showed
   * bare terrain with a legend over it.
   *
   * So sign the siblings here, where the path is known, and hand back a map
   * from the name the artifact uses to a URL that works. Keyed both ways —
   * stored name and original name — because the flattening is the uploader's
   * business, not the viewer's.
   */
  const rasterFiles = async (storagePath: string | null | undefined) => {
    if (!storagePath) return null;
    const dir = storagePath.replace(/\/[^/]*$/, "");
    const { data: objects } = await db.storage.from("artifacts").list(dir, { limit: 200 });
    const out: Record<string, string> = {};
    for (const o of objects ?? []) {
      if (!/\.(png|jpe?g|webp)$/i.test(o.name)) continue;
      const url = await sign(`${dir}/${o.name}`);
      if (!url) continue;
      out[o.name] = url;                                  // as stored
      const original = o.name.replace(/^.*__/, "");       // as the survey named it
      if (original && !(original in out)) out[original] = url;
    }
    return Object.keys(out).length ? out : null;
  };

  const assets: Record<string, unknown>[] = [];
  for (const d of datasets ?? []) {
    const prov = { ...(d.provenance ?? {}) } as Record<string, unknown>;
    const bucketsPath = typeof prov.buckets_path === "string" ? prov.buckets_path : null;
    for (const k of Object.keys(prov)) {
      if (k.endsWith("_path") || k === "storage_path") delete prov[k];
    }
    assets.push({
      id: d.id, zone_id: d.zone_id ?? null,
      kind: d.kind, label: d.label, bytes: d.bytes,
      stats: d.stats, provenance: prov,
      synthetic: d.synthetic, synthetic_note: d.synthetic_note,
      url: await sign(d.storage_path),
      buckets_url: await sign(bucketsPath),
      files: d.kind === "geophysics" ? await rasterFiles(d.storage_path) : null,
    });
  }

  // A fabricated dataset must arrive already flagged. The viewer refuses to
  // render one without a banner, but it should never have to infer that from
  // absence — the payload states it outright.
  const fabricated = assets.filter((a) => a.synthetic).map((a) => a.kind);

  // Drilling programs, and only the progress the issuer has PUBLISHED.
  //
  // Everything else in this payload is a measurement of rock that is already
  // out of the ground. A program is the part of the deck that is still moving,
  // and it is what a shareholder opens the deck to check, so it travels with
  // the geometry rather than in a news release the deck does not know about.
  //
  // Three things are deliberately absent. Drafts: `published_at is null` is an
  // unfinished number and this is the audience it must not reach. created_by:
  // the author's identity is a user UUID on our side of the wire and a display
  // name on theirs. And any program belonging to a zone this deck does not
  // span — a deck that excludes a deposit should not carry its rig.
  const zoneIds = new Set((zones ?? []).map((z) => z!.id));
  const { data: allPrograms } = await db
    .from("drill_programs")
    .select(
      "id, zone_id, name, status, target_m, holes_planned, started_on, " +
        "expected_end, easting, northing, elev_m, operator, note, updated_at",
    )
    .eq("project_id", deck.project_id)
    .order("created_at");
  const kept = (allPrograms ?? []).filter((g) => !g.zone_id || zoneIds.has(g.zone_id));

  let programs: Record<string, unknown>[] = [];
  if (kept.length) {
    const { data: ups } = await db
      .from("drill_updates")
      .select("id, program_id, as_of, metres_total, holes_done, holes_active, body, author, published_at")
      .in("program_id", kept.map((g) => g.id))
      .not("published_at", "is", null)
      .order("as_of", { ascending: false })
      .limit(400);
    programs = kept.map((g) => ({
      ...g,
      updates: (ups ?? []).filter((u) => u.program_id === g.id).map((u) => ({
        id: u.id, as_of: u.as_of, metres_total: u.metres_total,
        holes_done: u.holes_done, holes_active: u.holes_active,
        body: u.body, author: u.author, published_at: u.published_at,
      })),
    }));
  }

  return json({
    deck: {
      id: deck.id, title: deck.title, subtitle: deck.subtitle,
      theme: deck.theme, settings: deck.settings,
      // Which holes this deck shows. The viewer needs it to filter, and to
      // state in the provenance trail how many it left out.
      inclusion: deck.inclusion ?? {},
    },
    project,
    company,
    zones,
    chapters: chapters ?? [],
    assets,
    programs,
    fabricated,
    share: { id: link.id, embed: framed },
  }, 200, {
    // Signed URLs expire, so this must not be cached beyond their life, and
    // must never be cached by a shared proxy.
    "Cache-Control": "private, max-age=300",
    ...CORS,
  });
});

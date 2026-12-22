-- The documents a deck's page slides are cut from.
--
-- One row per uploaded file, not per page. A three-page PDF dropped into a
-- deck makes ONE row here and THREE chapters, each naming this row and its
-- own page number. That is the whole reason the table exists: without it,
-- deleting slide 6 would have to know whether slides 5 and 7 came out of
-- the same document, and it cannot know that from a chapter alone.
--
-- Deleting the LAST page slide of a file is what deletes the file; the
-- console does that, because the rule is about what the deck still shows
-- and the database cannot see a chapter's intent.
--
-- `deck_id`, not `project_id`: a document is uploaded into one deck's
-- running order. Two decks of the same project that both want the same PDF
-- upload it twice, which costs a few megabytes and keeps "delete this
-- deck's file" from reaching into another deck.

create table if not exists public.deck_files (
  id          uuid primary key default gen_random_uuid(),
  deck_id     uuid not null references public.decks(id) on delete cascade,
  name        text not null,                 -- as the person uploaded it
  -- Folder under the artifacts bucket holding original.pdf, p-0001.jpg and
  -- t-0001.jpg. A folder rather than a file path because one upload
  -- produces 1 + 2n objects and they move together.
  path        text not null,
  pages       integer not null,
  bytes       bigint,
  created_at  timestamptz not null default now(),
  created_by  uuid references auth.users(id) on delete set null,

  -- The spec's limits, enforced where they cannot be argued with. 60 pages
  -- and 50 MB are a product decision about what a deck should carry, not a
  -- technical ceiling: the bucket itself allows 2 GB.
  constraint deck_files_pages_check check (pages between 1 and 60),
  constraint deck_files_bytes_check check (bytes is null or bytes <= 52428800),
  constraint deck_files_name_check  check (length(btrim(name)) between 1 and 300)
);

create index if not exists deck_files_deck_idx on public.deck_files(deck_id);

alter table public.deck_files enable row level security;

-- The same reach as chapters, deliberately. A client account can already
-- add and reorder slides (client_editor), and a PDF slide is a slide; a
-- rule stricter than `chapters` here would let someone create a page
-- chapter they could not create the file for.
drop policy if exists deck_file_all on public.deck_files;
create policy deck_file_all on public.deck_files
  for all
  using (exists (select 1 from public.decks d
                   join public.projects p on p.id = d.project_id
                  where d.id = deck_files.deck_id and public.is_org_member(p.org_id)))
  with check (exists (select 1 from public.decks d
                        join public.projects p on p.id = d.project_id
                       where d.id = deck_files.deck_id and public.is_org_member(p.org_id)));

grant select, insert, update, delete on public.deck_files to authenticated;

comment on table public.deck_files is
  'An uploaded document a deck cuts page slides from. One row per file; a '
  'page slide names it in chapters.slide as {"file": <id>, "page": <n>}.';

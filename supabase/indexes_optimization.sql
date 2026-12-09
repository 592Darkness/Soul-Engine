-- Soul Engine Idempotent Index Optimization Snippet
-- Paste and run safely in the Supabase SQL Editor (safe to re-run; zero data loss).

-- Composite indexes for paginated & chronological Soul threads and memories
create index if not exists messages_soul_created_desc_idx
  on public.messages (soul_id, created_at desc);

create index if not exists memories_soul_created_desc_idx
  on public.memories (soul_id, created_at desc);

-- Soul-scoped lookup & PostgREST foreign-key join indexes
create index if not exists journals_soul_id_idx
  on public.journals (soul_id);

create index if not exists diaries_soul_id_idx
  on public.diaries (soul_id);

create index if not exists calendar_events_soul_id_idx
  on public.calendar_events (soul_id);

create index if not exists mind_maps_soul_id_idx
  on public.mind_maps (soul_id);

create index if not exists chat_branches_soul_id_idx
  on public.chat_branches (soul_id);

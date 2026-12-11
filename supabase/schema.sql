-- Soul Engine Production Supabase Postgres Schema, Triggers, Storage & Row Level Security
-- Safe & idempotent: can be pasted and re-run cleanly in Supabase SQL Editor without losing data.

create extension if not exists pgcrypto;

-- Shared updated_at trigger function
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

-- 1. Authenticated user profiles (auto-synced from auth.users + client updates)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text,
  full_name text,
  avatar_url text,
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Users can manage own profile" on public.profiles;
create policy "Users can manage own profile"
  on public.profiles
  for all
  using (auth.uid() = id)
  with check (auth.uid() = id);

drop trigger if exists set_profiles_updated_at on public.profiles;
create trigger set_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, email, full_name, avatar_url)
  values (
    new.id,
    new.email,
    coalesce(
      nullif(new.raw_user_meta_data->>'full_name', ''),
      nullif(new.raw_user_meta_data->>'name', ''),
      nullif(new.raw_user_meta_data->>'display_name', ''),
      split_part(coalesce(new.email, 'user'), '@', 1)
    ),
    coalesce(
      nullif(new.raw_user_meta_data->>'avatar_url', ''),
      nullif(new.raw_user_meta_data->>'picture', ''),
      ''
    )
  )
  on conflict (id) do update
  set email = excluded.email,
      full_name = coalesce(nullif(excluded.full_name, ''), public.profiles.full_name),
      avatar_url = coalesce(nullif(excluded.avatar_url, ''), public.profiles.avatar_url),
      updated_at = now();
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- 2. Souls (full personality, psychology, cadence, voice, VRM/3D config, proactive rules, permissions)
create table if not exists public.souls (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  category text not null default 'Creative',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.souls
  add column if not exists category text not null default 'Creative';

create index if not exists souls_user_updated_idx
  on public.souls (user_id, updated_at desc);

create index if not exists souls_user_category_idx
  on public.souls (user_id, category);

alter table public.souls enable row level security;

drop policy if exists "Users can manage own souls" on public.souls;
create policy "Users can manage own souls"
  on public.souls
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_souls_updated_at on public.souls;
create trigger set_souls_updated_at
  before update on public.souls
  for each row execute function public.set_updated_at();

create or replace function public.merge_soul_metadata(
  p_id text,
  p_name text,
  p_category text,
  p_metadata_patch jsonb,
  p_updated_at timestamptz default now()
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  rows_updated integer;
  v_uid uuid := auth.uid();
begin
  if v_uid is null then
    return false;
  end if;

  update public.souls
  set name = p_name,
      category = p_category,
      data = (coalesce(public.souls.data, '{}'::jsonb) || coalesce(p_metadata_patch, '{}'::jsonb))
        || case
             when public.souls.data ? 'avatarUrl'
                  and not (coalesce(p_metadata_patch, '{}'::jsonb) ? 'avatarUrl')
             then jsonb_build_object('avatarUrl', public.souls.data->'avatarUrl')
             else '{}'::jsonb
           end
        || case
             when (public.souls.data->'avatarConfig') ? 'portraitUrl'
                  and not (coalesce(p_metadata_patch->'avatarConfig', '{}'::jsonb) ? 'portraitUrl')
             then jsonb_build_object(
               'avatarConfig',
               coalesce(p_metadata_patch->'avatarConfig', public.souls.data->'avatarConfig', '{}'::jsonb)
               || jsonb_build_object('portraitUrl', public.souls.data->'avatarConfig'->'portraitUrl')
             )
             else '{}'::jsonb
           end
        || case
             when public.souls.data ? 'mindMap'
                  and not (coalesce(p_metadata_patch, '{}'::jsonb) ? 'mindMap')
             then jsonb_build_object('mindMap', public.souls.data->'mindMap')
             else '{}'::jsonb
           end,
      updated_at = p_updated_at
  where user_id = v_uid
    and id = p_id;
  get diagnostics rows_updated = row_count;
  return rows_updated > 0;
end;
$$;

grant execute on function public.merge_soul_metadata(text, text, text, jsonb, timestamptz) to authenticated;

notify pgrst, 'reload schema';

-- 3. 1-on-1 Messages (ordered chronologically per soul_id)
create table if not exists public.messages (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  role text not null check (role in ('user', 'soul')),
  content text not null default '',
  voice_note jsonb,
  audio_url text,
  audio_duration double precision,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint messages_soul_fk
    foreign key (user_id, soul_id)
    references public.souls(user_id, id)
    on delete cascade
);

alter table public.messages
  add column if not exists voice_note jsonb;

alter table public.messages
  add column if not exists audio_url text;

alter table public.messages
  add column if not exists audio_duration double precision;

create index if not exists messages_user_soul_created_idx
  on public.messages (user_id, soul_id, created_at asc);

create index if not exists messages_soul_created_desc_idx
  on public.messages (soul_id, created_at desc);

alter table public.messages enable row level security;

drop policy if exists "Users can manage own messages" on public.messages;
create policy "Users can manage own messages"
  on public.messages
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 4. Multi-Soul Group Rooms
create table if not exists public.groups (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null,
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists groups_user_updated_idx
  on public.groups (user_id, updated_at desc);

alter table public.groups enable row level security;

drop policy if exists "Users can manage own groups" on public.groups;
create policy "Users can manage own groups"
  on public.groups
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_groups_updated_at on public.groups;
create trigger set_groups_updated_at
  before update on public.groups
  for each row execute function public.set_updated_at();

-- 5. Group Chat Messages
create table if not exists public.group_messages (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  group_id text not null,
  role text not null check (role in ('user', 'soul')),
  speaker_soul_id text,
  content text not null default '',
  data jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint group_messages_group_fk
    foreign key (user_id, group_id)
    references public.groups(user_id, id)
    on delete cascade
);

create index if not exists group_messages_user_group_created_idx
  on public.group_messages (user_id, group_id, created_at asc);

alter table public.group_messages enable row level security;

drop policy if exists "Users can manage own group messages" on public.group_messages;
create policy "Users can manage own group messages"
  on public.group_messages
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- 6. Cumulative Mind Maps (unique per user_id + soul_id)
create table if not exists public.mind_maps (
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  mind_map jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  primary key (user_id, soul_id),
  constraint mind_maps_soul_fk
    foreign key (user_id, soul_id)
    references public.souls(user_id, id)
    on delete cascade
);

create index if not exists mind_maps_soul_id_idx
  on public.mind_maps (soul_id);

alter table public.mind_maps enable row level security;

drop policy if exists "Users can manage own mind maps" on public.mind_maps;
create policy "Users can manage own mind maps"
  on public.mind_maps
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_mind_maps_updated_at on public.mind_maps;
create trigger set_mind_maps_updated_at
  before update on public.mind_maps
  for each row execute function public.set_updated_at();

-- 7. Per-Soul Extracted & Pinned Memories
create table if not exists public.memories (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  summary text not null default '',
  category text not null default 'fact' check (category in ('fact', 'episode', 'preference', 'relationship')),
  tier text not null default 'medium' check (tier in ('medium', 'long', 'cascaded', 'archived_lorebook', 'rolled_into_diary')),
  importance smallint not null default 2 check (importance between 1 and 3),
  pinned boolean not null default false,
  embedding jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint memories_soul_fk
    foreign key (user_id, soul_id)
    references public.souls(user_id, id)
    on delete cascade
);

alter table public.memories drop constraint if exists memories_tier_check;
alter table public.memories
  add constraint memories_tier_check
  check (tier in ('medium', 'long', 'cascaded', 'archived_lorebook', 'rolled_into_diary'));

create index if not exists memories_user_soul_created_idx
  on public.memories (user_id, soul_id, created_at desc);

create index if not exists memories_soul_created_desc_idx
  on public.memories (soul_id, created_at desc);

create index if not exists memories_user_soul_pinned_idx
  on public.memories (user_id, soul_id, pinned);

alter table public.memories enable row level security;

drop policy if exists "Users can manage own memories" on public.memories;
create policy "Users can manage own memories"
  on public.memories
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_memories_updated_at on public.memories;
create trigger set_memories_updated_at
  before update on public.memories
  for each row execute function public.set_updated_at();

-- 8. Lorebook & Journals (supports soul_id = 'global' or specific Soul ID)
create table if not exists public.journals (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null default 'global',
  title text not null,
  keywords jsonb not null default '[]'::jsonb,
  content text not null default '',
  photo_url text,
  pinned_always boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists journals_user_soul_created_idx
  on public.journals (user_id, soul_id, created_at desc);

create index if not exists journals_soul_id_idx
  on public.journals (soul_id);

alter table public.journals enable row level security;

drop policy if exists "Users can manage own journals" on public.journals;
create policy "Users can manage own journals"
  on public.journals
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_journals_updated_at on public.journals;
create trigger set_journals_updated_at
  before update on public.journals
  for each row execute function public.set_updated_at();

-- 9. Soul Auto-Generated Diary Entries
create table if not exists public.diaries (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  date_str text not null,
  date_key text,
  title text not null,
  entry text not null default '',
  mood text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint diaries_soul_fk
    foreign key (user_id, soul_id)
    references public.souls(user_id, id)
    on delete cascade
);

alter table public.diaries
  add column if not exists date_key text;

create index if not exists diaries_user_soul_created_idx
  on public.diaries (user_id, soul_id, created_at desc);

create index if not exists diaries_soul_id_idx
  on public.diaries (soul_id);

create unique index if not exists diaries_user_soul_date_key_uniq
  on public.diaries (user_id, soul_id, date_key)
  where date_key is not null;

alter table public.diaries enable row level security;

drop policy if exists "Users can manage own diaries" on public.diaries;
create policy "Users can manage own diaries"
  on public.diaries
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_diaries_updated_at on public.diaries;
create trigger set_diaries_updated_at
  before update on public.diaries
  for each row execute function public.set_updated_at();

-- 10. Per-Soul Calendar & Scheduled Check-In Events
create table if not exists public.calendar_events (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  title text not null,
  date_time_iso text not null,
  notes text not null default '',
  source text not null default 'local' check (source in ('local', 'google')),
  google_event_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint calendar_events_soul_fk
    foreign key (user_id, soul_id)
    references public.souls(user_id, id)
    on delete cascade
);

create index if not exists calendar_events_user_soul_time_idx
  on public.calendar_events (user_id, soul_id, date_time_iso asc);

create index if not exists calendar_events_soul_id_idx
  on public.calendar_events (soul_id);

alter table public.calendar_events enable row level security;

drop policy if exists "Users can manage own calendar events" on public.calendar_events;
create policy "Users can manage own calendar events"
  on public.calendar_events
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_calendar_events_updated_at on public.calendar_events;
create trigger set_calendar_events_updated_at
  before update on public.calendar_events
  for each row execute function public.set_updated_at();

-- 11. Saved Conversation Branches & Rewind Snapshots
create table if not exists public.chat_branches (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  title text not null,
  messages jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  constraint chat_branches_soul_fk
    foreign key (user_id, soul_id)
    references public.souls(user_id, id)
    on delete cascade
);

create index if not exists chat_branches_user_soul_created_idx
  on public.chat_branches (user_id, soul_id, created_at desc);

create index if not exists chat_branches_soul_id_idx
  on public.chat_branches (soul_id);

alter table public.chat_branches enable row level security;

drop policy if exists "Users can manage own chat branches" on public.chat_branches;
create policy "Users can manage own chat branches"
  on public.chat_branches
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_chat_branches_updated_at on public.chat_branches;
create trigger set_chat_branches_updated_at
  before update on public.chat_branches
  for each row execute function public.set_updated_at();

-- 12. User Texting Personas
create table if not exists public.personas (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null,
  pronouns text not null default 'they/them',
  bio text not null default '',
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.personas enable row level security;

drop policy if exists "Users can manage own personas" on public.personas;
create policy "Users can manage own personas"
  on public.personas
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_personas_updated_at on public.personas;
create trigger set_personas_updated_at
  before update on public.personas
  for each row execute function public.set_updated_at();

-- 13. Custom Chat Slash Shortcuts
create table if not exists public.chat_shortcuts (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  label text not null,
  command text not null,
  prompt text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id)
);

alter table public.chat_shortcuts enable row level security;

drop policy if exists "Users can manage own chat shortcuts" on public.chat_shortcuts;
create policy "Users can manage own chat shortcuts"
  on public.chat_shortcuts
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_chat_shortcuts_updated_at on public.chat_shortcuts;
create trigger set_chat_shortcuts_updated_at
  before update on public.chat_shortcuts
  for each row execute function public.set_updated_at();

-- 14. Non-secret User Settings & Active Studio Selections
create table if not exists public.user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  settings jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

alter table public.user_settings enable row level security;

drop policy if exists "Users can manage own settings" on public.user_settings;
create policy "Users can manage own settings"
  on public.user_settings
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop trigger if exists set_user_settings_updated_at on public.user_settings;
create trigger set_user_settings_updated_at
  before update on public.user_settings
  for each row execute function public.set_updated_at();

-- 15. Public Community Souls Directory
create table if not exists public.community_souls (
  id text primary key,
  author_user_id uuid references auth.users(id) on delete set null,
  author_handle text not null default '@you',
  soul_name text not null,
  category text not null default 'Creative',
  featured boolean not null default false,
  likes integer not null default 0,
  downloads integer not null default 0,
  soul jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists community_souls_category_created_idx
  on public.community_souls (category, created_at desc);

create index if not exists community_souls_featured_likes_idx
  on public.community_souls (featured desc, likes desc);

alter table public.community_souls enable row level security;

drop policy if exists "Community souls are publicly readable" on public.community_souls;
create policy "Community souls are publicly readable"
  on public.community_souls
  for select
  using (true);

drop policy if exists "Authenticated users can publish community souls" on public.community_souls;
create policy "Authenticated users can publish community souls"
  on public.community_souls
  for insert
  to authenticated
  with check (auth.uid() is not null and (author_user_id is null or author_user_id = auth.uid()));

drop policy if exists "Authors can update own community souls" on public.community_souls;
create policy "Authors can update own community souls"
  on public.community_souls
  for update
  to authenticated
  using (auth.uid() = author_user_id)
  with check (auth.uid() = author_user_id);

drop policy if exists "Authors can delete own community souls" on public.community_souls;
create policy "Authors can delete own community souls"
  on public.community_souls
  for delete
  to authenticated
  using (auth.uid() = author_user_id);

drop trigger if exists set_community_souls_updated_at on public.community_souls;
create trigger set_community_souls_updated_at
  before update on public.community_souls
  for each row execute function public.set_updated_at();

create or replace function public.increment_community_soul_downloads(target_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  next_count integer;
begin
  update public.community_souls
  set downloads = downloads + 1
  where id = target_id
  returning downloads into next_count;
  return coalesce(next_count, 0);
end;
$$;

create or replace function public.increment_community_soul_likes(target_id text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  next_count integer;
begin
  update public.community_souls
  set likes = likes + 1
  where id = target_id
  returning likes into next_count;
  return coalesce(next_count, 0);
end;
$$;

grant execute on function public.increment_community_soul_downloads(text) to anon, authenticated;
grant execute on function public.increment_community_soul_likes(text) to anon, authenticated;

-- 16. Supabase Storage Bucket for Avatars, Journal Photos, Attachments & .vrm 3D Models
insert into storage.buckets (id, name, public, file_size_limit)
values ('soul-assets', 'soul-assets', true, 52428800)
on conflict (id) do update
set public = excluded.public,
    file_size_limit = excluded.file_size_limit;

drop policy if exists "Public read access for soul assets" on storage.objects;
create policy "Public read access for soul assets"
  on storage.objects
  for select
  using (bucket_id = 'soul-assets');

drop policy if exists "Authenticated users can upload own soul assets" on storage.objects;
create policy "Authenticated users can upload own soul assets"
  on storage.objects
  for insert
  to authenticated
  with check (
    bucket_id = 'soul-assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Authenticated users can update own soul assets" on storage.objects;
create policy "Authenticated users can update own soul assets"
  on storage.objects
  for update
  to authenticated
  using (
    bucket_id = 'soul-assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  )
  with check (
    bucket_id = 'soul-assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

drop policy if exists "Authenticated users can delete own soul assets" on storage.objects;
create policy "Authenticated users can delete own soul assets"
  on storage.objects
  for delete
  to authenticated
  using (
    bucket_id = 'soul-assets'
    and (storage.foldername(name))[1] = auth.uid()::text
  );

-- 17. Persistent Google Workspace OAuth Tokens (managed server-side; status readable/deletable by owner)
create table if not exists public.google_workspace_tokens (
  user_id uuid primary key references auth.users(id) on delete cascade,
  refresh_token text not null,
  access_token text,
  expires_at timestamptz not null,
  scopes text[] not null default '{}',
  updated_at timestamptz not null default now()
);

alter table public.google_workspace_tokens enable row level security;

drop policy if exists "Users can read own workspace token status" on public.google_workspace_tokens;
create policy "Users can read own workspace token status"
  on public.google_workspace_tokens
  for select
  to authenticated
  using (auth.uid() = user_id);

drop policy if exists "Users can delete own workspace connection" on public.google_workspace_tokens;
create policy "Users can delete own workspace connection"
  on public.google_workspace_tokens
  for delete
  to authenticated
  using (auth.uid() = user_id);

revoke all on public.google_workspace_tokens from anon;
revoke all on public.google_workspace_tokens from authenticated;
grant select (user_id, expires_at, scopes, updated_at), delete on public.google_workspace_tokens to authenticated;
grant all on public.google_workspace_tokens to service_role;

drop trigger if exists set_google_workspace_tokens_updated_at on public.google_workspace_tokens;
create trigger set_google_workspace_tokens_updated_at
  before update on public.google_workspace_tokens
  for each row execute function public.set_updated_at();

-- 18. Web Push Subscriptions (for 24/7 autonomous Soul outreach push alerts)
create table if not exists public.push_subscriptions (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  endpoint text not null,
  subscription jsonb not null,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, endpoint)
);

alter table public.push_subscriptions enable row level security;

drop policy if exists "Users can manage own push subscriptions" on public.push_subscriptions;
create policy "Users can manage own push subscriptions"
  on public.push_subscriptions
  for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant all on public.push_subscriptions to authenticated;
grant all on public.push_subscriptions to service_role;

drop trigger if exists set_push_subscriptions_updated_at on public.push_subscriptions;
create trigger set_push_subscriptions_updated_at
  before update on public.push_subscriptions
  for each row execute function public.set_updated_at();

-- Enable Supabase Realtime replication for 1-on-1 messages (server 24/7 autonomous outreach -> live client sync)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (
      select 1 from pg_publication_tables
      where pubname = 'supabase_realtime'
        and schemaname = 'public'
        and tablename = 'messages'
    ) then
      alter publication supabase_realtime add table public.messages;
    end if;
  end if;
end $$;

-- 19. Proactive Scheduled Soul Wake-Ups (Server Cron Runner)
create table if not exists public.soul_schedules (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  label text not null default 'Scheduled Check-In',
  cron_type text not null default 'daily' check (cron_type in ('daily', 'weekdays', 'weekends', 'once')),
  time_of_day text not null,
  timezone text not null default 'UTC',
  prompt text not null default 'Check in warmly based on recent context, upcoming calendar events, and active goals.',
  include_workspace_context boolean not null default true,
  voice_note_enabled boolean not null default false,
  enabled boolean not null default true,
  last_run_at timestamptz,
  next_run_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (user_id, id),
  foreign key (user_id, soul_id) references public.souls(user_id, id) on delete cascade
);

alter table public.soul_schedules add column if not exists voice_note_enabled boolean not null default false;

create index if not exists soul_schedules_due_idx
  on public.soul_schedules (enabled, next_run_at asc);

create index if not exists soul_schedules_user_soul_idx
  on public.soul_schedules (user_id, soul_id, created_at asc);

alter table public.soul_schedules enable row level security;

drop policy if exists "Users can manage own soul schedules" on public.soul_schedules;
create policy "Users can manage own soul schedules"
  on public.soul_schedules
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant all on public.soul_schedules to authenticated;
grant all on public.soul_schedules to service_role;

drop trigger if exists set_soul_schedules_updated_at on public.soul_schedules;
create trigger set_soul_schedules_updated_at
  before update on public.soul_schedules
  for each row execute function public.set_updated_at();

-- 20. Event-Driven Workspace Sentinel Events
create table if not exists public.soul_sentinel_events (
  id text not null,
  user_id uuid not null references auth.users(id) on delete cascade,
  soul_id text not null,
  event_key text not null,
  source text not null check (source in ('calendar', 'gmail')),
  notified boolean not null default true,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id),
  unique (user_id, event_key),
  foreign key (user_id, soul_id) references public.souls(user_id, id) on delete cascade
);

create index if not exists soul_sentinel_events_user_key_idx
  on public.soul_sentinel_events (user_id, event_key);

create index if not exists soul_sentinel_events_user_created_idx
  on public.soul_sentinel_events (user_id, created_at desc);

alter table public.soul_sentinel_events enable row level security;

drop policy if exists "Users can view own sentinel events" on public.soul_sentinel_events;
create policy "Users can view own sentinel events"
  on public.soul_sentinel_events
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

grant all on public.soul_sentinel_events to authenticated;
grant all on public.soul_sentinel_events to service_role;

notify pgrst, 'reload schema';

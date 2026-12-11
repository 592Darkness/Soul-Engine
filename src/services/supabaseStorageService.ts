import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient, type UserProfileData } from './supabaseClient';
import {
  getSafeLocalStorage,
  getSafeSessionStorage,
  readSafeStorageItem,
  removeSafeStorageItem,
  writeSafeStorageItem,
} from '../utils/safeStorage';
import type {
  CalendarEvent,
  ChatBranch,
  ChatMessage,
  DiaryEntry,
  GroupRoom,
  JournalEntry,
  MemoryItem,
  MindMapState,
  Soul,
  SoulEngineState,
  UserPersona,
} from '../types/soul';
import {
  classifySupabaseSyncError,
  deserializeCalendarEventRow,
  deserializeChatBranchRow,
  deserializeDiaryRow,
  deserializeGroupMessageRow,
  deserializeGroupRow,
  deserializeJoinedSoulRow,
  deserializeJournalRow,
  deserializeMemoryRow,
  deserializeMessageRow,
  deserializeMindMapRow,
  deserializePersonaRow,
  deserializeSoulRow,
  isInlineBase64MediaDataUrl,
  mergeMetadataPatchWithExistingSoulData,
  planLocalToCloudMigration,
  sanitizeUserSettingsForCloud,
  sanitizeUserSettingsPayloadForCloud,
  serializeCalendarEventRow,
  serializeChatBranchRow,
  serializeDiaryRow,
  serializeGroupMessageRow,
  serializeGroupRow,
  serializeJournalRow,
  serializeMemoryRow,
  serializeMessageRow,
  serializeMindMapRow,
  serializePersonaRow,
  serializeSoulMetadataPatch,
  serializeSoulRow,
  type BootCloudSnapshot,
  type CloudStateSnapshot,
  type CloudUserSettingsPayload,
  type JoinedSupabaseSoulRow,
  type SupabaseCalendarEventRow,
  type SupabaseChatBranchRow,
  type SupabaseCommunitySoulRow,
  type SupabaseDiaryRow,
  type SupabaseGroupMessageRow,
  type SupabaseGroupRow,
  type SupabaseJournalRow,
  type SupabaseMemoryRow,
  type SupabaseMessageRow,
  type SupabaseMindMapRow,
  type SupabasePersonaRow,
  type SupabaseSoulRow,
  type SupabaseUserSettingsRow,
} from '../utils/supabaseSyncUtils';
import { SOUL_LATEST_MESSAGES_LIMIT, type HydratedSoulBundle } from '../utils/soulCache';

const MIGRATION_FLAG_PREFIX = 'soul_engine_cloud_migrated_v2_';
export const SOUL_ASSETS_BUCKET = 'soul-assets';

export const SUPABASE_INDEX_OPTIMIZATION_SQL = `-- Soul Engine Idempotent Index Optimization Snippet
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
  on public.chat_branches (soul_id);`;

export const SUPABASE_WORKSPACE_TOKENS_SQL = `-- Soul Engine Idempotent Google Workspace OAuth Token Persistence
-- Paste and run safely in the Supabase SQL Editor (safe to re-run; zero data loss).

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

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
  for each row execute function public.set_updated_at();`;

export const SUPABASE_SCHEMA_SQL = `-- Soul Engine Production Supabase Postgres Schema, Triggers, Storage & Row Level Security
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

-- 2. Souls (full personality, psychology, cadence, voice, portrait config, proactive rules, permissions)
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

-- 16. Supabase Storage Bucket for Avatars, Portraits, Journal Photos & Chat Attachments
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

notify pgrst, 'reload schema';`;

function createSupabaseSyncError(err: unknown, message: string): Error & {
  code?: unknown;
  status?: unknown;
  statusCode?: unknown;
  details?: unknown;
  hint?: unknown;
} {
  const wrapped = new Error(message) as Error & {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    details?: unknown;
    hint?: unknown;
  };
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if (rec.code !== undefined) wrapped.code = rec.code;
    if (rec.status !== undefined) wrapped.status = rec.status;
    if (rec.statusCode !== undefined) wrapped.statusCode = rec.statusCode;
    if (rec.details !== undefined) wrapped.details = rec.details;
    if (rec.hint !== undefined) wrapped.hint = rec.hint;
  }
  return wrapped;
}

async function withSupabaseRetry<T>(operation: () => Promise<T>, maxAttempts = 3): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await operation();
    } catch (err) {
      lastErr = err;
      const classified = classifySupabaseSyncError(err);
      if (!classified.retryable || attempt >= maxAttempts) {
        throw createSupabaseSyncError(err, classified.message);
      }
      const backoffMs = Math.min(4000, 350 * Math.pow(2, attempt - 1));
      await new Promise((r) => setTimeout(r, backoffMs));
    }
  }
  throw createSupabaseSyncError(lastErr, classifySupabaseSyncError(lastErr).message);
}

function assertNoError(result: { error: unknown | null }) {
  if (result.error) {
    throw result.error;
  }
}

const MESSAGES_AUDIO_COLS_UNSUPPORTED_SESSION_KEY =
  'soul_engine_messages_audio_cols_unsupported_v1';
const MESSAGES_SELECT_WITH_AUDIO =
  'id, user_id, soul_id, role, content, voice_note, audio_url, audio_duration, data, created_at' as const;
const MESSAGES_SELECT_LEGACY =
  'id, user_id, soul_id, role, content, voice_note, data, created_at' as const;
let messagesAudioColumnsSupported: boolean | null = null;

function isMessagesAudioColumnsDisabledInSession(): boolean {
  const session = getSafeSessionStorage();
  if (!session) return false;
  return readSafeStorageItem(session, MESSAGES_AUDIO_COLS_UNSUPPORTED_SESSION_KEY) === '1';
}

export function markMessagesAudioColumnsUnsupported(): void {
  messagesAudioColumnsSupported = false;
  writeSafeStorageItem(getSafeSessionStorage(), MESSAGES_AUDIO_COLS_UNSUPPORTED_SESSION_KEY, '1');
}

export function resetMessagesAudioColumnsCacheForTests(): void {
  messagesAudioColumnsSupported = null;
  removeSafeStorageItem(getSafeSessionStorage(), MESSAGES_AUDIO_COLS_UNSUPPORTED_SESSION_KEY);
}

function areMessagesAudioColumnsSupported(): boolean {
  if (messagesAudioColumnsSupported === null && isMessagesAudioColumnsDisabledInSession()) {
    messagesAudioColumnsSupported = false;
  }
  return messagesAudioColumnsSupported !== false;
}

export function isMessagesAudioColumnMismatchError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    const raw = String(err || '').toLowerCase();
    return (
      raw.includes('audio_url') ||
      raw.includes('audio_duration') ||
      raw.includes('pgrst204') ||
      raw.includes('22p02') ||
      raw.includes('invalid input syntax for type integer')
    );
  }
  const e = err as {
    code?: unknown;
    status?: unknown;
    statusCode?: unknown;
    message?: unknown;
    details?: unknown;
    hint?: unknown;
  };
  const code = String(e.code || '').toUpperCase();
  const status = Number(e.status ?? e.statusCode ?? 0);
  const msg = `${String(e.message || '')} ${String(e.details || '')} ${String(e.hint || '')}`.toLowerCase();
  return (
    code === 'PGRST204' ||
    code === '42703' ||
    code === '22P02' ||
    status === 400 ||
    msg.includes('audio_url') ||
    msg.includes('audio_duration') ||
    msg.includes('pgrst204') ||
    msg.includes('22p02') ||
    msg.includes('invalid input syntax')
  );
}

function isAudioDurationIntegerSyntaxError(err: unknown): boolean {
  if (!err || typeof err !== 'object') {
    const raw = String(err || '').toLowerCase();
    return raw.includes('22p02') || raw.includes('invalid input syntax');
  }
  const e = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(e.code || '').toUpperCase();
  const msg = `${String(e.message || '')} ${String(e.details || '')} ${String(e.hint || '')}`.toLowerCase();
  return (
    code === '22P02' ||
    msg.includes('invalid input syntax for type integer') ||
    (msg.includes('audio_duration') && msg.includes('invalid input syntax'))
  );
}

function stripAudioDurationColumnFromMessageRows(
  rows: SupabaseMessageRow[]
): Array<Omit<SupabaseMessageRow, 'audio_duration'>> {
  return rows.map(({ audio_duration: _d, ...rest }) => rest);
}

function stripOptionalAudioColumnsFromMessageRows(
  rows: SupabaseMessageRow[]
): Array<Omit<SupabaseMessageRow, 'audio_url' | 'audio_duration'>> {
  return rows.map(({ audio_url: _u, audio_duration: _d, ...rest }) => rest);
}

async function upsertMessagesWithAudioFallback(
  client: SupabaseClient,
  rows: SupabaseMessageRow[]
): Promise<void> {
  if (!rows.length) return;
  if (!areMessagesAudioColumnsSupported()) {
    await upsertInChunks(
      client,
      'messages',
      stripOptionalAudioColumnsFromMessageRows(rows),
      'user_id,id'
    );
    return;
  }

  const hasAudioDuration = rows.some((row) => row.audio_duration !== undefined);
  const hasAudioCols = rows.some(
    (row) => row.audio_url !== undefined || row.audio_duration !== undefined
  );
  try {
    await upsertInChunks(client, 'messages', rows, 'user_id,id');
  } catch (err) {
    if (hasAudioDuration && isAudioDurationIntegerSyntaxError(err)) {
      try {
        await upsertInChunks(
          client,
          'messages',
          stripAudioDurationColumnFromMessageRows(rows),
          'user_id,id'
        );
        return;
      } catch (durationRetryErr) {
        if (hasAudioCols && isMessagesAudioColumnMismatchError(durationRetryErr)) {
          await upsertInChunks(
            client,
            'messages',
            stripOptionalAudioColumnsFromMessageRows(rows),
            'user_id,id'
          );
          markMessagesAudioColumnsUnsupported();
          return;
        }
        throw durationRetryErr;
      }
    }

    if (hasAudioCols && isMessagesAudioColumnMismatchError(err)) {
      await upsertInChunks(
        client,
        'messages',
        stripOptionalAudioColumnsFromMessageRows(rows),
        'user_id,id'
      );
      markMessagesAudioColumnsUnsupported();
      return;
    }
    throw err;
  }
}

export function hasCompletedCloudMigration(userId: string): boolean {
  return readSafeStorageItem(getSafeLocalStorage(), `${MIGRATION_FLAG_PREFIX}${userId}`) === '1';
}

export function markCloudMigrationCompleted(userId: string): void {
  writeSafeStorageItem(getSafeLocalStorage(), `${MIGRATION_FLAG_PREFIX}${userId}`, '1');
}

export async function upsertUserProfile(
  client: SupabaseClient,
  profile: UserProfileData,
  options?: { includeAvatar?: boolean }
): Promise<void> {
  const includeAvatar = options?.includeAvatar ?? true;
  await withSupabaseRetry(async () => {
    const row: Record<string, unknown> = {
      id: profile.id,
      email: profile.email,
      full_name: profile.fullName,
      updated_at: new Date().toISOString(),
    };
    if (includeAvatar) {
      row.avatar_url = profile.avatarUrl;
    }
    const res = await client.from('profiles').upsert(row, { onConflict: 'id' });
    assertNoError(res);
  });
}

export async function fetchUserCloudState(
  client: SupabaseClient,
  userId: string
): Promise<CloudStateSnapshot> {
  return withSupabaseRetry(async () => {
    const [
      soulsRes,
      messagesRes,
      groupsRes,
      groupMessagesRes,
      mindMapsRes,
      memoriesRes,
      journalsRes,
      diariesRes,
      calendarEventsRes,
      branchesRes,
      personasRes,
      settingsRes,
    ] = await Promise.all([
      client
        .from('souls')
        .select('id, user_id, name, category, data, created_at, updated_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false }),
      (async () => {
        const selectCols = areMessagesAudioColumnsSupported()
          ? MESSAGES_SELECT_WITH_AUDIO
          : MESSAGES_SELECT_LEGACY;
        const primary = await client
          .from('messages')
          .select(selectCols)
          .eq('user_id', userId)
          .order('created_at', { ascending: true });
        if (
          primary.error &&
          selectCols === MESSAGES_SELECT_WITH_AUDIO &&
          isMessagesAudioColumnMismatchError(primary.error)
        ) {
          const fallback = await client
            .from('messages')
            .select(MESSAGES_SELECT_LEGACY)
            .eq('user_id', userId)
            .order('created_at', { ascending: true });
          if (!fallback.error) {
            markMessagesAudioColumnsUnsupported();
          }
          return fallback;
        }
        return primary;
      })(),
      client
        .from('groups')
        .select('id, user_id, title, data, created_at, updated_at')
        .eq('user_id', userId)
        .order('updated_at', { ascending: false }),
      client
        .from('group_messages')
        .select('id, user_id, group_id, role, speaker_soul_id, content, data, created_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: true }),
      client
        .from('mind_maps')
        .select('user_id, soul_id, mind_map, updated_at')
        .eq('user_id', userId),
      client
        .from('memories')
        .select('id, user_id, soul_id, summary, category, tier, importance, pinned, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      client
        .from('journals')
        .select('id, user_id, soul_id, title, keywords, content, photo_url, pinned_always, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      client
        .from('diaries')
        .select('id, user_id, soul_id, date_str, title, entry, mood, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      client
        .from('calendar_events')
        .select('id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at')
        .eq('user_id', userId)
        .order('date_time_iso', { ascending: true }),
      client
        .from('chat_branches')
        .select('id, user_id, soul_id, title, messages, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: false }),
      client
        .from('personas')
        .select('id, user_id, name, pronouns, bio, avatar_url, created_at, updated_at')
        .eq('user_id', userId)
        .order('created_at', { ascending: true }),
      client
        .from('user_settings')
        .select('user_id, settings, updated_at')
        .eq('user_id', userId)
        .maybeSingle(),
    ]);

    assertNoError(soulsRes);
    assertNoError(messagesRes);
    assertNoError(groupsRes);
    assertNoError(groupMessagesRes);
    assertNoError(mindMapsRes);
    assertNoError(memoriesRes);
    assertNoError(journalsRes);
    assertNoError(diariesRes);
    assertNoError(calendarEventsRes);
    assertNoError(branchesRes);
    assertNoError(personasRes);
    assertNoError(settingsRes);

    const souls: Soul[] = ((soulsRes.data || []) as SupabaseSoulRow[])
      .map(deserializeSoulRow)
      .filter((s): s is Soul => Boolean(s));

    const threads: Record<string, ChatMessage[]> = {};
    for (const row of (messagesRes.data || []) as unknown as SupabaseMessageRow[]) {
      const msg = deserializeMessageRow(row);
      if (!msg || !row.soul_id) continue;
      if (!threads[row.soul_id]) {
        threads[row.soul_id] = [];
      }
      threads[row.soul_id].push(msg);
    }
    for (const soulId of Object.keys(threads)) {
      threads[soulId].sort((a, b) => a.createdAt - b.createdAt);
    }

    const groupMsgsMap: Record<string, ChatMessage[]> = {};
    for (const row of (groupMessagesRes.data || []) as SupabaseGroupMessageRow[]) {
      const msg = deserializeGroupMessageRow(row);
      if (!msg || !row.group_id) continue;
      if (!groupMsgsMap[row.group_id]) {
        groupMsgsMap[row.group_id] = [];
      }
      groupMsgsMap[row.group_id].push(msg);
    }
    for (const groupId of Object.keys(groupMsgsMap)) {
      groupMsgsMap[groupId].sort((a, b) => a.createdAt - b.createdAt);
    }

    const groups: GroupRoom[] = ((groupsRes.data || []) as SupabaseGroupRow[])
      .map((row) => deserializeGroupRow(row, groupMsgsMap[row.id] || []))
      .filter((g): g is GroupRoom => Boolean(g));

    const mindMaps: Record<string, MindMapState> = {};
    for (const row of (mindMapsRes.data || []) as SupabaseMindMapRow[]) {
      const parsed = deserializeMindMapRow(row);
      if (parsed && row.soul_id) {
        mindMaps[row.soul_id] = parsed;
      }
    }

    const memories: MemoryItem[] = ((memoriesRes.data || []) as SupabaseMemoryRow[])
      .map(deserializeMemoryRow)
      .filter((m): m is MemoryItem => Boolean(m));

    const journals: JournalEntry[] = ((journalsRes.data || []) as SupabaseJournalRow[])
      .map(deserializeJournalRow)
      .filter((j): j is JournalEntry => Boolean(j));

    const diaries: DiaryEntry[] = ((diariesRes.data || []) as SupabaseDiaryRow[])
      .map(deserializeDiaryRow)
      .filter((d): d is DiaryEntry => Boolean(d));

    const calendarEvents: CalendarEvent[] = (
      (calendarEventsRes.data || []) as SupabaseCalendarEventRow[]
    )
      .map(deserializeCalendarEventRow)
      .filter((c): c is CalendarEvent => Boolean(c));

    const branches: ChatBranch[] = ((branchesRes.data || []) as SupabaseChatBranchRow[])
      .map(deserializeChatBranchRow)
      .filter((b): b is ChatBranch => Boolean(b));

    const personas: UserPersona[] = ((personasRes.data || []) as SupabasePersonaRow[])
      .map(deserializePersonaRow)
      .filter((p): p is UserPersona => Boolean(p));

    const settingsRow = settingsRes.data
      ? ((settingsRes.data as SupabaseUserSettingsRow).settings ?? null)
      : null;

    return {
      souls,
      threads,
      groups,
      mindMaps,
      memories,
      journals,
      diaries,
      calendarEvents,
      branches,
      personas,
      shortcuts: [],
      settingsRow,
    };
  });
}

/**
 * Fetches a page of 1-on-1 Soul messages ordered newest-first in the DB (using the
 * `(soul_id, created_at DESC)` index) and returned in ascending chronological order.
 * Requests `limit + 1` rows so `hasOlderMessages` is known without an extra COUNT(*).
 */
export async function fetchPaginatedSoulMessages(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  options?: { limit?: number; beforeCreatedAtIso?: string }
): Promise<{ messages: ChatMessage[]; hasOlderMessages: boolean }> {
  const limit = Math.max(1, options?.limit ?? SOUL_LATEST_MESSAGES_LIMIT);
  return withSupabaseRetry(async () => {
    const runSelect = async (
      selectCols: typeof MESSAGES_SELECT_WITH_AUDIO | typeof MESSAGES_SELECT_LEGACY
    ) => {
      let query = client
        .from('messages')
        .select(selectCols)
        .eq('user_id', userId)
        .eq('soul_id', soulId);

      if (options?.beforeCreatedAtIso) {
        query = query.lt('created_at', options.beforeCreatedAtIso);
      }

      return query.order('created_at', { ascending: false }).limit(limit + 1);
    };

    const selectCols = areMessagesAudioColumnsSupported()
      ? MESSAGES_SELECT_WITH_AUDIO
      : MESSAGES_SELECT_LEGACY;
    let res = await runSelect(selectCols);
    if (
      res.error &&
      selectCols === MESSAGES_SELECT_WITH_AUDIO &&
      isMessagesAudioColumnMismatchError(res.error)
    ) {
      const fallbackRes = await runSelect(MESSAGES_SELECT_LEGACY);
      if (!fallbackRes.error) {
        markMessagesAudioColumnsUnsupported();
      }
      res = fallbackRes;
    }
    assertNoError(res);

    const rawRows = (res.data || []) as unknown as SupabaseMessageRow[];
    const hasOlderMessages = rawRows.length > limit;
    const pageRows = hasOlderMessages ? rawRows.slice(0, limit) : rawRows;

    const messages = pageRows
      .map(deserializeMessageRow)
      .filter((m): m is ChatMessage => Boolean(m))
      .sort((a, b) => a.createdAt - b.createdAt);

    return { messages, hasOlderMessages };
  });
}

/**
 * Fetches a single Soul and its related data in parallel:
 * 1) Single joined PostgREST query on `souls` embedding `mind_maps(...)`, lightweight
 *    `memories(...)` (omitting `embedding`), `diaries(...)`, `calendar_events(...)`, and `chat_branches(...)`.
 * 2) `journals` scoped to `[soulId, 'global']` (no FK on journals so 'global' works).
 * 3) Latest `messageLimit` (default 60) rows from `messages` in descending index order.
 */
export async function fetchSoulBundle(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  options?: { messageLimit?: number; mutationEpoch?: number }
): Promise<HydratedSoulBundle | null> {
  const messageLimit = Math.max(1, options?.messageLimit ?? SOUL_LATEST_MESSAGES_LIMIT);
  return withSupabaseRetry(async () => {
    const [joinedSoulRes, journalsRes, messagePage] = await Promise.all([
      client
        .from('souls')
        .select(
          'id, user_id, name, category, data, created_at, updated_at, mind_maps(user_id, soul_id, mind_map, updated_at), memories(id, user_id, soul_id, summary, category, tier, importance, pinned, created_at, updated_at), diaries(id, user_id, soul_id, date_str, title, entry, mood, created_at, updated_at), calendar_events(id, user_id, soul_id, title, date_time_iso, notes, source, google_event_id, created_at, updated_at), chat_branches(id, user_id, soul_id, title, messages, created_at, updated_at)'
        )
        .eq('user_id', userId)
        .eq('id', soulId)
        .maybeSingle(),
      client
        .from('journals')
        .select(
          'id, user_id, soul_id, title, keywords, content, photo_url, pinned_always, created_at, updated_at'
        )
        .eq('user_id', userId)
        .in('soul_id', [soulId, 'global'])
        .order('created_at', { ascending: false }),
      fetchPaginatedSoulMessages(client, userId, soulId, { limit: messageLimit }),
    ]);

    assertNoError(joinedSoulRes);
    assertNoError(journalsRes);

    if (!joinedSoulRes.data) return null;

    const deserialized = deserializeJoinedSoulRow(joinedSoulRes.data as JoinedSupabaseSoulRow);
    if (!deserialized) return null;

    const allJournals = ((journalsRes.data || []) as SupabaseJournalRow[])
      .map(deserializeJournalRow)
      .filter((j): j is JournalEntry => Boolean(j));

    const soulJournals = allJournals.filter((j) => j.soulId === soulId);
    const globalJournals = allJournals.filter((j) => j.soulId === 'global');

    return {
      version: 1,
      soulId: deserialized.soul.id,
      soul: deserialized.soul,
      messages: messagePage.messages,
      hasOlderMessages: messagePage.hasOlderMessages,
      memories: deserialized.memories,
      journals: soulJournals,
      globalJournals,
      diaries: deserialized.diaries,
      calendarEvents: deserialized.calendarEvents,
      branches: deserialized.branches,
      cachedAt: Date.now(),
      mutationEpoch: options?.mutationEpoch ?? 0,
    };
  });
}

/**
 * Lightweight cloud boot query: loads Soul roster (+ mind_maps for studio overview),
 * groups/group_messages, personas, and user_settings in parallel, then
 * hydrates only the active Soul's joined bundle + latest messages.
 */
export async function fetchUserCloudBootState(
  client: SupabaseClient,
  userId: string,
  preferredSoulId?: string
): Promise<{ boot: BootCloudSnapshot; activeBundle: HydratedSoulBundle | null }> {
  return withSupabaseRetry(async () => {
    const prefetchedBundlePromise = preferredSoulId
      ? fetchSoulBundle(client, userId, preferredSoulId).catch(() => null)
      : Promise.resolve(null);

    const [soulsRes, groupsRes, groupMessagesRes, personasRes, settingsRes, prefetchedBundle] =
      await Promise.all([
        client
          .from('souls')
          .select(
            'id, user_id, name, category, data, created_at, updated_at, mind_maps(user_id, soul_id, mind_map, updated_at)'
          )
          .eq('user_id', userId)
          .order('updated_at', { ascending: false }),
        client
          .from('groups')
          .select('id, user_id, title, data, created_at, updated_at')
          .eq('user_id', userId)
          .order('updated_at', { ascending: false }),
        client
          .from('group_messages')
          .select('id, user_id, group_id, role, speaker_soul_id, content, data, created_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: true }),
        client
          .from('personas')
          .select('id, user_id, name, pronouns, bio, avatar_url, created_at, updated_at')
          .eq('user_id', userId)
          .order('created_at', { ascending: true }),
        client
          .from('user_settings')
          .select('user_id, settings, updated_at')
          .eq('user_id', userId)
          .maybeSingle(),
        prefetchedBundlePromise,
      ]);

    assertNoError(soulsRes);
    assertNoError(groupsRes);
    assertNoError(groupMessagesRes);
    assertNoError(personasRes);
    assertNoError(settingsRes);

    const souls: Soul[] = ((soulsRes.data || []) as JoinedSupabaseSoulRow[])
      .map((row) => deserializeJoinedSoulRow(row)?.soul || null)
      .filter((s): s is Soul => Boolean(s));

    const groupMsgsMap: Record<string, ChatMessage[]> = {};
    for (const row of (groupMessagesRes.data || []) as SupabaseGroupMessageRow[]) {
      const msg = deserializeGroupMessageRow(row);
      if (!msg || !row.group_id) continue;
      if (!groupMsgsMap[row.group_id]) {
        groupMsgsMap[row.group_id] = [];
      }
      groupMsgsMap[row.group_id].push(msg);
    }
    for (const groupId of Object.keys(groupMsgsMap)) {
      groupMsgsMap[groupId].sort((a, b) => a.createdAt - b.createdAt);
    }

    const groups: GroupRoom[] = ((groupsRes.data || []) as SupabaseGroupRow[])
      .map((row) => deserializeGroupRow(row, groupMsgsMap[row.id] || []))
      .filter((g): g is GroupRoom => Boolean(g));

    const personas: UserPersona[] = ((personasRes.data || []) as SupabasePersonaRow[])
      .map(deserializePersonaRow)
      .filter((p): p is UserPersona => Boolean(p));

    const settingsRow = settingsRes.data
      ? ((settingsRes.data as SupabaseUserSettingsRow).settings ?? null)
      : null;

    const targetSoulId =
      (preferredSoulId && souls.some((s) => s.id === preferredSoulId) ? preferredSoulId : null) ||
      (settingsRow?.activeSoulId && souls.some((s) => s.id === settingsRow.activeSoulId)
        ? settingsRow.activeSoulId
        : null) ||
      souls[0]?.id ||
      '';

    const activeBundle =
      targetSoulId && targetSoulId === preferredSoulId && prefetchedBundle
        ? prefetchedBundle
        : targetSoulId
          ? await fetchSoulBundle(client, userId, targetSoulId)
          : null;

    return {
      boot: {
        souls,
        groups,
        personas,
        shortcuts: [],
        settingsRow,
        activeSoulId: targetSoulId,
      },
      activeBundle,
    };
  });
}

async function upsertInChunks<T>(
  client: SupabaseClient,
  table: string,
  rows: T[],
  onConflict: string,
  chunkSize = 100
): Promise<void> {
  for (let i = 0; i < rows.length; i += chunkSize) {
    const slice = rows.slice(i, i + chunkSize);
    await withSupabaseRetry(async () => {
      const res = await client.from(table).upsert(slice as never[], { onConflict });
      assertNoError(res);
    });
  }
}

export async function runFirstTimeLocalMigration(
  client: SupabaseClient,
  userId: string,
  localState: SoulEngineState,
  remoteSnapshot: CloudStateSnapshot
): Promise<{ snapshot: CloudStateSnapshot; migratedItems: number }> {
  const remoteSoulIds = new Set(remoteSnapshot.souls.map((s) => s.id));
  const offloadedSouls = await Promise.all(
    localState.souls.map((s) =>
      remoteSoulIds.has(s.id) ? Promise.resolve(s) : offloadSoulAssetsForCloud(client, userId, s)
    )
  );
  const offloadedThreads: Record<string, ChatMessage[]> = {};
  for (const [soulId, msgs] of Object.entries(localState.threads)) {
    const remoteMsgIds = new Set((remoteSnapshot.threads[soulId] || []).map((m) => m.id));
    offloadedThreads[soulId] = await Promise.all(
      msgs.map((m) =>
        remoteMsgIds.has(m.id)
          ? Promise.resolve(m)
          : offloadMessageAssetsForCloud(client, userId, soulId, m)
      )
    );
  }
  const remoteGroupsById = new Map(remoteSnapshot.groups.map((g) => [g.id, g]));
  const offloadedGroups: GroupRoom[] = await Promise.all(
    localState.groups.map(async (g) => {
      const existingGroup = remoteGroupsById.get(g.id);
      const remoteGroupMsgIds = new Set((existingGroup?.messages || []).map((m) => m.id));
      const messages = await Promise.all(
        g.messages.map((m) =>
          remoteGroupMsgIds.has(m.id)
            ? Promise.resolve(m)
            : offloadMessageAssetsForCloud(client, userId, `group_${g.id}`, m)
        )
      );
      return { ...g, messages };
    })
  );
  const offloadedState: SoulEngineState = {
    ...localState,
    souls: offloadedSouls,
    threads: offloadedThreads,
    groups: offloadedGroups,
  };

  const plan = planLocalToCloudMigration(userId, offloadedState, remoteSnapshot);
  if (plan.totalItems === 0) {
    markCloudMigrationCompleted(userId);
    return { snapshot: remoteSnapshot, migratedItems: 0 };
  }

  // Upsert parent tables in parallel first to satisfy foreign keys
  const parentTasks: Array<Promise<void>> = [];
  if (plan.soulsToUpsert.length > 0) {
    parentTasks.push(upsertInChunks(client, 'souls', plan.soulsToUpsert, 'user_id,id'));
  }
  if (plan.groupsToUpsert.length > 0) {
    parentTasks.push(upsertInChunks(client, 'groups', plan.groupsToUpsert, 'user_id,id'));
  }
  if (parentTasks.length > 0) {
    await Promise.all(parentTasks);
  }

  // Upsert all independent child & preference tables in parallel
  const childTasks: Array<Promise<void>> = [];
  if (plan.mindMapsToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'mind_maps', plan.mindMapsToUpsert, 'user_id,soul_id'));
  }
  if (plan.messagesToUpsert.length > 0) {
    childTasks.push(upsertMessagesWithAudioFallback(client, plan.messagesToUpsert));
  }
  if (plan.groupMessagesToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'group_messages', plan.groupMessagesToUpsert, 'user_id,id'));
  }
  if (plan.memoriesToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'memories', plan.memoriesToUpsert, 'user_id,id'));
  }
  if (plan.journalsToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'journals', plan.journalsToUpsert, 'user_id,id'));
  }
  if (plan.diariesToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'diaries', plan.diariesToUpsert, 'user_id,id'));
  }
  if (plan.calendarEventsToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'calendar_events', plan.calendarEventsToUpsert, 'user_id,id'));
  }
  if (plan.branchesToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'chat_branches', plan.branchesToUpsert, 'user_id,id'));
  }
  if (plan.personasToUpsert.length > 0) {
    childTasks.push(upsertInChunks(client, 'personas', plan.personasToUpsert, 'user_id,id'));
  }
  if (plan.mergedSettings) {
    childTasks.push(upsertUserSettings(client, userId, plan.mergedSettings));
  }
  if (childTasks.length > 0) {
    await Promise.all(childTasks);
  }

  markCloudMigrationCompleted(userId);
  const refreshed = await fetchUserCloudState(client, userId);
  return { snapshot: refreshed, migratedItems: plan.totalItems };
}

const MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY =
  'soul_engine_merge_soul_metadata_rpc_unsupported_v1';
const MERGE_SOUL_METADATA_RETRY_COOLDOWN_MS = 6 * 60 * 60 * 1000;
let mergeSoulMetadataRpcSupported: boolean | null = null;

function isMergeRpcDisabledInStorage(): boolean {
  const session = getSafeSessionStorage();
  if (session) {
    const sessionRaw = readSafeStorageItem(session, MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY);
    if (sessionRaw) {
      const ts = Number(sessionRaw);
      if (Number.isFinite(ts) && Date.now() - ts < MERGE_SOUL_METADATA_RETRY_COOLDOWN_MS) {
        return true;
      }
      removeSafeStorageItem(session, MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY);
    }
  }
  const storage = getSafeLocalStorage();
  if (!storage) return false;
  try {
    const raw = readSafeStorageItem(storage, MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (Number.isFinite(ts) && Date.now() - ts < MERGE_SOUL_METADATA_RETRY_COOLDOWN_MS) {
      return true;
    }
    storage.removeItem(MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY);
  } catch {
    // ignore storage errors
  }
  return false;
}

export function markMergeSoulMetadataRpcUnsupported(): void {
  mergeSoulMetadataRpcSupported = false;
  const nowStr = String(Date.now());
  writeSafeStorageItem(
    getSafeSessionStorage(),
    MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY,
    nowStr
  );
  writeSafeStorageItem(
    getSafeLocalStorage(),
    MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY,
    nowStr
  );
}

export function resetMergeSoulMetadataRpcCacheForTests(): void {
  mergeSoulMetadataRpcSupported = null;
  removeSafeStorageItem(getSafeSessionStorage(), MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY);
  removeSafeStorageItem(getSafeLocalStorage(), MERGE_SOUL_METADATA_UNSUPPORTED_STORAGE_KEY);
}

export function isMergeSoulMetadataRpcMissingError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: unknown; status?: unknown; statusCode?: unknown; message?: unknown };
  const code = String(e.code || '').toUpperCase();
  const status = Number(e.status ?? e.statusCode ?? 0);
  const msg = String(e.message || '').toLowerCase();
  return (
    code === 'PGRST202' ||
    code === '42883' ||
    status === 404 ||
    (msg.includes('merge_soul_metadata') && (msg.includes('not found') || msg.includes('could not find')))
  );
}

function sanitizeStorageSegment(value: string, fallback: string): string {
  const clean = value.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  return clean || fallback;
}

function inferMimeExtension(mimeType: string, fallbackKind: 'audio' | 'image'): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('png')) return 'png';
  if (lower.includes('gif')) return 'gif';
  if (lower.includes('svg')) return 'svg';
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('ogg')) return 'ogg';
  if (lower.includes('webm')) return 'webm';
  if (lower.includes('mp4') || lower.includes('m4a')) return 'm4a';
  if (lower.includes('wav')) return 'wav';
  return fallbackKind === 'audio' ? 'wav' : 'png';
}

function decodeInlineDataUrl(dataUrl: string): { blob: Blob; mimeType: string } | null {
  if (!isInlineBase64MediaDataUrl(dataUrl)) return null;
  const trimmed = dataUrl.trim();
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx < 0) return null;
  const header = trimmed.slice(5, commaIdx);
  const body = trimmed.slice(commaIdx + 1);
  const semiIdx = header.indexOf(';');
  const mimeType =
    (semiIdx >= 0 ? header.slice(0, semiIdx) : header).trim() || 'application/octet-stream';
  const isBase64 = header.toLowerCase().includes(';base64');

  try {
    if (isBase64) {
      const clean = body.replace(/\s+/g, '');
      if (typeof atob === 'function') {
        const binary = atob(clean);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i += 1) {
          bytes[i] = binary.charCodeAt(i);
        }
        return { blob: new Blob([bytes], { type: mimeType }), mimeType };
      }
      if (typeof Buffer !== 'undefined') {
        const buf = Buffer.from(clean, 'base64');
        return { blob: new Blob([buf], { type: mimeType }), mimeType };
      }
      return null;
    }
    const decoded = decodeURIComponent(body);
    return { blob: new Blob([decoded], { type: mimeType }), mimeType };
  } catch {
    return null;
  }
}

async function offloadInlineDataUrl(
  client: SupabaseClient,
  userId: string,
  dataUrl: string,
  relativePathWithoutExt: string,
  fallbackKind: 'audio' | 'image',
  cache?: Map<string, string>
): Promise<string | null> {
  if (!userId || !isInlineBase64MediaDataUrl(dataUrl)) return null;
  const cached = cache?.get(dataUrl);
  if (cached) return cached;

  const storage = (client as unknown as { storage?: { from?: unknown } }).storage;
  if (!storage || typeof storage.from !== 'function') {
    return null;
  }

  const decoded = decodeInlineDataUrl(dataUrl);
  if (!decoded) return null;

  const ext = inferMimeExtension(decoded.mimeType, fallbackKind);
  const cleanRel = relativePathWithoutExt.replace(/^\/+/, '');
  const objectPath = `${userId}/${cleanRel}.${ext}`;

  try {
    const publicUrl = await uploadSoulAssetAtPath(client, objectPath, decoded.blob, {
      contentType: decoded.mimeType,
      cacheControl: '31536000',
    });
    cache?.set(dataUrl, publicUrl);
    return publicUrl;
  } catch {
    return null;
  }
}

async function offloadNestedMediaInValue<T>(
  client: SupabaseClient,
  userId: string,
  value: T,
  basePath: string,
  cache: Map<string, string>
): Promise<T> {
  if (typeof value === 'string') {
    if (!isInlineBase64MediaDataUrl(value)) return value;
    const isAudio = value.trim().toLowerCase().startsWith('data:audio/');
    const uploaded = await offloadInlineDataUrl(
      client,
      userId,
      value,
      basePath,
      isAudio ? 'audio' : 'image',
      cache
    );
    return (uploaded ?? '') as unknown as T;
  }
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = await Promise.all(
      value.map((item, idx) =>
        offloadNestedMediaInValue(client, userId, item, `${basePath}_${idx}`, cache)
      )
    );
    return out as unknown as T;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const safeKey = sanitizeStorageSegment(k, 'field');
    out[k] = await offloadNestedMediaInValue(client, userId, v, `${basePath}_${safeKey}`, cache);
  }
  return out as T;
}

export async function offloadSoulAssetsForCloud(
  client: SupabaseClient,
  userId: string,
  soul: Soul
): Promise<Soul> {
  const safeSoulId = sanitizeStorageSegment(soul.id, 'soul');
  const cache = new Map<string, string>();
  const stamp = Date.now();
  const next: Soul & { avatar?: unknown; metadata?: unknown } = { ...soul };

  if (isInlineBase64MediaDataUrl(next.avatarUrl)) {
    const url = await offloadInlineDataUrl(
      client,
      userId,
      next.avatarUrl,
      `portraits/${safeSoulId}_${stamp}`,
      'image',
      cache
    );
    next.avatarUrl = url ?? '';
  }

  if (isInlineBase64MediaDataUrl(next.avatar)) {
    const url = await offloadInlineDataUrl(
      client,
      userId,
      next.avatar,
      `portraits/${safeSoulId}_avatar_${stamp}`,
      'image',
      cache
    );
    next.avatar = url ?? '';
  }

  if (next.avatarConfig && typeof next.avatarConfig === 'object') {
    const ac = { ...next.avatarConfig };
    if (isInlineBase64MediaDataUrl(ac.portraitUrl)) {
      const url = await offloadInlineDataUrl(
        client,
        userId,
        ac.portraitUrl,
        `portraits/${safeSoulId}_${stamp}`,
        'image',
        cache
      );
      ac.portraitUrl = url ?? '';
    }
    if (ac.anchors && typeof ac.anchors === 'object') {
      const anchors = { ...ac.anchors };
      for (const [angle, val] of Object.entries(anchors)) {
        if (isInlineBase64MediaDataUrl(val)) {
          const url = await offloadInlineDataUrl(
            client,
            userId,
            val,
            `${safeSoulId}/anchors/${sanitizeStorageSegment(angle, 'anchor')}_${stamp}`,
            'image',
            cache
          );
          anchors[angle as keyof typeof anchors] = url ?? '';
        }
      }
      ac.anchors = anchors;
    }
    next.avatarConfig = ac;
  }

  if (next.metadata && typeof next.metadata === 'object') {
    next.metadata = await offloadNestedMediaInValue(
      client,
      userId,
      next.metadata,
      `${safeSoulId}/metadata/meta_${stamp}`,
      cache
    );
  }

  return next;
}

export async function offloadMessageAssetsForCloud(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  msg: ChatMessage
): Promise<ChatMessage> {
  const safeSoulId = sanitizeStorageSegment(soulId || 'soul', 'soul');
  const safeMsgId = sanitizeStorageSegment(msg.id || 'msg', 'msg');
  const cache = new Map<string, string>();
  const stamp = Date.now();
  const next: ChatMessage & { voice_note?: Record<string, unknown>; metadata?: unknown } = {
    ...msg,
  };

  if (next.voiceNote && typeof next.voiceNote === 'object') {
    const vn = { ...next.voiceNote };
    const inlineAudio =
      (isInlineBase64MediaDataUrl(vn.audioUrl) ? vn.audioUrl : '') ||
      (isInlineBase64MediaDataUrl(vn.audioDataUrl) ? vn.audioDataUrl : '');
    if (inlineAudio) {
      const uploadedUrl = await offloadInlineDataUrl(
        client,
        userId,
        inlineAudio,
        `voice-notes/${safeSoulId}/${safeMsgId}`,
        'audio',
        cache
      );
      if (uploadedUrl) {
        vn.audioUrl = uploadedUrl;
      } else if (isInlineBase64MediaDataUrl(vn.audioUrl)) {
        delete vn.audioUrl;
      }
      delete vn.audioDataUrl;
    }
    next.voiceNote = vn;
  }

  if (next.voice_note && typeof next.voice_note === 'object') {
    const vnSnake = { ...next.voice_note };
    const inlineSnake =
      (isInlineBase64MediaDataUrl(vnSnake.audioUrl) ? vnSnake.audioUrl : '') ||
      (isInlineBase64MediaDataUrl(vnSnake.audio_url) ? vnSnake.audio_url : '') ||
      (isInlineBase64MediaDataUrl(vnSnake.audioDataUrl) ? vnSnake.audioDataUrl : '');
    if (inlineSnake) {
      const uploadedUrl = await offloadInlineDataUrl(
        client,
        userId,
        inlineSnake,
        `voice-notes/${safeSoulId}/${safeMsgId}`,
        'audio',
        cache
      );
      if (uploadedUrl && !next.voiceNote?.audioUrl) {
        next.voiceNote = {
          durationSec: Number(vnSnake.durationSec ?? vnSnake.duration_sec ?? 0) || 0,
          transcript: String(vnSnake.transcript || ''),
          voiceName: String(vnSnake.voiceName ?? vnSnake.voice_name ?? ''),
          ...next.voiceNote,
          audioUrl: uploadedUrl,
        };
      }
    }
    delete next.voice_note;
  }

  if (isInlineBase64MediaDataUrl(next.audioUrl)) {
    const uploadedUrl = await offloadInlineDataUrl(
      client,
      userId,
      next.audioUrl,
      `voice-notes/${safeSoulId}/${safeMsgId}`,
      'audio',
      cache
    );
    if (uploadedUrl) {
      next.audioUrl = uploadedUrl;
    } else {
      delete next.audioUrl;
    }
  } else if (next.voiceNote?.audioUrl && isInlineBase64MediaDataUrl(msg.audioUrl)) {
    next.audioUrl = next.voiceNote.audioUrl;
  }

  if (isInlineBase64MediaDataUrl(next.imageUrl)) {
    const uploadedUrl = await offloadInlineDataUrl(
      client,
      userId,
      next.imageUrl,
      `${safeSoulId}/chat/${safeMsgId}_${stamp}`,
      'image',
      cache
    );
    if (uploadedUrl) {
      next.imageUrl = uploadedUrl;
    } else {
      delete next.imageUrl;
    }
  }

  if (next.metadata && typeof next.metadata === 'object') {
    next.metadata = await offloadNestedMediaInValue(
      client,
      userId,
      next.metadata,
      `${safeSoulId}/chat/${safeMsgId}_meta_${stamp}`,
      cache
    );
  }

  return next;
}

export async function upsertSoul(
  client: SupabaseClient,
  userId: string,
  soul: Soul
): Promise<void> {
  const preparedSoul = await offloadSoulAssetsForCloud(client, userId, soul);
  const row = serializeSoulRow(userId, preparedSoul);
  await withSupabaseRetry(async () => {
    const res = await client.from('souls').upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function updateSoulMetadataDirect(
  client: SupabaseClient,
  userId: string,
  soul: Soul
): Promise<void> {
  const preparedSoul = await offloadSoulAssetsForCloud(client, userId, soul);
  const hadPortraitOrAvatarUpdate =
    preparedSoul.avatarUrl !== soul.avatarUrl ||
    preparedSoul.avatarConfig?.portraitUrl !== soul.avatarConfig?.portraitUrl;
  const patch = serializeSoulMetadataPatch(preparedSoul, {
    includePortrait: hadPortraitOrAvatarUpdate,
  });
  const existingRes = await client
    .from('souls')
    .select('data')
    .eq('user_id', userId)
    .eq('id', soul.id)
    .maybeSingle();

  const existingData =
    !existingRes.error &&
    existingRes.data &&
    typeof existingRes.data === 'object' &&
    existingRes.data.data &&
    typeof existingRes.data.data === 'object'
      ? (existingRes.data.data as Record<string, unknown>)
      : undefined;

  const mergedData = mergeMetadataPatchWithExistingSoulData(
    existingData,
    patch.metadataPatch,
    preparedSoul
  );

  const updated = await withSupabaseRetry(async () => {
    const res = await client
      .from('souls')
      .update({
        name: patch.name,
        category: patch.category,
        data: mergedData,
        updated_at: patch.updatedAtIso,
      })
      .eq('user_id', userId)
      .eq('id', soul.id)
      .select('id');
    assertNoError(res);
    return Array.isArray(res.data) ? res.data : [];
  });

  if (updated.length > 0) {
    return;
  }

  // Row did not exist yet; create it safely
  await upsertSoul(client, userId, preparedSoul);
}

export async function upsertSoulMetadataOnly(
  client: SupabaseClient,
  userId: string,
  soul: Soul
): Promise<void> {
  const preparedSoul = await offloadSoulAssetsForCloud(client, userId, soul);
  const hadPortraitOrAvatarUpdate =
    preparedSoul.avatarUrl !== soul.avatarUrl ||
    preparedSoul.avatarConfig?.portraitUrl !== soul.avatarConfig?.portraitUrl;

  if (mergeSoulMetadataRpcSupported === null && isMergeRpcDisabledInStorage()) {
    mergeSoulMetadataRpcSupported = false;
  }

  if (mergeSoulMetadataRpcSupported !== false) {
    const patch = serializeSoulMetadataPatch(preparedSoul, {
      includePortrait: hadPortraitOrAvatarUpdate,
    });
    const rpcRes = await client.rpc('merge_soul_metadata', {
      p_id: soul.id,
      p_name: patch.name,
      p_category: patch.category,
      p_metadata_patch: patch.metadataPatch,
      p_updated_at: patch.updatedAtIso,
    });
    if (!rpcRes.error) {
      mergeSoulMetadataRpcSupported = true;
      if (rpcRes.data === true) {
        return;
      }
      // Row did not exist yet; fall through to upsert below
      await upsertSoul(client, userId, preparedSoul);
      return;
    }

    if (isMergeSoulMetadataRpcMissingError(rpcRes.error)) {
      markMergeSoulMetadataRpcUnsupported();
      await updateSoulMetadataDirect(client, userId, preparedSoul);
      return;
    }
    throw rpcRes.error;
  }

  await updateSoulMetadataDirect(client, userId, preparedSoul);
}

export async function upsertSoulsBatch(
  client: SupabaseClient,
  userId: string,
  souls: Soul[]
): Promise<void> {
  if (!souls.length) return;
  const prepared = await Promise.all(souls.map((s) => offloadSoulAssetsForCloud(client, userId, s)));
  const rows = prepared.map((s) => serializeSoulRow(userId, s));
  await upsertInChunks(client, 'souls', rows, 'user_id,id');
}

export async function upsertMessagesBatch(
  client: SupabaseClient,
  userId: string,
  items: Array<{ soulId: string; msg: ChatMessage }>
): Promise<void> {
  if (!items.length) return;
  const prepared = await Promise.all(
    items.map(async (item) => ({
      soulId: item.soulId,
      msg: await offloadMessageAssetsForCloud(client, userId, item.soulId, item.msg),
    }))
  );
  const rows = prepared.map((item) => serializeMessageRow(userId, item.soulId, item.msg));
  await upsertMessagesWithAudioFallback(client, rows);
}

export async function upsertGroupsBatch(
  client: SupabaseClient,
  userId: string,
  groups: GroupRoom[]
): Promise<void> {
  if (!groups.length) return;
  const rows = groups.map((g) => serializeGroupRow(userId, g));
  await upsertInChunks(client, 'groups', rows, 'user_id,id');
}

export async function upsertGroupMessagesBatch(
  client: SupabaseClient,
  userId: string,
  items: Array<{ groupId: string; msg: ChatMessage }>
): Promise<void> {
  if (!items.length) return;
  const prepared = await Promise.all(
    items.map(async (item) => ({
      groupId: item.groupId,
      msg: await offloadMessageAssetsForCloud(client, userId, `group_${item.groupId}`, item.msg),
    }))
  );
  const rows = prepared.map((item) => serializeGroupMessageRow(userId, item.groupId, item.msg));
  await upsertInChunks(client, 'group_messages', rows, 'user_id,id');
}

export async function upsertMindMapsBatch(
  client: SupabaseClient,
  userId: string,
  items: Array<{ soulId: string; mindMap: MindMapState }>
): Promise<void> {
  if (!items.length) return;
  const rows = items.map((item) => serializeMindMapRow(userId, item.soulId, item.mindMap));
  await upsertInChunks(client, 'mind_maps', rows, 'user_id,soul_id');
}

export async function upsertDiariesBatch(
  client: SupabaseClient,
  userId: string,
  entries: DiaryEntry[]
): Promise<void> {
  if (!entries.length) return;
  const rows = entries.map((e) => serializeDiaryRow(userId, e));
  await upsertInChunks(client, 'diaries', rows, 'user_id,id');
}

export async function upsertCalendarEventsBatch(
  client: SupabaseClient,
  userId: string,
  events: CalendarEvent[]
): Promise<void> {
  if (!events.length) return;
  const rows = events.map((e) => serializeCalendarEventRow(userId, e));
  await upsertInChunks(client, 'calendar_events', rows, 'user_id,id');
}

export async function upsertChatBranchesBatch(
  client: SupabaseClient,
  userId: string,
  branches: ChatBranch[]
): Promise<void> {
  if (!branches.length) return;
  const rows = branches.map((b) => serializeChatBranchRow(userId, b));
  await upsertInChunks(client, 'chat_branches', rows, 'user_id,id');
}

export async function upsertPersonasBatch(
  client: SupabaseClient,
  userId: string,
  personas: UserPersona[]
): Promise<void> {
  if (!personas.length) return;
  const rows = personas.map((p) => serializePersonaRow(userId, p));
  await upsertInChunks(client, 'personas', rows, 'user_id,id');
}

export async function deleteSoulCascade(
  client: SupabaseClient,
  userId: string,
  soulId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const tables = ['messages', 'mind_maps', 'memories', 'journals', 'diaries', 'calendar_events', 'chat_branches'];
    const childResults = await Promise.all(
      tables.map((tbl) => client.from(tbl).delete().eq('user_id', userId).eq('soul_id', soulId))
    );
    for (const res of childResults) {
      assertNoError(res);
    }

    const soulRes = await client
      .from('souls')
      .delete()
      .eq('user_id', userId)
      .eq('id', soulId);
    assertNoError(soulRes);
  });
}

export async function insertMessage(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  msg: ChatMessage
): Promise<void> {
  const preparedMsg = await offloadMessageAssetsForCloud(client, userId, soulId, msg);
  const row = serializeMessageRow(userId, soulId, preparedMsg);
  await upsertMessagesWithAudioFallback(client, [row]);
}

export async function upsertMessage(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  msg: ChatMessage
): Promise<void> {
  return insertMessage(client, userId, soulId, msg);
}

export async function deleteMessageRow(
  client: SupabaseClient,
  userId: string,
  messageId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('messages')
      .delete()
      .eq('user_id', userId)
      .eq('id', messageId);
    assertNoError(res);
  });
}

export async function clearSoulMessages(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  replacementMessages: ChatMessage[] = []
): Promise<void> {
  await withSupabaseRetry(async () => {
    const delRes = await client
      .from('messages')
      .delete()
      .eq('user_id', userId)
      .eq('soul_id', soulId);
    assertNoError(delRes);
  });

  if (replacementMessages.length > 0) {
    const prepared = await Promise.all(
      replacementMessages.map((m) => offloadMessageAssetsForCloud(client, userId, soulId, m))
    );
    const rows = prepared.map((m) => serializeMessageRow(userId, soulId, m));
    await upsertMessagesWithAudioFallback(client, rows);
  }
}

export async function upsertGroup(
  client: SupabaseClient,
  userId: string,
  group: GroupRoom
): Promise<void> {
  const row = serializeGroupRow(userId, group);
  await withSupabaseRetry(async () => {
    const res = await client.from('groups').upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function deleteGroupCascade(
  client: SupabaseClient,
  userId: string,
  groupId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const msgRes = await client
      .from('group_messages')
      .delete()
      .eq('user_id', userId)
      .eq('group_id', groupId);
    assertNoError(msgRes);

    const groupRes = await client
      .from('groups')
      .delete()
      .eq('user_id', userId)
      .eq('id', groupId);
    assertNoError(groupRes);
  });
}

export async function insertGroupMessage(
  client: SupabaseClient,
  userId: string,
  groupId: string,
  msg: ChatMessage
): Promise<void> {
  const preparedMsg = await offloadMessageAssetsForCloud(client, userId, `group_${groupId}`, msg);
  const row = serializeGroupMessageRow(userId, groupId, preparedMsg);
  await withSupabaseRetry(async () => {
    const res = await client.from('group_messages').upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function upsertGroupMessage(
  client: SupabaseClient,
  userId: string,
  groupId: string,
  msg: ChatMessage
): Promise<void> {
  return insertGroupMessage(client, userId, groupId, msg);
}

export async function deleteGroupMessageRow(
  client: SupabaseClient,
  userId: string,
  messageId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('group_messages')
      .delete()
      .eq('user_id', userId)
      .eq('id', messageId);
    assertNoError(res);
  });
}

export async function clearGroupMessagesRemote(
  client: SupabaseClient,
  userId: string,
  groupId: string,
  replacementMessages: ChatMessage[] = []
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('group_messages')
      .delete()
      .eq('user_id', userId)
      .eq('group_id', groupId);
    assertNoError(res);
  });

  if (replacementMessages.length > 0) {
    const prepared = await Promise.all(
      replacementMessages.map((m) =>
        offloadMessageAssetsForCloud(client, userId, `group_${groupId}`, m)
      )
    );
    const rows = prepared.map((m) => serializeGroupMessageRow(userId, groupId, m));
    await upsertInChunks(client, 'group_messages', rows, 'user_id,id');
  }
}

export async function upsertMindMap(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  mindMap: MindMapState
): Promise<void> {
  const row = serializeMindMapRow(userId, soulId, mindMap);
  await withSupabaseRetry(async () => {
    const res = await client
      .from('mind_maps')
      .upsert(row, { onConflict: 'user_id,soul_id' });
    assertNoError(res);
  });
}

export async function upsertMemories(
  client: SupabaseClient,
  userId: string,
  items: MemoryItem[]
): Promise<void> {
  if (!items.length) return;
  const rows = items.map((item) => serializeMemoryRow(userId, item));
  await upsertInChunks(client, 'memories', rows, 'user_id,id');
}

export async function deleteMemoryRow(
  client: SupabaseClient,
  userId: string,
  memoryId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('memories')
      .delete()
      .eq('user_id', userId)
      .eq('id', memoryId);
    assertNoError(res);
  });
}

export async function clearSoulMemoriesRemote(
  client: SupabaseClient,
  userId: string,
  soulId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('memories')
      .delete()
      .eq('user_id', userId)
      .eq('soul_id', soulId);
    assertNoError(res);
  });
}

export async function upsertJournals(
  client: SupabaseClient,
  userId: string,
  entries: JournalEntry[]
): Promise<void> {
  if (!entries.length) return;
  const rows = entries.map((e) => serializeJournalRow(userId, e));
  await upsertInChunks(client, 'journals', rows, 'user_id,id');
}

export async function deleteJournalRow(
  client: SupabaseClient,
  userId: string,
  journalId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('journals')
      .delete()
      .eq('user_id', userId)
      .eq('id', journalId);
    assertNoError(res);
  });
}

export async function upsertDiaryEntry(
  client: SupabaseClient,
  userId: string,
  entry: DiaryEntry
): Promise<void> {
  const row = serializeDiaryRow(userId, entry);
  await withSupabaseRetry(async () => {
    const res = await client.from('diaries').upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function deleteDiaryRow(
  client: SupabaseClient,
  userId: string,
  diaryId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('diaries')
      .delete()
      .eq('user_id', userId)
      .eq('id', diaryId);
    assertNoError(res);
  });
}

export async function upsertCalendarEvent(
  client: SupabaseClient,
  userId: string,
  ev: CalendarEvent
): Promise<void> {
  const row = serializeCalendarEventRow(userId, ev);
  await withSupabaseRetry(async () => {
    const res = await client
      .from('calendar_events')
      .upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function deleteCalendarEventRow(
  client: SupabaseClient,
  userId: string,
  eventId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('calendar_events')
      .delete()
      .eq('user_id', userId)
      .eq('id', eventId);
    assertNoError(res);
  });
}

export async function deleteCalendarEventsBatch(
  client: SupabaseClient,
  userId: string,
  eventIds: string[]
): Promise<void> {
  const uniqueIds = Array.from(new Set(eventIds.filter(Boolean)));
  if (uniqueIds.length === 0) return;
  for (let i = 0; i < uniqueIds.length; i += 100) {
    const chunk = uniqueIds.slice(i, i + 100);
    await withSupabaseRetry(async () => {
      const res = await client
        .from('calendar_events')
        .delete()
        .eq('user_id', userId)
        .in('id', chunk);
      assertNoError(res);
    });
  }
}

export async function replaceGoogleCalendarEventsRemote(
  client: SupabaseClient,
  userId: string,
  soulId: string,
  googleEvents: CalendarEvent[]
): Promise<void> {
  await withSupabaseRetry(async () => {
    const delRes = await client
      .from('calendar_events')
      .delete()
      .eq('user_id', userId)
      .eq('soul_id', soulId)
      .eq('source', 'google');
    assertNoError(delRes);
  });

  if (googleEvents.length > 0) {
    const rows = googleEvents.map((ev) => serializeCalendarEventRow(userId, ev));
    await upsertInChunks(client, 'calendar_events', rows, 'user_id,id');
  }
}

export async function upsertChatBranch(
  client: SupabaseClient,
  userId: string,
  branch: ChatBranch
): Promise<void> {
  const row = serializeChatBranchRow(userId, branch);
  await withSupabaseRetry(async () => {
    const res = await client
      .from('chat_branches')
      .upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function deleteChatBranchRow(
  client: SupabaseClient,
  userId: string,
  branchId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('chat_branches')
      .delete()
      .eq('user_id', userId)
      .eq('id', branchId);
    assertNoError(res);
  });
}

export async function upsertPersona(
  client: SupabaseClient,
  userId: string,
  persona: UserPersona
): Promise<void> {
  const row = serializePersonaRow(userId, persona);
  await withSupabaseRetry(async () => {
    const res = await client.from('personas').upsert(row, { onConflict: 'user_id,id' });
    assertNoError(res);
  });
}

export async function deletePersonaRow(
  client: SupabaseClient,
  userId: string,
  personaId: string
): Promise<void> {
  await withSupabaseRetry(async () => {
    const res = await client
      .from('personas')
      .delete()
      .eq('user_id', userId)
      .eq('id', personaId);
    assertNoError(res);
  });
}

export async function upsertUserSettings(
  client: SupabaseClient,
  userId: string,
  payload: CloudUserSettingsPayload
): Promise<void> {
  const safePayload = sanitizeUserSettingsPayloadForCloud(payload);
  await withSupabaseRetry(async () => {
    const res = await client.from('user_settings').upsert(
      {
        user_id: userId,
        settings: safePayload,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id' }
    );
    assertNoError(res);
  });
}

export async function syncFullBackupSnapshotToCloud(
  client: SupabaseClient,
  userId: string,
  state: SoulEngineState
): Promise<void> {
  const preparedSouls = await Promise.all(
    state.souls.map((s) => offloadSoulAssetsForCloud(client, userId, s))
  );
  const preparedState: SoulEngineState = {
    ...state,
    souls: preparedSouls,
  };
  const knownSoulIds = new Set(preparedState.souls.map((s) => s.id));

  const parentTasks: Array<Promise<void>> = [];
  if (preparedState.souls.length > 0) {
    parentTasks.push(
      upsertInChunks(
        client,
        'souls',
        preparedState.souls.map((s) => serializeSoulRow(userId, s)),
        'user_id,id'
      )
    );
  }
  if (preparedState.groups.length > 0) {
    parentTasks.push(
      upsertInChunks(
        client,
        'groups',
        preparedState.groups.map((g) => serializeGroupRow(userId, g)),
        'user_id,id'
      )
    );
  }
  if (parentTasks.length > 0) {
    await Promise.all(parentTasks);
  }

  const childTasks: Array<Promise<void>> = [];

  if (preparedState.souls.length > 0) {
    childTasks.push(
      upsertInChunks(
        client,
        'mind_maps',
        preparedState.souls.map((s) => serializeMindMapRow(userId, s.id, s.mindMap)),
        'user_id,soul_id'
      )
    );
  }

  const msgRows: SupabaseMessageRow[] = [];
  for (const [soulId, msgs] of Object.entries(preparedState.threads)) {
    if (!knownSoulIds.has(soulId)) continue;
    const preparedMsgs = await Promise.all(
      msgs.map((m) => offloadMessageAssetsForCloud(client, userId, soulId, m))
    );
    for (const m of preparedMsgs) {
      msgRows.push(serializeMessageRow(userId, soulId, m));
    }
  }
  if (msgRows.length > 0) {
    childTasks.push(upsertMessagesWithAudioFallback(client, msgRows));
  }

  if (state.groups.length > 0) {
    const gMsgRows: SupabaseGroupMessageRow[] = [];
    for (const g of state.groups) {
      const preparedGroupMsgs = await Promise.all(
        g.messages.map((m) => offloadMessageAssetsForCloud(client, userId, `group_${g.id}`, m))
      );
      for (const m of preparedGroupMsgs) {
        gMsgRows.push(serializeGroupMessageRow(userId, g.id, m));
      }
    }
    if (gMsgRows.length > 0) {
      childTasks.push(upsertInChunks(client, 'group_messages', gMsgRows, 'user_id,id'));
    }
  }

  const memRows = state.memories
    .filter((m) => knownSoulIds.has(m.soulId))
    .map((m) => serializeMemoryRow(userId, m));
  if (memRows.length > 0) {
    childTasks.push(upsertInChunks(client, 'memories', memRows, 'user_id,id'));
  }

  const jourRows = state.journals
    .filter((j) => j.soulId === 'global' || knownSoulIds.has(j.soulId))
    .map((j) => serializeJournalRow(userId, j));
  if (jourRows.length > 0) {
    childTasks.push(upsertInChunks(client, 'journals', jourRows, 'user_id,id'));
  }

  const diaryRows = state.diaries
    .filter((d) => knownSoulIds.has(d.soulId))
    .map((d) => serializeDiaryRow(userId, d));
  if (diaryRows.length > 0) {
    childTasks.push(upsertInChunks(client, 'diaries', diaryRows, 'user_id,id'));
  }

  const calRows = state.calendarEvents
    .filter((c) => knownSoulIds.has(c.soulId))
    .map((c) => serializeCalendarEventRow(userId, c));
  if (calRows.length > 0) {
    childTasks.push(upsertInChunks(client, 'calendar_events', calRows, 'user_id,id'));
  }

  const branchRows = state.branches
    .filter((b) => knownSoulIds.has(b.soulId))
    .map((b) => serializeChatBranchRow(userId, b));
  if (branchRows.length > 0) {
    childTasks.push(upsertInChunks(client, 'chat_branches', branchRows, 'user_id,id'));
  }

  if (state.personas.length > 0) {
    childTasks.push(
      upsertInChunks(
        client,
        'personas',
        state.personas.map((p) => serializePersonaRow(userId, p)),
        'user_id,id'
      )
    );
  }

  childTasks.push(upsertUserSettings(client, userId, sanitizeUserSettingsForCloud(state)));
  await Promise.all(childTasks);
}

export async function uploadSoulAssetAtPath(
  client: SupabaseClient,
  objectPath: string,
  file: File | Blob,
  options?: { contentType?: string; cacheControl?: string }
): Promise<string> {
  const uploadRes = await client.storage
    .from(SOUL_ASSETS_BUCKET)
    .upload(objectPath, file, {
      upsert: true,
      contentType: options?.contentType || file.type || undefined,
      cacheControl: options?.cacheControl,
    });
  assertNoError(uploadRes);

  const { data } = client.storage.from(SOUL_ASSETS_BUCKET).getPublicUrl(objectPath);
  if (!data?.publicUrl) {
    throw new Error('Could not resolve public asset URL from Supabase Storage.');
  }
  return data.publicUrl;
}

export async function uploadSoulAsset(
  client: SupabaseClient,
  userId: string,
  folder: 'avatars' | 'portraits' | 'journals' | 'chat' | 'chat-attachments' | 'voice-notes',
  file: File | Blob,
  fileNameHint?: string
): Promise<string> {
  const rawName = fileNameHint || (file instanceof File ? file.name : 'asset');
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'asset';
  const objectPath = `${userId}/${folder}/${Date.now()}-${safeName}`;
  return uploadSoulAssetAtPath(client, objectPath, file);
}

export async function uploadChatAttachment(
  client: SupabaseClient,
  userId: string,
  file: File | Blob,
  fileNameHint?: string
): Promise<string> {
  const rawName = fileNameHint || (file instanceof File ? file.name : 'attachment');
  const safeName = rawName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80) || 'attachment';
  const objectPath = `${userId}/chat-attachments/${Date.now()}-${safeName}`;
  return uploadSoulAssetAtPath(client, objectPath, file);
}

export interface CommunitySoulRecord {
  id: string;
  featured: boolean;
  author: string;
  likes: number;
  downloads: number;
  soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>;
}

export async function fetchCommunitySoulsFromSupabase(
  client: SupabaseClient,
  q = '',
  category = 'All'
): Promise<CommunitySoulRecord[]> {
  let builder = client
    .from('community_souls')
    .select('id, author_user_id, author_handle, soul_name, category, featured, likes, downloads, soul, created_at, updated_at')
    .order('featured', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(60);

  if (category && category !== 'All') {
    builder = builder.eq('category', category);
  }

  const res = await builder;
  assertNoError(res);

  const query = q.trim().toLowerCase();
  const rows = (res.data || []) as SupabaseCommunitySoulRow[];
  return rows
    .filter((row) => {
      if (!query) return true;
      const soulObj = row.soul as { name?: string; tagline?: string; backstory?: string } | undefined;
      return (
        (row.soul_name || '').toLowerCase().includes(query) ||
        (soulObj?.name || '').toLowerCase().includes(query) ||
        (soulObj?.tagline || '').toLowerCase().includes(query) ||
        (soulObj?.backstory || '').toLowerCase().includes(query)
      );
    })
    .map((row) => ({
      id: row.id,
      featured: Boolean(row.featured),
      author: row.author_handle || '@you',
      likes: Number(row.likes || 0),
      downloads: Number(row.downloads || 0),
      soul: row.soul,
    }));
}

export async function publishCommunitySoulToSupabase(
  client: SupabaseClient,
  userId: string,
  authorHandle: string,
  soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'>
): Promise<CommunitySoulRecord> {
  const id = `comm-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const row: Omit<SupabaseCommunitySoulRow, 'created_at' | 'updated_at'> = {
    id,
    author_user_id: userId,
    author_handle: authorHandle.trim() || '@you',
    soul_name: soul.name,
    category: soul.category || 'Creative',
    featured: false,
    likes: 1,
    downloads: 1,
    soul,
  };

  const res = await client
    .from('community_souls')
    .insert(row)
    .select('id, author_user_id, author_handle, soul_name, category, featured, likes, downloads, soul, created_at, updated_at')
    .single();
  assertNoError(res);

  const inserted = res.data as SupabaseCommunitySoulRow;
  return {
    id: inserted.id,
    featured: Boolean(inserted.featured),
    author: inserted.author_handle,
    likes: Number(inserted.likes || 1),
    downloads: Number(inserted.downloads || 1),
    soul: inserted.soul,
  };
}

export async function trackCommunityDownloadInSupabase(
  client: SupabaseClient,
  targetId: string
): Promise<void> {
  await client.rpc('increment_community_soul_downloads', { target_id: targetId });
}

export async function trackCommunityLikeInSupabase(
  client: SupabaseClient,
  targetId: string
): Promise<number> {
  const res = await client.rpc('increment_community_soul_likes', { target_id: targetId });
  return typeof res.data === 'number' ? res.data : 0;
}

export async function tryUploadSoulAsset(
  folder: 'avatars' | 'portraits' | 'journals' | 'chat',
  file: File | Blob,
  fileNameHint?: string
): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data } = await client.auth.getUser();
    const uid = data?.user?.id;
    if (!uid) return null;
    return await uploadSoulAsset(client, uid, folder, file, fileNameHint);
  } catch {
    return null;
  }
}

export async function tryUploadChatAttachment(
  file: File | Blob,
  fileNameHint?: string
): Promise<string | null> {
  const client = getSupabaseClient();
  if (!client) return null;
  try {
    const { data } = await client.auth.getUser();
    const uid = data?.user?.id;
    if (!uid) return null;
    return await uploadChatAttachment(client, uid, file, fileNameHint);
  } catch {
    return null;
  }
}

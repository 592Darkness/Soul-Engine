-- Soul Engine Idempotent Google Workspace OAuth Token Persistence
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

-- Restrict browser clients to reading connection metadata (user_id, expires_at, scopes, updated_at)
-- and deleting their own row; server routes manage refresh_token and access_token via service_role.
revoke all on public.google_workspace_tokens from anon;
revoke all on public.google_workspace_tokens from authenticated;
grant select (user_id, expires_at, scopes, updated_at), delete on public.google_workspace_tokens to authenticated;
grant all on public.google_workspace_tokens to service_role;

drop trigger if exists set_google_workspace_tokens_updated_at on public.google_workspace_tokens;
create trigger set_google_workspace_tokens_updated_at
  before update on public.google_workspace_tokens
  for each row execute function public.set_updated_at();

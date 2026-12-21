-- World Woman Store: Queen AI rate limit
-- Run this SQL once in Supabase SQL Editor before relying on the updated function.

create table if not exists public.queen_ai_rate_limits (
  client_hash text primary key,
  window_started_at timestamptz not null default now(),
  request_count integer not null default 0,
  constraint queen_ai_rate_limits_hash_check check (length(client_hash) = 64),
  constraint queen_ai_rate_limits_count_check check (request_count >= 0)
);

alter table public.queen_ai_rate_limits enable row level security;
revoke all on table public.queen_ai_rate_limits from anon, authenticated;

create or replace function public.queen_ai_allow_request(p_client_hash text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_count integer;
begin
  if p_client_hash is null or length(p_client_hash) <> 64
     or p_client_hash !~ '^[0-9a-f]{64}$' then
    return false;
  end if;

  insert into public.queen_ai_rate_limits as limits
    (client_hash, window_started_at, request_count)
  values
    (p_client_hash, now(), 1)
  on conflict (client_hash) do update
    set window_started_at = case
          when limits.window_started_at <= now() - interval '10 minutes'
          then now() else limits.window_started_at end,
        request_count = case
          when limits.window_started_at <= now() - interval '10 minutes'
          then 1 else limits.request_count + 1 end
  returning request_count into v_count;

  return v_count <= 20;
end;
$$;

revoke all on function public.queen_ai_allow_request(text) from public;
grant execute on function public.queen_ai_allow_request(text) to anon, authenticated;

-- Remove expired rows periodically; this job is safe to run repeatedly.
select cron.schedule(
  'queen-ai-rate-limit-cleanup',
  '17 3 * * *',
  $$delete from public.queen_ai_rate_limits
    where window_started_at < now() - interval '2 days';$$
)
where not exists (
  select 1 from cron.job where jobname = 'queen-ai-rate-limit-cleanup'
);

-- Run this report and share its output before changing admin RLS policies.
select
  c.relname as table_name,
  c.relrowsecurity as rls_enabled,
  p.polname as policy_name,
  p.polcmd as command,
  p.polroles::regrole[] as roles,
  pg_get_expr(p.polqual, p.polrelid) as using_expression,
  pg_get_expr(p.polwithcheck, p.polrelid) as check_expression
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
left join pg_policy p on p.polrelid = c.oid
where n.nspname = 'public'
  and c.relname in ('admin_users','orders','order_items','products')
order by c.relname, p.polname;

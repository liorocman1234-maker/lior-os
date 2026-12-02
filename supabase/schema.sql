-- Lior OS schema v1 (2.12.2026). One owner, RLS everywhere, writes from tools only via the ingest Edge Function.
create schema if not exists os;

-- owner check: the single allowed login + MFA (aal2) enforced on the server
create or replace function public.is_owner() returns boolean
language sql stable as $$
  select coalesce(auth.jwt()->>'email','') = 'liorocman1234@gmail.com'
     and coalesce(auth.jwt()->>'aal','') = 'aal2';
$$;

create table if not exists public.departments (
  id int primary key, name text not null, slug text not null, sort int not null
);

create table if not exists public.tools (
  id text primary key,
  name text not null,
  dept int references public.departments(id),
  kind text not null,               -- gate | skill | routine | room | script | app | agent | doc
  trigger text,                     -- what Lior says
  runs text,                        -- לבד | ידני
  expected_every_hours int,         -- null = no schedule
  output text,                      -- where the result lives (path / url)
  feeds text,
  rooms boolean default false,      -- shown in the department rooms strip
  status text not null default 'active', -- active | archived
  last_run_at timestamptz, last_status text, last_summary text, last_link text,
  created_at timestamptz default now()
);

create table if not exists public.runs (
  id bigserial primary key,
  tool_id text, dept int, status text, summary text, link text,
  created_at timestamptz default now()
);
create index if not exists runs_created on public.runs(created_at desc);

create table if not exists public.waiting (
  id bigserial primary key,
  title text not null,
  dept int,
  kpi text,                 -- which KPI it moves (center_dates|hitech|calls_held|closes) or null
  due date,
  link text,
  source text,              -- tool id or 'lior' or 'board'
  status text not null default 'open', -- open | done | dropped
  snoozed_until date,
  snooze_count int default 0,
  created_at timestamptz default now(),
  closed_at timestamptz
);

create table if not exists public.kpis (
  id text primary key, label text not null, target int not null,
  current int not null default 0, sort int not null, updated_at timestamptz default now()
);

create table if not exists public.kpi_events (
  id bigserial primary key, kpi text references public.kpis(id), delta int not null,
  note text, source text, created_at timestamptz default now()
);

create table if not exists public.writers (
  id text primary key, label text, token_hash text not null, scope text not null default 'log', active boolean default true
);

-- RLS: everything owner-only; writers table never readable from the browser
alter table public.departments enable row level security;
alter table public.tools enable row level security;
alter table public.runs enable row level security;
alter table public.waiting enable row level security;
alter table public.kpis enable row level security;
alter table public.kpi_events enable row level security;
alter table public.writers enable row level security;

do $$ declare t text; begin
  foreach t in array array['departments','tools','runs','waiting','kpis','kpi_events'] loop
    execute format('drop policy if exists owner_all on public.%I', t);
    execute format('create policy owner_all on public.%I for all to authenticated using (public.is_owner()) with check (public.is_owner())', t);
  end loop;
end $$;
-- writers: no policy = no access except service role (the Edge Function)

-- KPI change from the page: one call, keeps events + current in sync
create or replace function public.add_kpi(p_kpi text, p_delta int, p_note text default null)
returns int language plpgsql security invoker as $$
declare v int;
begin
  if not public.is_owner() then raise exception 'not allowed'; end if;
  insert into public.kpi_events(kpi, delta, note, source) values (p_kpi, p_delta, p_note, 'page');
  update public.kpis set current = greatest(0, current + p_delta), updated_at = now() where id = p_kpi
    returning current into v;
  return v;
end $$;

-- daily backup helper: one JSON of everything (called by the backup routine through the Edge Function)
create or replace function public.export_all() returns jsonb language sql security definer as $$
  select jsonb_build_object(
    'at', now(),
    'tools', (select coalesce(jsonb_agg(t),'[]') from public.tools t),
    'waiting', (select coalesce(jsonb_agg(w),'[]') from public.waiting w),
    'kpis', (select coalesce(jsonb_agg(k),'[]') from public.kpis k),
    'kpi_events', (select coalesce(jsonb_agg(e),'[]') from public.kpi_events e),
    'runs_30d', (select coalesce(jsonb_agg(r),'[]') from public.runs r where r.created_at > now() - interval '30 days')
  );
$$;
revoke all on function public.export_all() from public, anon, authenticated;

-- retention: closed waiting rows older than 90 days are deleted (privacy finding), runs older than 180 days
create or replace function public.retention() returns void language sql security definer as $$
  delete from public.waiting where status <> 'open' and closed_at < now() - interval '90 days';
  delete from public.runs where created_at < now() - interval '180 days';
$$;
revoke all on function public.retention() from public, anon, authenticated;

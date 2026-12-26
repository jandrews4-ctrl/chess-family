-- Family Chess: database setup for Supabase.
-- Run this whole file once in the Supabase SQL Editor (New query > paste > Run).

create extension if not exists pg_cron;

-- ---------------------------------------------------------------
-- Players
-- ---------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null,
  avatar_url text,
  created_at timestamptz not null default now()
);

-- Create a profile the first time someone signs in with Google.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (id, display_name, avatar_url)
  values (
    new.id,
    coalesce(new.raw_user_meta_data ->> 'full_name', split_part(new.email, '@', 1)),
    new.raw_user_meta_data ->> 'avatar_url'
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------
-- Games
-- ---------------------------------------------------------------
create table public.games (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  white_id uuid references public.profiles (id),
  black_id uuid references public.profiles (id),
  status text not null default 'waiting'
    check (status in ('waiting', 'active', 'finished')),
  fen text not null default 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
  pgn text not null default '',
  result text check (result in ('white', 'black', 'draw')),
  reason text,
  last_move_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  finished_at timestamptz
);

create index games_white_idx on public.games (white_id);
create index games_black_idx on public.games (black_id);

-- ---------------------------------------------------------------
-- Row-level security: players can read only their own games.
-- All writes go through the functions below, never direct table writes.
-- ---------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.games enable row level security;

create policy "Signed-in users can see profiles"
  on public.profiles for select to authenticated
  using (true);

create policy "Users can edit their own profile"
  on public.profiles for update to authenticated
  using (id = auth.uid())
  with check (id = auth.uid());

create policy "Players can see their own games"
  on public.games for select to authenticated
  using (auth.uid() in (white_id, black_id));

-- Live updates to the game screen
alter publication supabase_realtime add table public.games;

-- ---------------------------------------------------------------
-- Functions the app calls
-- ---------------------------------------------------------------

-- Start a new game. You are white and the game waits for an opponent.
create or replace function public.create_game()
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  new_code text;
  new_id uuid;
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;

  loop
    new_code := upper(substr(md5(random()::text || clock_timestamp()::text), 1, 6));
    exit when not exists (select 1 from public.games where code = new_code);
  end loop;

  insert into public.games (code, white_id)
  values (new_code, auth.uid())
  returning id into new_id;

  return new_id;
end;
$$;

-- Join a waiting game with its invite code. You become black.
create or replace function public.join_game(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  g public.games%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Sign in first';
  end if;

  select * into g from public.games where code = upper(p_code) for update;
  if not found then
    raise exception 'No game has that invite code';
  end if;

  if auth.uid() in (g.white_id, g.black_id) then
    return g.id;  -- already playing this game
  end if;

  if g.black_id is not null then
    raise exception 'That game already has two players';
  end if;

  -- The clock starts now, so white has a full 7 days for the first move.
  update public.games
  set black_id = auth.uid(), status = 'active', last_move_at = now()
  where id = g.id;

  return g.id;
end;
$$;

-- Record a move. The app sends the new position and, when the game ends,
-- the result. Only the player whose turn it is can submit.
create or replace function public.submit_move(
  p_game uuid,
  p_fen text,
  p_pgn text,
  p_result text default null,
  p_reason text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  g public.games%rowtype;
  mover text;
begin
  select * into g from public.games where id = p_game for update;
  if not found or g.status <> 'active' then
    raise exception 'This game is not active';
  end if;

  mover := split_part(g.fen, ' ', 2);  -- 'w' or 'b': whose turn it is now
  if not (
    (mover = 'w' and g.white_id = auth.uid()) or
    (mover = 'b' and g.black_id = auth.uid())
  ) then
    raise exception 'It is not your turn';
  end if;

  if split_part(p_fen, ' ', 2) = mover then
    raise exception 'Invalid position';
  end if;

  if p_result is null then
    update public.games
    set fen = p_fen, pgn = p_pgn, last_move_at = now()
    where id = g.id;
  else
    update public.games
    set fen = p_fen, pgn = p_pgn, last_move_at = now(),
        status = 'finished', result = p_result, reason = p_reason,
        finished_at = now()
    where id = g.id;
  end if;
end;
$$;

-- Resign. The opponent wins.
create or replace function public.resign_game(p_game uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.games
  set status = 'finished',
      finished_at = now(),
      reason = 'resignation',
      result = case when white_id = auth.uid() then 'black' else 'white' end
  where id = p_game
    and status = 'active'
    and auth.uid() in (white_id, black_id);

  if not found then
    raise exception 'You cannot resign this game';
  end if;
end;
$$;

-- 7-day rule: if the player whose turn it is has not moved in 7 days,
-- they lose. Runs automatically every hour (see the cron job below).
create or replace function public.enforce_inactivity()
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  n integer;
begin
  update public.games
  set status = 'finished',
      finished_at = now(),
      reason = 'inactivity',
      result = case when split_part(fen, ' ', 2) = 'w' then 'black' else 'white' end
  where status = 'active'
    and last_move_at < now() - interval '7 days';

  get diagnostics n = row_count;
  return n;
end;
$$;

-- Scoreboard: wins, losses and draws for each player, across all finished games.
create or replace view public.scoreboard as
with outcomes as (
  select white_id as player_id,
         case result when 'white' then 'win' when 'black' then 'loss' when 'draw' then 'draw' end as outcome
  from public.games
  where status = 'finished' and white_id is not null
  union all
  select black_id,
         case result when 'black' then 'win' when 'white' then 'loss' when 'draw' then 'draw' end
  from public.games
  where status = 'finished' and black_id is not null
)
select p.id as player_id,
       p.display_name,
       count(o.outcome) filter (where o.outcome = 'win')  as wins,
       count(o.outcome) filter (where o.outcome = 'loss') as losses,
       count(o.outcome) filter (where o.outcome = 'draw') as draws
from public.profiles p
left join outcomes o on o.player_id = p.id
group by p.id, p.display_name;

-- ---------------------------------------------------------------
-- Permissions: only signed-in users can call the app functions.
-- ---------------------------------------------------------------
revoke all on function public.create_game() from public, anon, authenticated;
revoke all on function public.join_game(text) from public, anon, authenticated;
revoke all on function public.submit_move(uuid, text, text, text, text) from public, anon, authenticated;
revoke all on function public.resign_game(uuid) from public, anon, authenticated;
revoke all on function public.enforce_inactivity() from public, anon, authenticated;

grant execute on function public.create_game() to authenticated;
grant execute on function public.join_game(text) to authenticated;
grant execute on function public.submit_move(uuid, text, text, text, text) to authenticated;
grant execute on function public.resign_game(uuid) to authenticated;

revoke all on public.scoreboard from anon;
grant select on public.scoreboard to authenticated;

-- ---------------------------------------------------------------
-- Automatic 7-day check, every hour on the hour.
-- ---------------------------------------------------------------
select cron.schedule(
  'family-chess-inactivity',
  '0 * * * *',
  $$select public.enforce_inactivity();$$
);

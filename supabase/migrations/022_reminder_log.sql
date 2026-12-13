-- Reminder log: one row per thing a phone reminder was about (a recurring payment or income on a date,
-- or the monthly pension update), written by the reminder job (api/remind.js, service_role).
-- It keeps the job from sending the same reminder twice (the afternoon run only sends what the morning
-- run didn't), and records what was sent and whether Apple took it, so a missed reminder can be looked up.
--   kind:     due_tomorrow | due_today | income_tomorrow | pension
--   item_id:  the recurring payment's id (null for pension)
--   for_date: the due date (pension: the 1st of the month)
--   status:   sent (at least one phone took it) | failed (every phone refused; detail says why) | no_phone

create table public.reminder_log (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('due_tomorrow', 'due_today', 'income_tomorrow', 'pension')),
  item_id uuid,
  for_date date not null,
  title text not null,
  body text not null,
  status text not null check (status in ('sent', 'failed', 'no_phone')),
  detail text,
  phones int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- One row per reminder; a retry updates it
create unique index reminder_log_once_idx on public.reminder_log (user_id, kind, item_id, for_date) nulls not distinct;

revoke all on public.reminder_log from anon, authenticated;
-- The owner can read their log and clear it (Delete all data)
grant select, delete on public.reminder_log to authenticated;
-- The reminder job writes it
grant select, insert, update on public.reminder_log to service_role;
alter table public.reminder_log enable row level security;

create policy "own rows: select" on public.reminder_log
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows: delete" on public.reminder_log
  for delete to authenticated using ((select auth.uid()) = user_id);

-- "Delete all my data" also clears the reminder log
create or replace function public.delete_my_data()
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'Not signed in';
  end if;

  -- Transactions and recurring payments first: they point at accounts, categories and goals
  delete from public.transactions where user_id = uid;
  delete from public.recurring_payments where user_id = uid;
  delete from public.goal_moves where user_id = uid;
  delete from public.savings_goals where user_id = uid;
  delete from public.pension_entries where user_id = uid;
  delete from public.push_subscriptions where user_id = uid;
  delete from public.reminder_log where user_id = uid;
  delete from public.accounts where user_id = uid;
  delete from public.categories where user_id = uid;

  -- Name, photo, default account, getquin, broker cash, pension fund and budget day go; onboarding starts again
  update public.user_settings
     set answers = '{}'::jsonb, onboarded_at = null, budget_start_day = 1
   where user_id = uid;
end;
$$;
revoke all on function public.delete_my_data() from public, anon;
grant execute on function public.delete_my_data() to authenticated;

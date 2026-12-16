-- Lock the Jarvis connector down in the database itself (security review, 2026-12-16).
--
-- A connector key is a full Supabase login with one extra claim, client_id (the OAuth app that got it). Until now
-- only Jarvis's own code kept Claude away from "Delete all data", deleting accounts and the settings; anyone
-- holding such a key could skip Jarvis and do those directly. From here on the database decides:
--   1. Only the OAuth apps listed in public.connector_client_ok() may use a key at all. A key from any other app
--      (for example one obtained by tricking the owner into tapping Allow for someone else's Claude) sees
--      nothing and changes nothing. The app's own logins have no client_id and are not affected.
--   2. Even the allowed app (Claude) cannot: run Delete all data; delete, archive or change the type of an
--      account; delete a savings goal or a pension entry; change any setting except the broker cash list;
--      touch phone reminders (push_subscriptions, reminder_log).
--
-- Re-adding the connector in Claude creates a new client: add its id to connector_client_ok() (new migration).

-- The OAuth app of the current request, or null for the app's own logins and server jobs
create or replace function public.connector_client()
returns text
language sql
stable
set search_path = ''
as $$
  select nullif(auth.jwt() ->> 'client_id', '')
$$;

-- True for the app's own logins and for the allowed connector; false for any other OAuth app
create or replace function public.connector_client_ok()
returns boolean
language sql
stable
set search_path = ''
as $$
  select public.connector_client() is null
      or public.connector_client() = any (array[
           'a8224066-b734-4474-be5e-c33df5af1a28' -- Claude (Jarvis), registered 2026-12-13
         ]::text[])
$$;

revoke all on function public.connector_client() from public, anon;
revoke all on function public.connector_client_ok() from public, anon;
grant execute on function public.connector_client() to authenticated, service_role;
grant execute on function public.connector_client_ok() to authenticated, service_role;

-- 1. A restrictive policy on every app table: on top of the "own rows" policies, the key must come from the app
--    itself or from the allowed connector.
do $$
declare
  t text;
begin
  foreach t in array array[
    'accounts', 'categories', 'transactions', 'savings_goals', 'goal_moves', 'recurring_payments',
    'user_settings', 'pension_entries', 'pending_changes', 'push_subscriptions', 'reminder_log'
  ] loop
    execute format(
      'create policy "allowed apps only" on public.%I as restrictive for all to authenticated
         using ((select public.connector_client_ok())) with check ((select public.connector_client_ok()))',
      t
    );
  end loop;
end
$$;

-- 2a. Phone reminders: never through the connector
create policy "not through the connector" on public.push_subscriptions as restrictive for all to authenticated
  using ((select public.connector_client()) is null) with check ((select public.connector_client()) is null);
create policy "not through the connector" on public.reminder_log as restrictive for all to authenticated
  using ((select public.connector_client()) is null) with check ((select public.connector_client()) is null);

-- 2b. Things that are done in the app only
create or replace function public.connector_app_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if public.connector_client() is null then
    return coalesce(new, old);
  end if;

  if tg_table_name = 'accounts' then
    if tg_op = 'DELETE' then
      raise exception 'Deleting an account is done in the app only.' using errcode = '42501';
    elsif tg_op = 'UPDATE' and (new.archived is distinct from old.archived or new.type is distinct from old.type) then
      raise exception 'Archiving an account or changing its type is done in the app only.' using errcode = '42501';
    elsif tg_op = 'INSERT' and new.archived then
      raise exception 'Archiving an account is done in the app only.' using errcode = '42501';
    end if;
  elsif tg_table_name = 'savings_goals' and tg_op = 'DELETE' then
    raise exception 'Deleting a goal is done in the app only.' using errcode = '42501';
  elsif tg_table_name = 'pension_entries' and tg_op = 'DELETE' then
    raise exception 'Deleting a pension entry is done in the app only.' using errcode = '42501';
  elsif tg_table_name = 'user_settings' then
    -- only the broker cash list may change; name, photo, getquin link, pension fund, budget day... stay as they are
    if tg_op <> 'UPDATE'
       or new.user_id is distinct from old.user_id
       or new.budget_start_day is distinct from old.budget_start_day
       or new.onboarded_at is distinct from old.onboarded_at
       or (coalesce(new.answers, '{}'::jsonb) - 'brokerCash') is distinct from (coalesce(old.answers, '{}'::jsonb) - 'brokerCash') then
      raise exception 'Settings are changed in the app only.' using errcode = '42501';
    end if;
  end if;
  return coalesce(new, old);
end;
$$;

create trigger connector_app_only before insert or update or delete on public.accounts
  for each row execute function public.connector_app_only();
create trigger connector_app_only before delete on public.savings_goals
  for each row execute function public.connector_app_only();
create trigger connector_app_only before delete on public.pension_entries
  for each row execute function public.connector_app_only();
create trigger connector_app_only before insert or update or delete on public.user_settings
  for each row execute function public.connector_app_only();

-- 2c. Delete all data: never through the connector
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
  if public.connector_client() is not null then
    raise exception 'Delete all data is done in the app only.' using errcode = '42501';
  end if;

  -- Transactions and recurring payments first: they point at accounts, categories and goals
  delete from public.pending_changes where user_id = uid;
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

-- Jarvis proposals: every change Claude wants to make through the Jarvis connector (api/mcp.js) is first
-- stored here and shown to the owner as a plain preview. Nothing changes until the owner says yes and
-- Claude calls confirm_change, which claims the row once (status pending → done), so a repeated confirm
-- does nothing. A proposal expires 10 minutes after it was made.
--   kind:      add | edit | delete | pay_recurring
--   target_id: the transaction (edit / delete) or recurring entry (pay_recurring); null for add
--   payload:   the row as it will be saved (pay_recurring: recurring_id, amount_cents, account_id, date, goal_id)
--   snapshot:  the transaction as it was when proposed (edit / delete), to refuse it if it changed since
--   status:    pending | done | cancelled

create table public.pending_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users (id) on delete cascade,
  kind text not null check (kind in ('add', 'edit', 'delete', 'pay_recurring')),
  target_id uuid,
  payload jsonb not null,
  snapshot jsonb,
  preview text not null,
  status text not null default 'pending' check (status in ('pending', 'done', 'cancelled')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes'
);
create index pending_changes_user_idx on public.pending_changes (user_id, created_at);

revoke all on public.pending_changes from anon, authenticated;
grant select, insert, update, delete on public.pending_changes to authenticated;
alter table public.pending_changes enable row level security;

create policy "own rows: select" on public.pending_changes
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "own rows: insert" on public.pending_changes
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own rows: update" on public.pending_changes
  for update to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
create policy "own rows: delete" on public.pending_changes
  for delete to authenticated using ((select auth.uid()) = user_id);

-- "Delete all my data" also clears Jarvis proposals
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

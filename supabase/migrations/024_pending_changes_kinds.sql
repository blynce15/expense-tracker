-- Jarvis module 2: proposals can now also change goals, recurring entries, pension entries, broker cash,
-- accounts and categories (api/_jarvis/areas/). The old kinds stay.
--   kind:      add | edit | delete | pay_recurring (transactions and "Paid") | goal | recurring | pension | broker_cash | account | category
--   target_id: the row being changed, or null for creates and for targets that are not a row
--              (broker cash entries, a pension month): those are named in payload
--   payload.action names what the proposal does inside its kind

alter table public.pending_changes drop constraint pending_changes_kind_check;
alter table public.pending_changes add constraint pending_changes_kind_check
  check (kind in ('add', 'edit', 'delete', 'pay_recurring', 'goal', 'recurring', 'pension', 'broker_cash', 'account', 'category'));

-- rls_auto_enable() is Supabase's event-trigger helper (event trigger ensure_rls) that turns on row level
-- security for every new table in public. It runs with the owner's rights (security definer) and, by default,
-- anyone could call it through /rest/v1/rpc. Nobody needs to call it directly: the event trigger still fires
-- on CREATE TABLE. Taking EXECUTE away clears the security advisor warnings 0028 / 0029.
revoke execute on function public.rls_auto_enable() from public, anon, authenticated;

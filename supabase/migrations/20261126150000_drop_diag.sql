-- Remove the temporary diagnostic helpers used while validating reactions.
drop view if exists public.diag_messages;
drop function if exists public.diag_toggle(uuid, uuid, text);
notify pgrst, 'reload schema';

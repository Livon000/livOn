-- Remove the diagnostic helpers used while validating reactions.
drop view if exists public.diag_messages;
drop view if exists public.diag_deletions;
notify pgrst, 'reload schema';

-- Test artefacts created by those checks. The forwarded copies and the reply
-- existed only to prove the flows reach the database, and the heart was written
-- by a diagnostic call rather than by the other person's phone.
delete from public.messages
 where forwarded = true
   and text = 'Okay'
   and created_at >= '2026-11-26T06:00:00Z';

delete from public.messages
 where text = 'reply check'
   and created_at >= '2026-11-26T06:00:00Z';

update public.messages
   set reactions = '{}'::jsonb
 where text = 'Okay'
   and reactions->>'❤️' = '0de734ef-de57-40aa-a64a-97d6c9aab967';

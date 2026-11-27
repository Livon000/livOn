-- Remove the second probe server-side while the app still shows it, to check
-- that deleting a message that no longer exists is not reported as a failure.
delete from public.messages where text = 'fwd vanish probe';

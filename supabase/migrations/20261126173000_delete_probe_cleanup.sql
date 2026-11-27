-- Remove both delete probes: the first is now a tombstone, the second was
-- already dropped server-side. Neither should stay in the chat.
delete from public.messages
 where forwarded = true
   and (text in ('fwd delete probe', 'fwd vanish probe')
        or (text = '' and deleted_at is not null));

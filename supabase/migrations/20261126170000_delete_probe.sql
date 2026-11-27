-- Temporary row used to check delete-for-everyone on a forwarded message.
insert into public.messages (id, chat_id, sender_id, text, created_at, forwarded)
select gen_random_uuid(),
       m.chat_id,
       '79c1a9bd-0ea4-4ac3-8765-38e3af54a3b1',
       'fwd delete probe',
       now(),
       true
  from public.messages m
 where m.id = '01de670e-272c-4d28-867f-fe6c4f24a4ad';

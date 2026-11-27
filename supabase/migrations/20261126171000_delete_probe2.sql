-- Second temporary row: removed server-side first, then deleted from the app.
insert into public.messages (id, chat_id, sender_id, text, created_at, forwarded)
select gen_random_uuid(),
       m.chat_id,
       '79c1a9bd-0ea4-4ac3-8765-38e3af54a3b1',
       'fwd vanish probe',
       now(),
       true
  from public.messages m
 where m.id = '01de670e-272c-4d28-867f-fe6c4f24a4ad';

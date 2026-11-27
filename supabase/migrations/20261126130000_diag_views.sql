-- TEMPORARY diagnostic view (dropped by the next migration).
create or replace view public.diag_messages as
  select id, chat_id, sender_id, text, reactions, reply_to, forwarded, created_at
    from public.messages;
grant select on public.diag_messages to anon, authenticated;

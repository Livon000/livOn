create or replace view public.diag_deletions as
  select d.chat_id, d.user_id, d.message_id, m.text, m.created_at
    from public.message_deletions d
    left join public.messages m on m.id = d.message_id;
grant select on public.diag_deletions to anon, authenticated;
notify pgrst, 'reload schema';

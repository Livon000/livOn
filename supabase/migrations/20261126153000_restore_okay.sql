-- Undo an accidental "delete for me" on a message the account should still see.
delete from public.message_deletions
 where message_id = '01de670e-272c-4d28-867f-fe6c4f24a4ad';

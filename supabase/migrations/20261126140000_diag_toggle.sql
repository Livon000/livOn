-- TEMPORARY diagnostic function (dropped later).
create or replace function public.diag_toggle(p_id uuid, p_uid uuid, p_emoji text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cur jsonb; v_out jsonb := '{}'::jsonb; v_key text; v_val text;
  v_ids text[]; v_had boolean := false; v_rows int := 0; v_after jsonb;
begin
  select coalesce(reactions,'{}'::jsonb) into v_cur from public.messages where id = p_id;
  if v_cur is null then
    return jsonb_build_object('error','not found');
  end if;
  for v_key, v_val in select key, value from jsonb_each_text(v_cur) loop
    v_ids := array(select trim(part) from unnest(string_to_array(coalesce(v_val,''), ',')) as part where trim(part) <> '');
    if v_key = p_emoji and p_uid::text = any (v_ids) then v_had := true; end if;
    v_ids := array(select i from unnest(v_ids) as i where i <> p_uid::text);
    if v_key = p_emoji and not v_had then v_ids := v_ids || p_uid::text; end if;
    if array_length(v_ids,1) is not null then
      v_out := v_out || jsonb_build_object(v_key, array_to_string(v_ids, ','));
    end if;
  end loop;
  if not (v_cur ? p_emoji) then
    v_out := v_out || jsonb_build_object(p_emoji, p_uid::text);
  end if;
  update public.messages set reactions = v_out where id = p_id;
  get diagnostics v_rows = row_count;
  select reactions into v_after from public.messages where id = p_id;
  return jsonb_build_object('cur', v_cur, 'had', v_had, 'out', v_out, 'rows', v_rows, 'after', v_after);
end;
$$;
grant execute on function public.diag_toggle(uuid, uuid, text) to anon, authenticated;
notify pgrst, 'reload schema';

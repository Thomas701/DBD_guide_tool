begin;

-- PostgREST 14 retries 40001 indefinitely; business conflicts must return HTTP 409.
-- https://supabase.com/kb/troubleshooting/high-cpu-and-infinite-transaction-retries-when-using-custom-error-codes-in-rpc-functions-77326b
do $$
declare target regprocedure; definition text;
begin
  foreach target in array array[
    'public.save_workspace(jsonb,bigint)'::regprocedure,
    'public.register_remote_statistics(text,jsonb,text,text)'::regprocedure
  ] loop
    definition := pg_get_functiondef(target);
    execute replace(definition, 'errcode = ''40001''', 'errcode = ''PT409''');
  end loop;
end;
$$;

commit;

create or replace function public._dbg_guc()
returns text language plpgsql volatile as $$
begin
  return current_setting('statement_timeout') || ' | role=' || current_user;
end $$;

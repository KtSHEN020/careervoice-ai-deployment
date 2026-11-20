revoke execute on function public.consume_daily_usage(uuid, date, integer, integer, text)
  from anon, authenticated, service_role;

revoke execute on function public.find_app_user_by_identity(text, text)
  from anon, authenticated, service_role;

revoke execute on function public.get_daily_usage(uuid, date)
  from anon, authenticated, service_role;

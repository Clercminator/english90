begin;

create table public.admin_notifications (
 id uuid primary key default gen_random_uuid(),
 environment text not null check(environment in ('production','sandbox')),
 kind text not null check(kind in ('sale','refund','dispute','delivery_failure','test')),
 order_id uuid references public.orders(id),
 created_at timestamptz not null default now(),
 next_attempt_at timestamptz not null default now(),
 status text not null default 'pending' check(status in ('pending','sent','review')),
 lease_id uuid,
 lease_until timestamptz,
 attempts integer not null default 0,
 started_at timestamptz,
 payload jsonb,
 email_id text unique,
 sent_at timestamptz,
 last_error_code text,
 check((kind='test')=(order_id is null)),
 unique(order_id,kind)
);
create index admin_notifications_queue on public.admin_notifications(environment,next_attempt_at)
 where status='pending';
alter table public.admin_notifications enable row level security;
revoke all on public.admin_notifications from public,anon,authenticated;
grant select,insert,update on public.admin_notifications to service_role;

create function commerce_private.admin_order_transition() returns trigger
language plpgsql set search_path='' as $$
declare notification_kind text;
begin
 if tg_op='UPDATE' and new.status=old.status then return new; end if;
 if new.amount_clp<=0 then return new; end if;
 if new.status='paid' and (
   (tg_op='INSERT' and new.payment_method in ('transfer','cash'))
   or (tg_op='UPDATE' and new.payment_method='mercadopago' and exists(
     select 1 from public.payment_events p where p.order_id=new.id
       and p.processing_status='applied' and p.provider_status='processed/accredited'))
 ) then notification_kind:='sale';
 elsif tg_op='UPDATE' and new.payment_method='mercadopago' and new.status in ('refunded','disputed') then
   notification_kind:=case new.status when 'refunded' then 'refund' else 'dispute' end;
 end if;
 if notification_kind is not null then
   insert into public.admin_notifications(environment,kind,order_id)
   values(new.environment,notification_kind,new.id) on conflict(order_id,kind) do nothing;
 end if;
 return new;
exception when others then
 raise warning 'english90_admin_order_enqueue_failed';
 return new;
end $$;

create function commerce_private.admin_delivery_failure() returns trigger
language plpgsql set search_path='' as $$
begin
 if not new.is_update and (
   (new.email_id is not null and new.status in ('failed','bounced'))
   or (new.status='failed' and new.last_error_code in
       ('email_outcome_requires_review','master_digest_mismatch','activation_redirect_not_allowed'))
   or (new.status='failed' and new.attempts>=8 and new.last_error_code='fulfillment_step_failed')
 ) then
   insert into public.admin_notifications(environment,kind,order_id)
   select o.environment,'delivery_failure',o.id from public.orders o
   where o.id=new.order_id and o.status='paid' on conflict(order_id,kind) do nothing;
 end if;
 return new;
exception when others then
 raise warning 'english90_admin_delivery_enqueue_failed';
 return new;
end $$;

revoke all on function commerce_private.admin_order_transition(),commerce_private.admin_delivery_failure()
 from public,anon,authenticated;
create trigger admin_order_transition after insert or update of status on public.orders
 for each row execute function commerce_private.admin_order_transition();
create trigger admin_delivery_failure after update of status on public.guide_deliveries
 for each row execute function commerce_private.admin_delivery_failure();

create function public.commerce_admin_lease(p_environment text,p_since timestamptz,p_lease uuid,p_only uuid)
returns setof public.admin_notifications language sql set search_path='' as $$
 update public.admin_notifications n set lease_id=p_lease,lease_until=now()+interval '3 minutes'
 where n.id=(
   select x.id from public.admin_notifications x where x.environment=p_environment and x.created_at>=p_since
     and (p_only is null or x.id=p_only) and x.status='pending' and x.next_attempt_at<=now()
     and (x.lease_until is null or x.lease_until<now())
     and not exists(select 1 from public.guide_deliveries d join public.orders o on o.id=d.order_id
       where o.environment=p_environment and o.status='paid' and d.email_id is null and not d.is_update
       and d.status in ('pending','processing','ready','queued','failed') and d.next_attempt_at<=now()
       and coalesce(d.last_error_code,'') not in ('email_outcome_requires_review','master_digest_mismatch',
                                                  'activation_redirect_not_allowed'))
   order by x.created_at limit 1 for update skip locked
 ) returning n.*;
$$;

create function public.commerce_admin_health(p_environment text,p_since timestamptz) returns jsonb
language sql stable set search_path='' as $$
 select jsonb_build_object(
   'pending',count(*) filter(where n.status='pending'),
   'failed',count(*) filter(where n.status='review' or coalesce(e.event_type,'') in ('email.failed','email.bounced')),
   'last_sent',max(n.sent_at),
   'provider_status',(array_agg(coalesce(e.event_type,'accepted') order by n.sent_at desc)
     filter(where n.sent_at is not null))[1]
 )
 from public.admin_notifications n
 left join lateral (
   select event_type from public.email_events where email_id=n.email_id order by event_at desc,id desc limit 1
 ) e on true
 where n.environment=p_environment and n.created_at>=p_since;
$$;

revoke all on function public.commerce_admin_lease(text,timestamptz,uuid,uuid),
 public.commerce_admin_health(text,timestamptz) from public,anon,authenticated;
grant execute on function public.commerce_admin_lease(text,timestamptz,uuid,uuid),
 public.commerce_admin_health(text,timestamptz) to service_role;

-- Share the existing reservation lock, account counters and provider observations.
create or replace function public.commerce_reserve_email(p_key text,p_update boolean) returns boolean
language plpgsql set search_path='' as $$
declare today date:=(now() at time zone 'UTC')::date;
 month_start date:=date_trunc('month',now() at time zone 'UTC')::date;
 daily integer; monthly integer; updates_daily integer; updates_monthly integer;
 admins_daily integer; admins_monthly integer;
 usage commerce_private.email_usage;
begin
 perform pg_advisory_xact_lock(hashtextextended('english90-email-budget',0));
 if exists(select 1 from commerce_private.email_reservations where send_key=p_key and day=today) then return true; end if;
 select count(*) filter(where day=today),count(*),
  count(*) filter(where day=today and is_update),count(*) filter(where is_update),
  count(*) filter(where day=today and send_key like 'english90-admin/%'),
  count(*) filter(where send_key like 'english90-admin/%')
 into daily,monthly,updates_daily,updates_monthly,admins_daily,admins_monthly
 from commerce_private.email_reservations where day>=month_start;
 select * into usage from commerce_private.email_usage where id=true;
 if (usage.observed_at at time zone 'UTC')::date=today then
  daily:=greatest(daily,usage.daily_used+(select count(*) from commerce_private.email_reservations
   where day=today and reserved_at>=usage.observed_at));
 end if;
 if (usage.observed_at at time zone 'UTC')::date>=month_start then
  monthly:=greatest(monthly,usage.monthly_used+(select count(*) from commerce_private.email_reservations
   where day>=month_start and reserved_at>=usage.observed_at));
 end if;
 if daily>=80 or monthly>=2400 or (p_update and (updates_daily>=50 or updates_monthly>=1500)) then return false; end if;
 if p_key like 'english90-admin/%' and (daily>=55 or monthly>=1650 or admins_daily>=15 or admins_monthly>=450)
 then return false; end if;
 insert into commerce_private.email_reservations(send_key,is_update) values(p_key,p_update) on conflict do nothing;
 return true;
end $$;

commit;

-- Pseudonymous telemetry is separate from transactional records.
alter table public.orders add column analytics_visitor_id uuid, add column analytics_session_id uuid;
create index orders_analytics_visitor on public.orders(environment, analytics_visitor_id)
 where analytics_visitor_id is not null;
alter table public.payment_events add column refund_amount_clp integer check(refund_amount_clp > 0);

create table public.analytics_events (
 environment text not null check (environment in ('production','sandbox')),
 event_id uuid not null,
 event_name text not null,
 schema_version integer not null check (schema_version = 1),
 occurred_at timestamptz not null,
 received_at timestamptz not null default now(),
 visitor_id uuid not null,
 session_id uuid not null,
 page_view_id uuid not null,
 user_id uuid references auth.users(id) on delete set null,
 source text not null check (source in ('platform','landing')),
 route text not null,
 release_version text,
 first_touch jsonb not null default '{}',
 last_touch jsonb not null default '{}',
 properties jsonb not null default '{}',
 primary key(environment,event_id)
);
create index analytics_events_period on public.analytics_events(environment,occurred_at);
create index analytics_events_visitor on public.analytics_events(environment,visitor_id,occurred_at);
create index analytics_events_received on public.analytics_events(received_at);
create unique index analytics_session_start on public.analytics_events(environment,visitor_id,session_id)
 where event_name='session_started';
create unique index analytics_page_view on public.analytics_events(environment,visitor_id,page_view_id)
 where event_name='page_viewed';

create table public.analytics_receipts (
 environment text not null check (environment in ('production','sandbox')),
 day date not null,
 events bigint not null,
 duplicates bigint not null,
 primary key(environment,day)
);
create table public.analytics_withdrawals (
 environment text not null,
 visitor_digest text not null,
 expires_at timestamptz not null default now()+interval '1 day',
 primary key(environment,visitor_digest)
);
alter table public.analytics_events enable row level security;
alter table public.analytics_receipts enable row level security;
alter table public.analytics_withdrawals enable row level security;
revoke all on public.analytics_events, public.analytics_receipts, public.analytics_withdrawals from public, anon, authenticated;
grant select, insert, delete on public.analytics_events to service_role;
grant select, insert, update, delete on public.analytics_receipts to service_role;
grant select, insert, update, delete on public.analytics_withdrawals to service_role;

create function public.analytics_ingest(p_events jsonb) returns jsonb
language plpgsql set search_path='' as $$
declare event_environment text := p_events->0->>'environment';
 visitor uuid := (p_events->0->>'visitor_id')::uuid;
 result jsonb;
begin
 if exists(select 1 from jsonb_array_elements(p_events) item
  where item->>'environment' is distinct from event_environment or (item->>'visitor_id')::uuid is distinct from visitor)
 then raise exception 'mixed_analytics_batch'; end if;
 perform pg_advisory_xact_lock(hashtextextended(event_environment||visitor::text,0));
 if exists(select 1 from public.analytics_withdrawals w where w.environment=event_environment
     and w.visitor_digest=md5(visitor::text) and w.expires_at>now())
 then return jsonb_build_object('inserted',0,'duplicates',0); end if;
 with incoming as (
   select * from jsonb_to_recordset(p_events) as r (
     environment text, event_id uuid, event_name text, schema_version integer,
     occurred_at timestamptz, visitor_id uuid, session_id uuid, page_view_id uuid,
     user_id uuid, source text, route text, release_version text,
     first_touch jsonb, last_touch jsonb, properties jsonb
   )
 ), inserted as (
   insert into public.analytics_events(environment,event_id,event_name,schema_version,occurred_at,
      visitor_id,session_id,page_view_id,user_id,source,route,release_version,first_touch,last_touch,properties)
   select * from incoming on conflict do nothing
   returning environment
 ), counted as (
   select i.environment, i.n as total, coalesce(s.n,0) as accepted
   from (select environment,count(*) n from incoming group by environment) i
   left join (select environment,count(*) n from inserted group by environment) s using(environment)
 ), receipt as (
   insert into public.analytics_receipts(environment,day,events,duplicates)
   select environment,(now() at time zone 'America/Santiago')::date,accepted,total-accepted from counted
   on conflict(environment,day) do update set events=public.analytics_receipts.events+excluded.events,
      duplicates=public.analytics_receipts.duplicates+excluded.duplicates
 )
 select jsonb_build_object('inserted',coalesce(sum(accepted),0),'duplicates',coalesce(sum(total-accepted),0)) into result from counted;
 return result;
end;
$$;

create function public.analytics_forget(p_environment text, p_visitor uuid) returns jsonb
language plpgsql set search_path='' as $$
begin
 perform pg_advisory_xact_lock(hashtextextended(p_environment||p_visitor::text,0));
 insert into public.analytics_withdrawals(environment,visitor_digest) values(p_environment,md5(p_visitor::text))
 on conflict(environment,visitor_digest) do update set expires_at=excluded.expires_at;
 delete from public.analytics_events where environment=p_environment and visitor_id=p_visitor;
 update public.orders set analytics_visitor_id=null, analytics_session_id=null
  where environment=p_environment and analytics_visitor_id=p_visitor;
 return jsonb_build_object('removed',true);
end $$;

create function public.analytics_attributed_order() returns trigger
language plpgsql set search_path='' as $$
declare previous_touch jsonb;
begin
 if new.analytics_visitor_id is null then return new; end if;
 perform pg_advisory_xact_lock(hashtextextended(new.environment||new.analytics_visitor_id::text,0));
 if exists(select 1 from public.analytics_withdrawals where environment=new.environment
    and visitor_digest=md5(new.analytics_visitor_id::text) and expires_at>now())
 then
   new.analytics_visitor_id=null;
   new.analytics_session_id=null;
 elsif new.attribution='{}' then
   select e.last_touch into previous_touch from public.analytics_events e
   where e.environment=new.environment and e.visitor_id=new.analytics_visitor_id and e.last_touch<>'{}'
     and e.occurred_at>=now()-interval '90 days' and e.occurred_at<=now()
   order by e.occurred_at desc limit 1;
   if previous_touch is not null then new.attribution=previous_touch; end if;
 end if;
 return new;
end $$;
revoke all on function public.analytics_attributed_order() from public,anon,authenticated;
create trigger analytics_order_campaign before insert on public.orders
 for each row when (new.analytics_visitor_id is not null) execute function public.analytics_attributed_order();

create function public.analytics_record_refund(p_order uuid,p_event text,p_amount integer) returns void
language sql set search_path='' as $$
 update public.payment_events e set refund_amount_clp=p_amount
 from public.orders o where e.order_id=p_order and o.id=p_order and p_amount between 1 and o.amount_clp
  and e.provider_event_id=p_event and e.processing_status='applied' and e.refund_amount_clp is null;
$$;

create function public.analytics_retention(p_days integer default 90) returns void
language plpgsql set search_path='' as $$
begin
 if p_days not between 1 and 90 then raise exception 'invalid_retention'; end if;
 delete from public.analytics_events where received_at < now()-make_interval(days=>p_days);
 delete from public.analytics_receipts where day < (now() at time zone 'America/Santiago')::date-p_days;
 delete from public.analytics_withdrawals where expires_at<now();
 update public.orders set analytics_visitor_id=null,analytics_session_id=null
  where analytics_visitor_id is not null and created_at < now()-make_interval(days=>p_days);
end $$;

create function public.analytics_report(p_environment text,p_days integer,p_filters jsonb,p_visitor uuid) returns jsonb
language sql stable set search_path='' as $$
 with bounds as (
   select ((now() at time zone 'America/Santiago')::date-(p_days-1))::timestamp
      at time zone 'America/Santiago' as since, now() as until
 ), raw as materialized (
   select e.* from public.analytics_events e, bounds b
   where e.environment=p_environment and e.occurred_at between b.since and b.until
 ), order_facts as materialized (
   select o.id,o.status,o.payment_method,o.amount_clp,o.attribution,o.created_at,o.checkout_url,
     o.analytics_visitor_id visitor_id,o.analytics_session_id session_id,o.user_id,
     p.approved_at, r.refund_amount_clp, e.activated_at,coalesce(d.first_delivered_at,d.delivered_at) delivered_at
   from public.orders o
   left join lateral (
     select min(processed_at) approved_at from public.payment_events
     where order_id=o.id and processing_status='applied' and provider_status='processed/accredited'
   ) p on true
   left join lateral (
     select refund_amount_clp from public.payment_events
     where order_id=o.id and processing_status='applied' order by id desc limit 1
   ) r on true
   left join public.entitlements e on e.source_order_id=o.id
   left join public.guide_deliveries d on d.order_id=o.id
   where o.environment=p_environment
 ), visitors as (
   select v.visitor_id,first_campaign.first_touch,last_campaign.last_touch
   from (select distinct visitor_id from raw) v
   left join lateral (
     select e.first_touch from public.analytics_events e where e.environment=p_environment and e.visitor_id=v.visitor_id
       and e.first_touch<>'{}' order by e.occurred_at limit 1
   ) first_campaign on true
   left join lateral (
     select e.last_touch from public.analytics_events e where e.environment=p_environment and e.visitor_id=v.visitor_id
       and e.last_touch<>'{}' order by e.occurred_at desc limit 1
   ) last_campaign on true
 ), audience as materialized (
   select v.* from visitors v
   where (not p_filters ? 'device' or exists(select 1 from raw r where r.visitor_id=v.visitor_id and r.properties->>'device'=p_filters->>'device'))
     and (not p_filters ? 'path' or exists(select 1 from raw r where r.visitor_id=v.visitor_id and r.properties->>'path'=p_filters->>'path'))
     and (not p_filters ? 'audience' or (exists(select 1 from order_facts o where o.visitor_id=v.visitor_id and o.approved_at is not null)
       = (p_filters->>'audience'='paid')))
 ), qualified as materialized (
   select v.* from audience v
   where (not p_filters ? 'source' or v.last_touch->>'utm_source'=p_filters->>'source')
     and (not p_filters ? 'medium' or v.last_touch->>'utm_medium'=p_filters->>'medium')
     and (not p_filters ? 'campaign' or v.last_touch->>'utm_campaign'=p_filters->>'campaign')
     and (not p_filters ? 'content' or v.last_touch->>'utm_content'=p_filters->>'content')
     and (not p_filters ? 'term' or v.last_touch->>'utm_term'=p_filters->>'term')
 ), promotion_events as materialized (
    select r.* from raw r join audience v using(visitor_id)
    where (not p_filters ? 'site' or r.source=p_filters->>'site')
      and (not p_filters ? 'release' or r.release_version=p_filters->>'release')
 ), ev as materialized (
    select r.* from promotion_events r join qualified v using(visitor_id)
 ), orders as materialized (
    select o.* from order_facts o cross join bounds b
    where o.created_at between b.since and b.until
      and (not p_filters ? 'source' or o.attribution->>'utm_source'=p_filters->>'source')
      and (not p_filters ? 'medium' or o.attribution->>'utm_medium'=p_filters->>'medium')
      and (not p_filters ? 'campaign' or o.attribution->>'utm_campaign'=p_filters->>'campaign')
      and (not p_filters ? 'content' or o.attribution->>'utm_content'=p_filters->>'content')
      and (not p_filters ? 'term' or o.attribution->>'utm_term'=p_filters->>'term')
      and (not p_filters ?| array['site','release','device','path','audience'] or exists(
        select 1 from promotion_events v where v.visitor_id=o.visitor_id))
 ), promotion_sessions as (
    select visitor_id,session_id,
      coalesce((array_agg(last_touch order by occurred_at desc,event_id)
        filter(where event_name='page_viewed' and last_touch<>'{}'))[1],'{}') as touch,
      bool_or(event_name in ('section_engaged','activity_completed')) as engaged,
      bool_or(event_name in ('cta_clicked','purchase_form_started')) as intent
    from promotion_events group by visitor_id,session_id
    having bool_or(event_name='page_viewed')
 ), promotion_traffic as (
    select s.touch,count(distinct s.visitor_id) visitors,count(*) sessions,
      count(distinct s.visitor_id) filter(where s.engaged) engaged,
      count(distinct s.visitor_id) filter(where s.intent) intent,
      count(distinct s.visitor_id) filter(where payment.converted) converted_visitors
    from promotion_sessions s
    left join lateral (select true converted from orders o where o.visitor_id=s.visitor_id and o.session_id=s.session_id
      and o.attribution=s.touch and o.approved_at is not null and o.payment_method='mercadopago' limit 1) payment on true
    where (not p_filters ? 'source' or s.touch->>'utm_source'=p_filters->>'source')
      and (not p_filters ? 'medium' or s.touch->>'utm_medium'=p_filters->>'medium')
      and (not p_filters ? 'campaign' or s.touch->>'utm_campaign'=p_filters->>'campaign')
      and (not p_filters ? 'content' or s.touch->>'utm_content'=p_filters->>'content')
      and (not p_filters ? 'term' or s.touch->>'utm_term'=p_filters->>'term')
    group by s.touch
 ), promotion_sales as (
    select attribution touch,count(*) filter(where checkout_url is not null) checkouts,
      count(*) filter(where approved_at is not null and payment_method='mercadopago') approved,
      coalesce(sum(amount_clp) filter(where approved_at is not null and payment_method='mercadopago'),0) gross_clp
    from orders group by attribution
 ), entries as (
    select visitor_id, session_id,min(occurred_at) entered from ev
    where source='landing' and route='landing' and event_name='page_viewed' group by 1,2
 ), funnel as (
   select v.*, s.engaged,c.clicked,f.started,u.submitted,o.checkout,o.approved_at,o.activated_at,o.delivered_at,
      o.status, a.studied
   from entries v
   left join lateral (select min(occurred_at) engaged from ev
     where session_id=v.session_id and visitor_id=v.visitor_id and event_name='section_engaged' and occurred_at>=v.entered) s on true
   left join lateral (select min(occurred_at) clicked from ev
     where session_id=v.session_id and visitor_id=v.visitor_id and event_name='cta_clicked' and occurred_at>=s.engaged) c on true
   left join lateral (select min(occurred_at) started from ev
     where session_id=v.session_id and visitor_id=v.visitor_id and event_name='purchase_form_started' and occurred_at>=c.clicked) f on true
   left join lateral (select min(occurred_at) submitted from ev
     where session_id=v.session_id and visitor_id=v.visitor_id and event_name='purchase_form_submitted' and occurred_at>=f.started) u on true
   left join lateral (select t.created_at checkout,t.approved_at,t.activated_at,t.delivered_at,t.status from orders t
      where t.session_id=v.session_id and t.visitor_id=v.visitor_id and t.checkout_url is not null
      and t.created_at>=u.submitted order by t.created_at limit 1) o on true
   left join lateral (select min(occurred_at) studied from ev where visitor_id=v.visitor_id
      and event_name='activity_completed' and occurred_at>=o.delivered_at) a on true
 ), activity as (
   select h.visitor_id,min(h.occurred_at) first_activity
   from public.analytics_events h join qualified v on v.visitor_id=h.visitor_id
   where h.environment=p_environment and h.event_name='activity_completed'
   group by h.visitor_id having min(h.occurred_at)>=(select since from bounds)
 ), active_days as (
   select distinct visitor_id,(occurred_at at time zone 'America/Santiago')::date as activity_date
   from ev where event_name='activity_completed'
 ), study_sessions as (
   select visitor_id,session_id,sum((properties->>'seconds')::int) seconds
   from ev where event_name='active_time_recorded' and route in ('daily','plan','cards','challenge','assessments','ai','guide','situations','routes')
   group by 1,2
 )
 select jsonb_build_object(
   'environment',p_environment,'since',(select since from bounds),'until',(select until from bounds),
   'previous',case when p_filters='{}' and p_days<=45 then (
     select jsonb_build_object('visitors',count(distinct h.visitor_id),'sessions',count(distinct h.session_id),
       'activated_visitors',count(distinct h.visitor_id) filter(where h.event_name='activity_completed'),
       'approved_online',(select count(*) from order_facts o where o.created_at>=b.since-(b.until-b.since)
         and o.created_at<b.since and o.payment_method='mercadopago' and o.approved_at is not null))
     from bounds b left join public.analytics_events h on h.environment=p_environment
       and h.occurred_at>=b.since-(b.until-b.since) and h.occurred_at<b.since
     group by b.since,b.until
   ) end,
   'overview', (select jsonb_build_object(
      'visitors',count(distinct visitor_id),'sessions',count(distinct session_id),
      'registered_visitors',count(distinct visitor_id) filter(where event_name='account_authenticated'),
      'activated_visitors',count(distinct visitor_id) filter(where event_name='activity_completed'),
      'daily_active',count(distinct visitor_id) filter(where event_name='activity_completed' and occurred_at>=date_trunc('day',now(),'America/Santiago')),
      'weekly_active',count(distinct visitor_id) filter(where event_name='activity_completed' and occurred_at>=now()-interval '7 days'),
      'monthly_active',count(distinct visitor_id) filter(where event_name='activity_completed' and occurred_at>=now()-interval '30 days'),
      'returning_visitors',(select count(*) from (select visitor_id from ev group by visitor_id having count(distinct session_id)>1) repeat_visits)
   ) from ev),
   'commerce',(select jsonb_build_object(
      'orders',count(*),'checkout_created',count(*) filter(where checkout_url is not null),
      'approved_online',count(*) filter(where approved_at is not null and payment_method='mercadopago'),
      'approved_gross_clp',coalesce(sum(amount_clp) filter(where approved_at is not null and payment_method='mercadopago'),0),
      'manual_paid',count(*) filter(where status='paid' and amount_clp>0 and payment_method<>'mercadopago'),
      'free_grants',count(*) filter(where status='paid' and amount_clp=0),
      'pending',count(*) filter(where status='pending' and checkout_url is not null),
      'canceled',count(*) filter(where status='canceled'),'failed',count(*) filter(where status='failed'),
      'refunded_orders',count(*) filter(where status='refunded'),'disputed_orders',count(*) filter(where status='disputed'),
      'refund_amount_unknown',count(*) filter(where status='refunded' and refund_amount_clp is null),
      'known_refunds_clp',coalesce(sum(refund_amount_clp) filter(where status='refunded'),0),
      'net_collected_clp',case when count(*) filter(where payment_method='mercadopago' and
         (status='disputed' or (status='refunded' and (refund_amount_clp is null or approved_at is null))))=0
         then coalesce(sum(amount_clp-coalesce(refund_amount_clp,0)) filter(where approved_at is not null and payment_method='mercadopago'),0) end,
      'granted',count(*) filter(where activated_at is not null),
      'delivered',count(*) filter(where delivered_at is not null and activated_at is not null),
      'approved_linked',count(*) filter(where approved_at is not null and visitor_id is not null)
   ) from orders),
   'funnel',(select jsonb_build_object('entered',count(*),'engaged',count(engaged),'clicked',count(clicked),'form_started',count(started),
      'submitted',count(submitted),'checkout',count(checkout),'payment',count(approved_at),
      'entitlement',count(activated_at) filter(where approved_at is not null),
      'delivered',count(delivered_at) filter(where approved_at is not null and activated_at is not null),
      'study',count(studied) filter(where approved_at is not null and activated_at is not null),
      'form_abandoned',count(*) filter(where started < now()-interval '30 minutes' and submitted is null),
      'engaged_seconds',avg(extract(epoch from engaged-entered)),
      'payment_seconds',avg(extract(epoch from approved_at-checkout))) from funnel),
   'abandonment',jsonb_build_object(
     'landing_without_intent',(select count(*) from entries e where e.entered<now()-interval '30 minutes'
       and not exists(select 1 from ev where visitor_id=e.visitor_id and session_id=e.session_id
         and event_name in ('cta_clicked','purchase_form_started','purchase_form_submitted'))
       and not exists(select 1 from orders where visitor_id=e.visitor_id and session_id=e.session_id and checkout_url is not null)),
     'form_without_submission',(select count(distinct session_id) from ev f
       where f.event_name='purchase_form_started' and f.occurred_at<now()-interval '30 minutes'
       and not exists(select 1 from ev s where s.visitor_id=f.visitor_id and s.session_id=f.session_id and s.event_name='purchase_form_submitted' and s.occurred_at>=f.occurred_at)
       and not exists(select 1 from orders o where o.visitor_id=f.visitor_id and o.session_id=f.session_id and o.checkout_url is not null)),
     'account_without_auth',(select count(distinct visitor_id) from ev a
       where a.event_name='account_access_requested' and a.occurred_at<now()-interval '48 hours'
       and not exists(select 1 from ev s where s.visitor_id=a.visitor_id and s.event_name='account_authenticated' and s.occurred_at>=a.occurred_at)),
     'study_without_completion',(select count(distinct session_id) from ev a
       where a.event_name='study_session_started' and a.occurred_at<now()-interval '30 minutes'
       and not exists(select 1 from ev s where s.visitor_id=a.visitor_id and s.session_id=a.session_id
         and s.event_name='study_session_completed' and s.properties->>'activity'=a.properties->>'activity' and s.occurred_at>=a.occurred_at)),
     'inactive_students',(select count(*) from (select visitor_id,max(occurred_at) recent from ev
       where event_name='activity_completed' group by 1 having max(occurred_at)<now()-interval '7 days') inactive)
   ),
   'last_landing_section',(select coalesce(jsonb_agg(to_jsonb(t)), '[]') from (
      select recent.section,count(*) sessions from entries e
      cross join lateral (select s.properties->>'section' section from ev s
        where s.visitor_id=e.visitor_id and s.session_id=e.session_id and s.event_name='section_viewed'
        order by s.occurred_at desc limit 1) recent
      where e.entered<now()-interval '30 minutes' and not exists(
        select 1 from orders o where o.visitor_id=e.visitor_id and o.session_id=e.session_id and o.checkout_url is not null)
      group by 1 order by sessions desc) t),
   'order_campaigns',(select coalesce(jsonb_agg(to_jsonb(t)), '[]') from (
      select attribution->>'utm_source' source,attribution->>'utm_medium' medium,attribution->>'utm_campaign' campaign,
        attribution->>'utm_content' content,attribution->>'utm_term' term,count(*) orders,count(*) filter(where approved_at is not null) approved,
        coalesce(sum(amount_clp) filter(where approved_at is not null and payment_method='mercadopago'),0) gross_clp,
        count(*) filter(where status='refunded') refunded
      from orders group by 1,2,3,4,5 order by orders desc limit 100) t),
   'promotions',(select coalesce(jsonb_agg(to_jsonb(t) order by t.sessions desc,t.approved desc,t.source,t.medium,t.campaign,t.content,t.term), '[]') from (
     select touch->>'utm_source' source,touch->>'utm_medium' medium,touch->>'utm_campaign' campaign,
       touch->>'utm_content' content,touch->>'utm_term' term,
       coalesce(a.visitors,0) visitors,coalesce(a.sessions,0) sessions,coalesce(a.engaged,0) engaged,
       coalesce(a.intent,0) intent,coalesce(s.checkouts,0) checkouts,coalesce(s.approved,0) approved,
       coalesce(a.converted_visitors,0) converted_visitors,coalesce(s.gross_clp,0) gross_clp
     from promotion_traffic a full join promotion_sales s using(touch)
     order by sessions desc,approved desc,source,medium,campaign,content,term limit 100) t),
   'acquisition',(select coalesce(jsonb_agg(to_jsonb(t)), '[]') from (
      select touch.model,touch.value->>'utm_source' source,touch.value->>'utm_medium' medium,touch.value->>'utm_campaign' campaign,
       touch.value->>'utm_content' content,count(*) visitors
      from qualified v cross join lateral (values ('first',v.first_touch),('last',v.last_touch)) touch(model,value)
      group by 1,2,3,4,5 order by visitors desc limit 100) t),
   'events',(select coalesce(jsonb_agg(to_jsonb(t)), '[]') from (
      select source,event_name,coalesce(properties->>'section',properties->>'percent',properties->>'activity',
        properties->>'day',properties->>'device',properties->>'tool',properties->>'path',properties->>'placement',properties->>'reason',route) category,
        count(*) events,count(distinct visitor_id) visitors,round(avg((properties->>'score')::numeric),2) mean_score,
        round(avg(case properties->>'correct' when 'true' then 100 when 'false' then 0 end),2) accuracy,
        count(*) filter(where properties->>'retry'='true') retries
      from ev group by 1,2,3 order by events desc limit 300) t),
   'study_time',(select jsonb_build_object('mean_seconds',avg(seconds),'median_seconds',percentile_cont(0.5) within group (order by seconds)) from study_sessions),
   'retention',(select coalesce(jsonb_agg(to_jsonb(t) order by horizon), '[]') from (
     select horizon,count(*) eligible,count(*) filter(where exists(select 1 from active_days d
       where d.visitor_id=a.visitor_id and d.activity_date=(first_activity at time zone 'America/Santiago')::date+horizon)) returned
     from activity a cross join (values (1),(7),(14),(30)) h(horizon)
     where (first_activity at time zone 'America/Santiago')::date+horizon<(now() at time zone 'America/Santiago')::date group by horizon) t),
   'journey',(select coalesce(jsonb_agg(to_jsonb(t) order by occurred_at desc), '[]') from (
       select occurred_at,source,route,event_name,properties,first_touch,last_touch from ev
       where p_visitor is not null and visitor_id=p_visitor order by occurred_at desc limit 150) t),
   'journey_orders',(select coalesce(jsonb_agg(to_jsonb(t) order by created_at desc), '[]') from (
       select created_at,status,payment_method,approved_at,activated_at,delivered_at,attribution from orders
       where p_visitor is not null and visitor_id=p_visitor order by created_at desc limit 30) t),
   'health',(select jsonb_build_object('latest_event',max(received_at),'events',count(*),
       'average_delay_seconds',avg(extract(epoch from received_at-occurred_at)),
       'duplicates',(select coalesce(sum(duplicates),0) from public.analytics_receipts
         where environment=p_environment and day>=((select since from bounds) at time zone 'America/Santiago')::date)) from raw)
 );
$$;

revoke all on function public.analytics_ingest(jsonb),public.analytics_forget(text,uuid),
 public.analytics_retention(integer),public.analytics_report(text,integer,jsonb,uuid),public.analytics_record_refund(uuid,text,integer) from public,anon,authenticated;
grant execute on function public.analytics_ingest(jsonb),public.analytics_forget(text,uuid),
 public.analytics_retention(integer),public.analytics_report(text,integer,jsonb,uuid),public.analytics_record_refund(uuid,text,integer) to service_role;

do $$
begin
 if to_regprocedure('cron.schedule(text,text,text)') is not null then
   perform cron.schedule('english90-analytics-retention','25 6 * * *','select public.analytics_retention(90)');
 end if;
end $$;

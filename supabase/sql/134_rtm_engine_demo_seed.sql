-- =============================================================================
-- MARBEE — 134 · RTM engine: demo configuration (D-045, spec §11 increment 1e)
--
-- Demo workspace only (00000000-0000-0000-0000-000000000001, production). Skipped when it does not exist.
-- Creates: source INDIGO_WEBSITE (no key — create one in Real-Time → API & Sources; keys are shown once),
-- the 7 brief events, an approved + active Web Push template for each, mapped and active, and the brief's
-- Email / WhatsApp / SMS templates as INACTIVE drafts with INACTIVE mappings: those channels cannot send yet,
-- so the demo never pretends they did.
-- Re-runnable: only inserts what is missing; never overwrites edits.
-- Rollback (demo workspace only):
--   DELETE FROM public.rtm_event_types WHERE tenant_id = '00000000-0000-0000-0000-000000000001' AND environment = 'production'
--     AND event_name IN ('FLIGHT_BOOKING_CONFIRMED','FLIGHT_CANCELLED','PAYMENT_SUCCESS','PAYMENT_FAILED','CHECKIN_COMPLETED','CART_ABANDONED','HOTEL_BOOKING_CONFIRMED');
--   UPDATE public.rtm_delivery_templates SET approved_version_id = NULL WHERE tenant_id = '00000000-0000-0000-0000-000000000001' AND description LIKE 'Demo:%';
--   DELETE FROM public.rtm_delivery_templates WHERE tenant_id = '00000000-0000-0000-0000-000000000001' AND description LIKE 'Demo:%';
--   DELETE FROM public.rtm_sources WHERE tenant_id = '00000000-0000-0000-0000-000000000001' AND code = 'INDIGO_WEBSITE';
-- =============================================================================

DO $seed$
DECLARE
  T CONSTANT UUID := '00000000-0000-0000-0000-000000000001';
  ENV CONSTANT TEXT := 'production';
  ev JSONB; tp JSONB; v_et UUID; v_tpl UUID; v_ver UUID;
  events JSONB := $j$[
    {"name":"FLIGHT_BOOKING_CONFIRMED","display":"Flight booking confirmed","category":"booking",
     "desc":"A customer completed a flight booking.",
     "schema":[{"path":"customerName","type":"string","required":true,"pii":true,"example":"Rahul"},
               {"path":"email","type":"email","required":false,"pii":true,"example":"rahul@example.com"},
               {"path":"mobile","type":"phone","required":false,"pii":true,"example":"9876543210"},
               {"path":"bookingReference","type":"string","required":true,"example":"PNR123456"},
               {"path":"flightNumber","type":"string","required":true,"example":"6E203"},
               {"path":"origin","type":"string","required":true,"example":"DEL"},
               {"path":"destination","type":"string","required":true,"example":"BOM"},
               {"path":"departureDate","type":"date","required":true,"example":"2026-12-15"},
               {"path":"departureTime","type":"time","required":true,"example":"08:30"}],
     "push":{"title":"Booking confirmed: {{flightNumber}} {{origin}} → {{destination}}",
             "body":"Hi {{customerName | default:\"there\"}}, your PNR is {{bookingReference}}. Departs {{departureDate | date:\"ddd, D MMM\"}} at {{departureTime | time:\"h:mm A\"}}.",
             "click_url":"https://www.example.com/manage-booking?pnr={{bookingReference}}",
             "actions":[{"title":"Manage booking","url":"https://www.example.com/manage-booking?pnr={{bookingReference}}"}]},
     "other":{"channel":"email","name":"Flight Booking Confirmation (Email)",
              "content":{"subject":"Booking confirmed — {{flightNumber}} on {{departureDate | date:\"D MMM\"}}","preheader":"PNR {{bookingReference}}",
                         "html":"<p>Hi {{customerName}},</p><p>Your flight {{flightNumber}} from {{origin}} to {{destination}} on {{departureDate | date:\"dddd, D MMMM YYYY\"}} at {{departureTime | time:\"h:mm A\"}} is confirmed. PNR: <b>{{bookingReference}}</b>.</p>","text":""}}},
    {"name":"FLIGHT_CANCELLED","display":"Flight cancelled","category":"booking","desc":"An airline cancelled a booked flight.",
     "schema":[{"path":"customerName","type":"string","required":true,"pii":true,"example":"Rahul"},
               {"path":"bookingReference","type":"string","required":true,"example":"PNR123456"},
               {"path":"flightNumber","type":"string","required":true,"example":"6E203"},
               {"path":"departureDate","type":"date","required":true,"example":"2026-12-15"},
               {"path":"refundAmount","type":"number","required":false,"example":5400}],
     "push":{"title":"Flight {{flightNumber}} on {{departureDate | date:\"D MMM\"}} is cancelled",
             "body":"Sorry{{#if customerName}}, {{customerName}}{{/if}}. {{#if refundAmount}}A refund of {{refundAmount | currency:\"INR\"}} is on its way.{{else}}Choose a new flight or a refund.{{/if}}",
             "click_url":"https://www.example.com/manage-booking?pnr={{bookingReference}}","actions":[]},
     "other":{"channel":"whatsapp","name":"Flight Cancellation Alert (WhatsApp)",
              "content":{"template_name":"flight_cancelled","language":"en","variables":["{{customerName}}","{{flightNumber}}","{{bookingReference}}"]}}},
    {"name":"PAYMENT_SUCCESS","display":"Payment successful","category":"payment","desc":"A payment was captured.",
     "schema":[{"path":"amount","type":"number","required":true,"example":4599.5},{"path":"currency","type":"string","required":false,"example":"INR"},
               {"path":"paymentId","type":"string","required":true,"example":"PAY_77812"},{"path":"customerName","type":"string","required":false,"pii":true,"example":"Rahul"}],
     "push":{"title":"Payment received: {{amount | currency:\"INR\"}}","body":"Thanks{{#if customerName}}, {{customerName}}{{/if}}! Reference {{paymentId}}.",
             "click_url":"https://www.example.com/payments/{{paymentId}}","actions":[]},
     "other":{"channel":"sms","name":"Payment Success Notification (SMS)",
              "content":{"body":"Payment of {{amount | currency:\"INR\"}} received. Ref {{paymentId}}.","dlt_template_id":""}}},
    {"name":"PAYMENT_FAILED","display":"Payment failed","category":"payment","desc":"A payment attempt failed.",
     "schema":[{"path":"amount","type":"number","required":true,"example":4599.5},{"path":"paymentId","type":"string","required":true,"example":"PAY_77813"},
               {"path":"retryUrl","type":"url","required":true,"example":"https://www.example.com/pay/PAY_77813"}],
     "push":{"title":"Payment of {{amount | currency:\"INR\"}} did not go through","body":"No money was taken. Tap to try again.",
             "click_url":"{{retryUrl}}","actions":[{"title":"Try again","url":"{{retryUrl}}"}]}},
    {"name":"CHECKIN_COMPLETED","display":"Check-in completed","category":"booking","desc":"Web check-in done; boarding pass ready.",
     "schema":[{"path":"customerName","type":"string","required":true,"pii":true,"example":"Rahul"},{"path":"flightNumber","type":"string","required":true,"example":"6E203"},
               {"path":"seatNumber","type":"string","required":false,"example":"12A"},{"path":"boardingPassUrl","type":"url","required":true,"example":"https://www.example.com/bp/PNR123456"}],
     "push":{"title":"You're checked in for {{flightNumber}}","body":"{{#if seatNumber}}Seat {{seatNumber}}. {{/if}}Your boarding pass is ready, {{customerName}}.",
             "click_url":"{{boardingPassUrl}}","actions":[{"title":"Boarding pass","url":"{{boardingPassUrl}}"}]},
     "other":{"channel":"email","name":"Check-in Confirmation (Email)",
              "content":{"subject":"Checked in: {{flightNumber}}","preheader":"","html":"<p>Hi {{customerName}}, your boarding pass: {{boardingPassUrl}}</p>","text":""}}},
    {"name":"CART_ABANDONED","display":"Cart abandoned","category":"commerce","desc":"A customer left items in the cart.",
     "schema":[{"path":"customerName","type":"string","required":false,"pii":true,"example":"Rahul"},{"path":"itemCount","type":"integer","required":true,"example":2},
               {"path":"cartValue","type":"number","required":true,"example":7999},{"path":"cartUrl","type":"url","required":true,"example":"https://www.example.com/cart"}],
     "push":{"title":"You left {{itemCount}} item{{#if itemCount > 1}}s{{/if}} in your cart","body":"{{cartValue | currency:\"INR\"}} waiting for you, {{customerName | default:\"friend\"}}.",
             "click_url":"{{cartUrl}}","actions":[]},
     "category_tpl":"marketing",
     "other":{"channel":"whatsapp","name":"Cart Abandonment Reminder (WhatsApp)",
              "content":{"template_name":"cart_reminder","language":"en","variables":["{{customerName | default:\"there\"}}","{{cartUrl}}"]}}},
    {"name":"HOTEL_BOOKING_CONFIRMED","display":"Hotel booking confirmed","category":"booking","desc":"A hotel stay was booked.",
     "schema":[{"path":"customerName","type":"string","required":true,"pii":true,"example":"Rahul"},{"path":"hotel.name","type":"string","required":true,"example":"Sea View Resort"},
               {"path":"checkIn","type":"date","required":true,"example":"2026-12-20"},{"path":"nights","type":"integer","required":true,"example":3},
               {"path":"confirmationNo","type":"string","required":true,"example":"HTL-55102"}],
     "push":{"title":"{{hotel.name}} is booked","body":"{{nights}} night{{#if nights > 1}}s{{/if}} from {{checkIn | date:\"ddd, D MMM\"}}. Confirmation {{confirmationNo}}.",
             "click_url":"https://www.example.com/stays/{{confirmationNo}}","actions":[]}}
  ]$j$;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = T) THEN
    RAISE NOTICE '134: demo workspace not found — demo RTM configuration skipped.';
    RETURN;
  END IF;

  INSERT INTO public.rtm_sources (tenant_id, environment, code, name, description)
  VALUES (T, ENV, 'INDIGO_WEBSITE', 'Airline website (demo)', 'Demo source for the RTM engine walkthrough.')
  ON CONFLICT (tenant_id, environment, code) DO NOTHING;

  FOR ev IN SELECT * FROM jsonb_array_elements(events) LOOP
    INSERT INTO public.rtm_event_types (tenant_id, environment, event_name, display_name, description, category, payload_schema, supported_channels)
    VALUES (T, ENV, ev->>'name', ev->>'display', ev->>'desc', ev->>'category', ev->'schema',
            CASE WHEN ev ? 'other' THEN ARRAY['web_push', ev #>> '{other,channel}'] ELSE ARRAY['web_push'] END)
    ON CONFLICT (tenant_id, environment, event_name) DO NOTHING;
    SELECT id INTO v_et FROM public.rtm_event_types WHERE tenant_id = T AND environment = ENV AND event_name = ev->>'name';

    -- Web Push template: approved v1, active, mapped.
    IF NOT EXISTS (SELECT 1 FROM public.rtm_delivery_templates WHERE tenant_id = T AND environment = ENV
                   AND lower(name) = lower((ev->>'display') || ' (Web Push)')) THEN
      INSERT INTO public.rtm_delivery_templates (tenant_id, environment, name, description, channel, category, status, latest_version)
      VALUES (T, ENV, (ev->>'display') || ' (Web Push)', 'Demo: Web Push for ' || (ev->>'name'), 'web_push',
              coalesce(ev->>'category_tpl', 'transactional'), 'inactive', 1)
      RETURNING id INTO v_tpl;
      INSERT INTO public.rtm_template_versions (tenant_id, template_id, version, content, settings, approval_status,
        change_note, submitted_at, reviewed_at, review_note)
      VALUES (T, v_tpl, 1, ev->'push', '{"timezone":"Asia/Kolkata","locale":"en-IN"}'::JSONB, 'approved',
        'Demo seed', NOW(), NOW(), 'Approved by the demo seed')
      RETURNING id INTO v_ver;
      UPDATE public.rtm_delivery_templates SET approved_version_id = v_ver, status = 'active' WHERE id = v_tpl;
      INSERT INTO public.rtm_event_mappings (tenant_id, environment, event_type_id, template_id, priority, status)
      VALUES (T, ENV, v_et, v_tpl, 10, 'active') ON CONFLICT (event_type_id, template_id) DO NOTHING;
    END IF;

    -- The brief's other-channel template: draft, inactive, mapping inactive (channel not live yet).
    IF ev ? 'other' AND NOT EXISTS (SELECT 1 FROM public.rtm_delivery_templates WHERE tenant_id = T AND environment = ENV
                                    AND lower(name) = lower(ev #>> '{other,name}')) THEN
      INSERT INTO public.rtm_delivery_templates (tenant_id, environment, name, description, channel, category, status, latest_version)
      VALUES (T, ENV, ev #>> '{other,name}', 'Demo: ' || (ev #>> '{other,channel}') || ' for ' || (ev->>'name') || ' — channel not live yet',
              ev #>> '{other,channel}', coalesce(ev->>'category_tpl', 'transactional'), 'inactive', 1)
      RETURNING id INTO v_tpl;
      INSERT INTO public.rtm_template_versions (tenant_id, template_id, version, content, settings, approval_status, change_note)
      VALUES (T, v_tpl, 1, ev #> '{other,content}', '{"timezone":"Asia/Kolkata","locale":"en-IN"}'::JSONB, 'draft', 'Demo seed');
      INSERT INTO public.rtm_event_mappings (tenant_id, environment, event_type_id, template_id, priority, status)
      VALUES (T, ENV, v_et, v_tpl, 20, 'inactive') ON CONFLICT (event_type_id, template_id) DO NOTHING;
    END IF;
  END LOOP;
END
$seed$;

# Using the decision engine in journeys and other server code (2026-12-23)

For the journeys session, and for anyone who sends messages from the server. The engine is SQL 202; nothing here needs a new service.

## 1. One customer (a journey step)

```sql
SELECT public.decide_action(
  p_tenant_id   => <workspace of the journey run, never from a request>,
  p_environment => 'production',
  p_policy      => 'bring-customers-back',       -- slug of a live policy; NULL for one fixed offer
  p_customer_id => <customer>,
  p_context     => '{"channel": "web_push", "only_offers": true}',
  p_request_key => 'journey:<journey id>:<enrolment id>:<step id>:<visit number>'
);
```

- **Request key:** the same key always gives the same answer and the same code, so a retry is safe. Use a new key only when the
  customer really passes the step again.
- **One fixed offer:** `p_policy => NULL` and `"offer_id": "<id>"` in the context. The offer's rules, limits and dates still apply.
- **Test run:** `p_preview => TRUE`, no key. Nothing is reserved, no code is given.
- Call it as the server (service role). Many customers at once: `decide_actions(…, p_customer_ids, …)`, at most 5,000 in SQL and
  500 to 1,000 through the API.

| Context | Meaning |
|---|---|
| `channel` | email, sms, whatsapp, rcs, web_push. Consent is checked for it. An unknown name is an error. Left out: the best reachable channel is suggested |
| `only_offers` | true: no loyalty reminders, only an offer or nothing |
| `cart_value` | Cart now, for offers with a minimum order. Left out = unknown, the offer stays possible |
| `placement` | Only offers for this place |
| `offer_id` | One fixed offer |
| `send_at` | Planned time, so an offer that has ended by then is not chosen |

## 2. The answer

`decision_id`, `action` (offer, voucher, points_bonus, tier_nudge, expiry_nudge, none), `offer_id`, `offer_name`, `offer_text`
("10% off"), `offer_value`, `voucher_code`, `voucher_expires_at`, `channel`, `reason`, `reason_text` (plain English), `is_control`.

Suggested branches for a journey step: **Offer** (`offer_id` is set), **No offer**, **Control group** (`is_control`). Customers in the
control group must get **no offer from another source** in that step, or the comparison is worthless.

## 3. Afterwards

| When | Call |
|---|---|
| The message is queued | `decision_message_link(tenant, environment, '[{"message_id": "…", "decision_id": "…"}]')`. Shown and clicked then follow by themselves from `engagement_log`, every 10 minutes |
| The message will not go out | `decision_release(tenant, environment, ARRAY[decision_id])`: budget and code go back |
| Nothing was sent at all | `decision_release(tenant, environment, NULL, '<request key>')`: it never counts in the results |
| Shown in an app or on a page | `decision_track(tenant, environment, decision_id, 'shown' or 'clicked')` |

Check `status` when you repeat a key: after a release the same key answers `released` or `void`, without a code.

With one fixed offer that is refused, `reason` is `no_options`; the exact rule is in the decision log (`decisions_list`, `others`).

Without any of these the reservation ends by itself after 14 days (`reserve_days` of the policy); a personal code holds it until the code ends. Orders, codes used, points and
learning need no call.

## 4. In the text

`{{offer_text}}`, `{{offer_name}}`, `{{voucher_code}}`. Do not send a text whose code is empty: a customer can get an offer without a code.
Take the No offer branch, or use a text without a code. Broadcasts do this check themselves (SQL 204).

## 5. Errors

An unknown or paused policy, or a missing key, raises an error: stop the step and show the text. "No offer" is **not** an error.

## 6. What sends today

Only Web Push. For Email, SMS, WhatsApp and RCS the engine can choose and fill in drafts; nothing leaves Marbee.

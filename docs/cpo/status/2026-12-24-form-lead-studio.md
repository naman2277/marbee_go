# Status: Form Studio and Lead Studio (2026-12-24)

Ready for the check on dev. Nothing was run on a live project. Branch `claude/form-lead-studio-e8e377`.

**Done:** public forms go through one checked server function; captcha works; uploads, consent, limits, retries, person export and deletion; new Leads module; rebuilt screens, phone layout. Plan: `specs/2026-12-form-lead-studio.md`. Tests: `specs/2026-12-form-lead-test-report.md`. Decisions D-091 to D-098.

## Steps for the founder, in this order

1. Supabase, SQL Editor: paste and run `supabase/sql/210_form_studio.sql`.
2. The same with `supabase/sql/211_leads.sql`.
3. Supabase, Edge Functions, `form-submit`: replace the code with `supabase/web-deploy/form-submit.ts` and deploy. "Verify JWT" must be **off** for this function (visitors have no login).
4. Put the new app version live (merge). Between step 3 and step 4 the old public form pages cannot send, so do both right after each other.
5. Open one of your forms in a private window and send a test response. It must appear under Responses.
6. Only when step 5 works: run `supabase/sql/212_form_public_access_closed.sql`. The result must say `false` twice.
7. Supabase, Edge Functions: delete `form-ai`. The new app does not use it, and it answers people without a login (D-095).
8. Consent box (D-097): run `supabase/sql/213_form_consent_box.sql`, then deploy `form-submit` again from `supabase/web-deploy/form-submit.ts` ("Verify JWT" stays off). In a form: Settings, Consent and lists: fill in brand name and privacy policy. The box then shows on **every** live form that asks for an email or phone number; switch it off per form where it is not wanted.

**Optional, for a form that is attacked (free):** make a Cloudflare account, open Turnstile, add your website. In Marbee: Settings, API, Encryption and variables: save the *secret key* as a secret. In the form: Settings, Protection: choose Turnstile, paste the *site key*, choose the secret. Without it every form is still protected by the check that Marbee makes itself.

## Live checklist

- [ ] A normal form and a pasted HTML form both send from a phone
- [ ] A wrong answer to the captcha question is refused, the right one is accepted
- [ ] A response shows in Responses, as a lead and on the customer
- [ ] A file can be sent and opened from the response
- [ ] A consent box is empty at first; the ticked text shows on the response
- [ ] Tick the box above the button: the customer shows the channels, the service and the audience
- [ ] Build, HTML: edit the code of a test form, publish it, send it from a phone (D-098)
- [ ] A form taken offline says that it is closed
- [ ] A journey that starts with the form gets the person
- [ ] Each form that collects personal data has a privacy notice link (Settings) and a retention time

## Rollback

1. Run the commented `--ROLLBACK` lines of 212 (without the first word). This opens the old access again.
2. Put back the earlier version of the app and of `form-submit`.
3. Only if wanted: the `--ROLLBACK` lines of 211, then 210. Responses stay; leads, file records and the consent copy on each response are lost.

## Limits

- Email, SMS, WhatsApp and RCS are not connected, so automatic replies and team emails are not sent. The settings say so. Team notices show inside Marbee.
- Not tested here: the real Supabase gateway, storage and scheduled jobs; real Turnstile, hCaptcha or reCAPTCHA; real phones and screen readers; many visitors at once.
- Files are not checked for viruses. Lead stages are fixed.
- Encrypted answers: email, phone, first name and matched answers are also saved uncoded on the customer profile. The settings say so.
- A customer whose phone was saved with spaces before this change is not found by phone.

**Costs:** none new. **Next:** check on dev by the CTO session.

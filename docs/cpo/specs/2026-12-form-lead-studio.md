# Form Studio and Lead Studio: inventory, gaps and plan (2026-12-24)

Verdict: **APPROVE** (founder request of 2026-12-24). Everything under "state" was checked in the code at commit 3215238, before any change.

States: **works** · **broken** · **looks only** (a setting or text exists, nothing behind it).

## 1. Why the captcha failed (reproduced on the founder's own form, nothing was saved)

The form is a pasted HTML form with the captcha switched on. Clicking its button with an empty captcha showed "Thank You! Your feedback has been submitted" **and** "Incorrect answer" together. No request was sent and the form had disappeared, so it could not be tried again.

1. The captcha sits outside and below the pasted form (its button is at about 1005 px, the captcha at 1223 px) and is checked only after the form's own script has already said thanks.
2. There were two captcha settings that did not know each other. The switch in the builder was checked **only in the browser**, so a robot could skip it. The one in Settings was checked **only on the server**, but the page never asked for a question and never sent an answer, so it refused every visitor.
3. "Smart Human Verification" was only a checkbox. It checked nothing.
4. The signed question contained its own answer in readable form, and the function stopped when the key `FORM_CHALLENGE_SECRET` was missing.
5. The hidden trap field and the fill time were never sent by the page.

## 2. Inventory: Form Studio

| Feature or setting | State before | After this change |
|---|---|---|
| 16 field types: text, email, phone, link, number, long text, dropdown, multiple choice, checkbox group, checkbox, consent, star rating, date, hidden, heading, divider | works in the browser; the server checked only "required" | same types, every rule checked again on the server; plus **file upload** and **page break** |
| Required, min/max length, min/max value, pattern with own error text | browser only | browser and server use the same code |
| Conditional visibility (5 operators) | browser only; a hidden required field made the server refuse the form | server follows it; answers of hidden fields are not stored |
| Help text, placeholder, default value, half/full width | default only for hidden fields | works for all fields |
| Drag to reorder, layers, duplicate, delete, undo/redo | works; undo leaves out the design | kept |
| Change of a label also changed the field key | broken: conditions, mapping and old answers lost their link | the key stays; changing it also updates conditions, mapping, encryption |
| Design: preset, corner style, card style, banner (upload, generate) | works | kept |
| Preview per device, zoom | works; **a test from preview saved real customers** | preview checks everything and saves nothing |
| Build modes: template, builder, HTML, AI | works | kept; pasted HTML runs shut off from the app |
| Pasted HTML could read the signed-in user's session | broken (security) | fixed: no access to the app's page or storage |
| Captcha: math, "smart", Turnstile, hCaptcha, reCAPTCHA v3, proof of work | broken, see 1 | one setting, checked on the server |
| Show captcha "only when suspicious" | looks only | works |
| Trap field, minimum and maximum fill time, single-use token | looks only (never sent) | works, measured by the server |
| Limits per hour and per day, duplicate window, blocked IPs, disposable emails | works, but the visitor could fake the IP and two quick clicks saved twice | trusted IP, stored only as a code; safe against double click |
| Allowed websites | broken: refused every embedded form | works for browsers |
| Blocked countries | looks only, no screen | removed from the types; needs a paid or slow lookup |
| Input cleaning, unknown answers dropped, size limit, attack patterns | works for plain text only | also for lists |
| Open/close dates | works; the screen shifted the time | shows local time |
| Accepting responses, closed message | works | kept |
| Maximum number of responses, one response per person | looks only | works, safe under load |
| Require sign-in | looks only | works: members of the workspace only |
| Progress bar, save and resume, warn before leaving | looks only | works (multi-step) |
| Redirect after sending | broken on the public page | works; only http(s) addresses |
| Success, error and closed messages, button label | works | kept |
| Email to the team, automatic reply | looks only | kept and marked "Not sending yet: email is not connected". In-app notification works |
| Encryption of answers | works on save; the responses list showed the coded text | opens on demand with the right permission |
| Delete after N days, "remove IP and browser" | looks only | nightly job; IP is never stored with a response |
| Mapping to customer or own schema table, transforms, match key | works; **an unknown visitor could overwrite a known customer** | only empty, non-contact details are filled; differences stay on the lead |
| Pipeline trigger, journey "Form Lead" | works | kept; a failed step is retried |
| Audience or journey from a form event | missing | event `form_submitted` on the customer |
| Consent field | stored as true/false | purpose, channel, wording, version, time and source in the consent ledger; never pre-ticked |
| Embed: iframe, popup, floating button, link | works; "QR code" was only a title | QR code added |
| List: search, filters, grid/table, bulk delete, counts | counts wrong above 1,000; labels not true | counted in the database, true labels, all states |
| Responses: search, CSV | first 1,000 only; a formula in an answer could run in Excel | paged in the database; safe CSV |
| Landing page form block, Customer 360 forms tab, platform console counts | works | kept |
| Old, unreachable screens (CreateFormModal, FormBuilderWorkspace, old FormStudio, FormSettingsPanel…) | not used | left alone (listed as debt) |

**Who can read what, before:** anyone with the public key could list **every** published form of **every** workspace with all its settings (email addresses for notices, blocked IPs, secret names) and add rows to the responses table without any check.

## 3. Inventory: Lead Studio

There was **no** lead module: no table, list, board, stage, owner, note or score. "Leads" was only a word on the forms page. Chatbots have their own `lead_status`, which stays as it is.

New: leads with stages (New, Contacted, Qualified, Proposal, Won, Lost), owner, notes, timeline, open score with its reasons, search, filters, list, board, detail, bulk change, CSV export, link to customer.

## 4. How a submission travels

`visitor → form-submit function → one database call → response + customer + lead + event + consent + notice → pipeline and journey`

- The page gets the form only from the function: published, active workspace, and only what a visitor needs.
- The link or body only **finds** the form. Workspace and environment come from the stored form.
- Each opened form gets a signed token. One token = at most one response, so a double click or retry gives back the same response.
- The response is always kept. Customer, lead, event, consent and notice are separate steps; one that fails is noted on the response and tried again (5 times, longer waits each time).
- Unsubscribed people stay unsubscribed: a tick in a form anyone can fill in is recorded, not applied.

## 5. Decisions

- **D-091** Forms are read and sent only through the function; direct public access to both tables is closed.
- **D-092** Captcha: math or invisible proof of work need no account; Cloudflare Turnstile is the recommended free service. If its keys are missing or wrong, or the service is down, the **server** switches to proof of work, so forms keep working. A visitor's browser can never ask for the easier check.
- **D-093** A form never overwrites a known person. One open lead per person.
- **D-094** Leads use fixed stages in v1, permissions `customers.read` / `customers.write`.

## 6. SQL and rollback

| Script | What |
|---|---|
| 210 | columns, files, retry list, save function, counts, paging, retention, person export and erase |
| 211 | leads |
| 212 | closes the old public access. Run **last**, after the function and the app |
| 213 | consent box, brand and policy, subscriptions, audiences (D-097). After 211; again if 210 is run again |

Rollback: `212` has the old access as commented lines. 210 and 211 only add; dropping their objects (listed at the bottom of each) loses leads, consents and file records, never the original responses.

## 7. Limits that remain

- Emails (team notice, automatic reply), SMS, WhatsApp are not connected in Marbee.
- The math question stops simple robots only. Use Turnstile for a form that is attacked.
- "Allowed websites" stops other sites from embedding a form in a browser; a script can pretend.
- Uploaded files are checked for type and size, not for viruses.
- Lead stages cannot be renamed yet.
- Encrypted answers: email, phone, first name and matched answers are also saved uncoded on the customer (the settings say so).
- When the customer step fails on a form that encrypts the email, somebody has to add that customer by hand; the response says so.
- Rows in own tables made before this version are not linked to a response, so export and deletion of a person cannot find them.

Test results: `2026-12-form-lead-test-report.md`. Steps for going live and rollback: `../status/2026-12-24-form-lead-studio.md`.

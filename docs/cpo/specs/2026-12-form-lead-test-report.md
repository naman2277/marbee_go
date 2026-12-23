# Form Studio and Lead Studio: independent test (2026-12-24)

**What.** 91 cases against the real form function and the real database scripts (01 to 212) in a local test database, and 18 cases in the browser on the local copy of the app. All data is made up; nothing live was touched, no network was used.
Run again with `node supabase/tests/functions/form-cases.test.mjs` (about 15 seconds).

**Result.** Function and database: 85 passed, 6 failed. Browser: 15 passed, 3 not run.

**Good to know.** The code changed while it was tested. The first run was on commit 0da1799; the results below are from the last run, on commit ae3065d. The local app was started before those changes and kept the older function and SQL in memory, so the browser cases show the new screens with the older server part. F-18 (a clumsy format rule could block the server; 4.4 seconds for 26 characters, doubling with each more) failed in the first run and passes now.

**Not tested here.** The real Supabase project (gateway, storage rules, scheduled jobs, IP address header), real Turnstile, hCaptcha and reCAPTCHA, a real screen reader, real phones and other browsers, sending email (not connected), many visitors at the same time on a real server, deleting from the app (the running local copy has the older SQL).

## After the fixes (written by the builder, not by the tester)

All seven defects are fixed. The same 91 cases were run again, unchanged by the builder: **91 passed, 0 failed.** The table below keeps what the tester saw first.

1. A phone number is now saved in one way (digits, with + when given), so spaces and dashes make no second person. A customer whose number was saved with spaces **before** this change is still not found by phone.
2. The step stays "failed" on the response with the reason. Marbee does not keep encrypted answers in plain text for a later try, so somebody has to add that customer by hand.
3. A file counts only for the question it was chosen for.
4. Reopening is refused with "This person already has an open lead".
5. Addresses with hidden control characters are not followed.
6. Such a key is now only a key.
7. The visitor reads "At most 2 files. Please choose again." (no automatic case).

## Defects

| No. | Severity | What | Case |
|---|---|---|---|
| 1 | High | The same phone written in two ways makes two customers and two leads | F-56 |
| 2 | Medium | When saving the customer fails on a form that encrypts the email, the customer is lost and the response says "done" | F-87 |
| 3 | Medium | A file of one question is accepted for another question with stricter types, also for a required one | F-48 |
| 4 | Medium | Reopening a lost lead gives one person two open leads | F-77 |
| 5 | Low | The redirect check lets `/<tab>/other-site` through | F-57 |
| 6 | Low | A `__proto__` key in the answers makes a hidden question count as shown | F-21 |
| 7 | Low | Choosing more files than allowed drops the rest without a word (read in the code, not run) | none |

1. **Phone.** Steps: a form with a phone question; send `+91 98111-22233`, then `+919811122233`. Expected one customer and one open lead; got two of each. Cause: a new customer is saved with the phone as typed (`supabase/functions/_shared/form-rules.ts`, `destinations`, `put('mobile', ...)`; insert in `supabase/sql/210_form_studio.sql`, `form__customer`), while the search compares digits only with the stored text (`supabase/sql/180_merged_profiles_found.sql:68`). `lead__from_form` in `supabase/sql/211_leads.sql` compares `x.phone = v_phone` as text too. "One response per person" compares digits, so it is not affected (read in the code).
2. **Encrypted email.** Steps: encrypt the email question, let the insert of the customer fail once, run `form_retry_failed()`. Expected: customer made, or the step still "failed". Got `failed: {}`, state "none", no customer, event or consent, and the retry is deleted. Cause: `supabase/sql/210_form_studio.sql:480` takes the encrypted details out of the retry (right), and the retry then finds nobody and calls the step done. The own table step is dropped in the same place in the same way (read in the code, not run).
3. **Files.** Steps: a form with a required picture question and a second one for spreadsheets; upload a CSV to the second, send its id as the answer of the first. Expected refused; got saved, with an id instead of a file name in the picture answer. Cause: `supabase/sql/210_form_studio.sql:454` checks the form, not the `field_name`.
4. **Two open leads.** Steps: send a form, mark the lead Lost, send again (new lead, right), move the old one back to New. Expected refused or joined (D-093: one open lead per person); got two. Cause: `supabase/sql/211_leads.sql:222`, `leads_update` does not look for another open lead.
5. **Redirect.** Steps: redirect address `/`, a tab character, `/evil.test`. Expected no redirect; got it back unchanged, and browsers remove the tab and open `//evil.test`. Only the author of the form can set it. Cause: `supabase/functions/_shared/form-rules.ts:234`.
6. **`__proto__`.** Steps: send `{"which":"smuggled","__proto__":{"city":"Other"}}` to a form where "which" shows only for city Other. Expected "which" dropped; got it stored without a city. Touches only the sender's own response. Cause: `supabase/functions/_shared/form-rules.ts:45` (`seen[k] = v` on a plain object).
7. **Too many files.** `apps/web/src/components/forms/FormInput.tsx:90` cuts the list to the free places without telling the visitor.

## Cases

| Case | What | Expected | Got | Result |
|---|---|---|---|---|
| F-01 | text: kept as typed, Hindi and emoji too; a list or an object is refused | stored / refused | as expected | PASS |
| F-02 | email: normal, plus sign and dots pass; broken ones are refused | stored / refused | as expected | PASS |
| F-03 | phone: +91, spaces and dashes pass; letters, too short, too long are refused | stored / refused | as expected | PASS |
| F-04 | web address: with and without https pass; javascript:, ftp: and words are refused | stored / refused | as expected | PASS |
| F-05 | number: whole, decimal, zero and negative stored as numbers; text and "Infinity" refused | stored / refused | as expected | PASS |
| F-06 | number limits: 18 and 120 pass; 17 and 121 refused | edges inside, others refused | as expected | PASS |
| F-07 | date: a real day passes; 30 February, other notations and words are refused | stored / refused | as expected | PASS |
| F-08 | long text: line breaks stay; over 5,000 characters is refused | stored / refused | as expected | PASS |
| F-09 | dropdown and multiple choice: only choices of the list | stored / refused | as expected | PASS |
| F-10 | checkbox group: several choices, repeats once; a choice outside the list is refused | stored / refused | as expected | PASS |
| F-11 | checkbox: ticked is true, not ticked is false; required and not ticked is refused | true / false / refused | as expected | PASS |
| F-12 | rating: 1 to 5 pass; 0, 6 and 3.5 refused; a 10 star question takes 10 | stored / refused | as expected | PASS |
| F-13 | hidden field (utm_source): stored, tags removed | "insta" | as expected | PASS |
| F-14 | heading, divider and page break are never answers | only the real answer is stored | as expected | PASS |
| F-15 | required: missing, empty and only spaces are refused, with the name of the field | 422 for all, field named | as expected | PASS |
| F-16 | length: 3 to 5 characters | 3 and 5 pass, 2 and 6 refused | as expected | PASS |
| F-17 | pattern with its own error text | PAN passes; wrong one gives the text of the author | as expected | PASS |
| F-18 | a clumsy pattern cannot hang the server | an answer within 1 second | as expected | PASS |
| F-19 | conditional question: asked when it shows, not asked when hidden | 422 then 200 | as expected | PASS |
| F-20 | answers of hidden questions are not stored, also one level deeper | only email and city | as expected | PASS |
| F-21 | a "__proto__" key in the answers cannot make a hidden question count as shown | which not stored | stored: the smuggled answer | FAIL, fixed, now PASS |
| F-22 | form with three pages: sent whole, every page is checked | missing answer on page 1 refused; complete one saved | as expected | PASS |
| F-23 | math question: right answer passes, answer is not readable in the token | 200 | as expected | PASS |
| F-24 | math question: wrong or missing answer refused, a new check comes with it | 428 with a new challenge | as expected | PASS |
| F-25 | math question: expired, used twice and from another form are refused | captcha_expired, captcha_used, captcha_wrong | as expected | PASS |
| F-26 | invisible check: right answer passes, answer is not readable in the token | 200 | as expected | PASS |
| F-27 | invisible check: wrong or missing answer refused, a new check comes with it | 428 with a new challenge | as expected | PASS |
| F-28 | invisible check: expired, used twice and from another form are refused | captcha_expired, captcha_used, captcha_wrong | as expected | PASS |
| F-29 | a wrong answer uses the question up: no second guess on it | captcha_used or a refusal | as expected | PASS |
| F-30 | Turnstile accepted: secret and answer go to Cloudflare only, secret never to the page | 200 | as expected | PASS |
| F-31 | Turnstile refused and expired: clear codes, nothing saved | captcha_wrong, captcha_expired, 0 rows | as expected | PASS |
| F-32 | Turnstile down (500 or no connection): the server switches to its own check and the form works | captcha_down, proof_of_work, 200 | as expected | PASS |
| F-33 | Turnstile with a wrong secret: the form still works, still guarded | captcha_setup, proof_of_work, 200 | as expected | PASS |
| F-34 | Turnstile without keys: the page gets the invisible check at once | proof_of_work, then 200 | as expected | PASS |
| F-35 | a visitor cannot swap a working Turnstile for an easier check | refused | as expected | PASS |
| F-36 | consent given: text, version, time and both channels kept; channels switched on | 2 ledger lines, email and sms on, whatsapp off | as expected | PASS |
| F-37 | consent not given: nothing switched on, no ledger line, the "no" is on the response | all off | as expected | PASS |
| F-38 | consent is never ticked by default, even when the author puts a default value | not given | as expected | PASS |
| F-39 | consent typed with somebody else's phone does not switch on SMS for the known number | sms stays off | as expected | PASS |
| F-40 | required consent not ticked: refused | 422 | as expected | PASS |
| F-41 | somebody who unsubscribed stays unsubscribed after a tick in a form | email stays off, sms on, line says applied = false | as expected | PASS |
| F-42 | upload and send a picture: private address, name on the response | 200; file in the folder of the workspace | as expected | PASS |
| F-43 | disguised and unwanted types refused (exe as png, html as pdf, svg, double ending) | 415 for each | as expected | PASS |
| F-44 | too large and empty files refused | 413 and 400 | as expected | PASS |
| F-45 | more files than allowed refused when sending | 422 | as expected | PASS |
| F-46 | a file already sent by somebody else, of another form, or made up cannot be attached | files refused, nothing saved | as expected | PASS |
| F-47 | required file: missing is refused, present passes | 422 then 200 | as expected | PASS |
| F-48 | a file uploaded for one question cannot be used for another with stricter types | refused | the CSV was taken as the required photo | FAIL, fixed, now PASS |
| F-49 | storage down: clear message; what is left of the try is cleaned up after a day | 503, no file record after the clean-up | as expected | PASS |
| F-50 | upload without an opened form or for a question that is not there: refused | 419 and 400 | as expected | PASS |
| F-51 | three clicks at the same moment and a retry later: one response, one lead, one event | same id everywhere | as expected | PASS |
| F-52 | duplicate window: same answers refused, other answers and later ones pass | 409, 200, 200 | as expected | PASS |
| F-53 | one answer per person: same email in capitals is not kept (the page says thanks all the same), somebody else passes | both 200, one row each person | as expected | PASS |
| F-54 | a new person: customer made with mapped details, linked to response, lead and event | all linked | as expected | PASS |
| F-55 | a known person: details not overwritten, empty ones filled, differences offered on the lead | Asha stays, city filled, name and phone offered | as expected | PASS |
| F-56 | the same phone written in two ways is the same person | 1 customer, 1 open lead | 2 customers, 2 leads | FAIL, fixed, now PASS |
| F-57 | redirect: https and own pages are followed; javascript:, //evil, data: are not | good address or none | all right except `/&lt;tab>/evil.test`, which is let through | FAIL, fixed, now PASS |
| F-58 | draft, closed, not yet open, over, missing: clear answer on opening AND on sending; nothing saved | draft, closed, not_open, expired, not_found | as expected | PASS |
| F-59 | at most 3 responses: 6 people at the same moment, exactly 3 saved, then "full" | 3 saved, full | as expected | PASS |
| F-60 | limits per visitor: 4th in a minute and 6th that counts in an hour refused; another visitor not | limit, limit, 200 | as expected | PASS |
| F-61 | changing x-forwarded-for does not get around the limit | 429 | as expected | PASS |
| F-62 | trap field filled in: the robot hears thanks, nothing is saved | 200, 0 rows, no lead | as expected | PASS |
| F-63 | sent faster than the minimum time: asked to wait, then accepted | 425, 200 | as expected | PASS |
| F-64 | script text is cleaned; formulas in answers are harmless in the CSV | no tag stored; cells start with an apostrophe | as expected | PASS |
| F-65 | odd keys, unknown fields and database words are dropped, nothing breaks | only email stored | as expected | PASS |
| F-66 | wrong JSON, a list, huge text, no answers, other methods: clean refusals | 400, 400, 413, 400, 405 | as expected | PASS |
| F-67 | tenant_id, environment, customer_id or status in the body cannot redirect a response | saved in workspace A, production | as expected | PASS |
| F-68 | the page gets no internal settings | no mapping, notice address, blocked address, workspace id | as expected | PASS |
| F-69 | workspace B cannot read forms, responses, leads, files, or change them | nothing or refused | as expected | PASS |
| F-70 | the public key can read or add nothing directly (after 212) | permission denied | as expected | PASS |
| F-71 | neither the public key nor a member can call the internal functions | permission denied | as expected | PASS |
| F-72 | a viewer without the permission sees no responses or leads, and a member cannot forge a response | refused | as expected | PASS |
| F-73 | encrypted answer: unreadable in response, lead, notice and retry list; opens with the key | plain text nowhere | as expected | PASS |
| F-74 | encryption key missing: the form refuses instead of saving plain text | 503, 0 rows | as expected | PASS |
| F-75 | lead by hand: made, moved, lost with a reason, given to an owner, note, all on the timeline | every step noted | as expected | PASS |
| F-76 | a second form of the same person joins the open lead; after Won a new lead starts | 1 lead with 2 responses, then 2 leads | as expected | PASS |
| F-77 | one open lead per person also when a lost lead is opened again | refused, or joined into one open lead | 2 open leads | FAIL, fixed, now PASS |
| F-78 | take over a suggested detail, and turn one down | name changed, phone kept empty, both suggestions gone | as expected | PASS |
| F-79 | search, filters and board counts agree with the list | same numbers; % is not a wildcard | as expected | PASS |
| F-80 | delete a lead: the customer and the response stay | lead gone, others there | as expected | PASS |
| F-81 | switches: no lead when it is off, no lead for an anonymous survey | 0 leads | as expected | PASS |
| F-82 | a journey that starts on the form gets the person; draft of another form does not | one person in the journey | as expected | PASS |
| F-83 | a rule audience "sent a form" finds exactly the people of the event | same count as customers with the event, the person inside | as expected | PASS |
| F-84 | database fails while saving: honest message without inside details; the same send works afterwards | 503, 0 rows, then 200 | as expected | PASS |
| F-85 | lead step fails: response, customer and event are kept; the lead comes with the retry, once | steps failed: lead; after the retry one lead | as expected | PASS |
| F-86 | customer step fails: the retry makes the customer, links response and lead, adds event and consent | all there after the retry | as expected | PASS |
| F-87 | customer step fails on a form that encrypts the email: the loss is visible, not reported as done | customer made by the retry, or the step still marked failed | no customer, and all steps say "done" | FAIL, fixed, now PASS |
| F-88 | nightly clean-up: only old responses of forms with a limit go, with their files | old gone, new and other forms stay, file listed for removal | as expected | PASS |
| F-89 | export and erase one person: everything of theirs, nothing of others | export has answers and lead; after erase nothing left; others untouched | as expected | PASS |
| F-90 | 20,000 responses: first page, last page and search | right rows, each under 2 seconds | first page: 36 ms, last page: 77 ms, search: 191 ms | PASS |
| F-91 | each script 210-212 says how to undo it, for every table and function it makes | rollback lines complete | as expected | PASS |
| B-01 | Fill page 1 and 2 with the keyboard only (typing, Tab, arrows, space, Enter) | every control reachable, Enter goes on, focus moves to the new page | as expected; focus lands on the top of the new page | PASS |
| B-02 | Continue with empty required questions | focus on the first wrong question, message read out | focus on "Your name"; role=alert says "2 answers need a look." | PASS |
| B-03 | Names and errors for screen readers | label on every control, aria-invalid, aria-describedby gives the error text, aria-required | as expected; the trap field cannot be reached with Tab | PASS |
| B-04 | Consent and tick boxes on opening | not ticked | not ticked; also not ticked after a resume | PASS |
| B-05 | Condition: city "Other" shows "Which city?"; back and forward | question appears, answers stay | as expected | PASS |
| B-06 | Leave and open the form again | answers and page come back, with a note and "Start again" | as expected (page 3 of 3); consent not kept | PASS |
| B-07 | Required consent not ticked, then send a three page form (invisible check) | clear error, then thank-you; the kept draft is deleted | as expected | PASS |
| B-08 | 375 px wide: 8 public forms and the form list | no scrolling sideways | 0 px too wide on all | PASS |
| B-09 | Draft, closed and unknown link | clear page for each | "Not published yet", "This form is closed" with the own text, "Form not found" | PASS |
| B-10 | Builder: add a dropdown, undo, redo, rename, move up twice | form and order list follow | as expected | PASS |
| B-11 | Builder: leave with changes that are not published | a question before leaving | the browser asks; the page stays | PASS |
| B-12 | Publish, take offline, publish again | visitors see the old version until "Publish", then the new one, then "not published", then version 2 | as expected; a hint about the missing privacy link comes first | PASS |
| B-13 | Share: embed code on a page of another address | form shows, frame follows its height | height changed from 640 to 619 px | PASS |
| B-14 | Responses: search, second page, CSV | 1 found; 15 of 40 on page 2; all 40 in the CSV | as expected | PASS |
| B-15 | Leads: move by list and by dragging, Lost with a reason, search, stage filter, detail | counts and boxes follow | as expected | PASS |
| B-16 | Pasted HTML form: fill in and send | saved after the check | not run: its check is a math question, which must not be answered in the browser | not run |
| B-17 | Upload with the file button | file listed, then sent | not run: no real file was picked in the browser; the server side is F-42 to F-50 | not run |
| B-18 | Redirect after sending | goes to the address | not run: it leads to an outside website; the address rules are F-57 | not run |

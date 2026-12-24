# Template Studio: production readiness (Dec 2026)

Scope: `/content/templates` (list), `/content/templates/:id` (Email Studio, and the shared channel studio for SMS,
WhatsApp, RCS and Web Push), and every place that picks a template (broadcasts, campaigns, journeys, pipelines).

**Fixed limit from the founder:** layout, structure, flow and features stay as they are. Only the look of text, fonts,
sizes, colours, borders and spacing changes where it differs from the rest of Marbee, plus real bugs.

**What can really send today:** Web Push only. Email, SMS, WhatsApp and RCS have no connected sender, so nothing in the
studio may say or suggest that they were sent.

## 1. Inventory (state on 24 Dec 2026 at main 3215238)

Works = does what it says · Broken = fails or gives a wrong result · Fake = only looks as if it works.
Nothing on this list may disappear. The last column is filled in as the work lands.

### 1.1 Templates list

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| L1 | Header with total and live counts | Works | Heading font and weight differ from other pages | Same heading style as Campaigns |
| L2 | Five channel cards (published / total, ring, drafts), click to filter | Works | Violet, indigo and gradients | Works; one colour per channel, same as in the studios |
| L3 | "Clear filter" | Works | | Works |
| L4 | Search by name, slug, description | Works | "No templates yet" shown when the search finds nothing | Works; says "no match" when a search finds nothing |
| L5 | Sort (recent, name, channel) | Works | | Works |
| L6 | Table view / grid view | Works | Black selected state; no duplicate or delete in the grid | Works; Marbee selected state |
| L7 | Create Template | Works | A failed create shows nothing | Works; a failure is shown |
| L8 | Row click and "Open Studio" | Works | | Works |
| L9 | Duplicate | Broken | Errors are silent | Works; failure shown |
| L10 | Delete with confirmation | Broken | A failed delete looks like a success | Works; failure shown, view-only members cannot delete |
| L11 | Select rows, select all, clear, bulk delete | Broken | Same silent failure; selection could include rows hidden by a filter; checkboxes invisible until hover (never on touch) | Works; only visible rows are selected, check boxes always visible |
| L12 | Versions badges, status badge, updated date | Works | | Works |
| L13 | Loading and error states | Broken | Shows "No templates yet" while loading and when loading fails | Loading, error with Try again, and empty are three different states |
| L14 | Folders | Not built | Templates never had folders. Not added: outside the fixed limit | Not built (outside the fixed limit) |

### 1.2 Create Template window

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| C1 | Step 1, five channels | Works | Mouse only, no keyboard | Works, also by keyboard |
| C2 | Step 2, name | Works | | Works |
| C3 | Step 2, versions: HTML, AMP, Text | Broken | HTML is marked "Required" but can be switched off | HTML is always on |
| C4 | Step 3, Empty email | Works | | Works |
| C5 | Step 3, Basic template | Broken | Fills the text version with "Discover the latest updates at Marbee" and a dummy AMP page | Neutral starter text; text version made from the email; no dummy AMP page |
| C6 | Step 3, Import HTML | Works | Unsafe code kept as it is; empty import silently becomes an empty email | Unsafe code removed and named; an empty import is refused |
| C7 | Back, Cancel, Create & Open Studio | Broken | Server error never shown | Works; server errors shown |

### 1.3 Channel studio shell (SMS, WhatsApp, RCS, Web Push)

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| S1 | Back | Broken | Loses unsaved edits with no warning | Works; asks before unsaved edits are lost |
| S2 | Template name, channel, date | Works | | Works |
| S3 | Status steps Draft, In review, Approved, Published | Fake | Says it changed before, and even without, saving | Changes only when the save succeeded |
| S4 | Save | Broken | Failure is never shown; overwrites another person's edit | Works; failures shown and retried, nothing typed is lost |
| S5 | Content / Settings / Test & approval tabs | Works | | Works |
| S6 | Settings: sender name, sending account | Works | "Channels" link reloads the page and loses edits | Works; "Channels" opens in a new tab |
| S7 | Settings: provider approval record (DLT, Meta, RCS) | Works | Looked like an application to the provider; it is only your own record | Works; says it is your own record, nothing is sent to the provider |
| S8 | Personalisation: detected variables with sample values | Broken | Misses variables in buttons and links | Finds variables in every field |
| S9 | Send test | Fake | A timer. Nothing was ever sent, on any channel | Web Push: a real test through the workspace's own channel. Other channels: switched off and says why |
| S10 | Test history | Fake | Listed those fake sends | Only real tests of this visit |
| S11 | Live device preview, desktop / Android for push | Works | Fallback text such as `{{first_name\|there}}` ignored | Works; fallbacks shown |
| S12 | Two people editing | Broken | Last save silently wins | The second person is asked: keep mine or load theirs |

### 1.4 Composers

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| M1 | SMS message, format buttons, Variable menu | Works | Edits drop any other stored field | Works |
| M2 | SMS characters, encoding, segments, meter | Broken | Emoji counted as 1 instead of 2 units; pairs split across parts not counted | Correct counts for GSM-7 and Unicode, emoji included |
| M3 | SMS add "Reply STOP", detected state | Works | | Works |
| M4 | SMS link note | Fake | Claims links are shortened and click-tracked | Says links are sent as written |
| M5 | WhatsApp format, category, language | Works | A copy-code button changes the format by itself | Works; the format stays as chosen |
| M6 | WhatsApp header: none, text, image, video, document | Works | | Works |
| M7 | WhatsApp body, footer, meters | Works | Variables in the footer accepted (Meta refuses them) | Works; variables in the footer are flagged |
| M8 | WhatsApp buttons: URL, phone, quick reply, copy code | Broken | Limits not applied; made-up default phone number | WhatsApp's limits apply; no made-up number |
| M9 | WhatsApp carousel cards, add and remove | Works | Cards never had a button editor | Works; buttons on cards still have no editor (limit) |
| M10 | RCS format: rich card, carousel, text | Works | Text format says "optional suggestions" but has no way to add them | Works; text says the same as the screen does |
| M11 | RCS media, height, title, description, suggestions | Works | Links and phone numbers not checked | Works; links and numbers checked |
| M12 | RCS SMS fallback | Fake | "Sent automatically" | Says it is saved with the template and not sent yet |
| M13 | Push title, body, landing URL, meters | Works | Wrong links accepted, then dropped at send | Works; wrong links are flagged before publishing |
| M14 | Push icon, hero image, badge | Works | Same; tokens accepted here but refused by the sender | Works; tokens in pictures are flagged |
| M15 | Push buttons (2) | Broken | Lost when a journey uses the template | Kept in broadcasts, campaigns and journeys |
| M16 | Push require interaction, time to live | Broken | 0 or empty silently becomes 24 | Works; limited to 1 hour to 28 days |

### 1.5 Email Studio

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| E1 | Back / Save & Exit | Broken | Leaves before the save finished; drops sender details, versions and blocks | Saves first, leaves only when saved; all fields kept |
| E2 | Rename in the top bar | Fake | The new name is never saved | Saved |
| E3 | Undo | Fake | Shows a message, undoes nothing | Real undo and redo (Ctrl+Z, Ctrl+Y) |
| E4 | Erase All | Broken | Works, but with no way back | Works; Undo brings it back |
| E5 | Modules drawer: structure, prebuilt modules, content tiles | Works | | Works; sample text is neutral |
| E6 | Modules drawer: scope list (My saved, Brand kit, E-commerce) | Fake | The choice does nothing | E-commerce filters; My saved and Brand kit say "not available yet" |
| E7 | Module search | Works | | Works |
| E8 | Saved / Saving indicator | Fake | A timer, not the real save | Shows the real save |
| E9 | Status menu | Broken | Success shown before the save; failure hidden | Changes only when saved |
| E10 | Help | Fake | Only a short message | Opens a short help panel |
| E11 | Canvas: add, select, drag, move, duplicate, delete, lock | Works | | Works |
| E12 | Canvas text toolbar: styles, colour, fonts, super/subscript, symbols, emoji, clear, link, unlink, landing pages, system links, personalisation | Works | Links not checked; personalisation chip's editor styling ends up in the email | Works; unsafe links refused, email holds only the token |
| E13 | Canvas width, background, desktop / mobile | Broken | Never saved from the canvas menu and never reach the email | Saved and used in the email |
| E14 | Right panel, block settings (every block type) | Broken | Several settings show on the canvas but not in the email: button colour and label, image width, full width, column gap and vertical align | What you set is what the email contains |
| E15 | Right panel, subject, preheader, sender, width, colours | Works | Made-up defaults ("Special update from Marbee", hello@marbee.io) saved as if typed | Works; no made-up sender |
| E16 | Image upload | Broken | The picture always gets an address that works only in that tab | Permanent public address; a failed upload is shown |
| E17 | Import HTML, copy, clear, edit HTML | Broken | Going back to Visual rebuilds the design from HTML and loses settings | The design is rebuilt only when the HTML was edited |
| E18 | Ask Buddy AI | Broken | Says "completed" when it failed | Failures shown as failures |
| E19 | AMP: boilerplate, validate, edit | Broken | Sample AMP page saved as the real one; "100% valid" claims | Basic check says what it checked; hand-written AMP is kept |
| E20 | Text version: fetch from HTML, edit | Works | | Works; own text is kept |
| E21 | Preview in Gmail, Outlook, Yahoo, Rediff, desktop and phone | Works | Fallbacks ignored; example inbox used real names | Works; invented example inbox |
| E22 | Preview: test profile picker | Works | Profiles used the founder's name and real company names | Works; invented people, one with no details |
| E23 | Open in Tab | Broken | Opened inside Marbee's own origin, so code in an email could act as the user | Opens closed off from Marbee |
| E24 | Send Test: profile, recipients, prefix, preflight, history | Fake | A timer; "Sample Test Dispatched!" | Check list and preview work; sending is off and says why |
| E25 | Countdown block | Fake | "Live digits" claim; digits are always 12 45 30 | Shows the real end date and time (emails cannot count down) |

### 1.6 Where templates are used

| # | Place | Before | Problem | Now |
|---|---|---|---|---|
| U1 | Broadcast, Web Push | Works | | Works; older templates' buttons included |
| U2 | Broadcast, Email / SMS / WhatsApp / RCS drafts | Works | Already says it cannot send | Works |
| U3 | Campaign and journey, Send Push step | Works | | Works; older templates' buttons included |
| U4 | Campaign, Send Email step | Works | Opens the Email Studio inside the step | The whole email is copied, not mixed with the old one; a cleared field stays cleared |
| U5 | Delivery set-up windows (older campaign editor) | Works | Push buttons lost | Works; buttons kept, preview closed off |
| U6 | Pipeline send worker | Works | Checks links, tokens and limits again before sending | Not changed |

### 1.6b Added on the founder's request (24 December)

| # | What | Now |
|---|---|---|
| N1 | Sending account dropdown in every studio's Settings, fills in the sender (D-101) | Works; for Web Push it is also used by campaign steps and tests |
| N2 | Suppression rules per template, all channels (D-101) | Applied to Web Push campaigns and broadcasts after SQL 231; saved for the other channels |
| N4 | Progress bar and status menu in the channel studios' header | Works |
| N5 | Account in use shown with a green tick; sender details locked behind a switch with a warning | Works in all five studios |
| N3 | Mandatory approval note with who and when (D-102) | Works; protected by the server after SQL 232 |

### 1.6c Fixed after the acceptance review (24 December, D-104)

Pictures (made-up data): `assets/2026-12-templates-fix-*.jpg`.

| # | Finding | Now |
|---|---|---|
| 1 | A long name pushed the status menu and "Save & publish" off screen | The name is shortened, the full name shows on hover |
| 2 | The reason for a refused publish vanished within 4 seconds | Stays until fixed or closed, in all five studios |
| 3 | "Basic" had another company's unsubscribe link, name and address | All ready-made content is neutral; publishing accepts only Marbee's unsubscribe link |
| 4 | The email test window said "No images to check" | It uses the same checks as publishing, on the real HTML |
| 5 | Email header overlapped at 1024 px, was cut at 375 px, name cut at 1440 px | No overlap and nothing cut at 375, 768, 1024, 1280, 1440 and 1700 px |
| 6 | "Manage" opened in the same tab; a reload lost edits to a published template | Opens a new tab; edits are still there after a reload |
| 7 | "Leave without saving?" had no way to save | "Save and leave" |
| 8 | Found on the way: lists had no bullets or numbers; the campaign email step would have dropped the "Service message" mark | Fixed |

### 1.6d Pictures, HTML editor, Check Links, unsubscribe (24 December, D-106)

Pictures (made-up data): `assets/2026-12-unsubscribe-*.jpg`.

| # | What | Now |
|---|---|---|
| 1 | Replace a picture directly: double-click it, or Replace in the panel; upload, Assets or web address; type, size and use-until date | Works for every block |
| 2 | Large HTML editor with the result beside it, for every block | Works; undo brings the old block back |
| 3 | Check Links tab: links and pictures with name, address, target and status | Works after `link-check` is deployed; before that links say "could not be checked" |
| 4 | Unsubscribe page and preference centre | Work after SQL 233 and `preference-centre`; links in real emails wait for email sending (TD-52) |

### 1.7 Security and privacy

P1 is closed by SQL 230; P2, P3 and P4 are closed in the code.

| # | Finding | Severity |
|---|---|---|
| P1 | Any member of a workspace, including view-only roles, can change or delete templates through the API (tenant isolation itself is correct) | High |
| P2 | Script inside an imported or pasted email could run in Marbee for a colleague who opens the template | High |
| P3 | `javascript:` links accepted in email buttons, images and text links | High |
| P4 | A real person's name and email address were written in the source code as test data | Medium |

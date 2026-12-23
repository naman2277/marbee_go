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
| L1 | Header with total and live counts | Works | Heading font and weight differ from other pages | |
| L2 | Five channel cards (published / total, ring, drafts), click to filter | Works | Violet, indigo and gradients | |
| L3 | "Clear filter" | Works | | |
| L4 | Search by name, slug, description | Works | "No templates yet" shown when the search finds nothing | |
| L5 | Sort (recent, name, channel) | Works | | |
| L6 | Table view / grid view | Works | Black selected state; no duplicate or delete in the grid | |
| L7 | Create Template | Works | A failed create shows nothing | |
| L8 | Row click and "Open Studio" | Works | | |
| L9 | Duplicate | Broken | Errors are silent | |
| L10 | Delete with confirmation | Broken | A failed delete looks like a success | |
| L11 | Select rows, select all, clear, bulk delete | Broken | Same silent failure; selection could include rows hidden by a filter; checkboxes invisible until hover (never on touch) | |
| L12 | Versions badges, status badge, updated date | Works | | |
| L13 | Loading and error states | Broken | Shows "No templates yet" while loading and when loading fails | |
| L14 | Folders | Not built | Templates never had folders. Not added: outside the fixed limit | |

### 1.2 Create Template window

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| C1 | Step 1, five channels | Works | Mouse only, no keyboard | |
| C2 | Step 2, name | Works | | |
| C3 | Step 2, versions: HTML, AMP, Text | Broken | HTML is marked "Required" but can be switched off | |
| C4 | Step 3, Empty email | Works | | |
| C5 | Step 3, Basic template | Broken | Fills the text version with "Discover the latest updates at Marbee" and a dummy AMP page | |
| C6 | Step 3, Import HTML | Works | Unsafe code kept as it is; empty import silently becomes an empty email | |
| C7 | Back, Cancel, Create & Open Studio | Broken | Server error never shown | |

### 1.3 Channel studio shell (SMS, WhatsApp, RCS, Web Push)

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| S1 | Back | Broken | Loses unsaved edits with no warning | |
| S2 | Template name, channel, date | Works | | |
| S3 | Status steps Draft, In review, Approved, Published | Fake | Says it changed before, and even without, saving | |
| S4 | Save | Broken | Failure is never shown; overwrites another person's edit | |
| S5 | Content / Settings / Test & approval tabs | Works | | |
| S6 | Settings: sender name, sending account | Works | "Channels" link reloads the page and loses edits | |
| S7 | Settings: provider approval record (DLT, Meta, RCS) | Works | Looked like an application to the provider; it is only your own record | |
| S8 | Personalisation: detected variables with sample values | Broken | Misses variables in buttons and links | |
| S9 | Send test | Fake | A timer. Nothing was ever sent, on any channel | |
| S10 | Test history | Fake | Listed those fake sends | |
| S11 | Live device preview, desktop / Android for push | Works | Fallback text such as `{{first_name\|there}}` ignored | |
| S12 | Two people editing | Broken | Last save silently wins | |

### 1.4 Composers

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| M1 | SMS message, format buttons, Variable menu | Works | Edits drop any other stored field | |
| M2 | SMS characters, encoding, segments, meter | Broken | Emoji counted as 1 instead of 2 units; pairs split across parts not counted | |
| M3 | SMS add "Reply STOP", detected state | Works | | |
| M4 | SMS link note | Fake | Claims links are shortened and click-tracked | |
| M5 | WhatsApp format, category, language | Works | A copy-code button changes the format by itself | |
| M6 | WhatsApp header: none, text, image, video, document | Works | | |
| M7 | WhatsApp body, footer, meters | Works | Variables in the footer accepted (Meta refuses them) | |
| M8 | WhatsApp buttons: URL, phone, quick reply, copy code | Broken | Limits not applied; made-up default phone number | |
| M9 | WhatsApp carousel cards, add and remove | Works | Cards never had a button editor | |
| M10 | RCS format: rich card, carousel, text | Works | Text format says "optional suggestions" but has no way to add them | |
| M11 | RCS media, height, title, description, suggestions | Works | Links and phone numbers not checked | |
| M12 | RCS SMS fallback | Fake | "Sent automatically" | |
| M13 | Push title, body, landing URL, meters | Works | Wrong links accepted, then dropped at send | |
| M14 | Push icon, hero image, badge | Works | Same; tokens accepted here but refused by the sender | |
| M15 | Push buttons (2) | Broken | Lost when a journey uses the template | |
| M16 | Push require interaction, time to live | Broken | 0 or empty silently becomes 24 | |

### 1.5 Email Studio

| # | Feature | Before | Problem | Now |
|---|---|---|---|---|
| E1 | Back / Save & Exit | Broken | Leaves before the save finished; drops sender details, versions and blocks | |
| E2 | Rename in the top bar | Fake | The new name is never saved | |
| E3 | Undo | Fake | Shows a message, undoes nothing | |
| E4 | Erase All | Broken | Works, but with no way back | |
| E5 | Modules drawer: structure, prebuilt modules, content tiles | Works | | |
| E6 | Modules drawer: scope list (My saved, Brand kit, E-commerce) | Fake | The choice does nothing | |
| E7 | Module search | Works | | |
| E8 | Saved / Saving indicator | Fake | A timer, not the real save | |
| E9 | Status menu | Broken | Success shown before the save; failure hidden | |
| E10 | Help | Fake | Only a short message | |
| E11 | Canvas: add, select, drag, move, duplicate, delete, lock | Works | | |
| E12 | Canvas text toolbar: styles, colour, fonts, super/subscript, symbols, emoji, clear, link, unlink, landing pages, system links, personalisation | Works | Links not checked; personalisation chip's editor styling ends up in the email | |
| E13 | Canvas width, background, desktop / mobile | Broken | Never saved from the canvas menu and never reach the email | |
| E14 | Right panel, block settings (every block type) | Broken | Several settings show on the canvas but not in the email: button colour and label, image width, full width, column gap and vertical align | |
| E15 | Right panel, subject, preheader, sender, width, colours | Works | Made-up defaults ("Special update from Marbee", hello@marbee.io) saved as if typed | |
| E16 | Image upload | Broken | The picture always gets an address that works only in that tab | |
| E17 | Import HTML, copy, clear, edit HTML | Broken | Going back to Visual rebuilds the design from HTML and loses settings | |
| E18 | Ask Buddy AI | Broken | Says "completed" when it failed | |
| E19 | AMP: boilerplate, validate, edit | Broken | Sample AMP page saved as the real one; "100% valid" claims | |
| E20 | Text version: fetch from HTML, edit | Works | | |
| E21 | Preview in Gmail, Outlook, Yahoo, Rediff, desktop and phone | Works | Fallbacks ignored; example inbox used real names | |
| E22 | Preview: test profile picker | Works | Profiles used the founder's name and real company names | |
| E23 | Open in Tab | Broken | Opened inside Marbee's own origin, so code in an email could act as the user | |
| E24 | Send Test: profile, recipients, prefix, preflight, history | Fake | A timer; "Sample Test Dispatched!" | |
| E25 | Countdown block | Fake | "Live digits" claim; digits are always 12 45 30 | |

### 1.6 Where templates are used

| # | Place | Before | Problem | Now |
|---|---|---|---|---|
| U1 | Broadcast, Web Push | Works | | |
| U2 | Broadcast, Email / SMS / WhatsApp / RCS drafts | Works | Already says it cannot send | |
| U3 | Campaign and journey, Send Push step | Works | | |
| U4 | Campaign, Send Email step | Works | Opens the Email Studio inside the step | |
| U5 | Delivery set-up windows (older campaign editor) | Works | Push buttons lost | |
| U6 | Pipeline send worker | Works | Checks links, tokens and limits again before sending | |

### 1.7 Security and privacy

| # | Finding | Severity |
|---|---|---|
| P1 | Any member of a workspace, including view-only roles, can change or delete templates through the API (tenant isolation itself is correct) | High |
| P2 | Script inside an imported or pasted email could run in Marbee for a colleague who opens the template | High |
| P3 | `javascript:` links accepted in email buttons, images and text links | High |
| P4 | A real person's name and email address were written in the source code as test data | Medium |

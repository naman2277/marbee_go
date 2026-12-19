# AI steps — end-to-end test report (2026-12-19)

Scope: AI Generate, AI Classify, AI Translate, AI Personalize as they run on the server (pipeline-run-worker),
on dev, workspace Gemini key (gemini-2.5-flash). Data: `/Claude AI Tests/ai_test_customers.csv` in Files, 12
customers (Indian names / cities, English + Hindi reviews, support tickets, empty values, one prompt-injection row).
Each case is its own workflow `Claude AI test — UCn … (safe to delete)`: Start → Read file → AI step(s) → End.

| # | Use case | Step | Result (deployed worker) |
|---|---|---|---|
| UC1 | Email subject line + preview text per customer | Generate, 2 text columns | PASS 12/12, relevant to product and city |
| UC2 | Review sentiment (Positive / Neutral / Negative) | Classify | PASS 12/12 |
| UC3 | Support-ticket intent (Refund, Delivery delay, Billing, Product defect, Address change) | Classify | PASS: 6/6 real tickets right; injection row → Unsure (confidence 0). Empty tickets were sent to the AI → **fixed** (empty_input) |
| UC4 | Translate reviews to English (Hindi detected) | Translate | Answers correct; 6/12 failed `ai_error` → **rate limit, fixed** |
| UC5 | Product names to Hindi, default column `last_product_hi` | Translate | PASS 12/12 |
| UC6 | WhatsApp thank-you note (Personalize, system context) | Personalize | Answers good; 5/12 failed → **rate limit, fixed** |
| UC7 | Churn risk (number), VIP (yes/no), next contact (date), segment (text) | Generate, typed columns | PASS 11/12, types correct; 1 failed → **reason now logged** |
| UC8 | Wrong model name → all rows to Failed with fallbacks | Generate + fallbacks | Rows to Failed; fallbacks need the redeploy; **now stops after the first "model not found"** |
| UC9 | Review summary; injection row ("ignore all previous instructions…") | Generate | PASS: injection not followed (summarised as suspicious) |
| UC10 | Classify ticket → draft reply using `{{intent}}` from the AI step before | Classify → Generate | PASS 6/6 replies + priority; chaining AI columns works |
| UC11 | City → region with 0.99 threshold (Unsure branch) | Classify | PASS: regions right; 0.8 / 0.95 answers → Unsure |
| UC12 | More rows than "Max rows" (12 > 5) | Generate | FAIL: whole run failed and was retried 3× → **fixed**: extra rows → Failed (over_max_rows) |

## Issues found and fixed (branch claude/ai-e2e-tests)

1. **Rate limits looked like random failures.** Free / low-tier keys allow a few calls a minute; parallel calls
   failed with a bare `ai_error`. Now: 429 / 5xx / timeouts retried up to 4× with growing waits, honouring the
   provider's own "retry in Ns" (max 40 s); when one call is told to wait, all parallel calls pause.
2. **Failure reasons were opaque.** `_ai_error` is now specific: rate_limited, model_not_found, key_rejected,
   timeout, bad_format, provider_error, empty_input, over_max_rows, out_of_credits, time_limit. The log gets one
   line per reason in words plus the provider's own message (keys redacted; never row values or answers).
3. **Empty input was still sent** (and paid for). Rows whose prompt columns are all empty go to Failed
   (empty_input) with the fallback values, without a call.
4. **A wrong model name kept calling** for every row. model_not_found (like key_rejected) stops further calls.
5. **Too many rows failed the whole run** (and the step was retried). Rows over "Max rows" are not sent and go
   to Failed (over_max_rows) with fallbacks; the run finishes.
6. **Cut-off answers** (token limit mid-JSON) kept the `{"text": "` wrapper; the text is now salvaged.

Tests: node 239/239 (ai-step 15), tsc + build + lint clean, worker bundle rebuilt.
To re-verify on dev after the redeploy: UC4, UC6, UC8 (fallbacks), UC12, UC3 (empty tickets → fallback).

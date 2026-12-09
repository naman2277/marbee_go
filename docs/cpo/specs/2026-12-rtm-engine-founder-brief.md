# Founder brief (verbatim, 2026-12-10): Build Marbee – Real-Time Messaging Engine

## 1. Objective
Build a scalable, event-driven Real-Time Messaging Engine for Marbee that enables external systems to trigger customer communications in real time through API calls. Any external application, website, mobile app, backend service, or third-party platform should be able to send an event to Marbee through a secure API. Marbee will identify the incoming event using its event name, find the corresponding Real-Time Delivery Template mapped to that event, dynamically populate the template using the incoming payload, and trigger the communication through the configured delivery channel. The entire process should be automated without requiring manual campaign execution.

## 2. Core Architecture
External System → Event API Gateway → Event Validation → Event Identification → Event-to-Template Mapping → Payload Processing → Personalisation → Channel Selection → Message Delivery → Delivery Tracking.

### Step 1: Event Ingestion
REST endpoint, e.g. POST /api/v1/events/trigger

Sample request:
```json
{
  "eventName": "FLIGHT_BOOKING_CONFIRMED",
  "source": "INDIGO_WEBSITE",
  "eventId": "EVT_10001234",
  "customerId": "CUST_98765",
  "timestamp": "2026-12-10T10:30:00Z",
  "payload": {
    "customerName": "Rahul", "email": "rahul@example.com", "mobile": "9876543210",
    "bookingReference": "PNR123456", "flightNumber": "6E203", "origin": "DEL",
    "destination": "BOM", "departureDate": "2026-12-15", "departureTime": "08:30"
  }
}
```
The API should: accept JSON; validate mandatory fields; authenticate the external system; generate or capture a unique event ID; validate structure and types; accept asynchronously; return an immediate acknowledgement with a processing reference; keep an ingestion log.

Sample response:
```json
{ "success": true, "eventId": "EVT_10001234", "status": "ACCEPTED", "message": "Event received successfully" }
```

## 3. Event Registry
Admins define and manage events. Fields: Event Name (unique), Display Name, Description, Category, Source, Payload Schema, Required Attributes, Optional Attributes, Supported Channels, Status (Active/Inactive), Created By, Created On.
Examples: FLIGHT_BOOKING_CONFIRMED, FLIGHT_CANCELLED, PAYMENT_SUCCESS, PAYMENT_FAILED, CHECKIN_COMPLETED, CART_ABANDONED, HOTEL_BOOKING_CONFIRMED.
New events without code changes.

## 4. Event-to-Template Mapping Engine (most important)
Each event maps to one or more Real-Time Delivery Templates. On receipt: read eventName → search registry → find active config → get mapped template → check template active & approved → validate payload against template's required attributes → start processing.
Example: FLIGHT_BOOKING_CONFIRMED → Flight Booking Confirmation (Email); FLIGHT_CANCELLED → Flight Cancellation Alert (WhatsApp); PAYMENT_SUCCESS → Payment Success Notification (SMS); CHECKIN_COMPLETED → Check-in Confirmation (Email); CART_ABANDONED → Cart Abandonment Reminder (WhatsApp).
Future: more channels, multiple templates per event, configurable rules for multi-template triggers.

## 5. Real-Time Delivery Template
Fields: Name, ID, Description, Associated Event Name, Channel (Email/SMS/WhatsApp/Web Push/App Push), Sender Configuration, Subject (Email), Message Content, Dynamic Variables, Version, Approval Status, Active/Inactive.
Placeholders like {{customerName}}, {{flightNumber}}. Missing required variable → flag, never send incomplete content.

## 6. Payload Processing & Personalisation
Nested JSON ({{customer.name}}, {{booking.pnr}}), map payload → variables, conditional content, date/time formatting, defaults for optional attributes, validation of missing/invalid variables, optional enrichment from Marbee customer profiles.

## 7. Channel Delivery Engine
Email, SMS, WhatsApp, Web Push, App Push, RCS (future-ready). Independent adapter per channel: provider config, sender identity, credentials, submission, response handling, delivery-status callbacks/webhooks, retries, failure management, provider-level logs. Add channels/providers without modifying the event engine.

## 8. Processing & Queue Management
Async: API never waits for delivery; accepted events go to a queue; independent workers; configurable retries with exponential backoff; dead-letter queue; dedup by event ID / idempotency key; high-volume concurrency.
Statuses: RECEIVED → VALIDATED → MAPPED → PERSONALIZED → QUEUED → SENT → DELIVERED / FAILED.

## 9. Real-Time Messaging Dashboard
Overview: total events received, processed, messages triggered, delivered, failed, pending, success rate, per-channel breakdown, per-event volume.
Event Activity Log: event ID, name, source, customer ID, received time, mapped template, channel, processing status, delivery status; click-through to full journey.
Event Details: original payload, validation results, matched config, mapped template, personalised preview, provider response, retry history, final status.

## 10. Error Handling
Unknown event; unmapped event; inactive event; inactive/unapproved template; invalid JSON; missing mandatory attributes; invalid contact details; channel config failure; provider API failure; duplicate submission; delivery timeout. Each with error code, description, timestamp, retry eligibility.

## 11. Security & Governance
API-key auth; OAuth 2.0 future-ready; source-system access control; payload validation & sanitisation; rate limiting; secure provider-credential storage; audit logs; RBAC; PII masking in logs; consent & eligibility checks before delivery.

## 12. UI / UX
Navigation: 1 RTM Dashboard, 2 Event Registry, 3 Event-to-Template Mapping, 4 Real-Time Delivery Templates, 5 Event Activity Logs, 6 Failed Events & Retry Management, 7 Channel Configuration, 8 API Documentation. Clean, enterprise-grade, consistent with the design system; search, filters, pagination, drill-downs, clear status indicators.

## 13. Technical Requirements
Independent components: API gateway, ingestion, registry, mapping, template management, personalisation, queue, channel delivery, delivery tracking, reporting/monitoring. Adding an event/template/channel/external system must not require rebuilding. Database-driven mappings, nothing hardcoded.

## 14. Expected End-to-End Behaviour
Airline website sends FLIGHT_BOOKING_CONFIRMED → Marbee receives, identifies, finds config, gets template, extracts data, personalises, picks channel, sends, captures provider response, updates logs, shows full journey on dashboard. No manual intervention.

## 15. Development Instructions
Production-oriented, not a static prototype: working APIs, DB models, business logic and UI. No hardcoded event names or mappings. Multiple external systems. Channel-agnostic. High throughput, low latency. Strong observability and error handling. Sample events, templates and configs for demo. API docs with sample request/response. Unit and integration tests for the whole event-to-delivery lifecycle.

**Final goal:** Marbee is a central real-time communication engine: any connected system sends an event, and Marbee identifies it, maps it to the right template, personalises it and sends it through the configured channel.

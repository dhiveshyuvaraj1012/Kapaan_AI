Kaapaan AI 🛡️

A consent layer for your doorstep.

Kaapaan AI stops unwanted cash-on-delivery (COD) parcels. A Gemini agent screens every delivery, holds suspicious ones, and calls the resident in Tamil, Tanglish or English using Gemini Live. The resident can interrupt anytime and say "naan order pannala, reject pannu", and the agent rejects it, blocks the sender and logs the incident.

Features
Agentic screening: Gemini function calling inspects the order, checks rules, scores risk, and holds or approves.
Live voice in Tamil/Tanglish with barge-in (interrupt mid-sentence).
Consent first: no rejection without the resident's explicit confirmation.
Governance: roles (Owner / Guardian / Auditor), emergency stop, PII masking, backend-only audit trail.
Unit economics: cost per call tracked in ₹.
Tech stack

React + TypeScript · Node.js/Express on Cloud Run · Gemini + Gemini Live API · Firestore · Firebase Auth

Note
Delivery partner integrations (Amazon, Flipkart, Swiggy, Zomato) are simulated in this prototype.

# Jathre Sahayaka – Deployment & Admin Documentation

**Project:** Jathre Sahayaka – Powered by WhatyPie (DinZin Technology Solutions Pvt. Ltd.)  
**Event:** Nelamangala Kadlekai Jathre, Nelamangala, Karnataka, India  
**Mode:** Temporary 2-day community volunteer initiative (bilingual: Kannada & English)

---

## 1. Architecture Analysis & Flow Diagram

### Existing WhatyPie Capabilities Reused
- **WhatsApp Cloud API Ingress/Egress:** `Wapto-api/controllers/whatsapp-webhook.controller.js`, `services/whatsapp/unified-whatsapp.service.js`, `services/whatsapp/providers/business-api.provider.js` (media download, Graph API retries, interactive lists/buttons, location messages).
- **Visual Automation Flow Engine:** `utils/automation-engine.js` (`custom_logic: 'jathre_bot_turn'`) + `scripts/seed-jathre-flow.js`.
- **CRM & Team Inbox Handover:** `Contact.custom_fields['language']`, `CustomField`, `ChatNote`, `ChatAssignment`, `Tag`, `ContactTag`, and Socket.IO real-time events.
- **Auth & Frontend Infrastructure:** JWT/NextAuth, RTK Query (`Wapto-frontend/src/redux/api/jathreApi.ts`), Leaflet maps, ApexCharts, and Next.js App Router BFF proxy (`/api/jathre/[...path]`).

### Visitor Interaction Flow Diagram
```
Visitor WhatsApp Message (HI / HELLO / HELP / JATHRE / NAMASKARA / ನಮಸ್ಕಾರ / ಸಹಾಯ)
   │
   ▼
Webhook (/webhook/whatsapp) ──▶ Idempotency Check (wa_message_id)
   │
   ▼
Automation Engine (jathre_bot_turn)
   ├── [human_handover_active == true] ──▶ Pause AI/Bot (unless visitor sends MENU / 0)
   ├── [No language stored] ──▶ Bilingual Welcome + 1. ಕನ್ನಡ / 2. English
   │       └── Persist to contact.custom_fields['language']
   └── [Language set] ──▶ 9-Option Interactive List / Numbered Menu
           ├── 1. Report a Problem ──▶ Category, Desc, Landmark, GPS Pin, Photo, Danger? ──▶ JSH-YYYYMMDD-XXXX
           ├── 2. Lost & Found ──▶ Branch A (Lost) / Branch B (Found + Handover) ──▶ Lost & Found Team
           ├── 3. Missing Person / Child ──▶ CRITICAL + ESCALATED + Restricted + 112 Notice + Ops/Emergency Alert + Human Handover
           ├── 4. Location & Directions ──▶ Query verified=true only (missing -> Human Handover)
           ├── 5. Medical Assistance ──▶ Medical Liaison (Emergency -> Escalated + 112 Notice)
           ├── 6. Parking Information ──▶ Verified Parking only (missing -> General Support Handover)
           ├── 7. Other Assistance ──▶ GENERAL Ticket + Human Handover option
           ├── 8. Check Complaint Status ──▶ Verify Ticket ID + Visitor Phone ownership
           └── 9. Talk to a Volunteer (or HUMAN / VOLUNTEER / 3x invalid) ──▶ Team Inbox ChatNote + Assignment
```

---

## 2. Database Collections Added
- `jathre_incidents` (`Wapto-api/models/jathre-incident.model.js`)
- `jathre_incident_logs` (`Wapto-api/models/jathre-incident-log.model.js`)
- `jathre_volunteers` (`Wapto-api/models/jathre-volunteer.model.js`)
- `jathre_locations` (`Wapto-api/models/jathre-location.model.js`)
- `jathre_bot_sessions` (`Wapto-api/models/jathre-bot-session.model.js`)
- `jathre_configs` & `jathre_counters` (`Wapto-api/models/jathre-config.model.js`)

---

## 3. Deployment Instructions

1. **Environment Variables (`Wapto-api/.env`):**
   - `MONGO_URI` (MongoDB connection string)
   - `JWT_SECRET`, `ENCRYPTION_KEY`
   - `WHATSAPP_VERIFY_TOKEN` (for Meta webhook verification)
   - `WHATSAPP_APP_SECRET` (optional but strongly recommended for `x-hub-signature-256` verification)
   - `ALLOWED_ORIGINS` (include frontend domain)
2. **Start Backend & Frontend:**
   - Backend: `cd Wapto-api && npm start`
   - Frontend: `cd Wapto-frontend && npm run build && npm start`
3. **Seed Flow (Optional CLI):**
   - Production (flow only, no fake data): `cd Wapto-api && node scripts/seed-jathre-flow.js`
   - Development sample volunteers: `cd Wapto-api && node scripts/seed-jathre-flow.js --dev-seed`

---

## 4. Admin Usage Documentation

1. Open **Jathre Sahayaka** from the WhatyPie sidebar (`/jathre_sahayaka`).
2. **Setup & QR Tab:**
   - Connect your WABA phone number in WhatyPie (**Connect WABA**), then select it under **Select Connected WhatyPie WABA Number**.
   - Click **Save & Sync Flow** (automatically creates/updates the WhatyPie Automation Flow).
   - Click **Test WhatsApp Health**. Once `healthy` or `degraded` with a valid number, the QR Code (`https://wa.me/91XXXXXXXXXX?text=HELP`) and printable poster unlock.
3. **Volunteers Tab:**
   - Register volunteers across the 7 teams (`Community Admin`, `Operations Manager`, `Sanitation Team`, `Medical Liaison`, `Lost & Found Team`, `General Support Team`, `Emergency Response Liaison`).
   - Toggle `Available` / `Busy` / `Offline` and `Active` / `Inactive`. Round-robin only assigns to `Active + Available` volunteers.
4. **Locations & Parking Tab:**
   - Add organizer-confirmed counters, water stations, toilets, medical tents, police booths, and parking areas.
   - Toggle **Verified** only when confirmed; the chatbot never displays unverified entries.
5. **Incidents & Map View:**
   - Switch between **Table** and **Kanban** views, filter by category/priority/status/date, assign volunteers, add internal notes, update public resolution messages, and inspect full audit logs.
   - **Missing Person** tickets are marked `is_restricted = true` and excluded from general map markers.
6. **Post-Event Cleanup (2-Day Temporary Event):**
   - Set **Data Retention (Days)** in Setup & QR, and click **Purge Expired Data** after the Jathre ends to remove temporary incident records and bot sessions.

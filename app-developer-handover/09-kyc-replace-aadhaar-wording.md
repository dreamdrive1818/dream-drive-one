# KYC UI: replace “Aadhaar” with “ID card”

**Audience:** Mobile / Flutter / customer-app developers  
**Status:** Required for store / product copy — **do not show the word Aadhaar (or Aadhar) to customers**  
**Website reference:** `apps/web` Account KYC already ships this wording  
**Last updated:** 8 Dec 2026

---

## Goal

In every **customer-visible** string (labels, placeholders, errors you write in the app, accessibility labels, analytics screen titles, push copy you control), use generic **ID** language.

The **API contract does not change**. Keep sending and reading the existing field names and `kind` enums. Only the **display layer** changes.

| Layer | Change? | Example |
| --- | --- | --- |
| User-facing UI copy | **Yes** — replace Aadhaar / Aadhar | “ID card front”, “ID number” |
| API request / response keys | **No** | `aadhaarNumber`, `aadhaarLast4` |
| Document `kind` enum values | **No** | `AADHAAR`, `AADHAAR_FRONT`, `AADHAAR_BACK` |
| Validation rules | **No** | Still 12 digits when an ID number is sent |
| Storage / hashing | **No** | Server hashes; app never persists the full number |

---

## Display mapping (use this everywhere)

| API / internal value | Show in the app as |
| --- | --- |
| `AADHAAR` (legacy single image) | ID card |
| `AADHAAR_FRONT` | ID card front |
| `AADHAAR_BACK` | ID card back |
| `aadhaarNumber` (form field) | ID number |
| `aadhaarLast4` | ID card ending ···· / Saved ending ···· |
| Optional 12-digit input placeholder | `12 digits on your ID card` |
| Selfie label | Selfie with ID |
| Required-docs help text | Driving licence + ID card (front & back) **or** address proof + selfie with ID |

Do **not** use: Aadhaar, Aadhar, UIDAI, “Aadhaar number”, “Upload Aadhaar”.

PAN and DL stay as **PAN** and **Driving licence** (unchanged).

---

## What the app must still send (unchanged)

### Upload kinds — `POST /v1/kyc/uploads`

Preferred for new uploads (match website):

- `DL`
- `AADHAAR_FRONT`
- `AADHAAR_BACK`
- `SELFIE`
- Optional: `PAN`, `ADDRESS`

Also accepted by the API (aliases): `AADHAR_FRONT`, `AADHAR_BACK`, `AADHAAR`, `ID` → normalised server-side. Prefer the canonical spellings above.

### Submit body — `POST /v1/kyc/submit`

Keep the JSON keys exactly as today:

```json
{
  "bookingId": "clx...",
  "aadhaarNumber": "123412341234",
  "panNumber": "ABCDE1234F",
  "dlExpiresOn": "2028-03-31",
  "documents": [
    { "kind": "DL", "url": "https://...", "publicId": "...", "mimeType": "image/jpeg" },
    { "kind": "AADHAAR_FRONT", "url": "https://..." },
    { "kind": "AADHAAR_BACK", "url": "https://..." },
    { "kind": "SELFIE", "url": "https://..." }
  ]
}
```

- `aadhaarNumber` remains optional; when present it must be **12 digits** (spaces stripped).
- Response still returns `aadhaarLast4` only — never echo the full number in UI after submit.
- Legacy single `kind: "AADHAAR"` still works for older cases; label it **ID card** if you show it.

### Self-drive required set (server)

Complete when all are present:

1. `DL`
2. ID proof: **both** `AADHAAR_FRONT` + `AADHAAR_BACK`, **or** legacy `AADHAAR`, **or** `ADDRESS`
3. `SELFIE`

Server error copy (already generic — show as-is):

- `ID card front and back, or address proof, is required`
- `ID number must be 12 digits`

---

## Suggested UI strings (copy-paste)

| Context | Copy |
| --- | --- |
| Screen title | Verify your documents / KYC |
| Intro | PDF, JPG, PNG or WebP · max 8 MB. Your government ID card needs the front and the back. Numbers are hashed; we only keep the last 4 digits. |
| Slot: front | ID card front * |
| Slot: back | ID card back * |
| Slot: DL | Driving licence * |
| Slot: selfie | Selfie with ID * |
| Slot: address | Address proof (optional if ID card uploaded) |
| Number field label | ID number |
| Number placeholder | 12 digits on your ID card |
| After approve | ID card ending {aadhaarLast4} |
| Re-upload chip | Re-upload required: ID card front, … |

---

## Implementation checklist (app)

- [ ] Search the app for `Aadhaar`, `Aadhar`, `aadhaar`, `aadhar` in **UI strings**, l10n files, and hard-coded labels — replace display text only.
- [ ] Keep Dart/TS model property names that mirror the API (`aadhaarNumber`, `aadhaarLast4`) if that matches your codegen; map them through a `displayLabel` / l10n key.
- [ ] Upload **front and back** as separate kinds (`AADHAAR_FRONT`, `AADHAAR_BACK`), not one combined “Aadhaar” picker labelled with that word.
- [ ] Map every `kind` through a single helper (same idea as website `kindLabel`):

```dart
String kycKindLabel(String kind) {
  switch (kind) {
    case 'AADHAAR':
      return 'ID card';
    case 'AADHAAR_FRONT':
      return 'ID card front';
    case 'AADHAAR_BACK':
      return 'ID card back';
    case 'DL':
      return 'Driving licence';
    case 'PAN':
      return 'PAN';
    case 'SELFIE':
      return 'Selfie with ID';
    case 'ADDRESS':
      return 'Address proof';
    default:
      return kind.replaceAll('_', ' ');
  }
}
```

- [ ] Do not log, crash-report, or analytics-capture the full ID number or PAN.
- [ ] Do not store the full ID number in secure storage after submit; keep only what the API returns (`aadhaarLast4` if needed for UI).
- [ ] Update any onboarding / help / FAQ screens that still say Aadhaar.
- [ ] Update App Store / Play listing screenshots and review notes if they show the old word.
- [ ] QA: submit with front+back, with legacy single ID image if you still support it, and with address proof instead of ID card — confirm no “Aadhaar” appears in any success/error toast you render from local copy.

---

## What you must **not** rename

Breaking renames will break KYC submit and admin review. Leave these as-is until the API owner ships a versioned contract change:

- Request field: `aadhaarNumber`
- Response fields: `aadhaarLast4` (and any `aadhaarHash` you never show)
- Enum: `AADHAAR`, `AADHAAR_FRONT`, `AADHAAR_BACK`
- Zoho / webhook field names on the server (`aadhar_number`, etc.) — out of app scope

If product later wants API field renames (`idNumber`, `ID_FRONT`, …), that is a **backend + mobile coordinated** release, not this task.

---

## Website parity (source of truth for copy)

Customer web KYC already uses this mapping in `dream-drive-MS/apps/web/src/ms/pages/account/AccountKyc.jsx`:

- Labels: “ID card front”, “ID card back”, “ID number”
- Approved meta: “ID card ending {last4}”
- Placeholder: “12 digits on your ID card”

Match the mobile app to that language so web and app feel the same.

---

## Related docs

- [08-changes-29-sep-to-13-oct-2026.md](08-changes-29-sep-to-13-oct-2026.md) — front/back upload kinds
- [03-api-contract.md](03-api-contract.md) — KYC endpoints
- [APP-DEVELOPER-REFERENCE.md](APP-DEVELOPER-REFERENCE.md) — §7 KYC & Agreements
- [05-requirement-sheet.md](05-requirement-sheet.md) — acceptance criteria (update local acceptance notes to say “ID card”, not “Aadhaar”, in UI checks)

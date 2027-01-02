const MAIN = "main";

function page(title, blurb, steps) {
  return { title, blurb, steps };
}

function step(title, body, selector, tip) {
  return { title, body, selector, tip };
}

const GUIDES = {
  "/": page("Dashboard", "Today’s operations at a glance.", [
    step("Start here", "This is the Dream-Drive ops home. Numbers follow the city and branch you pick.", `${MAIN} .dash-hello, ${MAIN} h2`, "Use the left Location switcher any time."),
    step("Filter the day", "Set city, branch, and dates, then Filter. Today jumps back to the live day.", `${MAIN} form.row, ${MAIN} form`, "Filters apply to dashboard cards only."),
    step("Open a queue", "Metric cards jump into the matching list: KYC, bookings, workshop, payments.", `${MAIN} .card-metric, ${MAIN} .grid`, "Click a card to work that queue."),
    step("Needs attention", "The most urgent work across every section is listed here.", `${MAIN} .dash-split`),
    step("Notifications", "The bell collects pending work and recent activity. Badges in the menu show counts per section.", ".dd-bell"),
    step("Quick actions", "Shortcuts open the modules your role can use.", `${MAIN} .dash-quick, ${MAIN} .dash-quick-grid`),
    step("Need a walkthrough?", "Every section has its own step-by-step guide. Use Guide on that page whenever you need it.", "[data-guide='section-guide']"),
  ]),
  "/bookings": page("Bookings", "Find, filter, and open every rental.", [
    step("Create a booking", "Use New booking to send the customer through the online flow, or Offline booking for walk-ins and counter payments.", `${MAIN} .page-head, ${MAIN} h2, .dd-side form`),
    step("Status and dates", "Filter by status, city window, or pickup day before you assign a car.", `${MAIN} .bookings-toolbar, ${MAIN} .row, ${MAIN} form`),
    step("Open a trip", "Click a booking card or row to run handover, KYC, payment, and return tasks.", `${MAIN} .booking-grid, ${MAIN} table, ${MAIN} .card`),
  ]),
  "/bookings/:id": page("Booking detail", "Run one trip from assign to return.", [
    step("Trip header", "Public id, guest, car, and live status sit at the top of the side panel.", `.dd-side .bd-hero, ${MAIN} .bd-hero, ${MAIN} h2`),
    step("Checklist", "Click a checklist card to open that step: customer, payment, KYC, agreement, vehicle, handover, or return.", `.dd-side .bd-progress, ${MAIN} .bd-progress`),
    step("Tabs", "Use the tabs below the checklist for Overview, Customer, Payments, KYC, Agreement, Assign, Trip, Handover, Status, and Timeline.", `.dd-side .bd-tabs, ${MAIN} .bd-tabs`),
    step("Current task", "Actions save instantly and the status updates on its own.", `.dd-side .bd-section, ${MAIN} .bd-section`),
    step("Edit anything", "Overview is editable: car, dates, branches, doorstep pickup or drop, amounts, flight and notes. Customer, payments, assign and extras each save on their own tab. Payments has Edit booking amounts, Payment received with cash, UPI, card, or bank, and Edit on counter payments.", `.dd-side .dd-side-actions, .dd-side .bd-hero, ${MAIN} .bd-hero, ${MAIN} .bd-section`),
    step("Status", "Follow the next-step button. Status usually moves on its own. Use Correct the status only for a mistake, and reopen a cancelled booking if needed.", `.dd-side .bd-status-flow, .dd-side .bd-section, ${MAIN} .bd-status-flow, ${MAIN} .bd-section`),
    step("Refunds", "Cancel with no refund, the policy, a full refund, or any custom amount. You can also refund later from Payments. Completed partner trips post the refund on the final ledger.", `.dd-side .bd-section, ${MAIN} .bd-section`),
    step("Close the trip", "Record return inspection, settle damage, then the booking completes.", `.dd-side .bd-step, .dd-side button, ${MAIN} .bd-step, ${MAIN} button`),
  ]),
  "/fleet": page("Fleet", "Catalog cars and physical plates.", [
    step("Two views", "Car models are what customers book. Vehicles are plates, papers, and status.", `${MAIN} .fleet-switch, ${MAIN} .tabs`),
    step("Add or edit", "Create a model or plate, set owner as Company or Partner, then save papers.", `${MAIN} .fleet-summary button, .dd-side form, ${MAIN} form, ${MAIN} .card`),
    step("Live list", "Each car shows its photo. Search a plate, filter status or branch, then Manage documents and expiry.", `${MAIN} .fleet-grid, ${MAIN} .fleet-card`),
  ]),
  "/availability": page("Availability", "Block cars and see free slots.", [
    step("Calendar", "Pick a vehicle or model and scan free, held, and blocked days.", `${MAIN} h2`),
    step("Hold dates", "Block workshop, owner use, or transfer windows so search cannot sell them.", `${MAIN} form, ${MAIN} .card`),
    step("Review blocks", "Open a block to edit or release it when the car is free again.", `${MAIN} table, ${MAIN} .avail-cal`),
  ]),
  "/drivers": page("Drivers", "Chauffeurs, papers, and assignment.", [
    step("Driver roster", "Add a driver with phone, licence, and branch.", `${MAIN} h2`),
    step("Documents", "DL must cover the trip dates before a with-driver booking can run.", `${MAIN} form, ${MAIN} .card`),
    step("Assign", "Busy drivers stay locked while a trip is on handover, ongoing, or return.", `${MAIN} table`),
  ]),
  "/maintenance": page("Maintenance", "Workshop jobs and downtime.", [
    step("Open a job", "Create a workshop job against a plate and set the planned window.", `${MAIN} h2`),
    step("Track status", "Move jobs through scheduled, in progress, and completed.", `${MAIN} .row, ${MAIN} form`),
    step("Release the car", "Complete the job so the vehicle can return to available.", `${MAIN} table`),
  ]),
  "/inspections": page("Inspections", "Handover and return checks.", [
    step("Inspection list", "Filter handover vs return, then open photos, fuel, and km.", `${MAIN} h2`),
    step("Return close", "Settle or waive damage, then close the return so the trip can complete.", `${MAIN} table`),
    step("Partner ledger", "Closing a partner-car return is what posts earning and commission to the ledger.", `${MAIN} .card, ${MAIN} table`),
  ]),
  "/kyc": page("KYC", "Review guest identity before handover.", [
    step("Queue", "Pending cases sit here until staff approve or reject documents.", `${MAIN} h2`),
    step("Open a case", "Check ID photos and match them to the booking guest.", `.dd-side .card, ${MAIN} table, ${MAIN} .card`),
    step("Decide", "Open a case and approve it to prepare the agreement, or reject with a clear reason.", `.dd-side button, ${MAIN} tbody button, ${MAIN} button`),
  ]),
  "/agreements": page("Agreements", "Rental PDFs and e-sign status.", [
    step("Agreement list", "See who has signed and who is still waiting. Create a draft from the side panel when needed.", `${MAIN} h2, .dd-side form`),
    step("Open a file", "Review the PDF and signature envelope before handover.", `${MAIN} table`),
  ]),
  "/customers": page("Customers", "Guest profiles and trip history.", [
    step("Find a guest", "Search by name, email, or phone.", `${MAIN} h2`),
    step("Open profile", "Check KYC, bookings, wallet, and notes from the customer page.", `${MAIN} table`),
  ]),
  "/customers/:id": page("Customer profile", "One guest, full history.", [
    step("Identity", "Confirm contact details and KYC status.", `.dd-side h2, ${MAIN} h2`),
    step("Trips", "Open any booking from this profile to continue ops.", `.dd-side table, .dd-side .card, ${MAIN} table, ${MAIN} .card`),
  ]),
  "/staff": page("Staff", "Roles, locations, and access.", [
    step("Invite staff", "Create a login, assign role, and lock city or branch.", `${MAIN} h2, .dd-side form`),
    step("Access", "Each role sees only its modules. Super admin can open every section.", `${MAIN} table, ${MAIN} .card`),
  ]),
  "/staff/:id": page("Staff profile", "One teammate’s access.", [
    step("Role and scope", "Update role, city, branch, and password from this page.", `.dd-side h2, ${MAIN} h2`),
  ]),
  "/cities": page("Cities", "Where Dream-Drive operates.", [
    step("City list", "Add or edit a city before branches and cars can go live.", `${MAIN} h2`),
    step("Go live", "A city needs at least one branch and priced models for search.", `${MAIN} form, ${MAIN} table`),
  ]),
  "/branches": page("Branches", "Pickup yards and coverage.", [
    step("Branch list", "Each plate belongs to a branch. Search uses that yard.", `${MAIN} h2`),
    step("Edit coverage", "Keep address and city accurate so handover staff see the right cars.", `${MAIN} form, ${MAIN} table`),
  ]),
  "/partners": page("Partners", "Car owners, sharing, and cars.", [
    step("Owner list", "Partners have no login. Staff manage cars, commission, and payouts here.", "[data-guide='partners-list'], " + `${MAIN} h2`),
    step("Onboard", "Create the partner, then open the profile to add bank, contract, and rates.", `${MAIN} h2, .dd-side form, ${MAIN} .card`),
    step("Open ledger", "Ledger shows earning and Dream-Drive share after a partner trip completes. Use Ledger on a row.", `${MAIN} table`),
  ]),
  "/partners/:id": page("Partner profile", "Contract, sharing, and attached cars.", [
    step("Balance", "Ledger balance and open damage sit under the partner name.", "[data-guide='partner-balance'], .dd-side h2, " + `${MAIN} h2`),
    step("Contract first", "A partner car cannot be assigned without an active contract.", "[data-guide='partner-contract'], .dd-side .card, " + `${MAIN} .card`),
    step("Sharing rates", "Set percent or flat commission. New bookings freeze these rates.", "[data-guide='partner-rates'], .dd-side form, " + `${MAIN} form`),
    step("Attach cars", "Attach a plate so it lists as a partner vehicle in Fleet. Open Ledger for earnings.", "[data-guide='partner-cars'], .dd-side table, " + `${MAIN} table`),
  ]),
  "/partners/:id/ledger": page("Partner ledger", "Earnings, commission, and payouts.", [
    step("Balance", "Positive balance is unpaid partner earning after commission and penalties.", "[data-guide='ledger-balance'], .dd-side h2, " + `${MAIN} h2`),
    step("Generate settlement", "Pick a period to bundle unclaimed ledger lines.", "[data-guide='ledger-generate'], .dd-side form, .dd-side .card, " + `${MAIN} form, ${MAIN} .card`),
    step("Entries", "TRIP_EARNING is gross. COMMISSION is Dream-Drive share. A later hire refund posts ADJUSTMENT rows so the final partner balance follows the money returned.", "[data-guide='ledger-entries'], .dd-side table, " + `${MAIN} table`),
  ]),
  "/tickets": page("Tickets", "Guest support queue.", [
    step("Inbox", "Filter open tickets and assign an owner.", `${MAIN} h2`),
    step("Reply", "Update status as you work the case to closed.", `${MAIN} table, ${MAIN} .card`),
  ]),
  "/reviews": page("Reviews", "Guest ratings after trips.", [
    step("Moderation", "Read new reviews and hide anything that should not stay public.", `${MAIN} h2`),
    step("Publish", "Approved reviews can show on the car and site.", `${MAIN} table`),
  ]),
  "/notifications": page("Notifications", "Ops email and message log.", [
    step("Templates", "Check which booking and KYC messages are active.", `${MAIN} h2`),
    step("Delivery", "Use the log to confirm a guest actually received mail.", `${MAIN} table`),
  ]),
  "/payments": page("Payments", "Tokens, balances, refunds.", [
    step("Money desk", "Match Razorpay collections to bookings. Record a payment received with type and cash, UPI, card, or bank. Edit a counter payment if the amount was entered wrong.", `${MAIN} h2, .dd-side`),
    step("Refunds", "Open a booking from here, or refund a single payment. Booking refunds can be policy, full, or custom, and they update finance net and the partner ledger.", `${MAIN} table`),
    step("Failures", "Retry or follow up failed tokens before the hold expires.", `${MAIN} table`),
  ]),
  "/settlements": page("Settlements", "Partner period payouts.", [
    step("Generate", "Create a period for one partner or all active owners.", `${MAIN} h2, .dd-side form`),
    step("Holds", "Open damage holds payout until you recheck.", `${MAIN} table`),
    step("Mark paid", "Finance records UTR after bank transfer. Bank details must be on file.", `${MAIN} table`),
  ]),
  "/subscriptions": page("Subscriptions", "Long-stay plans.", [
    step("Plans", "See active subscriptions and swap windows.", `${MAIN} h2`),
    step("Close or swap", "Swap a car when allowed, or close the plan when the stay ends.", `${MAIN} table`),
  ]),
  "/reports": page("Reports", "Revenue, GST, and partner payouts.", [
    step("Date range", "Reports use Asia/Kolkata dates. Pick From / To, then Run.", `${MAIN} form, ${MAIN} h2`),
    step("Tabs", "Switch revenue, bookings, deposits, partners, GST, and Razorpay mismatch.", `${MAIN} .tabs`),
    step("Export", "CSV export is written to the audit log.", `${MAIN} button`),
  ]),
  "/leads": page("Leads", "Sales enquiries to bookings.", [
    step("Pipeline", "Move leads from new to contacted, qualified, booked, or lost.", `${MAIN} h2`),
    step("Convert", "Qualified leads can become a draft booking with city, dates, and car.", `${MAIN} table, ${MAIN} .card`),
  ]),
  "/offers": page("Offers", "Campaigns on search and checkout.", [
    step("Create offer", "Set dates, discount, and which products it applies to.", `${MAIN} h2`),
    step("Go live", "Active offers appear for guests in the date window.", `${MAIN} table, ${MAIN} form`),
  ]),
  "/coupons": page("Coupons", "Codes guests type at checkout.", [
    step("Issue a code", "Set code, discount, usage cap, and expiry.", `${MAIN} h2`),
    step("Track use", "Pause a code any time without deleting history.", `${MAIN} table`),
  ]),
  "/packages": page("Trips & tours", "Airport, one-way, and tour products.", [
    step("Products", "Configure airport, one-way pairs, and tour packages.", `${MAIN} h2`),
    step("Pricing", "Keep extras and package days aligned with what sales quotes.", `${MAIN} .card, ${MAIN} form`),
  ]),
  "/cms": page("CMS", "Site copy and legal pages.", [
    step("Pages", "Edit public copy, contact details, and legal text.", `${MAIN} h2`),
    step("Publish", "Save, then check the live site so guests see the new copy.", `${MAIN} form, ${MAIN} .card`),
  ]),
  "/theme": page("Theme", "Seasonal look for the public site.", [
    step("Pick a season", "Winter, Monsoon, or Off. This changes public visuals, not admin chrome.", `${MAIN} h2`),
    step("Copy", "Optional: also refresh sale strip and promo text to match the season.", `${MAIN} form, ${MAIN} .card`),
  ]),
  "/banners": page("Banners", "Home strips and promos.", [
    step("Banner list", "Add image, copy, and schedule.", `${MAIN} h2`),
    step("Order", "Active banners rotate on the public home page.", `${MAIN} table, ${MAIN} form`),
  ]),
  "/getaways": page("Getaways", "Weekend trip stories.", [
    step("Sections", "Edit getaway cards, guide labels, and links.", `${MAIN} h2`),
    step("Publish", "Save so the public Getaways page updates.", `${MAIN} form, ${MAIN} .card`),
  ]),
  "/blogs": page("Blogs", "Articles on the public site.", [
    step("Write", "Create a post with cover, excerpt, and body.", `${MAIN} h2`),
    step("Publish", "Draft stays hidden until you publish.", `${MAIN} table, ${MAIN} form`),
  ]),
  "/media": page("Media", "Shared image library.", [
    step("Upload", "Add photos used by cars, banners, and blogs.", `${MAIN} h2`),
    step("Reuse", "Pick from this library instead of uploading the same file twice.", `${MAIN} .card, ${MAIN} table`),
  ]),
  "/audit": page("Audit", "Staff activity log.", [
    step("Trail", "See who exported reports, changed access, or edited sensitive records.", `${MAIN} h2`),
    step("Filter", "Narrow by action when you need to trace a change.", `${MAIN} table, ${MAIN} .row`),
  ]),
};

const FALLBACK = page("This section", "Work this Dream-Drive admin page step by step.", [
  step("Page title", "The heading names the module you are in.", `${MAIN} h2`),
  step("Main work area", "Forms, filters, and tables on this page are the live controls.", `${MAIN} .card, ${MAIN} form, ${MAIN} table`),
  step("Guide anytime", "Re-open this walkthrough from the Guide button on this section.", "[data-guide='section-guide']"),
]);

export function guideKeyForPath(path) {
  if (!path || path === "/") return "/";
  if (/^\/bookings\/[^/]+/.test(path)) return "/bookings/:id";
  if (/^\/partners\/[^/]+\/ledger/.test(path)) return "/partners/:id/ledger";
  if (/^\/partners\/[^/]+/.test(path)) return "/partners/:id";
  if (/^\/customers\/[^/]+/.test(path)) return "/customers/:id";
  if (/^\/staff\/[^/]+/.test(path)) return "/staff/:id";
  if (path.startsWith("/reports")) return "/reports";
  const root = `/${path.split("/").filter(Boolean)[0] || ""}`;
  return GUIDES[path] ? path : GUIDES[root] ? root : path;
}

export function guideForPath(path) {
  const key = guideKeyForPath(path);
  return GUIDES[key] || FALLBACK;
}

export function listGuides() {
  return Object.entries(GUIDES).map(([key, value]) => ({ key, ...value }));
}

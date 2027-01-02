"use client";

import { useMemo } from "react";
import { agreementLabel, label, rupees } from "../lib/format";
import { isSigned } from "./AgreementActions";
import { paymentSummary } from "./BookingPayments";

export function bookingChecklist(booking) {
  if (!booking) return [];
  const pay = paymentSummary(booking);
  const kyc = booking.kycCase;
  const agreements = (booking.agreements || []).filter((a) => a.status !== "VOID");
  const signed = agreements.some(isSigned);
  const self = booking.rentalType === "SELF_DRIVE";
  const vehicleOk = Boolean(booking.vehicleId || booking.vehicle?.id);
  const driverOk = Boolean(booking.driverAssignment?.driverId || booking.driverAssignment?.driver?.id);
  const handover = (booking.inspections || []).some((i) => i.type === "HANDOVER");
  const ret = (booking.inspections || []).some((i) => i.type === "RETURN");
  const user = booking.user || {};
  const profileOk = Boolean(user.profile?.fullName && user.phone && user.profile?.dateOfBirth);

  const steps = [
    { tab: "customer", ok: profileOk, label: "Customer", detail: profileOk ? "Details complete" : "Details missing" },
    { tab: "payments", ok: pay.hasToken || pay.waived, label: "Payment", detail: pay.hasToken ? `${rupees(pay.hire)} paid` : pay.waived ? "Token waived" : "Pending" },
  ];
  if (self) {
    steps.push({ tab: "kyc", ok: kyc?.status === "APPROVED", label: "KYC", detail: kyc ? label(kyc.status) : "Not uploaded" });
    steps.push({ tab: "agreement", ok: signed, label: "Agreement", detail: agreements[0] ? agreementLabel(agreements[0].status) : "Not created" });
  }
  steps.push({ tab: "assign", ok: vehicleOk, label: "Vehicle", detail: booking.vehicle?.registration || "Assign" });
  if (!self) steps.push({ tab: "assign", ok: driverOk, label: "Driver", detail: booking.driverAssignment?.driver?.fullName || "Assign" });
  steps.push({ tab: "handover", ok: handover, label: "Handover", detail: handover ? "Done" : "Pending" });
  steps.push({ tab: "handover", ok: ret, label: "Return", detail: ret ? "Done" : "Pending" });
  return steps;
}

function stepIsActive(item, activeTab) {
  return Boolean(activeTab) && item.tab === activeTab;
}

export default function BookingTaskPanel({ booking, onOpen, activeTab, panelRef }) {
  const checklist = useMemo(() => bookingChecklist(booking), [booking]);
  if (!booking) return null;
  const closed = ["CANCELLED", "NO_SHOW"].includes(booking.status);
  const doneCount = checklist.filter((c) => c.ok).length;
  const nextStep = closed ? null : checklist.find((c) => !c.ok);
  const progress = checklist.length ? Math.round((doneCount / checklist.length) * 100) : 0;

  return (
    <section className="bd-progress card" ref={panelRef}>
      <div className="bd-progress-top">
        <div>
          <p className="bd-kicker">Trip checklist</p>
          <h3 className="bd-progress-title">
            {closed ? `Booking ${label(booking.status).toLowerCase()}` : nextStep ? <>Next: <span>{nextStep.label}</span></> : "All steps complete"}
          </h3>
          <p className="muted bd-progress-sub">
            {doneCount} of {checklist.length} done{nextStep?.detail ? ` · ${nextStep.detail}` : ""}
          </p>
        </div>
        <div className="bd-progress-ring" style={{ "--p": `${progress}%` }} aria-label={`${progress}% complete`}>
          <span>{progress}%</span>
        </div>
      </div>
      <ol className="bd-steps">
        {checklist.map((item, i) => {
          const active = stepIsActive(item, activeTab);
          return (
            <li key={item.label}>
              <button
                type="button"
                className={`bd-step${item.ok ? " is-done" : ""}${item === nextStep ? " is-next" : ""}${active ? " is-active" : ""}`}
                aria-current={active ? "step" : undefined}
                title={`Open ${item.label}`}
                onClick={() => onOpen?.(item.tab)}
              >
                <span className="bd-step-index">{item.ok ? "✓" : i + 1}</span>
                <span className="bd-step-label">{item.label}</span>
                <span className="bd-step-detail">{item.detail}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

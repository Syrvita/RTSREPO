/**
 * ROVER FLEET SYSTEMS - RESERVATION DETAILS CONTROLLER (js/reservation-details.js)
 * Multi-Unit Manifest Inspection & Cancellation Workflow
 * Scoped Multi-Page Architecture (MPA)
 */

document.addEventListener("DOMContentLoaded", async function () {
    var sessionCtx = await window.RoverDB.requireAuth(["client", "admin"]);
    if (!sessionCtx) return;
    if (window.RoverProfileSettings && typeof window.RoverProfileSettings.init === "function") {
        window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);
    }

    var fmt = window.RoverFormat || {
        formatLabel: function (v) { return String(v || ""); },
        formatCurrencyPhp: function (v) { return "\u20B1" + Number(v || 0).toFixed(2); }
    };

    function formatPHP(amount) {
        return fmt.formatCurrencyPhp(amount);
    }

    function clearElement(el) {
        if (!el) return;
        while (el.firstChild) {
            el.removeChild(el.firstChild);
        }
    }

    function notify(msg, tone) {
        if (window.ROVER_UI && typeof window.ROVER_UI.showToast === "function") {
            window.ROVER_UI.showToast(msg, tone || "info");
        }
    }

    function makeStatusPill(statusCode) {
        var code = String(statusCode || "submitted").toLowerCase();
        var span = document.createElement("span");
        span.className = "rover-pill";
        if (code === "cancelled" || code === "needs_correction") span.classList.add("rover-pill-crimson");
        else if (code === "completed") span.classList.add("rover-pill-neutral");
        else if (code === "en_route" || code === "in_transit") span.classList.add("rover-pill-blue");
        else if (code === "confirmed" || code === "driver_assigned") span.classList.add("rover-pill-green");
        else span.classList.add("rover-pill-amber");
        span.textContent = fmt.formatLabel(code);
        return span;
    }

    var urlParams = new URLSearchParams(window.location.search);
    var requestedId = urlParams.get("id");
    if (!requestedId && window.location.hash) {
        requestedId = window.location.hash.replace(/^#/, "");
    }

    var backLink = document.getElementById("backToRequestsLink");
    if (backLink) {
        var returnTo = urlParams.get("from");
        if (returnTo === "active-bookings" || (document.referrer && document.referrer.includes("active-bookings.html"))) {
            backLink.href = "active-bookings.html";
            backLink.textContent = "\u2190 Back to Active Bookings";
        } else if (returnTo === "client" || (document.referrer && document.referrer.includes("client.html"))) {
            backLink.href = "client.html";
            backLink.textContent = "\u2190 Back to Dashboard";
        }
    }

    var currentReservation = null;
    try {
        if (requestedId) {
            currentReservation = await window.RoverDB.getReservationById(requestedId);
        } else {
            var all = await window.RoverDB.getReservations();
            var isAdminRole = String((sessionCtx.profile && sessionCtx.profile.role) || "").trim().toLowerCase() === "admin";
            var pool = isAdminRole ? all : all.filter(function (r) { return r.client_id === sessionCtx.user.id; });
            currentReservation = pool[0] || null;
        }
    } catch (err) {
        notify(window.RoverDB.sanitizeError(err, "Unable to fetch reservation manifest."), "error");
    }

    if (!currentReservation) {
        notify("Requested reservation manifest was not found or is outside your access scope.", "error");
        return;
    }

    function renderManifest(res) {
        var manifestTicketIdTag = document.getElementById("manifestTicketIdTag");
        var breadcrumbTicketId = document.getElementById("breadcrumbTicketId");
        var cancelModalSubtitle = document.getElementById("cancelModalSubtitleTicketId");
        var cancelSummaryTicketId = document.getElementById("cancelSummaryTicketId");

        if (manifestTicketIdTag) manifestTicketIdTag.textContent = res.displayId;
        if (breadcrumbTicketId) breadcrumbTicketId.textContent = res.displayId;
        if (cancelModalSubtitle) cancelModalSubtitle.textContent = "MANIFEST TICKET " + res.displayId;
        if (cancelSummaryTicketId) cancelSummaryTicketId.textContent = res.displayId;
        var cancelSummaryRouteEl = document.getElementById("cancelSummaryRouteSchedule");
        if (cancelSummaryRouteEl) cancelSummaryRouteEl.textContent = res.route + " \u2022 " + res.schedule;

        var pickupLocEl = document.getElementById("manifestPickupLoc");
        var destLocEl = document.getElementById("manifestDestLoc");
        var pickupDateEl = document.getElementById("manifestPickupDate");
        var returnDateEl = document.getElementById("manifestReturnDate");
        var corridorBadgeEl = document.getElementById("manifestCorridorDistance");

        if (pickupLocEl) pickupLocEl.textContent = res.origin;
        if (destLocEl) destLocEl.textContent = res.destination;
        if (pickupDateEl) pickupDateEl.textContent = res.start;
        if (returnDateEl) returnDateEl.textContent = res.return;
        if (corridorBadgeEl) corridorBadgeEl.textContent = res.billableDays + " Day Charter \u2022 " + res.assignmentProgressText;

        var vehicleTypeEl = document.getElementById("manifestVehicleType");
        var paxBadgeEl = document.getElementById("manifestPaxBadge");
        var unitBadgeEl = document.getElementById("manifestUnitCountBadge");

        if (vehicleTypeEl) vehicleTypeEl.textContent = res.unitSummary;
        if (paxBadgeEl) paxBadgeEl.textContent = (res.estimatedPax || 14) + " PAX MAX";
        if (unitBadgeEl) unitBadgeEl.textContent = res.unitCount + (res.unitCount === 1 ? " Unit Requested" : " Units Requested");

        // Render Multi-Unit Slots inside #manifestAllocationsList
        var allocListEl = document.getElementById("manifestAllocationsList");
        if (allocListEl) {
            clearElement(allocListEl);
            var allocs = Array.isArray(res.allocations) ? res.allocations : [];
            if (allocs.length === 0) {
                var emptySlot = document.createElement("div");
                emptySlot.className = "allocation-slot-status";
                emptySlot.textContent = "Unit allocation slots are pending initialization.";
                allocListEl.appendChild(emptySlot);
            } else {
                allocs.forEach(function (alloc) {
                    var card = document.createElement("div");
                    card.className = "allocation-slot-card";

                    var head = document.createElement("div");
                    head.className = "allocation-slot-header";
                    var title = document.createElement("span");
                    title.className = "allocation-slot-title";
                    title.textContent = alloc.slotLabel + " \u2022 " + alloc.requestedModel;
                    head.appendChild(title);
                    head.appendChild(makeStatusPill(alloc.unitStatusCode));
                    card.appendChild(head);

                    var grid = document.createElement("div");
                    grid.className = "allocation-slot-grid";

                    var vDiv = document.createElement("div");
                    var vLbl = document.createElement("div");
                    vLbl.className = "detail-label";
                    vLbl.textContent = "Assigned Fleet Asset";
                    var vVal = document.createElement("div");
                    vVal.style.cssText = "font-size: 0.875rem; font-weight: 600; color: #1E293B; margin-top: 2px;";
                    vVal.textContent = alloc.vehicle
                        ? (alloc.vehicle.id + " \u2022 " + alloc.vehicle.model + " (" + alloc.vehicle.plate_number + ")")
                        : "Pending Vehicle Assignment";
                    vDiv.appendChild(vLbl);
                    vDiv.appendChild(vVal);

                    var dDiv = document.createElement("div");
                    var dLbl = document.createElement("div");
                    dLbl.className = "detail-label";
                    dLbl.textContent = "Assigned Shift Driver";
                    var dVal = document.createElement("div");
                    dVal.style.cssText = "font-size: 0.875rem; font-weight: 600; color: #1E293B; margin-top: 2px;";
                    dVal.textContent = alloc.driverName
                        ? (alloc.driverName + (alloc.driverLicense ? " (Lic: " + alloc.driverLicense + ")" : ""))
                        : "Pending Driver Assignment";
                    dDiv.appendChild(dLbl);
                    dDiv.appendChild(dVal);

                    grid.appendChild(vDiv);
                    grid.appendChild(dDiv);
                    card.appendChild(grid);
                    allocListEl.appendChild(card);
                });
            }
        }

        var costCenterEl = document.getElementById("manifestCostCenter");
        var totalFeeEl = document.getElementById("manifestTotalFee");
        var savingsEl = document.getElementById("cancelEstimatedSavings");
        var billingTagEl = document.getElementById("manifestBillingTag");
        var lineBaseEl = document.getElementById("manifestLineBase");
        var lineTollsEl = document.getElementById("manifestLineTolls");
        var lineStagingEl = document.getElementById("manifestLineStaging");
        var totalLabelEl = document.getElementById("manifestTotalLabel");
        var paymentTermsEl = document.getElementById("manifestPaymentTerms");

        if (costCenterEl) costCenterEl.textContent = res.costCenterDisplay || res.costCenter || "Not Specified";

        var inv = res.invoice;
        if (inv) {
            var baseVal = Number(inv.base_rate_php || 0);
            var surchargesVal = Number(inv.excess_mileage_php || 0) + Number(inv.toll_fees_php || 0) + Number(inv.overtime_surcharge_php || 0);
            var taxNetVal = Number(inv.vat_php || 0) - Number(inv.discount_php || 0);
            var netTotalVal = Number(inv.net_total_php || 0);

            if (lineBaseEl) lineBaseEl.textContent = formatPHP(baseVal);
            if (lineTollsEl) lineTollsEl.textContent = formatPHP(surchargesVal);
            if (lineStagingEl) lineStagingEl.textContent = (taxNetVal >= 0 ? "+" : "") + formatPHP(taxNetVal) + " (12% VAT / Disc)";
            if (totalFeeEl) totalFeeEl.textContent = formatPHP(netTotalVal);
            if (savingsEl) savingsEl.textContent = formatPHP(netTotalVal * 0.85);

            var invStatus = String(inv.billing_status || "").toLowerCase();
            var invStatusLabel = fmt.formatLabel(invStatus);
            if (invStatus === "confirmed_released") {
                if (billingTagEl) {
                    billingTagEl.textContent = "OFFICIAL INVOICE RELEASED (" + inv.displayId + ")";
                    billingTagEl.style.background = "#ECFDF5";
                    billingTagEl.style.color = "#047857";
                }
                if (totalLabelEl) totalLabelEl.textContent = "Final Audited Invoice Total (" + inv.displayId + ")";
                if (paymentTermsEl) paymentTermsEl.textContent = "Released & Audited \u2022 Corporate Net-30";
            } else {
                if (billingTagEl) {
                    billingTagEl.textContent = invStatusLabel.toUpperCase() + " (" + inv.displayId + ")";
                    billingTagEl.style.background = "#FFFBEB";
                    billingTagEl.style.color = "#B45309";
                }
                if (totalLabelEl) totalLabelEl.textContent = "Computed Invoice Amount (" + invStatusLabel + ")";
            }
        } else {
            var estRate = Number(res.estimatedBaseRatePhp || 5500);
            if (lineBaseEl) lineBaseEl.textContent = formatPHP(estRate);
            if (lineTollsEl) lineTollsEl.textContent = formatPHP(0);
            if (lineStagingEl) lineStagingEl.textContent = "+" + formatPHP(estRate * 0.12) + " (Est. 12% VAT)";
            if (totalFeeEl) totalFeeEl.textContent = formatPHP(estRate * 1.12);
            if (savingsEl) savingsEl.textContent = formatPHP(estRate * 1.12 * 0.85);
        }

        var statusBadgeEl = document.getElementById("manifestStatusBadge");
        var openCancelModalBtn = document.getElementById("openCancelModalBtn");
        var allocationBoxEl = document.getElementById("allocationStatusBox");
        var code = res.statusCode;
        var label = fmt.formatLabel(code);

        if (statusBadgeEl) {
            statusBadgeEl.className = "rover-pill";
            if (code === "cancelled" || code === "needs_correction") statusBadgeEl.classList.add("rover-pill-crimson");
            else if (code === "completed") statusBadgeEl.classList.add("rover-pill-neutral");
            else if (code === "in_transit" || code === "en_route") statusBadgeEl.classList.add("rover-pill-blue");
            else if (code === "confirmed" || code === "driver_assigned") statusBadgeEl.classList.add("rover-pill-green");
            else statusBadgeEl.classList.add("rover-pill-amber");
            statusBadgeEl.textContent = label;
        }

        if (openCancelModalBtn) {
            var userRoleLower = String((sessionCtx.profile && sessionCtx.profile.role) || "").trim().toLowerCase();
            var elig = window.RoverDB.evaluateCancellationEligibility(res);

            if (userRoleLower !== "client" || !elig.showButton) {
                openCancelModalBtn.disabled = true;
                openCancelModalBtn.style.display = "none";
            } else if (elig.withinCutoff) {
                openCancelModalBtn.disabled = true;
                openCancelModalBtn.setAttribute("aria-disabled", "true");
                openCancelModalBtn.style.display = "inline-flex";
                openCancelModalBtn.classList.add("btn-cutoff-disabled");
                openCancelModalBtn.title = "Cancellations must be submitted at least 24 hours before scheduled pickup";
                openCancelModalBtn.textContent = "Cancel Booking (Within 24h Cutoff)";
            } else {
                openCancelModalBtn.disabled = false;
                openCancelModalBtn.setAttribute("aria-disabled", "false");
                openCancelModalBtn.style.display = "inline-flex";
                openCancelModalBtn.classList.remove("btn-cutoff-disabled");
                openCancelModalBtn.title = "Cancel Booking";
                openCancelModalBtn.textContent = "Cancel Booking";
            }
        }

        if (allocationBoxEl) {
            clearElement(allocationBoxEl);
            var bodyDiv = document.createElement("div");
            bodyDiv.style.cssText = "font-size: 0.8125rem; line-height: 1.5;";

            if (code === "cancelled") {
                allocationBoxEl.style.background = "#FEF2F2";
                allocationBoxEl.style.borderColor = "#FECACA";
                bodyDiv.style.color = "#B91C1C";
                var strongTitle = document.createElement("strong");
                strongTitle.textContent = "Reservation Cancelled. ";
                bodyDiv.appendChild(strongTitle);
                bodyDiv.appendChild(document.createTextNode("Cancellation Reason: " + (res.cancellationReason || "Cancelled by corporate client") + ". Reserved fleet assets have been returned to available inventory."));
            } else if (["completed", "in_transit", "en_route", "confirmed", "driver_assigned"].indexOf(code) !== -1) {
                allocationBoxEl.style.background = "#ECFDF5";
                allocationBoxEl.style.borderColor = "#A7F3D0";
                bodyDiv.style.color = "#047857";
                var strongOk = document.createElement("strong");
                strongOk.textContent = code === "completed" ? "Trip Completed & Logged. " : "Fleet & Duty Driver Allocation Active. ";
                bodyDiv.appendChild(strongOk);
                bodyDiv.appendChild(document.createTextNode(res.unitSummary + " (" + res.assignmentProgressText + ")."));
            } else {
                allocationBoxEl.style.background = "#FFFBEB";
                allocationBoxEl.style.borderColor = "#FDE68A";
                bodyDiv.style.color = "#78350F";
                var strongWait = document.createElement("strong");
                strongWait.textContent = code === "needs_correction" ? "Revision Requested by Operations. " : "Allocation in Progress. ";
                bodyDiv.appendChild(strongWait);
                bodyDiv.appendChild(document.createTextNode(res.notes || "Operations Manager is validating unit availability and shift clearance."));
            }

            allocationBoxEl.appendChild(bodyDiv);
        }
    }

    renderManifest(currentReservation);

    var cancelModal = document.getElementById("cancelModalOverlay");
    var openCancelModalBtn = document.getElementById("openCancelModalBtn");
    var closeModalCrossBtn = document.getElementById("closeModalCrossBtn");
    var keepReservationBtn = document.getElementById("keepReservationBtn");
    var cancelForm = document.getElementById("cancelReservationForm");
    var cancelSubmitBtn = document.getElementById("confirmCancellationSubmitBtn");

    function openModal() {
        if (openCancelModalBtn && openCancelModalBtn.disabled) return;
        var errBox = document.getElementById("cancelModalErrorBox");
        var notesEl = document.getElementById("cancelNotesTextarea");
        if (errBox) {
            errBox.style.display = "none";
            errBox.textContent = "";
        }
        if (notesEl) notesEl.value = "";
        if (cancelModal) cancelModal.style.display = "flex";
    }

    function closeModal() {
        if (cancelModal) cancelModal.style.display = "none";
    }

    if (openCancelModalBtn) openCancelModalBtn.addEventListener("click", openModal);
    if (closeModalCrossBtn) closeModalCrossBtn.addEventListener("click", closeModal);
    if (keepReservationBtn) keepReservationBtn.addEventListener("click", closeModal);
    if (cancelModal) {
        cancelModal.addEventListener("click", function (e) {
            if (e.target === cancelModal) closeModal();
        });
    }

    if (cancelForm) {
        cancelForm.addEventListener("submit", async function (e) {
            e.preventDefault();
            var notesTextarea = document.getElementById("cancelNotesTextarea");
            var errBox = document.getElementById("cancelModalErrorBox");
            var enteredNotes = notesTextarea ? notesTextarea.value.trim() : "";

            if (enteredNotes.length < 10) {
                if (errBox) {
                    errBox.textContent = "Please provide a cancellation reason of at least 10 characters.";
                    errBox.style.display = "block";
                }
                return;
            }
            if (errBox) errBox.style.display = "none";

            if (cancelSubmitBtn) {
                cancelSubmitBtn.disabled = true;
                cancelSubmitBtn.textContent = "Cancelling...";
            }

            try {
                currentReservation = await window.RoverDB.cancelClientReservation(currentReservation.id, enteredNotes);
                closeModal();
                renderManifest(currentReservation);

                var banner = document.getElementById("manifestNotificationBanner");
                var bannerText = document.getElementById("manifestNotificationText");
                if (banner) {
                    if (bannerText) {
                        bannerText.textContent = "Booking " + currentReservation.displayId + " has been cancelled. All allocated fleet assets were returned to available status.";
                    }
                    banner.style.display = "flex";
                    window.scrollTo({ top: 0, behavior: "smooth" });
                }
                notify("Booking " + currentReservation.displayId + " has been cancelled.", "success");
            } catch (err) {
                var msg = window.RoverDB.sanitizeError(err, "Unable to cancel reservation.");
                if (errBox) {
                    errBox.textContent = msg;
                    errBox.style.display = "block";
                }
                notify(msg, "error");
            } finally {
                if (cancelSubmitBtn) {
                    cancelSubmitBtn.disabled = false;
                    cancelSubmitBtn.textContent = "Confirm Cancellation";
                }
            }
        });
    }

    var printBtn = document.getElementById("printManifestBtn");
    if (printBtn) {
        printBtn.addEventListener("click", function () {
            window.print();
        });
    }
});

/**
 * ROVER FLEET SYSTEMS - ADMIN BILLING REVIEW & CLIENT RELEASE GATE (js/billing-review.js)
 * Admin Billing Governance Gate between Multi-Unit Manager Billing & Client Settlement
 * Zero-Trust Supabase Auth + Live Invoices & Notifications
 */

(function () {
    "use strict";

    function round2(val) {
        var safe = Number(val);
        if (!Number.isFinite(safe) || safe < 0) return 0;
        return Math.round(safe * 100) / 100;
    }

    function formatPHP(amount) {
        return "\u20B1" + round2(amount).toLocaleString("en-PH", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function normalizeInvoiceAuditCategory(status) {
        var s = String(status || "").trim().toLowerCase();
        if (!s || s === "draft") return "draft";
        if (s.includes("returned") || s.includes("revision")) return "returned";
        if (s.includes("confirmed") || s.includes("approved") || s.includes("released")) return "confirmed";
        if (s.includes("pending")) return "pending";
        return "pending";
    }

    window.ROVER_PB013 = {
        formatPHP: formatPHP,
        normalizeInvoiceAuditCategory: normalizeInvoiceAuditCategory
    };

    if (typeof document === "undefined") return;

    document.addEventListener("DOMContentLoaded", async function () {
        var sessionCtx = await window.RoverDB.requireAuth("admin");
        if (!sessionCtx) return;
        if (window.RoverProfileSettings && typeof window.RoverProfileSettings.init === "function") {
            window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);
        }

        var queueCache = { invoices: [], reservations: [] };
        var currentFilter = "all";
        var currentSearch = "";
        var billingReviewPage = 1;
        var activeModalInvoiceId = null;
        var isModalReadOnly = false;

        function setText(id, val) {
            var el = document.getElementById(id);
            if (el) el.textContent = val === null || val === undefined ? "" : String(val);
        }

        function formatTimestampShort(isoStr) {
            if (!isoStr) return "\u2014";
            var dt = new Date(isoStr);
            if (Number.isNaN(dt.getTime())) return String(isoStr);
            return dt.toLocaleString("en-PH", {
                month: "short",
                day: "2-digit",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true
            });
        }

        function showToast(msg, isWarning) {
            var banner = document.getElementById("billingAuditToastBanner");
            var msgEl = document.getElementById("billingAuditToastMessage");
            if (!banner || !msgEl) return;
            msgEl.textContent = msg;
            banner.classList.toggle("toast-warning", Boolean(isWarning));
            banner.hidden = false;
            window.clearTimeout(banner._timer);
            banner._timer = window.setTimeout(function () {
                banner.hidden = true;
            }, 5200);
        }

        function buildAuditStatusPill(category, statusText) {
            var pill = document.createElement("span");
            pill.className = "pill-status " + (
                category === "confirmed" ? "pill-confirmed"
                : category === "returned" ? "pill-returned"
                : "pill-pending"
            );
            var dot = document.createElement("span");
            dot.className = "pill-dot";
            pill.appendChild(dot);
            pill.appendChild(document.createTextNode(statusText || "Pending Admin Review"));
            return pill;
        }

        function buildAuditRows() {
            var invoices = queueCache.invoices || [];
            var reservations = queueCache.reservations || [];

            return invoices.map(function (inv) {
                var reservation = reservations.find(function (r) { return r.id === inv.reservation_id; }) || null;
                var category = normalizeInvoiceAuditCategory(inv.billingStatusCode || inv.status);
                var statusLabel = window.RoverFormat.formatLabel(inv.billingStatusCode || inv.status);

                var activeAllocs = reservation && Array.isArray(reservation.activeAllocations) && reservation.activeAllocations.length > 0
                    ? reservation.activeAllocations
                    : [];
                var unitCount = activeAllocs.length > 0 ? activeAllocs.length : 1;
                var unitId = unitCount > 1
                    ? (unitCount + " Units")
                    : (reservation && reservation.vehicle ? reservation.vehicle.displayId : "UNIT");
                var model = reservation ? (unitCount > 1 ? reservation.unitSummary : reservation.vehicleModel) : inv.vehicleModel;
                var plate = reservation ? (unitCount > 1 ? (unitCount + " Fleet Plates") : reservation.vehiclePlate) : inv.plate;

                var completionTimestamp = null;
                var odoStart = reservation ? reservation.odometerStart : null;
                var odoEnd = reservation ? reservation.odometerEnd : null;
                if (reservation && Array.isArray(reservation.statusHistory)) {
                    var compLog = reservation.statusHistory.slice().reverse().find(function (h) {
                        return h && String(h.rawStatus || h.status || "").toLowerCase().includes("complet");
                    });
                    if (compLog) completionTimestamp = compLog.timestamp;
                }

                var odoDelta = 0;
                var billableDays = reservation ? (reservation.billableDays || 1) : 1;
                var unitDetails = [];

                if (activeAllocs.length > 0) {
                    activeAllocs.forEach(function (alloc) {
                        var sO = alloc.startOdometerKm;
                        var eO = alloc.endOdometerKm;
                        var dKm = (sO !== null && eO !== null && eO >= sO) ? Math.round(eO - sO) : 80;
                        odoDelta += dKm;
                        unitDetails.push({
                            slotLabel: alloc.slotLabel,
                            model: alloc.vehicleModel,
                            plate: alloc.vehiclePlate || "Unassigned",
                            driverName: alloc.driverName || "Unassigned Driver",
                            odoDelta: dKm,
                            charterCost: round2(Number(alloc.dailyRatePhp || 5500) * billableDays)
                        });
                    });
                } else {
                    odoDelta = (odoStart !== null && odoEnd !== null && odoEnd >= odoStart)
                        ? Math.round(odoEnd - odoStart)
                        : Math.round(80 + (Number(inv.mileageCharge || 0) / 35));
                    unitDetails.push({
                        slotLabel: "Unit 1 of 1",
                        model: model,
                        plate: plate,
                        driverName: (reservation && reservation.driverName) || "Rostered Driver",
                        odoDelta: odoDelta,
                        charterCost: inv.baseRate
                    });
                }

                return {
                    invoice: inv,
                    reservation: reservation,
                    category: category,
                    statusLabel: statusLabel,
                    telemetry: {
                        unitCount: unitCount,
                        unitId: unitId,
                        model: model,
                        plate: plate,
                        completionTimestamp: completionTimestamp,
                        odoStart: odoStart,
                        odoEnd: odoEnd,
                        odoDelta: odoDelta,
                        unitDetails: unitDetails
                    }
                };
            });
        }

        function renderKpis(rows) {
            var pendingReviewCount = rows.filter(function (r) { return r.category === "pending"; }).length;
            var confirmedRows = rows.filter(function (r) { return r.category === "confirmed"; });
            var returnedCount = rows.filter(function (r) { return r.category === "returned"; }).length;
            var confirmedVol = round2(confirmedRows.reduce(function (s, r) { return s + round2(r.invoice.netTotal); }, 0));

            setText("kpiAuditPending", pendingReviewCount);
            setText("kpiAuditConfirmed", confirmedRows.length);
            setText("kpiAuditReturned", returnedCount);
            setText("kpiAuditConfirmedVolume", formatPHP(confirmedVol));

            var auditNextBtn = document.getElementById("auditNextPendingBtn");
            if (auditNextBtn) auditNextBtn.disabled = pendingReviewCount === 0;
        }

        function renderAuditTable(rows) {
            var tbody = document.getElementById("adminBillingTableBody");
            if (!tbody) return;
            tbody.textContent = "";

            var q = currentSearch.trim().toLowerCase();
            var filtered = rows.filter(function (row) {
                if (currentFilter !== "all" && row.category !== currentFilter) return false;
                if (q) {
                    var inv = row.invoice;
                    var tel = row.telemetry;
                    var hay = [
                        inv.invoiceId, inv.reservationId, inv.clientName, inv.route,
                        tel.unitId, tel.model, tel.plate, inv.generatedBy, row.statusLabel
                    ].join(" ").toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            });

            var pagEl = document.getElementById("adminBillingPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, billingReviewPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            billingReviewPage = pageState.currentPage;
            if (pagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                    billingReviewPage = nextPage;
                    renderAuditTable(rows);
                });
            }

            if (filtered.length === 0) {
                var tr = document.createElement("tr");
                var td = document.createElement("td");
                td.colSpan = 6;
                td.className = "empty-table-cell";
                td.textContent = "No billing reports match the active audit filter.";
                tr.appendChild(td);
                tbody.appendChild(tr);
                return;
            }

            pageState.pageItems.forEach(function (row) {
                var tr = document.createElement("tr");
                var inv = row.invoice;
                var tel = row.telemetry;

                // 1. Invoice & Booking
                var tdInv = document.createElement("td");
                var invSpan = document.createElement("div");
                invSpan.className = "cell-invoice-id";
                invSpan.textContent = inv.invoiceId + " \u2022 " + inv.reservationId;
                var subMeta = document.createElement("div");
                subMeta.className = "cell-subtext";
                subMeta.textContent = "By " + inv.generatedBy + " \u2022 " + formatTimestampShort(inv.generatedAt);
                tdInv.appendChild(invSpan);
                tdInv.appendChild(subMeta);
                tr.appendChild(tdInv);

                // 2. Corporate Client
                var tdClient = document.createElement("td");
                var clientMain = document.createElement("div");
                clientMain.className = "cell-strong";
                clientMain.textContent = inv.clientName;
                var clientSub = document.createElement("div");
                clientSub.className = "cell-subtext";
                clientSub.textContent = row.category === "confirmed"
                    ? "Released to Client"
                    : ((inv.reservation && inv.reservation.clientContact) ? ("Attn: " + inv.reservation.clientContact) : "Corporate Account");
                tdClient.appendChild(clientMain);
                tdClient.appendChild(clientSub);
                tr.appendChild(tdClient);

                // 3. Vehicle & Corridor
                var tdUnit = document.createElement("td");
                var unitMain = document.createElement("div");
                unitMain.className = "cell-strong";
                unitMain.textContent = tel.unitCount > 1 ? tel.model : (tel.unitId + " \u2022 " + tel.model);
                var pBadge = document.createElement("span");
                pBadge.className = "plate-badge";
                pBadge.textContent = tel.plate;
                unitMain.appendChild(pBadge);
                var routeSub = document.createElement("div");
                routeSub.className = "cell-subtext";
                routeSub.textContent = inv.route + " \u2022 " + tel.odoDelta + " km (" + tel.unitCount + (tel.unitCount === 1 ? " unit)" : " units)");
                tdUnit.appendChild(unitMain);
                tdUnit.appendChild(routeSub);
                tr.appendChild(tdUnit);

                // 4. Net Payable (PHP)
                var tdNet = document.createElement("td");
                var netMain = document.createElement("div");
                netMain.className = "mono-value cell-strong";
                netMain.textContent = formatPHP(inv.netTotal);
                var netSub = document.createElement("div");
                netSub.className = "cell-subtext";
                if (inv.discountAmount > 0) {
                    netSub.textContent = "Discount: -" + formatPHP(inv.discountAmount) + (inv.discountType === "percentage" ? (" (" + inv.discountValue + "%)") : "");
                } else {
                    netSub.textContent = "12% PH VAT";
                }
                tdNet.appendChild(netMain);
                tdNet.appendChild(netSub);
                tr.appendChild(tdNet);

                // 5. Audit Status
                var tdStatus = document.createElement("td");
                tdStatus.appendChild(buildAuditStatusPill(row.category, row.statusLabel));
                tr.appendChild(tdStatus);

                // 6. Actions
                var tdAct = document.createElement("td");
                var actBtn = document.createElement("button");
                actBtn.type = "button";
                if (row.category === "pending") {
                    actBtn.className = "btn btn-table-action btn-sm";
                    actBtn.textContent = "Review & Audit";
                } else {
                    actBtn.className = "btn btn-secondary btn-sm";
                    actBtn.textContent = "View Audit Record";
                }
                actBtn.addEventListener("click", function () { openBillingAuditModal(inv.id); });
                tdAct.appendChild(actBtn);
                tr.appendChild(tdAct);

                tbody.appendChild(tr);
            });
        }

        function renderAuditUnitsBreakdown(tel) {
            var box = document.getElementById("modalAuditUnitsBreakdown");
            if (!box) return;
            box.textContent = "";

            if (!tel || tel.unitCount <= 1) {
                box.hidden = true;
                return;
            }

            box.hidden = false;
            var head = document.createElement("div");
            head.style.cssText = "font-size:0.75rem;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:0.5rem;";
            head.textContent = "Allocated Fleet Units (" + tel.unitCount + " Units)";
            box.appendChild(head);

            tel.unitDetails.forEach(function (u) {
                var item = document.createElement("div");
                item.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:0.45rem 0.625rem;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:6px;margin-bottom:0.375rem;gap:0.75rem;flex-wrap:wrap;font-size:0.8125rem;";

                var left = document.createElement("div");
                left.style.cssText = "font-weight:600;color:#1E293B;";
                left.textContent = u.slotLabel + ": " + u.model + " (" + u.plate + ")";

                var mid = document.createElement("div");
                mid.style.cssText = "color:#475569;font-size:0.75rem;";
                mid.textContent = "Driver: " + u.driverName + " \u2022 Odo Delta: " + u.odoDelta + " km";

                var right = document.createElement("div");
                right.style.cssText = "font-weight:700;color:#1E293B;";
                right.textContent = formatPHP(u.charterCost);

                item.appendChild(left);
                item.appendChild(mid);
                item.appendChild(right);
                box.appendChild(item);
            });
        }

        function renderAll() {
            var rows = buildAuditRows();
            renderKpis(rows);
            renderAuditTable(rows);
        }

        async function loadAuditQueue() {
            try {
                queueCache = await window.RoverDB.getAdminBillingQueue();
                renderAll();
            } catch (err) {
                showToast(window.RoverDB.sanitizeError(err, "Unable to load billing audit queue."), true);
            }
        }

        function openBillingAuditModal(invoiceRawId) {
            var rows = buildAuditRows();
            var row = rows.find(function (r) { return r.invoice.id === invoiceRawId; });
            if (!row) return;

            var inv = row.invoice;
            var tel = row.telemetry;

            activeModalInvoiceId = inv.id;
            isModalReadOnly = row.category !== "pending";

            setText("modalAuditTitle", "Invoice Review \u2014 " + inv.invoiceId);
            setText("modalAuditBookingId", inv.reservationId);
            setText("modalAuditClient", inv.clientName);
            setText("modalAuditVehicle", tel.unitCount > 1 ? (tel.model + " (" + tel.unitCount + " Units)") : (tel.unitId + " \u2022 " + tel.model + " (" + tel.plate + ")"));
            var uniqueDrivers = [];
            (tel.unitDetails || []).forEach(function (u) {
                var dn = String(u.driverName || "").trim();
                if (dn && uniqueDrivers.indexOf(dn) === -1) uniqueDrivers.push(dn);
            });
            var driverDisplay = uniqueDrivers.length === 0
                ? "Unassigned Driver"
                : (uniqueDrivers.length <= 2 ? uniqueDrivers.join(", ") : (uniqueDrivers.length + " Drivers Assigned"));
            setText("modalAuditDriver", driverDisplay);
            setText("modalAuditRoute", inv.route);

            var completionLabel = tel.completionTimestamp
                ? ("Completed " + formatTimestampShort(tel.completionTimestamp))
                : "Completed";
            var odoRangeLabel = (tel.unitCount === 1 && tel.odoStart !== null && tel.odoEnd !== null)
                ? (" \u2022 Odo " + tel.odoStart.toLocaleString() + "\u2192" + tel.odoEnd.toLocaleString() + " km (" + tel.odoDelta + " km)")
                : (" \u2022 Total Delta " + tel.odoDelta + " km (" + tel.unitCount + (tel.unitCount === 1 ? " unit)" : " units)"));
            setText("modalAuditTelemetry", completionLabel + odoRangeLabel);
            setText("modalAuditSubmittedMeta", inv.generatedBy + " \u2022 " + formatTimestampShort(inv.generatedAt));

            renderAuditUnitsBreakdown(tel);

            var pillEl = document.getElementById("modalAuditStatusPill");
            if (pillEl) {
                var newPill = buildAuditStatusPill(row.category, row.statusLabel);
                newPill.id = "modalAuditStatusPill";
                pillEl.replaceWith(newPill);
            }

            setText("auditLineBaseRate", formatPHP(inv.baseRate));
            setText("auditLineMileageLabel", "Excess Mileage Charge");
            setText("auditLineMileage", formatPHP(inv.mileageCharge));
            setText("auditLineTolls", formatPHP(inv.tollFees));
            setText("auditLineOvertime", formatPHP(inv.overtimeSurcharge));
            setText("auditLineGross", formatPHP(inv.grossSubtotal));
            var hasDisc = Number(inv.discountAmount || 0) > 0 || Number(inv.discountValue || 0) > 0;
            var discRowEl = document.getElementById("auditLineDiscountRow");
            if (discRowEl) discRowEl.hidden = !hasDisc;
            var discLabelText = hasDisc
                ? ("Corporate Discount (" + (inv.discountType === "percentage" ? ("Percentage: " + inv.discountValue + "%") : ("Fixed Amount: " + formatPHP(inv.discountValue))) + ")")
                : "Corporate Discount";
            setText("auditLineDiscountLabel", discLabelText);
            setText("auditLineDiscount", "-" + formatPHP(inv.discountAmount));

            var discReasonEl = document.getElementById("auditLineDiscountReason");
            var discNotesText = inv.discountNotes || inv.discountReason || "";
            if (discReasonEl) {
                if (hasDisc && discNotesText) {
                    discReasonEl.hidden = false;
                    discReasonEl.textContent = "Discount Remarks: " + discNotesText;
                } else if (hasDisc) {
                    discReasonEl.hidden = false;
                    discReasonEl.textContent = "Discount Remarks: No justification note provided.";
                } else {
                    discReasonEl.hidden = true;
                    discReasonEl.textContent = "";
                }
            }

            setText("auditLineVatLabel", "12% PH VAT");
            setText("auditLineVatAmount", formatPHP(inv.vatAmount));
            setText("auditLineNetTotal", formatPHP(inv.netTotal));

            var remarksEl = document.getElementById("adminAuditRemarksInput");
            var processedMetaEl = document.getElementById("auditProcessedMeta");
            var returnBtn = document.getElementById("returnInvoiceRevisionBtn");
            var confirmBtn = document.getElementById("confirmReleaseInvoiceBtn");
            var alertBox = document.getElementById("billingAuditAlertBox");

            if (alertBox) {
                alertBox.hidden = true;
                alertBox.textContent = "";
            }
            if (remarksEl) {
                remarksEl.value = inv.adminAuditNotes || "";
                remarksEl.disabled = isModalReadOnly;
            }
            if (processedMetaEl) {
                if (isModalReadOnly && inv.reviewedBy) {
                    processedMetaEl.hidden = false;
                    processedMetaEl.textContent = row.statusLabel + " by " + inv.reviewedBy + " on " + formatTimestampShort(inv.reviewedAt);
                } else {
                    processedMetaEl.hidden = true;
                    processedMetaEl.textContent = "";
                }
            }
            if (returnBtn) returnBtn.disabled = isModalReadOnly;
            if (confirmBtn) confirmBtn.disabled = isModalReadOnly;

            setText("auditDecisionModeTag", isModalReadOnly ? "Locked Audit Record" : "Gate Action Required");
            setText(
                "billingAuditFooterHint",
                isModalReadOnly
                    ? ("Audit record finalized (" + row.statusLabel + ").")
                    : "Confirming releases invoice to Client Portal and triggers a client notification."
            );

            var modal = document.getElementById("billingAuditModal");
            if (modal) modal.classList.add("active");
        }

        function closeBillingAuditModal() {
            var modal = document.getElementById("billingAuditModal");
            if (modal) modal.classList.remove("active");
            activeModalInvoiceId = null;
        }

        async function handleConfirmRelease() {
            if (!activeModalInvoiceId || isModalReadOnly) return;
            var remarksEl = document.getElementById("adminAuditRemarksInput");
            var alertBox = document.getElementById("billingAuditAlertBox");
            var confirmBtn = document.getElementById("confirmReleaseInvoiceBtn");
            var returnBtn = document.getElementById("returnInvoiceRevisionBtn");
            var notes = remarksEl ? remarksEl.value : "";

            if (confirmBtn) confirmBtn.disabled = true;
            if (returnBtn) returnBtn.disabled = true;

            try {
                var updated = await window.RoverDB.confirmAndReleaseInvoice({
                    invoiceId: activeModalInvoiceId,
                    reviewNotes: notes
                });
                var dispCode = window.RoverDB.shortCode(updated.id, "INV");
                closeBillingAuditModal();
                await loadAuditQueue();
                showToast("Invoice " + dispCode + " (" + formatPHP(updated.net_total_php) + ") confirmed & released to Client.", false);
            } catch (err) {
                if (alertBox) {
                    alertBox.hidden = false;
                    alertBox.textContent = window.RoverDB.sanitizeError(err, "Failed to confirm and release invoice.");
                }
                if (confirmBtn) confirmBtn.disabled = false;
                if (returnBtn) returnBtn.disabled = false;
            }
        }

        async function handleReturnRevision() {
            if (!activeModalInvoiceId || isModalReadOnly) return;
            var remarksEl = document.getElementById("adminAuditRemarksInput");
            var alertBox = document.getElementById("billingAuditAlertBox");
            var confirmBtn = document.getElementById("confirmReleaseInvoiceBtn");
            var returnBtn = document.getElementById("returnInvoiceRevisionBtn");
            var notes = remarksEl ? remarksEl.value : "";

            if (!String(notes || "").trim()) {
                if (alertBox) {
                    alertBox.hidden = false;
                    alertBox.textContent = "Admin Audit Remarks / Sign-Off Note is mandatory when returning an invoice for Manager revision.";
                }
                return;
            }

            if (confirmBtn) confirmBtn.disabled = true;
            if (returnBtn) returnBtn.disabled = true;

            try {
                var updated = await window.RoverDB.returnInvoiceForRevision({
                    invoiceId: activeModalInvoiceId,
                    reviewNotes: notes
                });
                var dispCode = window.RoverDB.shortCode(updated.id, "INV");
                closeBillingAuditModal();
                await loadAuditQueue();
                showToast("Invoice " + dispCode + " returned to Manager billing queue for revision.", true);
            } catch (err) {
                if (alertBox) {
                    alertBox.hidden = false;
                    alertBox.textContent = window.RoverDB.sanitizeError(err, "Failed to return invoice for revision.");
                }
                if (confirmBtn) confirmBtn.disabled = false;
                if (returnBtn) returnBtn.disabled = false;
            }
        }

        document.querySelectorAll("#auditFilterTabs .filter-btn").forEach(function (btn) {
            btn.addEventListener("click", function () {
                document.querySelectorAll("#auditFilterTabs .filter-btn").forEach(function (b) { b.classList.remove("active"); });
                btn.classList.add("active");
                currentFilter = btn.getAttribute("data-filter") || "all";
                billingReviewPage = 1;
                renderAll();
            });
        });

        var searchInput = document.getElementById("auditSearchInput");
        if (searchInput) {
            searchInput.addEventListener("input", function (e) {
                currentSearch = e.target.value || "";
                billingReviewPage = 1;
                renderAll();
            });
        }

        var syncBtn = document.getElementById("syncBillingQueueBtn");
        if (syncBtn) {
            syncBtn.addEventListener("click", async function () {
                await loadAuditQueue();
                showToast("Admin billing audit queue synced with Manager submissions.", false);
            });
        }

        var auditNextBtn = document.getElementById("auditNextPendingBtn");
        if (auditNextBtn) {
            auditNextBtn.addEventListener("click", function () {
                var nextPending = buildAuditRows().find(function (r) { return r.category === "pending"; });
                if (nextPending) openBillingAuditModal(nextPending.invoice.id);
            });
        }

        var exportBtn = document.getElementById("exportAuditLedgerBtn");
        if (exportBtn) {
            exportBtn.addEventListener("click", function () {
                var rows = buildAuditRows();
                var csvRows = [
                    ["Invoice ID", "Booking ID", "Client", "Units Summary", "LTO Plate", "Route", "Net Payable (PHP)", "Submitted By", "Audit Status", "Reviewed By", "Admin Audit Notes"]
                ];
                rows.forEach(function (r) {
                    var inv = r.invoice;
                    var tel = r.telemetry;
                    csvRows.push([
                        inv.invoiceId, inv.reservationId, inv.clientName, tel.model,
                        tel.plate, inv.route, inv.netTotal, inv.generatedBy, r.statusLabel,
                        inv.reviewedBy || "", inv.adminAuditNotes || ""
                    ].map(function (v) { return '"' + String(v === undefined || v === null ? "" : v).replace(/"/g, '""') + '"'; }));
                });
                var csvContent = csvRows.map(function (line) { return line.join(","); }).join("\n");
                var blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
                var url = URL.createObjectURL(blob);
                var link = document.createElement("a");
                link.href = url;
                link.download = "rover_billing_audit_" + Date.now() + ".csv";
                link.click();
            });
        }

        var closeBtn = document.getElementById("closeBillingAuditModalBtn");
        var cancelBtn = document.getElementById("cancelBillingAuditModalBtn");
        var confirmBtn = document.getElementById("confirmReleaseInvoiceBtn");
        var returnBtn = document.getElementById("returnInvoiceRevisionBtn");
        var modalOverlay = document.getElementById("billingAuditModal");

        if (closeBtn) closeBtn.addEventListener("click", closeBillingAuditModal);
        if (cancelBtn) cancelBtn.addEventListener("click", closeBillingAuditModal);
        if (confirmBtn) confirmBtn.addEventListener("click", handleConfirmRelease);
        if (returnBtn) returnBtn.addEventListener("click", handleReturnRevision);
        if (modalOverlay) {
            modalOverlay.addEventListener("click", function (e) {
                if (e.target === modalOverlay) closeBillingAuditModal();
            });
        }
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && modalOverlay && modalOverlay.classList.contains("active")) {
                closeBillingAuditModal();
            }
        });

        await loadAuditQueue();
    });
})();

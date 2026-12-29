/**
 * ROVER FLEET SYSTEMS - TRIP FEE, SURCHARGE & INVOICE CALCULATION ENGINE (js/invoicing.js)
 * Multi-Unit Manager Billing Calculation Engine feeding Admin Review
 * Zero-Trust Supabase Auth + Live Completed Reservations, reservation_allocations & Invoices
 */

(function () {
    "use strict";

    function round2(num) {
        var safe = Number(num);
        if (!Number.isFinite(safe) || safe < 0) return 0;
        return Math.round(safe * 100) / 100;
    }

    function sanitizeNonNegative(val) {
        if (val === null || val === undefined || val === "") return 0;
        var n = Number(val);
        if (!Number.isFinite(n) || n < 0) return 0;
        return n;
    }

    function formatPHP(amount) {
        var val = round2(amount);
        return "\u20B1" + val.toLocaleString("en-PH", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function getVehicleDailyBaseRate(modelName) {
        var m = String(modelName || "").toLowerCase();
        if (m.includes("starex")) return 7200;
        if (m.includes("hiace")) return 5500;
        if (m.includes("urvan") || m.includes("nv350")) return 5200;
        if (m.includes("traviz")) return 4500;
        if (m.includes("l300")) return 4200;
        return 5500;
    }

    function suggestCorridorTolls(routeStr) {
        var r = String(routeStr || "").toLowerCase();
        if (r.includes("clark") || r.includes("sbma") || r.includes("subic") || r.includes("nlex")) return 680;
        if (r.includes("calamba") || r.includes("laguna") || r.includes("tagaytay") || r.includes("slex")) return 420;
        if (r.includes("cavite") || r.includes("cavitex")) return 240;
        if (r.includes("naia") || r.includes("airport") || r.includes("bgc")) return 180;
        return 150;
    }

    function extractTripTelemetry(res) {
        var activeAllocs = Array.isArray(res.activeAllocations) && res.activeAllocations.length > 0
            ? res.activeAllocations
            : (Array.isArray(res.allocations) ? res.allocations.filter(function (a) { return a.unitStatusCode !== "cancelled"; }) : []);

        var scheduledHours = 8;
        var overtimeHours = 0;
        var actualEndIso = null;

        if (Array.isArray(res.statusHistory) && res.statusHistory.length > 0) {
            var completedLog = res.statusHistory.slice().reverse().find(function (h) {
                return h && String(h.rawStatus || h.status || "").toLowerCase().includes("complet");
            });
            if (completedLog && completedLog.timestamp) actualEndIso = completedLog.timestamp;
        }

        if (res.start_datetime && res.end_datetime) {
            var stMs = new Date(res.start_datetime).getTime();
            var enMs = new Date(res.end_datetime).getTime();
            if (!Number.isNaN(stMs) && !Number.isNaN(enMs) && enMs > stMs) {
                scheduledHours = Math.max(1, Math.round(((enMs - stMs) / 3600000) * 10) / 10);
            }
            if (actualEndIso && !Number.isNaN(enMs)) {
                var actMs = new Date(actualEndIso).getTime();
                if (!Number.isNaN(actMs) && actMs > enMs) {
                    var lateMin = Math.round((actMs - enMs) / 60000);
                    if (lateMin >= 15) overtimeHours = Math.ceil(lateMin / 60);
                }
            }
        }

        var billableDays = res.billableDays || Math.max(1, Math.ceil(scheduledHours / 12));
        var unitBreakdowns = [];
        var odoStart = res.odometerStart;
        var odoEnd = res.odometerEnd;
        var totalDeltaKm = 0;
        var baseRateSum = 0;

        if (activeAllocs.length > 0) {
            activeAllocs.forEach(function (alloc) {
                var rate = Number(alloc.dailyRatePhp || getVehicleDailyBaseRate(alloc.vehicleModel));
                var slotBase = round2(rate * billableDays);
                var sOdo = alloc.startOdometerKm;
                var eOdo = alloc.endOdometerKm;
                var delta = (sOdo !== null && eOdo !== null && eOdo >= sOdo)
                    ? Math.round(eOdo - sOdo)
                    : 80;

                totalDeltaKm += delta;
                baseRateSum += slotBase;

                unitBreakdowns.push({
                    slotLabel: alloc.slotLabel,
                    vehicleId: alloc.vehicle ? alloc.vehicle.displayId : "UNIT",
                    model: alloc.vehicleModel,
                    variantModel: alloc.assignedVariantFullLabel || alloc.requestedVariantFullLabel || alloc.vehicleModel,
                    plate: alloc.vehiclePlate || "Unassigned",
                    driverName: alloc.driverName || "Unassigned Driver",
                    dailyRate: rate,
                    billableDays: billableDays,
                    slotBase: slotBase,
                    startOdo: sOdo,
                    endOdo: eOdo,
                    odoDelta: delta
                });
            });
        } else {
            var vehicle = res.vehicle || null;
            var vehicleModel = vehicle ? vehicle.model : res.vehicleModel;
            var plate = vehicle ? vehicle.plate_number : res.vehiclePlate;
            var dailyRate = vehicle && vehicle.daily_rate_php ? Number(vehicle.daily_rate_php) : getVehicleDailyBaseRate(vehicleModel);

            if (Array.isArray(res.statusHistory) && res.statusHistory.length > 0) {
                var odoEntries = res.statusHistory.filter(function (h) { return h && typeof h.odometer === "number"; });
                if (odoStart === null && odoEntries.length > 0) odoStart = odoEntries[0].odometer;
                if (odoEnd === null && odoEntries.length > 0) odoEnd = odoEntries[odoEntries.length - 1].odometer;
            }
            totalDeltaKm = (odoStart !== null && odoEnd !== null && odoEnd >= odoStart)
                ? Math.round(odoEnd - odoStart)
                : 80;
            baseRateSum = round2(dailyRate * billableDays);
            unitBreakdowns.push({
                slotLabel: "Unit 1 of 1",
                vehicleId: vehicle ? vehicle.displayId : "UNIT",
                model: vehicleModel,
                variantModel: vehicle ? (vehicle.variantFullLabel || vehicle.model) : vehicleModel,
                plate: plate || "Unassigned",
                driverName: res.driverName || "Unassigned Driver",
                dailyRate: dailyRate,
                billableDays: billableDays,
                slotBase: baseRateSum,
                startOdo: odoStart,
                endOdo: odoEnd,
                odoDelta: totalDeltaKm
            });
        }

        var unitCount = unitBreakdowns.length;
        var primaryUnit = unitBreakdowns[0];
        var includedKmAllowance = 80 * unitCount;
        var suggestedBaseRate = round2(res.estimatedBaseRatePhp || baseRateSum);
        var suggestedTollFees = round2(suggestCorridorTolls(res.route) * unitCount);
        var suggestedOvertimeSurcharge = round2(overtimeHours * 550 * unitCount);

        return {
            vehicleId: unitCount > 1 ? (unitCount + " Units") : primaryUnit.vehicleId,
            vehicleModel: unitCount > 1 ? res.unitSummary : primaryUnit.model,
            plate: unitCount > 1 ? (unitCount + " Fleet Plates") : primaryUnit.plate,
            units: unitCount,
            unitBreakdowns: unitBreakdowns,
            includedKmAllowance: includedKmAllowance,
            odoStart: unitCount === 1 ? primaryUnit.startOdo : odoStart,
            odoEnd: unitCount === 1 ? primaryUnit.endOdo : odoEnd,
            odometerDeltaKm: totalDeltaKm,
            scheduledHours: scheduledHours,
            billableDays: billableDays,
            overtimeHours: overtimeHours,
            actualEndIso: actualEndIso,
            dailyRate: primaryUnit.dailyRate,
            suggestedBaseRate: suggestedBaseRate,
            suggestedTollFees: suggestedTollFees,
            suggestedOvertimeSurcharge: suggestedOvertimeSurcharge
        };
    }

    function calculateInvoiceTotals(inputs) {
        var baseRate = round2(sanitizeNonNegative(inputs && inputs.baseRate));
        var odometerDeltaKm = Math.round(sanitizeNonNegative(inputs && inputs.odometerDeltaKm));
        var includedKmAllowance = Math.round(sanitizeNonNegative(inputs && inputs.includedKmAllowance));
        var excessKmRate = round2(sanitizeNonNegative(inputs && inputs.excessKmRate));
        var excessKm = Math.max(0, odometerDeltaKm - includedKmAllowance);
        var mileageCharge = round2(excessKm * excessKmRate);
        var tollFees = round2(sanitizeNonNegative(inputs && inputs.tollFees));
        var overtimeSurcharge = round2(sanitizeNonNegative(inputs && inputs.overtimeSurcharge));

        var grossSubtotal = round2(baseRate + mileageCharge + tollFees + overtimeSurcharge);

        var rawDiscMode = String((inputs && (inputs.discountType || inputs.discountMode)) || "fixed").trim().toLowerCase();
        var discountType = (rawDiscMode === "percentage" || rawDiscMode === "percent") ? "percentage" : "fixed";
        var rawDiscountVal = sanitizeNonNegative(inputs && inputs.discountValue);
        var clampedDiscountVal = discountType === "percentage"
            ? Math.min(100, rawDiscountVal)
            : Math.min(grossSubtotal, rawDiscountVal);

        var discountAmount = discountType === "percentage"
            ? +(grossSubtotal * (clampedDiscountVal / 100)).toFixed(2)
            : +clampedDiscountVal.toFixed(2);
        discountAmount = Math.min(grossSubtotal, Math.max(0, discountAmount));

        var taxableSubtotal = round2(Math.max(0, grossSubtotal - discountAmount));
        var vatMode = (inputs && inputs.vatMode === "inclusive") ? "inclusive" : "exclusive";
        var vatRate = 0.12;

        var vatAmount = vatMode === "inclusive"
            ? round2(taxableSubtotal - (taxableSubtotal / (1 + vatRate)))
            : round2(taxableSubtotal * vatRate);
        var netTotal = vatMode === "inclusive"
            ? Math.max(0, taxableSubtotal)
            : Math.max(0, round2(taxableSubtotal + vatAmount));

        return {
            baseRate: baseRate,
            odometerDeltaKm: odometerDeltaKm,
            includedKmAllowance: includedKmAllowance,
            excessKm: excessKm,
            excessKmRate: excessKmRate,
            mileageCharge: mileageCharge,
            tollFees: tollFees,
            overtimeSurcharge: overtimeSurcharge,
            grossSubtotal: grossSubtotal,
            discountType: discountType,
            discountMode: discountType,
            discountValue: round2(clampedDiscountVal),
            discountAmount: discountAmount,
            taxableSubtotal: taxableSubtotal,
            vatMode: vatMode,
            vatRate: vatRate,
            vatAmount: vatAmount,
            netTotal: netTotal
        };
    }

    function inferInvoiceVatMode(existingInv) {
        if (!existingInv) return "exclusive";
        var gross = round2(sanitizeNonNegative(existingInv.grossSubtotal));
        var disc = round2(sanitizeNonNegative(existingInv.discountAmount));
        var taxable = round2(Math.max(0, gross - disc));
        var vatAmt = round2(sanitizeNonNegative(existingInv.vatAmount));
        var netTotal = round2(sanitizeNonNegative(existingInv.netTotal));
        if (vatAmt > 0 && Math.abs(taxable - netTotal) < 0.05) {
            return "inclusive";
        }
        return "exclusive";
    }

    window.ROVER_PB012 = {
        formatPHP: formatPHP,
        getVehicleDailyBaseRate: getVehicleDailyBaseRate,
        extractTripTelemetry: extractTripTelemetry,
        calculateInvoiceTotals: calculateInvoiceTotals,
        inferInvoiceVatMode: inferInvoiceVatMode
    };

    if (typeof document === "undefined") return;

    document.addEventListener("DOMContentLoaded", async function () {
        var sessionCtx = await window.RoverDB.requireAuth("manager");
        if (!sessionCtx) return;

        var ledgerCache = { completedTrips: [], invoices: [] };
        var currentFilter = "all";
        var currentSearch = "";
        var billingPage = 1;
        var activeModalResId = null;
        var isModalReadOnly = false;

        function setText(id, val) {
            var el = document.getElementById(id);
            if (el) el.textContent = val === null || val === undefined ? "" : String(val);
        }

        function showToast(msg, isError) {
            if (isError && window.ROVER_UI) {
                window.ROVER_UI.showToast(msg, "error");
            }
            var banner = document.getElementById("invoicingToastBanner");
            var msgEl = document.getElementById("invoicingToastMessage");
            if (!banner || !msgEl) return;
            msgEl.textContent = msg;
            banner.hidden = false;
            window.clearTimeout(banner._timer);
            banner._timer = window.setTimeout(function () {
                banner.hidden = true;
            }, 5000);
        }

        function buildBillingStatusPill(category, label) {
            var pill = document.createElement("span");
            pill.className = "pill-status " + (
                category === "approved" ? "pill-approved"
                : category === "pending" ? "pill-pending"
                : category === "returned" ? "pill-returned"
                : category === "draft" ? "pill-draft"
                : "pill-ready"
            );
            var dot = document.createElement("span");
            dot.className = "pill-dot";
            pill.appendChild(dot);
            pill.appendChild(document.createTextNode(label));
            return pill;
        }

        function buildRows() {
            var completed = ledgerCache.completedTrips || [];
            var invoices = ledgerCache.invoices || [];
            return completed.map(function (res) {
                var inv = invoices.find(function (i) { return i.reservation_id === res.id; }) || null;
                var telemetry = extractTripTelemetry(res);

                var statusCategory = "ready";
                var statusLabel = "Ready to Bill";
                if (inv) {
                    var formatted = window.RoverFormat.formatLabel(inv.billingStatusCode || inv.status);
                    if (inv.billingStatusCode === "confirmed_released") {
                        statusCategory = "approved";
                        statusLabel = formatted;
                    } else if (inv.billingStatusCode === "returned_for_revision") {
                        statusCategory = "returned";
                        statusLabel = formatted;
                    } else if (inv.billingStatusCode === "pending_admin_review") {
                        statusCategory = "pending";
                        statusLabel = formatted;
                    } else {
                        statusCategory = "draft";
                        statusLabel = formatted;
                    }
                }

                return {
                    reservation: res,
                    invoice: inv,
                    telemetry: telemetry,
                    statusCategory: statusCategory,
                    statusLabel: statusLabel
                };
            });
        }

        function renderKpis(rows) {
            var invoices = ledgerCache.invoices || [];
            var unbilledCompletedCount = rows.filter(function (r) { return r.statusCategory === "ready"; }).length;
            var draftOrPendingCount = invoices.filter(function (inv) {
                return inv.billingStatusCode === "draft" || inv.billingStatusCode === "pending_admin_review";
            }).length;
            var totalGrossBilled = round2(invoices.reduce(function (s, inv) { return s + sanitizeNonNegative(inv.netTotal); }, 0));
            var totalDiscounts = round2(invoices.reduce(function (s, inv) { return s + sanitizeNonNegative(inv.discountAmount); }, 0));

            setText("kpiUnbilledTrips", unbilledCompletedCount);
            setText("kpiPendingReview", draftOrPendingCount);
            setText("kpiTotalGrossBilled", formatPHP(totalGrossBilled));
            setText("kpiTotalDiscounts", formatPHP(totalDiscounts));

            var nextBtn = document.getElementById("billNextCompletedBtn");
            if (nextBtn) nextBtn.disabled = unbilledCompletedCount === 0;
        }

        function renderBillingTable(rows) {
            var tbody = document.getElementById("billingLedgerTableBody");
            if (!tbody) return;
            tbody.textContent = "";

            var q = currentSearch.trim().toLowerCase();
            var filtered = rows.filter(function (row) {
                if (currentFilter === "ready" && row.statusCategory !== "ready" && row.statusCategory !== "draft") return false;
                if (currentFilter === "pending" && row.statusCategory !== "pending") return false;
                if (currentFilter === "returned" && row.statusCategory !== "returned") return false;
                if (currentFilter === "approved" && row.statusCategory !== "approved") return false;

                if (q) {
                    var hay = [
                        row.reservation.displayId,
                        row.invoice ? row.invoice.invoiceId : "",
                        row.reservation.client,
                        row.telemetry.vehicleId,
                        row.telemetry.vehicleModel,
                        row.telemetry.plate,
                        row.reservation.route,
                        row.statusLabel
                    ].join(" ").toLowerCase();
                    if (!hay.includes(q)) return false;
                }
                return true;
            });

            var pagEl = document.getElementById("billingLedgerPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, billingPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            billingPage = pageState.currentPage;
            if (pagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                    billingPage = nextPage;
                    renderBillingTable(rows);
                });
            }

            if (filtered.length === 0) {
                var tr = document.createElement("tr");
                var td = document.createElement("td");
                td.colSpan = 6;
                td.className = "empty-table-cell";
                td.textContent = "No completed trips or billing records match the current filter.";
                tr.appendChild(td);
                tbody.appendChild(tr);
                return;
            }

            pageState.pageItems.forEach(function (row) {
                var tr = document.createElement("tr");
                var res = row.reservation;
                var inv = row.invoice;
                var tel = row.telemetry;

                // 1. Booking & Schedule
                var tdBooking = document.createElement("td");
                var bSpan = document.createElement("div");
                bSpan.className = "cell-booking-id";
                bSpan.textContent = res.displayId + (inv ? (" \u2022 " + inv.invoiceId) : "");
                var schedSub = document.createElement("div");
                schedSub.className = "cell-subtext";
                schedSub.textContent = res.schedule;
                tdBooking.appendChild(bSpan);
                tdBooking.appendChild(schedSub);
                tr.appendChild(tdBooking);

                // 2. Corporate Client
                var tdClient = document.createElement("td");
                var cMain = document.createElement("div");
                cMain.className = "cell-strong";
                cMain.textContent = res.client;
                var cSub = document.createElement("div");
                cSub.className = "cell-subtext";
                cSub.textContent = res.clientContact ? ("Attn: " + res.clientContact) : "Corporate Account";
                tdClient.appendChild(cMain);
                tdClient.appendChild(cSub);
                tr.appendChild(tdClient);

                // 3. Vehicle & Corridor
                var tdUnit = document.createElement("td");
                var uMain = document.createElement("div");
                uMain.className = "cell-strong";
                uMain.textContent = tel.units > 1 ? res.unitSummary : (tel.vehicleId + " \u2022 " + tel.vehicleModel);
                var pBadge = document.createElement("span");
                pBadge.className = "plate-badge";
                pBadge.textContent = tel.plate;
                uMain.appendChild(pBadge);
                var rSub = document.createElement("div");
                rSub.className = "cell-subtext";
                rSub.textContent = res.route + " \u2022 " + tel.odometerDeltaKm + " km \u2022 " + tel.scheduledHours + "h" + (tel.overtimeHours > 0 ? (" (+" + tel.overtimeHours + "h OT)") : "");
                tdUnit.appendChild(uMain);
                tdUnit.appendChild(rSub);
                tr.appendChild(tdUnit);

                // 4. Computed Total (PHP)
                var tdTotal = document.createElement("td");
                var totMain = document.createElement("div");
                totMain.className = "mono-value cell-strong";
                totMain.textContent = inv ? formatPHP(inv.netTotal) : "Pending Calc";
                var totSub = document.createElement("div");
                totSub.className = "cell-subtext";
                if (inv && inv.discountAmount > 0) {
                    totSub.textContent = "Discount: -" + formatPHP(inv.discountAmount) + (inv.discountType === "percentage" ? (" (" + inv.discountValue + "%)") : "");
                } else {
                    totSub.textContent = tel.units + (tel.units === 1 ? " unit charter" : " units charter");
                }
                tdTotal.appendChild(totMain);
                tdTotal.appendChild(totSub);
                tr.appendChild(tdTotal);

                // 5. Billing Status
                var tdStatus = document.createElement("td");
                tdStatus.appendChild(buildBillingStatusPill(row.statusCategory, row.statusLabel));
                tr.appendChild(tdStatus);

                // 6. Actions
                var tdAct = document.createElement("td");
                var btn = document.createElement("button");
                btn.type = "button";
                if (row.statusCategory === "ready" || row.statusCategory === "draft" || row.statusCategory === "returned") {
                    btn.className = "btn btn-table-action btn-sm";
                    btn.textContent = row.statusCategory === "returned"
                        ? "Revise Invoice"
                        : (row.statusCategory === "draft" ? "Resume Draft" : "Generate Invoice");
                } else {
                    btn.className = "btn btn-secondary btn-sm";
                    btn.textContent = "Inspect Invoice";
                }
                btn.addEventListener("click", function () { openInvoiceModal(res.id); });
                tdAct.appendChild(btn);
                tr.appendChild(tdAct);

                tbody.appendChild(tr);
            });
        }

        function formatScheduleWindow12h(res) {
            if (!res || !res.start_datetime) return (res && res.schedule) || "\u2014";
            var st = new Date(res.start_datetime);
            if (Number.isNaN(st.getTime())) return res.schedule || "\u2014";
            var dateOpts = { month: "short", day: "2-digit", year: "numeric" };
            var timeOpts = { hour: "2-digit", minute: "2-digit", hour12: true };
            var startDateStr = st.toLocaleDateString("en-PH", dateOpts);
            var startTimeStr = st.toLocaleTimeString("en-PH", timeOpts);
            if (!res.end_datetime) return startDateStr + " \u2022 " + startTimeStr;
            var en = new Date(res.end_datetime);
            if (Number.isNaN(en.getTime())) return startDateStr + " \u2022 " + startTimeStr;
            var endDateStr = en.toLocaleDateString("en-PH", dateOpts);
            var endTimeStr = en.toLocaleTimeString("en-PH", timeOpts);
            if (startDateStr === endDateStr) {
                return startDateStr + " \u2022 " + startTimeStr + " \u2013 " + endTimeStr;
            }
            return startDateStr + " \u2022 " + startTimeStr + " \u2013 " + endDateStr + " \u2022 " + endTimeStr;
        }

        function renderUnitBreakdownBox(tel) {
            var box = document.getElementById("modalInvUnitsBreakdown");
            if (!box) return;
            box.textContent = "";

            if (!tel || tel.units <= 1) {
                box.hidden = true;
                return;
            }

            box.hidden = false;
            var header = document.createElement("div");
            header.style.cssText = "font-size:0.72rem;font-weight:700;color:#475569;text-transform:uppercase;letter-spacing:0.04em;margin-bottom:2px;";
            header.textContent = "Per-Unit Breakdown (" + tel.units + " Units)";
            box.appendChild(header);

            tel.unitBreakdowns.forEach(function (u) {
                var row = document.createElement("div");
                row.style.cssText = "display:flex;justify-content:space-between;align-items:center;padding:0.45rem 0.625rem;background:#FFFFFF;border:1px solid #E2E8F0;border-radius:6px;gap:0.75rem;flex-wrap:wrap;font-size:0.8125rem;";

                var left = document.createElement("div");
                left.style.cssText = "color:#1E293B;font-weight:600;";
                left.textContent = u.slotLabel + ": " + (u.variantModel || u.model) + " (" + u.plate + ")";

                var mid = document.createElement("div");
                mid.style.cssText = "color:#475569;font-size:0.75rem;";
                var odoSpan = (u.startOdo !== null && u.endOdo !== null)
                    ? (u.startOdo.toLocaleString() + " \u2192 " + u.endOdo.toLocaleString() + " km (" + u.odoDelta + " km)")
                    : (u.odoDelta + " km logged");
                mid.textContent = formatPHP(u.dailyRate) + "/day \u00D7 " + u.billableDays + "d \u2022 " + odoSpan;

                var right = document.createElement("div");
                right.style.cssText = "font-weight:700;color:#1E293B;";
                right.textContent = formatPHP(u.slotBase);

                row.appendChild(left);
                row.appendChild(mid);
                row.appendChild(right);
                box.appendChild(row);
            });
        }

        function renderAll() {
            var rows = buildRows();
            renderKpis(rows);
            renderBillingTable(rows);
        }

        async function loadLedger() {
            try {
                ledgerCache = await window.RoverDB.getBillingLedger();
                renderAll();
            } catch (err) {
                showToast(window.RoverDB.sanitizeError(err, "Unable to load billing ledger."), true);
            }
        }

        function readModalInputs() {
            var discToggle = document.getElementById("toggleCorporateDiscount");
            var discountEnabled = Boolean(discToggle && discToggle.checked);
            return {
                baseRate: document.getElementById("calcBaseRateInput").value,
                odometerDeltaKm: document.getElementById("calcOdometerDeltaInput").value,
                includedKmAllowance: document.getElementById("calcIncludedKmInput").value,
                excessKmRate: document.getElementById("calcExcessKmRateInput").value,
                tollFees: document.getElementById("calcTollFeesInput").value,
                overtimeSurcharge: document.getElementById("calcOvertimeInput").value,
                discountEnabled: discountEnabled,
                discountMode: discountEnabled ? document.getElementById("calcDiscountModeSelect").value : "fixed",
                discountValue: discountEnabled ? document.getElementById("calcDiscountValueInput").value : 0,
                discountReason: discountEnabled ? document.getElementById("calcDiscountReasonInput").value : "",
                vatMode: document.getElementById("calcVatModeSelect").value
            };
        }

        function updateLiveBreakdown() {
            var inputs = readModalInputs();
            var totals = calculateInvoiceTotals(inputs);
            setText("sumBaseRate", formatPHP(totals.baseRate));
            setText("sumMileageLabel", "Excess Mileage (" + totals.excessKm + " km \u00D7 " + formatPHP(totals.excessKmRate) + ")");
            setText("sumMileageCharge", formatPHP(totals.mileageCharge));
            setText("sumTollFees", formatPHP(totals.tollFees));
            setText("sumOvertime", formatPHP(totals.overtimeSurcharge));
            setText("sumGrossSubtotal", formatPHP(totals.grossSubtotal));
            var discRowEl = document.getElementById("sumDiscountRow");
            if (discRowEl) {
                discRowEl.hidden = !(totals.discountAmount > 0);
            }
            setText(
                "sumDiscountLabel",
                totals.discountAmount > 0
                    ? ("Corporate Discount (" + (totals.discountType === "percentage" ? (totals.discountValue + "%") : "Fixed PHP") + ")")
                    : "Corporate Discount"
            );
            setText("sumDiscount", "-" + formatPHP(totals.discountAmount));
            var discRemarksEl = document.getElementById("sumDiscountRemarks");
            var remStr = String(inputs.discountReason || "").trim();
            if (discRemarksEl) {
                if (totals.discountAmount > 0 && remStr) {
                    discRemarksEl.hidden = false;
                    discRemarksEl.textContent = "Remarks: " + remStr;
                } else {
                    discRemarksEl.hidden = true;
                    discRemarksEl.textContent = "";
                }
            }
            setText("sumVatLabel", totals.vatMode === "inclusive" ? "PH VAT (12% Inclusive)" : "PH VAT (12% Exclusive)");
            setText("sumVatAmount", formatPHP(totals.vatAmount));
            setText("sumNetTotal", formatPHP(totals.netTotal));
        }

        function openInvoiceModal(reservationId) {
            var res = (ledgerCache.completedTrips || []).find(function (r) { return r.id === reservationId; });
            if (!res) return;

            activeModalResId = res.id;
            var existingInv = (ledgerCache.invoices || []).find(function (i) { return i.reservation_id === res.id; }) || null;
            var tel = extractTripTelemetry(res);

            isModalReadOnly = Boolean(
                existingInv &&
                (existingInv.billingStatusCode === "pending_admin_review" ||
                 existingInv.billingStatusCode === "confirmed_released")
            );

            var bookingTag = String(res.displayId || res.id || "").replace(/^#+/, "");
            setText("modalInvoiceTitle", "Generate Invoice \u2014 #" + bookingTag);
            setText("modalInvClientName", res.client);
            setText("modalInvRoute", (res.origin && res.destination) ? (res.origin + " \u2192 " + res.destination) : res.route);
            setText("modalInvWindow", formatScheduleWindow12h(res));

            var vehOdoText;
            if (tel.units === 1) {
                var u0 = tel.unitBreakdowns[0];
                var odoSeg = (u0.startOdo !== null && u0.endOdo !== null)
                    ? (u0.startOdo.toLocaleString() + " \u2192 " + u0.endOdo.toLocaleString() + " km (" + u0.odoDelta + " km)")
                    : (u0.odoDelta + " km logged");
                vehOdoText = u0.vehicleId + " \u2022 " + (u0.variantModel || u0.model) + " (" + u0.plate + ") \u2022 " + odoSeg;
            } else {
                vehOdoText = tel.units + " Units (" + res.unitSummary + ") \u2022 " + tel.odometerDeltaKm + " km total";
            }
            setText("modalInvVehicleOdometer", vehOdoText);

            renderUnitBreakdownBox(tel);

            var statusCat = existingInv
                ? (existingInv.billingStatusCode === "confirmed_released" ? "approved"
                    : existingInv.billingStatusCode === "returned_for_revision" ? "returned"
                    : existingInv.billingStatusCode === "pending_admin_review" ? "pending" : "draft")
                : "ready";
            var statusLbl = existingInv ? window.RoverFormat.formatLabel(existingInv.billingStatusCode || existingInv.status) : "Ready to Bill";
            var pillEl = document.getElementById("modalInvStatusPill");
            if (pillEl) {
                var newPill = buildBillingStatusPill(statusCat, statusLbl);
                newPill.id = "modalInvStatusPill";
                pillEl.replaceWith(newPill);
            }

            var excessKmRate = 35;
            var includedAllowance = tel.includedKmAllowance;
            var estOdoDelta = existingInv
                ? Math.round(includedAllowance + (Number(existingInv.mileageCharge || 0) / excessKmRate))
                : tel.odometerDeltaKm;

            document.getElementById("calcBaseRateInput").value = existingInv ? existingInv.baseRate : tel.suggestedBaseRate;
            document.getElementById("calcOdometerDeltaInput").value = estOdoDelta;
            document.getElementById("calcIncludedKmInput").value = includedAllowance;
            document.getElementById("calcExcessKmRateInput").value = excessKmRate;
            document.getElementById("calcTollFeesInput").value = existingInv ? existingInv.tollFees : tel.suggestedTollFees;
            document.getElementById("calcOvertimeInput").value = existingInv ? existingInv.overtimeSurcharge : tel.suggestedOvertimeSurcharge;
            document.getElementById("calcDiscountModeSelect").value = existingInv ? (existingInv.discountType || "fixed") : "fixed";
            document.getElementById("calcDiscountValueInput").value = existingInv
                ? (existingInv.discountType === "percentage" ? existingInv.discountValue : existingInv.discountAmount)
                : 0;
            document.getElementById("calcDiscountReasonInput").value = existingInv ? (existingInv.discountNotes || existingInv.discountReason || "") : "";
            document.getElementById("calcVatModeSelect").value = inferInvoiceVatMode(existingInv);

            var hasSavedDiscount = Boolean(
                existingInv &&
                (Number(existingInv.discountAmount || 0) > 0 || Number(existingInv.discountValue || 0) > 0)
            );
            var discToggle = document.getElementById("toggleCorporateDiscount");
            var discContainer = document.getElementById("discountFieldsContainer");
            if (discToggle) {
                discToggle.checked = hasSavedDiscount;
                discToggle.disabled = isModalReadOnly;
            }
            if (discContainer) {
                discContainer.hidden = !hasSavedDiscount;
            }

            var overrideBtn = document.getElementById("toggleRateOverridesBtn");
            var overrideContainer = document.getElementById("rateOverridesContainer");
            if (overrideBtn) overrideBtn.setAttribute("aria-expanded", "false");
            if (overrideContainer) overrideContainer.hidden = true;

            setText("calcBaseRateHint", tel.units + " unit(s) \u00D7 " + tel.billableDays + " charter day(s) = " + formatPHP(tel.suggestedBaseRate));
            setText("calcOvertimeHint", tel.overtimeHours > 0
                ? ("Auto-flagged " + tel.overtimeHours + "h late return @ " + formatPHP(550) + "/hr/unit")
                : "No late return detected (manual standby surcharge supported)"
            );

            [
                "calcBaseRateInput", "calcOdometerDeltaInput", "calcIncludedKmInput",
                "calcExcessKmRateInput", "calcTollFeesInput", "calcOvertimeInput",
                "calcDiscountModeSelect", "calcDiscountValueInput", "calcDiscountReasonInput",
                "calcVatModeSelect"
            ].forEach(function (id) {
                var el = document.getElementById(id);
                if (el) el.disabled = isModalReadOnly;
            });

            var draftBtn = document.getElementById("saveDraftInvoiceBtn");
            var submitBtn = document.getElementById("submitInvoiceAdminBtn");
            if (draftBtn) draftBtn.disabled = isModalReadOnly;
            if (submitBtn) submitBtn.disabled = isModalReadOnly;

            setText("modalEditModeHint", isModalReadOnly ? "Read-Only Audit Mode" : "Live Recalculation");
            setText("sumAuditFooter", existingInv && isModalReadOnly ? ("Submitted by " + existingInv.generatedBy) : "Ready for Manager authorization");
            setText("invoiceModalStatusHint", isModalReadOnly
                ? ("Invoice " + existingInv.invoiceId + " is locked (" + statusLbl + ").")
                : "Generated invoices forward directly to Admin Review."
            );

            var alertEl = document.getElementById("invoiceValidationAlert");
            if (alertEl) {
                if (existingInv && existingInv.billingStatusCode === "returned_for_revision" && existingInv.adminAuditNotes) {
                    alertEl.hidden = false;
                    alertEl.textContent = "Admin Revision Note: " + existingInv.adminAuditNotes;
                } else {
                    alertEl.hidden = true;
                    alertEl.textContent = "";
                }
            }

            updateLiveBreakdown();
            var modal = document.getElementById("invoiceCalculatorModal");
            if (modal) modal.classList.add("active");
        }

        function closeInvoiceModal() {
            var modal = document.getElementById("invoiceCalculatorModal");
            if (modal) modal.classList.remove("active");
            activeModalResId = null;
        }

        async function handlePersistInvoice(billingStatusCode) {
            if (!activeModalResId || isModalReadOnly) return;
            var alertEl = document.getElementById("invoiceValidationAlert");
            var draftBtn = document.getElementById("saveDraftInvoiceBtn");
            var submitBtn = document.getElementById("submitInvoiceAdminBtn");

            var inputs = readModalInputs();
            var totals = calculateInvoiceTotals(inputs);
            var discountReason = String(inputs.discountReason || "").trim();

            if (inputs.discountEnabled && (Number(inputs.discountValue || 0) > 0 || totals.discountAmount > 0) && !discountReason) {
                if (alertEl) {
                    alertEl.hidden = false;
                    alertEl.textContent = "Discount Remarks are mandatory whenever a discount is applied (e.g. Corporate Volume Agreement).";
                }
                return;
            }

            if (draftBtn) draftBtn.disabled = true;
            if (submitBtn) submitBtn.disabled = true;

            try {
                var saved = await window.RoverDB.upsertInvoice({
                    reservationId: activeModalResId,
                    base_rate_php: totals.baseRate,
                    excess_mileage_php: totals.mileageCharge,
                    toll_fees_php: totals.tollFees,
                    overtime_surcharge_php: totals.overtimeSurcharge,
                    discount_type: totals.discountType,
                    discount_value: totals.discountValue,
                    discount_php: totals.discountAmount,
                    discount_notes: discountReason,
                    discount_reason: discountReason,
                    vat_php: totals.vatAmount,
                    net_total_php: totals.netTotal,
                    billing_status: billingStatusCode
                });

                closeInvoiceModal();
                await loadLedger();
                var dispCode = window.RoverDB.shortCode(saved.id, "INV");
                showToast(
                    billingStatusCode === "draft"
                        ? ("Draft " + dispCode + " saved (" + formatPHP(totals.netTotal) + ").")
                        : ("Invoice " + dispCode + " (" + formatPHP(totals.netTotal) + ") submitted for Admin Review.")
                );
            } catch (err) {
                if (alertEl) {
                    alertEl.hidden = false;
                    alertEl.textContent = window.RoverDB.sanitizeError(err, "Unable to save billing report.");
                }
            } finally {
                if (!isModalReadOnly) {
                    if (draftBtn) draftBtn.disabled = false;
                    if (submitBtn) submitBtn.disabled = false;
                }
            }
        }

        [
            "calcBaseRateInput", "calcOdometerDeltaInput", "calcIncludedKmInput",
            "calcExcessKmRateInput", "calcTollFeesInput", "calcOvertimeInput",
            "calcDiscountModeSelect", "calcDiscountValueInput", "calcDiscountReasonInput",
            "calcVatModeSelect"
        ].forEach(function (id) {
            var el = document.getElementById(id);
            if (el) {
                el.addEventListener("input", updateLiveBreakdown);
                el.addEventListener("change", updateLiveBreakdown);
            }
        });

        var toggleDiscountEl = document.getElementById("toggleCorporateDiscount");
        if (toggleDiscountEl) {
            toggleDiscountEl.addEventListener("change", function () {
                var container = document.getElementById("discountFieldsContainer");
                if (container) container.hidden = !this.checked;
                if (!this.checked) {
                    var valEl = document.getElementById("calcDiscountValueInput");
                    var reasonEl = document.getElementById("calcDiscountReasonInput");
                    if (valEl) valEl.value = "0";
                    if (reasonEl) reasonEl.value = "";
                    var alertEl = document.getElementById("invoiceValidationAlert");
                    if (alertEl && !alertEl.hidden && alertEl.textContent.indexOf("Discount Remarks") !== -1) {
                        alertEl.hidden = true;
                        alertEl.textContent = "";
                    }
                }
                updateLiveBreakdown();
            });
        }

        var toggleRateOverridesBtn = document.getElementById("toggleRateOverridesBtn");
        if (toggleRateOverridesBtn) {
            toggleRateOverridesBtn.addEventListener("click", function () {
                var container = document.getElementById("rateOverridesContainer");
                if (!container) return;
                var nextExpanded = container.hidden;
                container.hidden = !nextExpanded;
                this.setAttribute("aria-expanded", nextExpanded ? "true" : "false");
            });
        }

        document.querySelectorAll("#billingFilterTabs .filter-btn").forEach(function (btn) {
            btn.addEventListener("click", function () {
                document.querySelectorAll("#billingFilterTabs .filter-btn").forEach(function (b) { b.classList.remove("active"); });
                btn.classList.add("active");
                currentFilter = btn.getAttribute("data-filter") || "all";
                billingPage = 1;
                renderAll();
            });
        });

        var searchInput = document.getElementById("billingSearchInput");
        if (searchInput) {
            searchInput.addEventListener("input", function (e) {
                currentSearch = e.target.value || "";
                billingPage = 1;
                renderAll();
            });
        }

        var refreshBtn = document.getElementById("refreshBillingLedgerBtn");
        if (refreshBtn) {
            refreshBtn.addEventListener("click", async function () {
                await loadLedger();
                showToast("Billing ledger synced with live completed trips.");
            });
        }

        var nextUnbilledBtn = document.getElementById("billNextCompletedBtn");
        if (nextUnbilledBtn) {
            nextUnbilledBtn.addEventListener("click", function () {
                var nextRow = buildRows().find(function (r) { return r.statusCategory === "ready" || r.statusCategory === "draft"; });
                if (nextRow) openInvoiceModal(nextRow.reservation.id);
            });
        }

        var exportCsvBtn = document.getElementById("exportBillingCsvBtn");
        if (exportCsvBtn) {
            exportCsvBtn.addEventListener("click", function () {
                var invoices = ledgerCache.invoices || [];
                var rows = [
                    ["Invoice ID", "Booking ID", "Client", "Unit", "Route", "Base Rate (PHP)", "Mileage Charge", "Tolls", "Overtime", "Discount", "VAT", "Net Total (PHP)", "Status"]
                ];
                invoices.forEach(function (inv) {
                    rows.push([
                        inv.invoiceId, inv.reservationId, inv.clientName, inv.vehicleModel,
                        inv.route, inv.baseRate, inv.mileageCharge, inv.tollFees, inv.overtimeSurcharge,
                        inv.discountAmount, inv.vatAmount, inv.netTotal,
                        window.RoverFormat.formatLabel(inv.billingStatusCode || inv.status)
                    ].map(function (v) { return '"' + String(v === undefined || v === null ? "" : v).replace(/"/g, '""') + '"'; }));
                });
                var csvContent = rows.map(function (r) { return r.join(","); }).join("\n");
                var blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
                var url = URL.createObjectURL(blob);
                var link = document.createElement("a");
                link.href = url;
                link.download = "rover_invoices_" + Date.now() + ".csv";
                link.click();
            });
        }

        var closeBtn = document.getElementById("closeInvoiceModalBtn");
        var cancelBtn = document.getElementById("cancelInvoiceModalBtn");
        var draftBtn = document.getElementById("saveDraftInvoiceBtn");
        var submitBtn = document.getElementById("submitInvoiceAdminBtn");
        var modalOverlay = document.getElementById("invoiceCalculatorModal");

        if (closeBtn) closeBtn.addEventListener("click", closeInvoiceModal);
        if (cancelBtn) cancelBtn.addEventListener("click", closeInvoiceModal);
        if (draftBtn) draftBtn.addEventListener("click", function () { handlePersistInvoice("draft"); });
        if (submitBtn) submitBtn.addEventListener("click", function () { handlePersistInvoice("pending_admin_review"); });
        if (modalOverlay) {
            modalOverlay.addEventListener("click", function (e) {
                if (e.target === modalOverlay) closeInvoiceModal();
            });
        }
        document.addEventListener("keydown", function (e) {
            if (e.key === "Escape" && modalOverlay && modalOverlay.classList.contains("active")) {
                closeInvoiceModal();
            }
        });

        await loadLedger();
    });
})();

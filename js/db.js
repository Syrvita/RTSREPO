/**
 * ROVER FLEET SYSTEMS - ASYNC SUPABASE REPOSITORY & ZERO-TRUST RBAC (js/db.js)
 * Scoped Multi-Page Architecture (MPA) backed by PostgreSQL + Supabase Auth + RLS.
 * Supports 1-to-many multi-vehicle dispatch via reservation_allocations.
 */

(function () {
    "use strict";

    // Purge any residual legacy offline storage keys on load
    function purgeLegacyStorage() {
        var keys = ["roverDB", "roverActiveSession", "activeSession"];
        keys.forEach(function (k) {
            try { if (typeof localStorage !== "undefined") localStorage.removeItem(k); } catch (e) {}
            try { if (typeof sessionStorage !== "undefined") sessionStorage.removeItem(k); } catch (e) {}
        });
    }
    purgeLegacyStorage();

    // =========================================================================
    // SHARED HUMAN-READABLE FORMATTER (ZERO RAW SNAKE_CASE IN VISIBLE UI)
    // =========================================================================

    var FORMAT_LABELS = {
        // Reservation & Allocation Statuses
        submitted: "Submitted",
        needs_correction: "Needs Correction",
        confirmed: "Confirmed",
        pending_dispatch: "Pending Dispatch",
        pending_vehicle: "Pending Vehicle",
        pending_driver: "Pending Driver",
        driver_assigned: "Driver Assigned",
        en_route: "En Route to Pickup",
        in_transit: "In Transit",
        completed: "Completed",
        cancelled: "Cancelled",

        // Billing & Payment Statuses / Methods
        draft: "Draft",
        pending_admin_review: "Pending Admin Review",
        returned_for_revision: "Returned for Revision",
        confirmed_released: "Confirmed & Released",
        unpaid: "Unpaid",
        verified: "Verified",
        failed: "Failed",
        under_verification: "Under Verification",
        cash: "Cash",
        bank_check: "Bank Check",
        online_deposit: "Online Deposit",

        // Vehicle / Driver / Account / KYC / Ignition / Role
        available: "Available",
        dispatched: "Dispatched",
        unavailable: "Unavailable",
        operational: "Operational",
        damaged: "Damaged",
        maintenance: "Maintenance",
        on_trip: "On Trip",
        off_duty: "Off Duty",
        pending: "Pending",
        active: "Active",
        suspended: "Suspended",
        rejected: "Rejected",
        approved: "Approved",
        on: "On",
        off: "Off",
        idle: "Idle",
        client: "Client",
        manager: "Manager",
        admin: "Admin",
        driver: "Driver",

        // Conflict RPC Codes
        direct_overlap: "Direct Schedule Overlap",
        rest_period_violation: "8-Hour Rest Period Violation"
    };

    var UPPERCASE_ACRONYMS = {
        sec: "SEC",
        dti: "DTI",
        bir: "BIR",
        lto: "LTO",
        id: "ID",
        kyc: "KYC",
        vat: "VAT",
        php: "PHP",
        rfid: "RFID",
        gps: "GPS",
        sla: "SLA",
        aml: "AML",
        or: "OR"
    };

    function formatLabel(value) {
        if (value === null || value === undefined) return "";
        var raw = String(value).trim();
        if (!raw) return "";
        var normalizedKey = raw.toLowerCase().replace(/[\s-]+/g, "_");
        if (Object.prototype.hasOwnProperty.call(FORMAT_LABELS, normalizedKey)) {
            return FORMAT_LABELS[normalizedKey];
        }
        var lowerRaw = raw.toLowerCase();
        if (Object.prototype.hasOwnProperty.call(FORMAT_LABELS, lowerRaw)) {
            return FORMAT_LABELS[lowerRaw];
        }
        if (raw.indexOf("_") !== -1) {
            return raw
                .split(/_+/)
                .filter(Boolean)
                .map(function (part) {
                    var lp = part.toLowerCase();
                    if (Object.prototype.hasOwnProperty.call(UPPERCASE_ACRONYMS, lp)) {
                        return UPPERCASE_ACRONYMS[lp];
                    }
                    return lp.charAt(0).toUpperCase() + lp.slice(1);
                })
                .join(" ");
        }
        return raw;
    }

    // Strictly the 5 approved Philippine commercial van/MPV fleet models
    var APPROVED_VEHICLE_MODELS = [
        "Toyota HiAce Commuter",
        "Nissan NV350 Urvan",
        "Hyundai Grand Starex",
        "Mitsubishi L300 FB",
        "Isuzu Traviz"
    ];

    var VEHICLE_SPECS = {
        "Toyota HiAce Commuter": { type: "Passenger Van", shortName: "HiAce", capacity: 15, dailyRatePhp: 5500 },
        "Nissan NV350 Urvan": { type: "Passenger Van", shortName: "NV350", capacity: 15, dailyRatePhp: 5200 },
        "Hyundai Grand Starex": { type: "Executive Shuttle", shortName: "Grand Starex", capacity: 11, dailyRatePhp: 6800 },
        "Mitsubishi L300 FB": { type: "Utility Shuttle", shortName: "L300 FB", capacity: 17, dailyRatePhp: 4200 },
        "Isuzu Traviz": { type: "Commercial Shuttle", shortName: "Traviz", capacity: 16, dailyRatePhp: 4700 }
    };

    function resolveCanonicalModel(inputModel) {
        var raw = String(inputModel || "").trim();
        if (!raw) return "";
        var lower = raw.toLowerCase();
        if (lower.includes("hiace") || lower.includes("grandia")) return "Toyota HiAce Commuter";
        if (lower.includes("nv350") || lower.includes("urvan")) return "Nissan NV350 Urvan";
        if (lower.includes("starex") || lower.includes("staria")) return "Hyundai Grand Starex";
        if (lower.includes("l300")) return "Mitsubishi L300 FB";
        if (lower.includes("traviz")) return "Isuzu Traviz";
        return "";
    }

    function inferVehicleMeta(modelName) {
        var canonical = resolveCanonicalModel(modelName);
        if (canonical && VEHICLE_SPECS[canonical]) {
            return VEHICLE_SPECS[canonical];
        }
        return { type: "Passenger Van", shortName: "Van", capacity: 14, dailyRatePhp: 5500 };
    }

    var VEHICLE_CATALOG_MAP = {
        "Toyota HiAce": {
            canonicalModel: "Toyota HiAce Commuter",
            variants: [
                { id: "hiace-commuter", label: "Commuter (Standard \u2014 15 Seats)", trim: "Commuter", tier: "Standard", capacity: 15, dailyRatePhp: 5500 },
                { id: "hiace-commuter-deluxe", label: "Commuter Deluxe (Corporate \u2014 15 Seats)", trim: "Commuter Deluxe", tier: "Corporate", capacity: 15, dailyRatePhp: 6000 },
                { id: "hiace-gl-grandia", label: "GL Grandia (Business \u2014 12 Seats)", trim: "GL Grandia", tier: "Business", capacity: 12, dailyRatePhp: 6500 },
                { id: "hiace-gl-grandia-tourer", label: "GL Grandia Tourer (Business High-Roof \u2014 14 Seats)", trim: "GL Grandia Tourer", tier: "Business High-Roof", capacity: 14, dailyRatePhp: 7000 },
                { id: "hiace-super-grandia-elite", label: "Super Grandia Elite (Luxury \u2014 10 Seats)", trim: "Super Grandia Elite", aliases: ["Super Grandia"], tier: "Luxury", capacity: 10, dailyRatePhp: 7500 },
                { id: "hiace-cargo", label: "Cargo (Cargo \u2014 3 Seats)", trim: "Cargo", tier: "Cargo", capacity: 3, dailyRatePhp: 4600 }
            ]
        },
        "Nissan NV350 Urvan": {
            canonicalModel: "Nissan NV350 Urvan",
            variants: [
                { id: "nv350-15", label: "Standard 15-Seater (Standard \u2014 15 Seats)", trim: "Standard 15-Seater", tier: "Standard", capacity: 15, dailyRatePhp: 5200 },
                { id: "nv350-18", label: "Standard 18-Seater (High-Capacity \u2014 18 Seats)", trim: "Standard 18-Seater", tier: "High-Capacity", capacity: 18, dailyRatePhp: 5800 },
                { id: "nv350-premium", label: "Premium High-Roof (Business \u2014 15 Seats)", trim: "Premium High-Roof", aliases: ["Premium"], tier: "Business", capacity: 15, dailyRatePhp: 6600 },
                { id: "nv350-cargo", label: "Cargo (Cargo \u2014 3 Seats)", trim: "Cargo", tier: "Cargo", capacity: 3, dailyRatePhp: 4400 }
            ]
        },
        "Hyundai Grand Starex / Staria": {
            canonicalModel: "Hyundai Grand Starex",
            variants: [
                { id: "staria-commuter", label: "Staria Commuter (Standard \u2014 11 Seats)", trim: "Staria Commuter", aliases: ["Commuter"], tier: "Standard", capacity: 11, dailyRatePhp: 6800 },
                { id: "starex-gls-urban", label: "Grand Starex GLS Urban (Business \u2014 11 Seats)", trim: "Grand Starex GLS Urban", aliases: ["GLS"], tier: "Business", capacity: 11, dailyRatePhp: 6800 },
                { id: "staria-gls-plus", label: "Staria GLS+ (Business \u2014 11 Seats)", trim: "Staria GLS+", tier: "Business", capacity: 11, dailyRatePhp: 7600 },
                { id: "staria-premium-plus", label: "Staria Premium+ / Lounge (Luxury \u2014 9 Seats)", trim: "Staria Premium+ / Lounge", aliases: ["Staria Premium+", "Premium / Lounge", "Lounge", "Premium"], tier: "Luxury", capacity: 9, dailyRatePhp: 8500 },
                { id: "starex-gl-super", label: "Grand Starex GL Super Express (High-Capacity \u2014 18 Seats)", trim: "Grand Starex GL Super Express", tier: "High-Capacity", capacity: 18, dailyRatePhp: 6200 },
                { id: "staria-cargo", label: "Staria Cargo (Cargo \u2014 3 Seats)", trim: "Staria Cargo", aliases: ["Cargo"], tier: "Cargo", capacity: 3, dailyRatePhp: 5000 }
            ]
        },
        "Mitsubishi L300": {
            canonicalModel: "Mitsubishi L300 FB",
            variants: [
                { id: "l300-fb-dual-ac", label: "L300 FB Exceed / Dual AC (Passenger FB \u2014 17 Seats)", trim: "L300 FB Exceed", aliases: ["L300 FB Body Dual AC", "FB Exceed", "Passenger FB"], tier: "Passenger FB", capacity: 17, dailyRatePhp: 4200 },
                { id: "l300-utility-van", label: "L300 Utility Van / Cargo (Cargo \u2014 3 Seats)", trim: "L300 Utility Van", aliases: ["Cargo / Utility", "Cargo", "Utility"], tier: "Cargo", capacity: 3, dailyRatePhp: 3800 }
            ]
        },
        "Isuzu Traviz": {
            canonicalModel: "Isuzu Traviz",
            variants: [
                { id: "traviz-l", label: "Traviz L Long Wheelbase (Utility / Passenger Van \u2014 16 Seats)", trim: "Traviz L Long Wheelbase", aliases: ["Traviz L", "Utility / Passenger Van (L)"], tier: "Utility / Passenger Van", capacity: 16, dailyRatePhp: 4700 },
                { id: "traviz-s", label: "Traviz S Short Wheelbase (Utility / Passenger Van \u2014 14 Seats)", trim: "Traviz S Short Wheelbase", aliases: ["Traviz S", "Utility / Passenger Van (S)"], tier: "Utility / Passenger Van", capacity: 14, dailyRatePhp: 4300 },
                { id: "traviz-cargo", label: "Traviz Cargo / Aluminum Van (Cargo \u2014 3 Seats)", trim: "Traviz Cargo / Aluminum Van", aliases: ["Cargo / Aluminum Van", "Aluminum Van", "Cargo"], tier: "Cargo", capacity: 3, dailyRatePhp: 4100 }
            ]
        }
    };

    var BASE_MODEL_ORDER = [
        "Toyota HiAce",
        "Nissan NV350 Urvan",
        "Hyundai Grand Starex / Staria",
        "Mitsubishi L300",
        "Isuzu Traviz"
    ];

    function baseModelFromInput(inputName) {
        var raw = String(inputName || "").trim();
        if (!raw) return "Toyota HiAce";
        if (VEHICLE_CATALOG_MAP[raw]) return raw;
        var lower = raw.toLowerCase();
        if (lower.includes("hiace") || lower.includes("grandia")) return "Toyota HiAce";
        if (lower.includes("nv350") || lower.includes("urvan")) return "Nissan NV350 Urvan";
        if (lower.includes("starex") || lower.includes("staria")) return "Hyundai Grand Starex / Staria";
        if (lower.includes("l300")) return "Mitsubishi L300";
        if (lower.includes("traviz")) return "Isuzu Traviz";
        return "Toyota HiAce";
    }

    function collectVariantKeys(v) {
        var keys = [v.label, v.fullLabel, v.id, v.trim];
        if (Array.isArray(v.aliases)) {
            keys = keys.concat(v.aliases);
        }
        return keys
            .map(function (k) { return String(k || "").trim().toLowerCase(); })
            .filter(Boolean);
    }

    function matchVariantExact(list, rawTarget) {
        var lowerTarget = String(rawTarget || "").trim().toLowerCase();
        if (!lowerTarget) return null;
        for (var i = 0; i < list.length; i++) {
            var keys = collectVariantKeys(list[i]);
            if (keys.indexOf(lowerTarget) !== -1) return list[i];
        }
        return null;
    }

    function matchVariantExactOrLongest(list, rawTarget) {
        var lowerTarget = String(rawTarget || "").trim().toLowerCase();
        if (!lowerTarget) return null;
        // Pass 1: exact case-insensitive trimmed equality
        var exact = matchVariantExact(list, lowerTarget);
        if (exact) return exact;
        // Pass 2: substring fallback sorted by descending key length
        var pairs = [];
        list.forEach(function (v) {
            collectVariantKeys(v).forEach(function (key) {
                pairs.push({ variant: v, key: key });
            });
        });
        pairs.sort(function (a, b) { return b.key.length - a.key.length; });
        for (var i = 0; i < pairs.length; i++) {
            if (lowerTarget.indexOf(pairs[i].key) !== -1) return pairs[i].variant;
        }
        for (var j = 0; j < pairs.length; j++) {
            if (pairs[j].key.indexOf(lowerTarget) !== -1) return pairs[j].variant;
        }
        return null;
    }

    var RoverVehicleCatalog = {
        getBaseModels: function () {
            return BASE_MODEL_ORDER.slice();
        },
        getCanonicalModel: function (baseModel) {
            var key = baseModelFromInput(baseModel);
            return VEHICLE_CATALOG_MAP[key] ? VEHICLE_CATALOG_MAP[key].canonicalModel : "Toyota HiAce Commuter";
        },
        getVariants: function (baseModel) {
            var key = baseModelFromInput(baseModel);
            var group = VEHICLE_CATALOG_MAP[key];
            if (!group) return [];
            return group.variants.map(function (v) {
                return Object.assign({}, v, {
                    defaultCapacity: v.capacity,
                    baseModel: key,
                    canonicalModel: group.canonicalModel,
                    fullLabel: key + " \u2014 " + v.label
                });
            });
        },
        findVariant: function (baseModel, variantLabelOrId) {
            var list = this.getVariants(baseModel);
            var target = String(variantLabelOrId || "").trim();
            if (!target) return list[0] || null;
            return matchVariantExactOrLongest(list, target) || list[0] || null;
        },
        resolveSelectionFromStored: function (requestedModel, dispatchNotes, explicitVariant) {
            var explicit = String(explicitVariant || "").trim();
            if (explicit) {
                var expParts = explicit.split(/\s+\u2014\s+|\s+-\s+/);
                var expBase = expParts.length > 1 ? baseModelFromInput(expParts[0]) : baseModelFromInput(requestedModel);
                var expRest = expParts.length > 1 ? expParts.slice(1).join(" \u2014 ").trim() : explicit;
                var expList = this.getVariants(expBase);
                var expMatched = matchVariantExactOrLongest(expList, expRest);
                return { baseModel: expBase, variant: expMatched || expList[0] || null };
            }

            var notes = String(dispatchNotes || "").trim();
            var m = notes.match(/Variant:\s*([^|;\n]+)/i);
            if (m && m[1]) {
                var rawVar = m[1].trim();
                var parts = rawVar.split(/\s+\u2014\s+|\s+-\s+/);
                var baseGuess = baseModelFromInput(parts[0] || requestedModel);
                var restLabel = parts.slice(1).join(" \u2014 ").trim() || rawVar;
                var found = this.findVariant(baseGuess, restLabel);
                if (found) return { baseModel: baseGuess, variant: found };
            }

            var fallbackBase = baseModelFromInput(requestedModel);
            var fallbackList = this.getVariants(fallbackBase);
            if (notes) {
                // Only exact match on untagged 2nd arg so free-text dispatch notes never falsely match substring keywords like "Cargo"
                var exactNoteMatch = matchVariantExact(fallbackList, notes);
                if (exactNoteMatch) return { baseModel: fallbackBase, variant: exactNoteMatch };
            }
            return { baseModel: fallbackBase, variant: fallbackList[0] || null };
        }
    };

    if (typeof window !== "undefined") {
        window.RoverVehicleCatalog = RoverVehicleCatalog;
    }

    function validateFutureScheduleWindow(startDt, endDt) {
        if (!startDt || !endDt || Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
            throw makeSafeError("Valid pickup and return date and time values are required.");
        }
        var now = new Date();
        var tomorrowStart = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 0, 0);
        if (startDt.getTime() < tomorrowStart.getTime()) {
            throw makeSafeError("Pickup date must be tomorrow or later. Past and same-day bookings are not allowed.");
        }
        if (startDt.getMinutes() % 10 !== 0 || endDt.getMinutes() % 10 !== 0) {
            throw makeSafeError("Pickup and return times must use strict 10-minute intervals (00, 10, 20, 30, 40, or 50).");
        }
        if (endDt.getTime() <= startDt.getTime()) {
            throw makeSafeError("Return date and time must be later than the pickup date and time.");
        }
        return true;
    }

    function formatUnitSummary(allocations) {
        var list = Array.isArray(allocations) ? allocations.filter(function (a) {
            return String(a.unitStatusCode || a.unit_status || "").toLowerCase() !== "cancelled";
        }) : [];
        var total = list.length;
        if (total === 0) return "0 Units";

        var counts = {};
        var order = [];
        list.forEach(function (a) {
            var modelName = (a.vehicle && a.vehicle.model) || a.requestedModel || a.requested_model || "Toyota HiAce Commuter";
            var meta = inferVehicleMeta(modelName);
            var key = meta.shortName;
            if (!counts[key]) {
                counts[key] = 0;
                order.push(key);
            }
            counts[key] += 1;
        });

        var breakdown = order.map(function (k) { return counts[k] + "x " + k; }).join(", ");
        var unitWord = total === 1 ? "Unit" : "Units";
        return total + " " + unitWord + " (" + breakdown + ")";
    }

    function formatIgnitionLabel(ignitionCode) {
        return formatLabel(ignitionCode || "idle");
    }

    function formatCurrencyPhp(amount) {
        var safe = Number(amount);
        var val = Number.isFinite(safe) ? Math.round(safe * 100) / 100 : 0;
        return "\u20B1" + val.toLocaleString("en-PH", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
    }

    function cleanFileName(pathOrName) {
        var base = String(pathOrName || "").split("?")[0].replace(/\\/g, "/").split("/").pop() || "";
        var cleaned = base.replace(/^(?:INV-[A-Za-z0-9-]+|[0-9a-f]{8}-[0-9a-f-]{27})_\d{10,}_/i, "");
        cleaned = cleaned.replace(/^\d{10,}(?:_\d+)?_/, "");
        return cleaned || base || "document";
    }

    function formatTime12h(d) {
        var rawH = d.getHours();
        var ampm = rawH >= 12 ? "PM" : "AM";
        var h12 = rawH % 12;
        if (h12 === 0) h12 = 12;
        var hh = h12 < 10 ? ("0" + h12) : String(h12);
        var mm = d.getMinutes() < 10 ? ("0" + d.getMinutes()) : String(d.getMinutes());
        return hh + ":" + mm + " " + ampm;
    }

    function formatScheduleTimestamp(isoStr) {
        if (!isoStr) return "Not Set";
        var d = new Date(isoStr);
        if (Number.isNaN(d.getTime())) return String(isoStr);
        var months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
        var mo = months[d.getMonth()];
        var day = d.getDate() < 10 ? ("0" + d.getDate()) : String(d.getDate());
        var yr = d.getFullYear();
        return mo + " " + day + ", " + yr + " \u2022 " + formatTime12h(d);
    }

    function formatScheduleRange(startIso, endIso) {
        if (!startIso) return "--";
        var s = new Date(startIso);
        if (Number.isNaN(s.getTime())) return String(startIso);
        if (!endIso) return formatScheduleTimestamp(startIso);
        var e = new Date(endIso);
        if (Number.isNaN(e.getTime())) return formatScheduleTimestamp(startIso);
        var sameDay = s.getFullYear() === e.getFullYear() &&
            s.getMonth() === e.getMonth() &&
            s.getDate() === e.getDate();
        if (sameDay) {
            return formatScheduleTimestamp(startIso) + " \u2013 " + formatTime12h(e);
        }
        return formatScheduleTimestamp(startIso) + " \u2013 " + formatScheduleTimestamp(endIso);
    }

    function formatLivePhtClock(dateObj) {
        var d = (dateObj instanceof Date && !Number.isNaN(dateObj.getTime())) ? dateObj : new Date();
        try {
            var parts = new Intl.DateTimeFormat("en-US", {
                timeZone: "Asia/Manila",
                month: "short",
                day: "2-digit",
                year: "numeric",
                hour: "2-digit",
                minute: "2-digit",
                hour12: true
            }).formatToParts(d);
            var map = {};
            parts.forEach(function (p) { map[p.type] = p.value; });
            return (map.month || "") + " " + (map.day || "") + ", " + (map.year || "") + " \u2022 " + (map.hour || "") + ":" + (map.minute || "") + " " + String(map.dayPeriod || "").toUpperCase() + " PHT";
        } catch (_e) {
            return formatScheduleTimestamp(d.toISOString()) + " PHT";
        }
    }

    var liveClockIntervalId = null;

    function updateAllLivePhtClocks() {
        if (typeof document === "undefined") return;
        var text = formatLivePhtClock(new Date());
        var nodes = document.querySelectorAll(".rover-live-clock, header.top-nav .timestamp:not(#telemetryClockDisplay):not([data-clock-custom])");
        for (var i = 0; i < nodes.length; i++) {
            nodes[i].textContent = text;
        }
    }

    function initLivePhtClocks() {
        if (typeof document === "undefined") return;
        updateAllLivePhtClocks();
        if (liveClockIntervalId === null && typeof window !== "undefined" && typeof window.setInterval === "function") {
            liveClockIntervalId = window.setInterval(updateAllLivePhtClocks, 15000);
        }
    }

    var RoverFormat = {
        formatLabel: formatLabel,
        formatStatus: formatLabel,
        formatConflictType: formatLabel,
        formatUnitSummary: formatUnitSummary,
        formatIgnitionLabel: formatIgnitionLabel,
        formatCurrencyPhp: formatCurrencyPhp,
        formatScheduleTimestamp: formatScheduleTimestamp,
        formatScheduleRange: formatScheduleRange,
        formatLivePhtClock: formatLivePhtClock,
        initLivePhtClocks: initLivePhtClocks,
        cleanFileName: cleanFileName
    };

    if (typeof window !== "undefined") {
        window.RoverFormat = RoverFormat;
    }

    if (typeof document !== "undefined") {
        if (document.readyState === "loading" && typeof document.addEventListener === "function") {
            document.addEventListener("DOMContentLoaded", initLivePhtClocks);
        } else {
            initLivePhtClocks();
        }
    }

    // =========================================================================
    // SHARED PAGINATION ENGINE (10 ROWS PER PAGE ACROSS ALL PORTALS)
    // =========================================================================
    var RoverPagination = {
        PAGE_SIZE: 10,

        paginate: function (items, page, pageSize) {
            var list = Array.isArray(items) ? items : [];
            var size = Math.max(1, Number(pageSize) || 10);
            var totalItems = list.length;
            var totalPages = Math.max(1, Math.ceil(totalItems / size));
            var requested = parseInt(page, 10);
            var currentPage = Number.isFinite(requested) ? Math.min(Math.max(1, requested), totalPages) : 1;
            var offset = (currentPage - 1) * size;
            var pageItems = list.slice(offset, offset + size);
            var startIdx = totalItems === 0 ? 0 : offset + 1;
            var endIdx = totalItems === 0 ? 0 : Math.min(totalItems, offset + pageItems.length);
            return {
                pageItems: pageItems,
                currentPage: currentPage,
                totalPages: totalPages,
                totalItems: totalItems,
                startIdx: startIdx,
                endIdx: endIdx
            };
        },

        getPageNumbers: function (currentPage, totalPages) {
            var total = Math.max(1, Number(totalPages) || 1);
            var cur = Math.min(Math.max(1, Number(currentPage) || 1), total);
            var pages = [];
            var i;
            if (total <= 7) {
                for (i = 1; i <= total; i++) pages.push(i);
                return pages;
            }
            if (cur <= 4) {
                return [1, 2, 3, 4, 5, "...", total];
            }
            if (cur >= total - 3) {
                return [1, "...", total - 4, total - 3, total - 2, total - 1, total];
            }
            return [1, "...", cur - 1, cur, cur + 1, "...", total];
        },

        renderBar: function (containerEl, state, onPageChange) {
            if (!containerEl || typeof document === "undefined") return;
            containerEl.textContent = "";
            if (!state || state.totalItems === 0) {
                containerEl.style.display = "none";
                return;
            }
            containerEl.style.display = "flex";
            containerEl.className = "rover-pagination-bar";

            var info = document.createElement("div");
            info.className = "rover-pagination-info";
            info.textContent = "Showing " + state.startIdx + "\u2013" + state.endIdx + " of " + state.totalItems + " records";
            containerEl.appendChild(info);

            var controls = document.createElement("div");
            controls.className = "rover-pagination-controls";

            var prevBtn = document.createElement("button");
            prevBtn.type = "button";
            prevBtn.className = "rover-page-btn rover-page-nav";
            prevBtn.textContent = "Previous";
            prevBtn.disabled = state.currentPage <= 1;
            prevBtn.addEventListener("click", function () {
                if (state.currentPage > 1 && typeof onPageChange === "function") {
                    onPageChange(state.currentPage - 1);
                }
            });
            controls.appendChild(prevBtn);

            var pageList = this.getPageNumbers(state.currentPage, state.totalPages);
            pageList.forEach(function (entry) {
                if (entry === "...") {
                    var ell = document.createElement("span");
                    ell.className = "rover-page-ellipsis";
                    ell.textContent = "...";
                    controls.appendChild(ell);
                } else {
                    var pBtn = document.createElement("button");
                    pBtn.type = "button";
                    pBtn.className = "rover-page-btn" + (entry === state.currentPage ? " active" : "");
                    pBtn.textContent = String(entry);
                    pBtn.setAttribute("data-page", String(entry));
                    if (entry === state.currentPage) pBtn.setAttribute("aria-current", "page");
                    pBtn.addEventListener("click", function () {
                        if (entry !== state.currentPage && typeof onPageChange === "function") {
                            onPageChange(entry);
                        }
                    });
                    controls.appendChild(pBtn);
                }
            });

            var nextBtn = document.createElement("button");
            nextBtn.type = "button";
            nextBtn.className = "rover-page-btn rover-page-nav";
            nextBtn.textContent = "Next";
            nextBtn.disabled = state.currentPage >= state.totalPages;
            nextBtn.addEventListener("click", function () {
                if (state.currentPage < state.totalPages && typeof onPageChange === "function") {
                    onPageChange(state.currentPage + 1);
                }
            });
            controls.appendChild(nextBtn);

            containerEl.appendChild(controls);
        }
    };

    // =========================================================================
    // SHARED DROPDOWN AVAILABILITY & CONFLICT EVALUATION ENGINE
    // =========================================================================
    function windowsOverlap(startA, endA, startB, endB, bufferHours) {
        if (!startA || !endA || !startB || !endB) return false;
        var aStart = new Date(startA).getTime();
        var aEnd = new Date(endA).getTime();
        var bStart = new Date(startB).getTime();
        var bEnd = new Date(endB).getTime();
        if (!Number.isFinite(aStart) || !Number.isFinite(aEnd) || !Number.isFinite(bStart) || !Number.isFinite(bEnd)) {
            return false;
        }
        if (aEnd <= aStart || bEnd <= bStart) return false;
        var bufMs = Math.max(0, Number(bufferHours) || 0) * 3600000;
        return aStart < (bEnd + bufMs) && (aEnd + bufMs) > bStart;
    }

    function readOtherSlotMap(mapOrObj, key) {
        if (!mapOrObj) return null;
        if (typeof mapOrObj.get === "function") {
            return mapOrObj.has(key) ? mapOrObj.get(key) : null;
        }
        return Object.prototype.hasOwnProperty.call(mapOrObj, key) ? mapOrObj[key] : null;
    }

    var RoverAvailability = {
        windowsOverlap: windowsOverlap,

        evaluateVehicleAvailability: function (opts) {
            var vehicle = opts && opts.vehicle;
            if (!vehicle) return { available: false, isCurrent: false, reason: "Unavailable" };

            var currentId = opts.currentSlotVehicleId || null;
            var otherUnit = readOtherSlotMap(opts.selectedOtherSlotsMap, vehicle.id);
            if (otherUnit !== null && otherUnit !== undefined) {
                return { available: false, isCurrent: false, reason: "Already Selected in Unit " + otherUnit };
            }

            var cond = String(vehicle.condition_status || "operational").toLowerCase();
            if (cond !== "operational") {
                return { available: false, isCurrent: false, reason: formatLabel(cond) };
            }
            if (currentId && vehicle.id === currentId) {
                return { available: true, isCurrent: true, reason: "Current Assignment" };
            }
            var avail = String(vehicle.availability_status || "available").toLowerCase();
            if (avail !== "available") {
                return { available: false, isCurrent: false, reason: formatLabel(avail) };
            }

            var reservations = Array.isArray(opts.reservations) ? opts.reservations : [];
            var excludeId = opts.excludeAllocationId || null;
            var startIso = opts.startIso;
            var endIso = opts.endIso;

            if (startIso && endIso) {
                for (var i = 0; i < reservations.length; i++) {
                    var res = reservations[i];
                    if (!res || res.statusCode === "cancelled" || res.statusCode === "completed") continue;
                    var allocs = Array.isArray(res.allocations) ? res.allocations : [];
                    var matchedSlot = allocs.some(function (a) {
                        return a && a.vehicleId === vehicle.id && a.id !== excludeId &&
                            a.unitStatusCode !== "cancelled" && a.unitStatusCode !== "completed";
                    });
                    var legacyMatch = allocs.length === 0 && res.vehicleId === vehicle.id && !excludeId;
                    if ((matchedSlot || legacyMatch) && windowsOverlap(startIso, endIso, res.startTime, res.endTime, 0)) {
                        return { available: false, isCurrent: false, reason: "Overlapping Booking " + res.displayId };
                    }
                }
            }

            return { available: true, isCurrent: false, reason: null };
        },

        evaluateDriverAvailability: function (opts) {
            var driver = opts && opts.driver;
            if (!driver) return { available: false, isCurrent: false, reason: "Unavailable" };

            var currentId = opts.currentSlotDriverId || null;
            var otherUnit = readOtherSlotMap(opts.selectedOtherSlotsMap, driver.id);
            if (otherUnit !== null && otherUnit !== undefined) {
                return { available: false, isCurrent: false, reason: "Already Selected in Unit " + otherUnit };
            }

            var duty = String(driver.duty_status || "available").toLowerCase();
            if (duty !== "available") {
                return { available: false, isCurrent: false, reason: formatLabel(duty) };
            }
            if (currentId && driver.id === currentId) {
                return { available: true, isCurrent: true, reason: "Current Assignment" };
            }

            var reservations = Array.isArray(opts.reservations) ? opts.reservations : [];
            var excludeId = opts.excludeAllocationId || null;
            var startIso = opts.startIso;
            var endIso = opts.endIso;

            if (startIso && endIso) {
                for (var i = 0; i < reservations.length; i++) {
                    var res = reservations[i];
                    if (!res || res.statusCode === "cancelled" || res.statusCode === "completed") continue;
                    var allocs = Array.isArray(res.allocations) ? res.allocations : [];
                    var matchedSlot = allocs.some(function (a) {
                        return a && a.driverId === driver.id && a.id !== excludeId &&
                            a.unitStatusCode !== "cancelled" && a.unitStatusCode !== "completed";
                    });
                    var legacyMatch = allocs.length === 0 && res.driverId === driver.id && !excludeId;
                    if (matchedSlot || legacyMatch) {
                        if (windowsOverlap(startIso, endIso, res.startTime, res.endTime, 0)) {
                            return { available: false, isCurrent: false, reason: "Overlapping Shift " + res.displayId };
                        }
                        if (windowsOverlap(startIso, endIso, res.startTime, res.endTime, 8)) {
                            return { available: false, isCurrent: false, reason: "8-Hr Rest Violation (" + res.displayId + ")" };
                        }
                    }
                }
            }

            return { available: true, isCurrent: false, reason: null };
        },

        populateGroupedSelect: function (selectEl, entries, placeholderText, selectedValue) {
            if (!selectEl || typeof document === "undefined") return;
            selectEl.textContent = "";

            var blank = document.createElement("option");
            blank.value = "";
            blank.textContent = placeholderText || "-- Select Option --";
            selectEl.appendChild(blank);

            var list = Array.isArray(entries) ? entries : [];
            var availList = list.filter(function (e) { return e.available !== false; });
            var unavailList = list.filter(function (e) { return e.available === false; });
            var recList = availList.filter(function (e) { return e.isRecommended === true; });
            var otherAvailList = availList.filter(function (e) { return e.isRecommended !== true; });

            function appendOptionGroup(labelText, items, isDisabled) {
                if (!items.length) return;
                var grp = document.createElement("optgroup");
                grp.label = labelText;
                items.forEach(function (e) {
                    var opt = document.createElement("option");
                    opt.value = e.value;
                    if (isDisabled) {
                        opt.disabled = true;
                        opt.textContent = e.label + " \u2014 " + (e.reason || "Unavailable");
                    } else {
                        opt.textContent = e.isCurrent ? (e.label + " (Current Assignment)") : e.label;
                    }
                    grp.appendChild(opt);
                });
                selectEl.appendChild(grp);
            }

            if (recList.length > 0) {
                appendOptionGroup("Recommended \u2014 Matching Requested Variant", recList, false);
                appendOptionGroup("Other Available Units", otherAvailList, false);
            } else {
                appendOptionGroup("Available", availList, false);
            }
            appendOptionGroup("Unavailable", unavailList, true);

            if (selectedValue) {
                var match = Array.from(selectEl.options).some(function (o) { return o.value === selectedValue && !o.disabled; });
                selectEl.value = match ? selectedValue : "";
            } else {
                selectEl.value = "";
            }
        }
    };

    if (typeof window !== "undefined") {
        window.RoverPagination = RoverPagination;
        window.RoverAvailability = RoverAvailability;
    }

    // Deterministic Metro Manila & Luzon Corridor Zones for Corridor SVG Map
    var ROVER_GPS_HUB_ZONES = {
        "Clark Logistics Hub": {
            gpsHub: "Clark Logistics Hub",
            corridor: "Clark Logistics Hub \u2022 NLEX North Depot",
            lat: 15.1859,
            lng: 120.5600,
            mapX: 22,
            mapY: 14
        },
        "NLEX Corridor": {
            gpsHub: "NLEX Corridor",
            corridor: "NLEX Km 42 \u2022 Bocaue Toll Plaza",
            lat: 14.7982,
            lng: 120.9278,
            mapX: 39,
            mapY: 28
        },
        "Manila Port Area": {
            gpsHub: "Manila Port Area",
            corridor: "Manila Port Area \u2022 Pier 15 Staging",
            lat: 14.5905,
            lng: 120.9675,
            mapX: 34,
            mapY: 49
        },
        "Ortigas Hub": {
            gpsHub: "Ortigas Hub",
            corridor: "Ortigas Center \u2022 C-5 Staging Bay",
            lat: 14.5869,
            lng: 121.0614,
            mapX: 67,
            mapY: 48
        },
        "Makati CBD": {
            gpsHub: "Makati CBD",
            corridor: "Makati CBD Depot \u2022 Ayala Corridor",
            lat: 14.5547,
            lng: 121.0244,
            mapX: 50,
            mapY: 60
        },
        "BGC Taguig": {
            gpsHub: "BGC Taguig",
            corridor: "BGC Taguig Hub \u2022 High Street South",
            lat: 14.5515,
            lng: 121.0510,
            mapX: 68,
            mapY: 64
        },
        "NAIA Terminal": {
            gpsHub: "NAIA Terminal",
            corridor: "NAIA Terminal 3 \u2022 Commercial Bay 4",
            lat: 14.5204,
            lng: 121.0138,
            mapX: 43,
            mapY: 74
        },
        "Laguna Technopark": {
            gpsHub: "Laguna Technopark",
            corridor: "SLEX South \u2022 Laguna Technopark Hub",
            lat: 14.2581,
            lng: 121.0725,
            mapX: 66,
            mapY: 88
        }
    };

    if (typeof window !== "undefined") {
        window.ROVER_GPS_HUB_ZONES = ROVER_GPS_HUB_ZONES;

        window.ROVER_UTILS = {
            escapeHtml: function (str) {
                if (str === null || str === undefined) return "";
                return String(str)
                    .replace(/&/g, "&amp;")
                    .replace(/</g, "&lt;")
                    .replace(/>/g, "&gt;")
                    .replace(/"/g, "&quot;")
                    .replace(/'/g, "&#039;");
            }
        };
        window.escapeHTML = window.ROVER_UTILS.escapeHtml;

        window.ROVER_UI = {
            formatPHP: formatCurrencyPhp,
            showToast: function (message, tone) {
                if (typeof document === "undefined" || !document.body) return;
                var existing = document.getElementById("roverGlobalToast");
                if (existing && typeof existing.remove === "function") {
                    existing.remove();
                }
                var toast = document.createElement("div");
                toast.id = "roverGlobalToast";
                var safeTone = tone === "error" ? "toast-error" : (tone === "info" ? "toast-info" : "toast-success");
                toast.className = "rover-global-toast " + safeTone;
                toast.setAttribute("role", "status");
                toast.setAttribute("aria-live", "polite");
                toast.textContent = String(message || "");
                document.body.appendChild(toast);
                if (typeof window.setTimeout === "function") {
                    window.setTimeout(function () {
                        if (toast && typeof toast.remove === "function") toast.remove();
                    }, 4400);
                }
            }
        };
    }

    var ROLE_ROUTES = {
        admin: "admin.html",
        manager: "manager.html",
        driver: "driver.html",
        client: "client.html"
    };

    var PLATE_REGEX = /^[A-Z]{3}-[0-9]{4}$/;
    var ALLOWED_KYC_MIMES = ["application/pdf", "image/jpeg", "image/png"];
    var MAX_KYC_BYTES = 5 * 1024 * 1024;
    var ALLOWED_PAYMENT_MIMES = ["image/jpeg", "image/png", "application/pdf"];
    var MAX_PAYMENT_BYTES = 5 * 1024 * 1024;
    var CANCELLABLE_CLIENT_STATUSES = [
        "submitted",
        "needs_correction",
        "confirmed",
        "pending_dispatch",
        "driver_assigned"
    ];

    function isClientCancellableStatus(statusCode) {
        var code = String(statusCode || "").trim().toLowerCase();
        return CANCELLABLE_CLIENT_STATUSES.indexOf(code) !== -1;
    }

    function evaluateCancellationEligibility(booking, nowDate) {
        var statusCode = String((booking && (booking.statusCode || booking.status)) || "").trim().toLowerCase();
        var startIso = booking && (booking.start_datetime || booking.startTime || booking.pickup_datetime);

        if (!isClientCancellableStatus(statusCode)) {
            return {
                showButton: false,
                allowed: false,
                withinCutoff: false,
                remainingHours: null,
                reasonLabel: "",
                tooltip: ""
            };
        }

        var nowMs = (nowDate instanceof Date)
            ? nowDate.getTime()
            : (typeof nowDate === "number" && Number.isFinite(nowDate) ? nowDate : Date.now());
        var startMs = startIso ? new Date(startIso).getTime() : NaN;
        var remainingHours = Number.isFinite(startMs) ? ((startMs - nowMs) / 3600000) : 0;

        if (remainingHours >= 24) {
            return {
                showButton: true,
                allowed: true,
                withinCutoff: false,
                remainingHours: remainingHours,
                reasonLabel: "",
                tooltip: ""
            };
        }

        return {
            showButton: true,
            allowed: false,
            withinCutoff: true,
            remainingHours: remainingHours,
            reasonLabel: "Within 24h Cutoff",
            tooltip: "Cancellations must be submitted at least 24 hours before scheduled pickup"
        };
    }

    function validatePaymentProofFile(file) {
        if (!file) {
            throw createDomainError("Please select a payment proof file (.jpg, .png, or .pdf).");
        }
        var mime = String(file.type || "").trim().toLowerCase();
        var nameLower = String(file.name || "").trim().toLowerCase();
        var canonicalMime = null;
        if (mime) {
            if (ALLOWED_PAYMENT_MIMES.indexOf(mime) === -1) {
                throw createDomainError("Unsupported proof format. Upload JPG, PNG, or PDF only.");
            }
            canonicalMime = mime;
        } else if (/\.jpe?g$/.test(nameLower)) {
            canonicalMime = "image/jpeg";
        } else if (/\.png$/.test(nameLower)) {
            canonicalMime = "image/png";
        } else if (/\.pdf$/.test(nameLower)) {
            canonicalMime = "application/pdf";
        } else {
            throw createDomainError("Unsupported proof format. Upload JPG, PNG, or PDF only.");
        }
        if (Number(file.size || 0) > MAX_PAYMENT_BYTES) {
            throw createDomainError("Payment proof exceeds the 5 MB maximum upload size.");
        }
        if (Number(file.size || 0) <= 0) {
            throw createDomainError("Selected payment proof file is empty.");
        }
        return canonicalMime;
    }

    function getClient() {
        if (typeof window === "undefined" || !window.supabaseClient) {
            throw new Error("Supabase client is not initialized. Verify js/supabase-config.js and network access.");
        }
        return window.supabaseClient;
    }

    function safeQuery(promiseLike) {
        return Promise.resolve(promiseLike).catch(function () {
            return { data: null, error: null };
        });
    }

    function isUuid(val) {
        return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(val || "").trim());
    }

    function shortCode(id, prefix) {
        var raw = String(id || "").trim();
        if (!raw) return prefix + "-0000";
        if (isUuid(raw)) {
            return prefix + "-" + raw.replace(/-/g, "").slice(0, 6).toUpperCase();
        }
        return raw;
    }

    function sanitizeFileName(name) {
        return String(name || "document.pdf")
            .replace(/[^a-zA-Z0-9._-]/g, "_")
            .replace(/_+/g, "_")
            .slice(0, 120);
    }

    function createDomainError(message) {
        var err = new Error(String(message || "Operation could not be completed."));
        err.isUserFacing = true;
        err.isSanitized = true;
        return err;
    }

    function sanitizeError(err, fallback) {
        var defaultMsg = fallback || "Operation could not be completed. Please try again.";
        if (!err) return defaultMsg;
        if (typeof err === "object" && err.isUserFacing === true && typeof err.message === "string" && err.message.trim()) {
            return err.message.trim();
        }
        if (typeof err === "string") {
            return /select |insert |update |delete |postgres|pg_/i.test(err) ? defaultMsg : err;
        }
        if (err.isSanitized) return err.message || defaultMsg;

        var code = String(err.code || err.status || "").trim();
        var msgStr = typeof err.message === "string" ? err.message.trim() : "";
        var rawMsg = msgStr.toLowerCase();

        if ((code === "P0001" || err.preserveServerMessage === true) && msgStr && !/\b(select|insert|update|delete)\b[\s\S]*\b(from|into|set)\b|pg_catalog/i.test(msgStr)) {
            return msgStr;
        }

        if (rawMsg.includes("invalid login credentials")) {
            return "Invalid corporate email or password.";
        }
        if (rawMsg.includes("email not confirmed")) {
            return "Corporate email verification is pending. Check your inbox or contact ROVER Compliance.";
        }
        if (rawMsg.includes("user already registered") || rawMsg.includes("already been registered")) {
            return "An account with this email address already exists.";
        }
        if (rawMsg.includes("password should be at least") || rawMsg.includes("weak password")) {
            return "Password must meet minimum strength requirements (at least 6 characters).";
        }
        if (code === "429" || rawMsg.includes("rate limit")) {
            return "Too many requests sent recently. Please wait briefly and try again.";
        }
        if (code === "23505" || rawMsg.includes("duplicate key")) {
            return "A duplicate record already exists (check unique plate number, email, or reservation invoice).";
        }
        if (code === "42501" || rawMsg.includes("row-level security") || rawMsg.includes("permission denied")) {
            return "Authorization denied by security policy for your account role.";
        }
        if (code === "23503" || rawMsg.includes("foreign key")) {
            return "Referenced fleet vehicle, driver, or client record does not exist.";
        }
        if (code === "23514" || rawMsg.includes("check constraint")) {
            return "Submitted status or field value violates PostgreSQL data constraints.";
        }
        return defaultMsg;
    }

    function makeSafeError(err, fallback) {
        if (typeof err === "string") {
            return createDomainError(err);
        }
        var e = new Error(sanitizeError(err, fallback));
        e.isSanitized = true;
        return e;
    }

    async function nextPrefixedId(tableName, prefix, digits, startBase) {
        var sb = getClient();
        var maxNum = (startBase || 1001) - 1;
        var re = new RegExp("^" + prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "(\\d+)$");
        var res = await sb.from(tableName).select("id");
        if (!res.error && Array.isArray(res.data)) {
            res.data.forEach(function (row) {
                var m = re.exec(String(row.id || "").trim());
                if (m) {
                    var n = parseInt(m[1], 10);
                    if (Number.isFinite(n) && n > maxNum) maxNum = n;
                }
            });
        }
        var next = maxNum + 1;
        return prefix + String(next).padStart(digits || 4, "0");
    }

    function formatDateTimeRange(startIso, endIso) {
        return formatScheduleRange(startIso, endIso);
    }

    function formatSingleDateTime(iso) {
        if (!iso) return "\u2014";
        var d = new Date(iso);
        if (Number.isNaN(d.getTime())) return String(iso);
        return d.toLocaleString("en-PH", {
            month: "short",
            day: "2-digit",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit",
            hour12: true
        });
    }

    function computeBillableDays(startIso, endIso) {
        if (!startIso || !endIso) return 1;
        var s = new Date(startIso).getTime();
        var e = new Date(endIso).getTime();
        if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return 1;
        var hours = (e - s) / 3600000;
        return Math.max(1, Math.ceil(hours / 12));
    }

    function validateVehiclePayload(payload) {
        var canonicalModel = resolveCanonicalModel(payload && payload.model);
        var plate = String((payload && (payload.plate_number || payload.plate)) || "").trim().toUpperCase();
        var meta = inferVehicleMeta(canonicalModel);
        var rate = Number(payload && payload.daily_rate_php !== undefined ? payload.daily_rate_php : meta.dailyRatePhp);
        var odo = Number(payload && payload.odometer_km !== undefined ? payload.odometer_km : 0);

        if (!canonicalModel) {
            throw makeSafeError("Unapproved vehicle model. Only approved Philippine commercial van/MPV fleet models (Toyota HiAce Commuter, Nissan NV350 Urvan, Hyundai Grand Starex, Mitsubishi L300 FB, Isuzu Traviz) are permitted.");
        }
        if (!PLATE_REGEX.test(plate)) {
            throw makeSafeError("Invalid Philippine LTO plate format. Required format: AAA-0000 (e.g., NCL-8821).");
        }
        if (!Number.isFinite(rate) || rate <= 0) {
            throw makeSafeError("Daily rate must be a positive Philippine Peso amount.");
        }
        if (!Number.isFinite(odo) || odo < 0) {
            throw makeSafeError("Odometer reading must be a non-negative integer.");
        }
        return {
            model: canonicalModel,
            plate_number: plate,
            daily_rate_php: Math.round(rate * 100) / 100,
            odometer_km: Math.round(odo)
        };
    }

    function validateKycFile(file) {
        if (!file) {
            throw makeSafeError("Please select a valid KYC document file (PDF, JPG, or PNG).");
        }
        if (ALLOWED_KYC_MIMES.indexOf(file.type) === -1) {
            throw makeSafeError("Unsupported file type for \"" + sanitizeFileName(file.name) + "\". Allowed: PDF, JPEG, PNG.");
        }
        if (file.size <= 0 || file.size > MAX_KYC_BYTES) {
            throw makeSafeError("File \"" + sanitizeFileName(file.name) + "\" exceeds the 5 MB compliance upload limit.");
        }
        return true;
    }

    function resolveZoneCoords(unit, idx) {
        var hubStr = String((unit && (unit.gps_hub || unit.corridor)) || "").toLowerCase();
        var matchedZone = null;
        if (hubStr.includes("clark")) matchedZone = ROVER_GPS_HUB_ZONES["Clark Logistics Hub"];
        else if (hubStr.includes("nlex") || hubStr.includes("bocaue")) matchedZone = ROVER_GPS_HUB_ZONES["NLEX Corridor"];
        else if (hubStr.includes("ortigas")) matchedZone = ROVER_GPS_HUB_ZONES["Ortigas Hub"];
        else if (hubStr.includes("makati") || hubStr.includes("ayala")) matchedZone = ROVER_GPS_HUB_ZONES["Makati CBD"];
        else if (hubStr.includes("bgc") || hubStr.includes("taguig")) matchedZone = ROVER_GPS_HUB_ZONES["BGC Taguig"];
        else if (hubStr.includes("naia") || hubStr.includes("airport")) matchedZone = ROVER_GPS_HUB_ZONES["NAIA Terminal"];
        else if (hubStr.includes("laguna") || hubStr.includes("slex")) matchedZone = ROVER_GPS_HUB_ZONES["Laguna Technopark"];
        else if (hubStr.includes("manila") || hubStr.includes("port") || hubStr.includes("pier")) matchedZone = ROVER_GPS_HUB_ZONES["Manila Port Area"];

        var baseX = matchedZone ? matchedZone.mapX : 50;
        var baseY = matchedZone ? matchedZone.mapY : 52;

        if (!matchedZone && typeof unit.lat === "number" && typeof unit.lng === "number") {
            var normY = 88 - ((unit.lat - 14.20) / (15.22 - 14.20)) * 74;
            var normX = 20 + ((unit.lng - 120.52) / (121.12 - 120.52)) * 62;
            baseX = Number.isFinite(normX) ? normX : 50;
            baseY = Number.isFinite(normY) ? normY : 52;
        }

        var angle = (idx * 137.5) * (Math.PI / 180);
        var radius = (idx % 4) * 1.45;
        return {
            mapX: Math.max(8, Math.min(92, Number((baseX + Math.cos(angle) * radius).toFixed(1)))),
            mapY: Math.max(8, Math.min(92, Number((baseY + Math.sin(angle) * radius).toFixed(1))))
        };
    }

    var ALLOWED_VEHICLE_IMAGE_MIMES = ["image/jpeg", "image/png", "image/webp"];
    var MAX_VEHICLE_IMAGE_BYTES = 5 * 1024 * 1024;
    var VEHICLE_OPTIONAL_COLUMNS = ["rfid_systems", "tollway_rfid", "installed_features", "image_url", "image_transform"];
    var RESERVATION_OPTIONAL_ROUTE_COLUMNS = [
        "route_stops",
        "pickup_lat",
        "pickup_lng",
        "destination_lat",
        "destination_lng",
        "estimated_distance_km",
        "estimated_duration_text"
    ];

    function findMissingColumnInError(errorObj, candidateCols) {
        if (!errorObj) return null;
        var code = String(errorObj.code || "");
        if (code !== "42703" && code !== "PGRST204") return null;
        var msg = String(errorObj.message || "");
        for (var i = 0; i < candidateCols.length; i++) {
            var col = candidateCols[i];
            var matched = msg.indexOf("'" + col + "'") !== -1 ||
                msg.indexOf("\"" + col + "\"") !== -1 ||
                msg.indexOf("." + col + " ") !== -1 ||
                new RegExp("\\b" + col + "\\b").test(msg);
            if (matched) return col;
        }
        return null;
    }

    async function executeReservationMutationWithRouteColumns(opFn, payloadObj, cleanStops, baseNotes) {
        var attempt = Object.assign({}, payloadObj);
        for (var i = 0; i < RESERVATION_OPTIONAL_ROUTE_COLUMNS.length + 1; i++) {
            var res = await opFn(attempt);
            if (!res.error) return res;
            var missingCol = findMissingColumnInError(res.error, RESERVATION_OPTIONAL_ROUTE_COLUMNS);
            if (!missingCol || !Object.prototype.hasOwnProperty.call(attempt, missingCol)) {
                return res;
            }
            if (missingCol === "route_stops" && Array.isArray(cleanStops) && cleanStops.length > 0) {
                var stopsSummary = "Stops: " + cleanStops.map(function (s, idx) {
                    return (idx + 1) + ") " + (s.address || (s.lat + "," + s.lng));
                }).join(" -> ");
                var existingNotes = String(attempt.dispatch_notes || baseNotes || "").trim();
                if (existingNotes.indexOf(stopsSummary) === -1) {
                    attempt.dispatch_notes = existingNotes ? (stopsSummary + " | " + existingNotes) : stopsSummary;
                }
            }
            delete attempt[missingCol];
        }
        return await opFn(attempt);
    }

    function normalizeImageTransform(raw) {
        var obj = (raw && typeof raw === "object") ? raw : {};
        var scale = Number(obj.scale);
        var x = Number(obj.x);
        var y = Number(obj.y);
        if (!Number.isFinite(scale)) scale = 1;
        if (!Number.isFinite(x)) x = 50;
        if (!Number.isFinite(y)) y = 50;
        scale = Math.max(1, Math.min(2, Math.round(scale * 100) / 100));
        x = Math.max(0, Math.min(100, Math.round(x)));
        y = Math.max(0, Math.min(100, Math.round(y)));
        return { scale: scale, x: x, y: y };
    }

    function normalizeInstalledFeatures(rawFeatures, legacyRfid) {
        if (Array.isArray(rawFeatures)) {
            var seen = {};
            var out = [];
            rawFeatures.forEach(function (item) {
                var val = String(item || "").trim();
                if (!val || seen[val]) return;
                seen[val] = true;
                out.push(val);
            });
            return out;
        }
        if (typeof legacyRfid === "string") {
            var rawStr = legacyRfid.trim();
            var lower = rawStr.toLowerCase();
            if (!rawStr || lower === "none") return [];
            var parsed = [];
            if (lower.indexOf("autosweep") !== -1) parsed.push("Autosweep RFID");
            if (lower.indexOf("easytrip") !== -1) parsed.push("Easytrip RFID");
            return parsed;
        }
        return [];
    }

    function buildLegacyRfidString(installedFeatures) {
        var arr = Array.isArray(installedFeatures) ? installedFeatures : [];
        var rfids = arr.filter(function (item) {
            return String(item || "").toLowerCase().indexOf("rfid") !== -1;
        });
        return rfids.length > 0 ? rfids.join(", ") : "None";
    }

    async function executeVehicleMutationWithOptionalColumns(opFn, payloadObj) {
        var attempt = Object.assign({}, payloadObj);
        for (var i = 0; i < VEHICLE_OPTIONAL_COLUMNS.length + 1; i++) {
            var res = await opFn(attempt);
            if (!res.error) return res;
            var code = String(res.error.code || "");
            if (code !== "42703" && code !== "PGRST204") return res;
            var msg = String(res.error.message || "");
            var dropped = null;
            for (var c = 0; c < VEHICLE_OPTIONAL_COLUMNS.length; c++) {
                var col = VEHICLE_OPTIONAL_COLUMNS[c];
                if (!Object.prototype.hasOwnProperty.call(attempt, col)) continue;
                var quotedMatch = msg.indexOf("'" + col + "'") !== -1 ||
                    msg.indexOf("\"" + col + "\"") !== -1 ||
                    msg.indexOf("." + col + " ") !== -1 ||
                    new RegExp("\\b" + col + "\\b").test(msg);
                if (quotedMatch) {
                    dropped = col;
                    break;
                }
            }
            if (!dropped) return res;
            delete attempt[dropped];
        }
        return await opFn(attempt);
    }

    function parseValidSeatingCapacity(raw) {
        if (raw === null || raw === undefined || raw === "") return null;
        var n = parseInt(raw, 10);
        if (!Number.isFinite(n) || n < 1 || n > 60) return null;
        return n;
    }

    function normalizeVehicle(v, idx) {
        if (!v) return null;
        var meta = inferVehicleMeta(v.model);
        var rawVariant = (typeof v.variant === "string" && v.variant.trim())
            ? v.variant.trim()
            : ((typeof v.trim === "string" && v.trim.trim()) ? v.trim.trim() : "");
        var catResolved = RoverVehicleCatalog.resolveSelectionFromStored(v.model, "", rawVariant);
        var resolvedVariant = catResolved && catResolved.variant ? catResolved.variant : null;
        var exactOrLongestVariantMatch = rawVariant && catResolved
            ? matchVariantExactOrLongest(RoverVehicleCatalog.getVariants(catResolved.baseModel), rawVariant)
            : null;
        var displayVariantLabel = rawVariant
            ? (exactOrLongestVariantMatch ? exactOrLongestVariantMatch.label : rawVariant)
            : (resolvedVariant ? resolvedVariant.label : null);
        var displayVariantFullLabel = displayVariantLabel
            ? ((catResolved ? catResolved.baseModel : meta.shortName) + " \u2014 " + displayVariantLabel)
            : (v.model || "Toyota HiAce Commuter");
        var coords = resolveZoneCoords(v, idx || 0);
        var availCode = String(v.availability_status || "available").toLowerCase();
        var condCode = String(v.condition_status || "operational").toLowerCase();
        var ignitionCode = String(v.ignition_status || "idle").toLowerCase();
        if (ignitionCode !== "on" && ignitionCode !== "off" && ignitionCode !== "idle") {
            ignitionCode = condCode === "maintenance" ? "off" : "idle";
        }

        var uiStatus = formatLabel(availCode);
        if (condCode === "maintenance" || condCode === "damaged") {
            uiStatus = formatLabel(condCode);
        }

        var installedFeatures = normalizeInstalledFeatures(v.installed_features, v.rfid_systems || v.tollway_rfid);
        var imageUrl = (typeof v.image_url === "string" && v.image_url.trim()) ? v.image_url.trim() : null;
        var imageTransform = normalizeImageTransform(v.image_transform);
        var dbCapacity = parseValidSeatingCapacity(
            v.seating_capacity !== undefined && v.seating_capacity !== null
                ? v.seating_capacity
                : v.capacity
        );
        var defaultCatCap = exactOrLongestVariantMatch
            ? Number(exactOrLongestVariantMatch.defaultCapacity)
            : (resolvedVariant ? Number(resolvedVariant.defaultCapacity) : meta.capacity);
        var resolvedCapacity = dbCapacity !== null ? dbCapacity : defaultCatCap;

        return Object.assign({}, v, {
            id: v.id,
            displayId: shortCode(v.id, "RV"),
            plate: v.plate_number || "N/A",
            plate_number: v.plate_number || "N/A",
            model: v.model || "Toyota HiAce Commuter",
            baseModel: catResolved ? catResolved.baseModel : meta.shortName,
            variant: rawVariant || (resolvedVariant ? resolvedVariant.label : null),
            variantLabel: displayVariantLabel,
            variantFullLabel: displayVariantFullLabel,
            type: meta.type,
            shortName: meta.shortName,
            capacity: resolvedCapacity,
            seating_capacity: dbCapacity,
            dailyRatePhp: Number(v.daily_rate_php || meta.dailyRatePhp),
            hub: v.gps_hub || "Manila Port Area",
            gpsHub: v.gps_hub || "Manila Port Area",
            corridor: v.corridor || ((v.gps_hub || "Manila Port Area") + " Depot"),
            status: uiStatus,
            condition_status: condCode,
            conditionLabel: formatLabel(condCode),
            availability_status: availCode,
            availabilityLabel: formatLabel(availCode),
            odometerKm: Number(v.odometer_km || 0),
            lat: typeof v.lat === "number" ? v.lat : 14.5905,
            lng: typeof v.lng === "number" ? v.lng : 120.9675,
            mapX: coords.mapX,
            mapY: coords.mapY,
            speedKmh: Number(v.speed_kmh || 0),
            ignition_status: ignitionCode,
            ignitionStatus: formatIgnitionLabel(ignitionCode),
            lastPing: v.last_ping_at || null,
            transponderOnline: condCode === "operational",
            installed_features: installedFeatures,
            image_url: imageUrl,
            image_transform: imageTransform
        });
    }

    function normalizeDriver(d) {
        if (!d) return null;
        var dutyCode = String(d.duty_status || "available").toLowerCase();
        if (dutyCode !== "available" && dutyCode !== "on_trip" && dutyCode !== "off_duty") {
            dutyCode = "available";
        }
        var ratingVal = d.rating !== undefined && d.rating !== null ? Number(d.rating).toFixed(1) : "4.9";
        return Object.assign({}, d, {
            id: d.id,
            displayId: shortCode(d.id, "DRV"),
            name: d.full_name || "ROVER Duty Driver",
            license: d.license_number || "LTO-VERIFIED",
            licenseClass: "Professional RC 1,2,3",
            licenseExpiry: d.license_expiry || "",
            ratingNum: Number(ratingVal),
            rating: ratingVal + " / 5.0",
            hub: "Manila Hub",
            status: formatLabel(dutyCode),
            duty_status: dutyCode,
            clearance: dutyCode === "off_duty" ? "Rest Buffer Active" : (dutyCode === "on_trip" ? "On Trip" : "Cleared")
        });
    }

    function getReservationStatusLabel(status) {
        return formatLabel(status || "submitted");
    }

    function getBillingStatusLabel(status) {
        return formatLabel(status || "draft");
    }

    function normalizeAllocation(a, totalSlots, maps) {
        if (!a) return null;
        var vehicleMap = (maps && maps.vehiclesById) || {};
        var driverMap = (maps && maps.driversById) || {};
        var vehicle = a.vehicle_id ? (vehicleMap[a.vehicle_id] || null) : null;
        var driver = a.driver_id ? (driverMap[a.driver_id] || null) : null;
        var unitStatusCode = String(a.unit_status || "pending_vehicle").toLowerCase();
        var modelName = a.requested_model || (vehicle ? vehicle.model : "Toyota HiAce Commuter");
        var meta = inferVehicleMeta(modelName);
        var reqResolved = RoverVehicleCatalog.resolveSelectionFromStored(modelName, a.dispatch_notes || "");
        var reqVariant = reqResolved && reqResolved.variant ? reqResolved.variant : null;
        var reqCap = reqVariant ? Number(reqVariant.capacity) : meta.capacity;
        var reqFullLabel = reqVariant ? reqVariant.fullLabel : modelName;
        var assignedFullLabel = vehicle ? (vehicle.variantFullLabel || vehicle.model) : reqFullLabel;
        var slotNum = Number(a.slot_number || 1);
        var total = Number(totalSlots || 1);

        return Object.assign({}, a, {
            id: a.id,
            reservationId: a.reservation_id,
            slotNumber: slotNum,
            totalSlots: total,
            slotLabel: "Unit " + slotNum + " of " + total,
            requestedModel: modelName,
            requestedBaseModel: reqResolved ? reqResolved.baseModel : meta.shortName,
            requestedVariantLabel: reqVariant ? reqVariant.label : null,
            requestedVariantFullLabel: reqFullLabel,
            requestedCapacity: reqCap,
            assignedVariantFullLabel: assignedFullLabel,
            shortModel: meta.shortName,
            dailyRatePhp: vehicle ? Number(vehicle.dailyRatePhp) : (reqVariant ? Number(reqVariant.dailyRatePhp) : meta.dailyRatePhp),
            capacity: vehicle ? Number(vehicle.capacity) : reqCap,
            vehicleId: a.vehicle_id || null,
            vehicle: vehicle,
            vehicleModel: vehicle ? vehicle.model : modelName,
            vehiclePlate: vehicle ? vehicle.plate_number : "Unassigned",
            driverId: a.driver_id || null,
            driver: driver,
            driverName: driver ? driver.name : null,
            driverLicense: driver ? driver.license : null,
            unitStatusCode: unitStatusCode,
            unitStatusLabel: formatLabel(unitStatusCode),
            startOdometerKm: a.start_odometer_km !== null && a.start_odometer_km !== undefined ? Number(a.start_odometer_km) : null,
            endOdometerKm: a.end_odometer_km !== null && a.end_odometer_km !== undefined ? Number(a.end_odometer_km) : null,
            dispatchNotes: a.dispatch_notes || ""
        });
    }

    function normalizeReservation(r, maps) {
        if (!r) return null;
        var profileMap = (maps && maps.profilesById) || {};
        var vehicleMap = (maps && maps.vehiclesById) || {};
        var driverMap = (maps && maps.driversById) || {};
        var allocMap = (maps && maps.allocsByResId) || {};
        var logsMap = (maps && maps.logsByResId) || {};
        var invMap = (maps && maps.invByResId) || {};

        var clientProf = r.client_id ? profileMap[r.client_id] : null;
        var confirmedProf = r.confirmed_by ? profileMap[r.confirmed_by] : null;
        var logs = logsMap[r.id] || [];
        var invoice = invMap[r.id] || null;
        var rawAllocs = (allocMap[r.id] || []).slice().sort(function (a, b) {
            return Number(a.slot_number || 0) - Number(b.slot_number || 0);
        });

        var totalSlots = rawAllocs.length;
        var allocations = rawAllocs.map(function (a) {
            return normalizeAllocation(a, totalSlots, maps);
        });

        // Legacy fallback summary when a reservation has zero child rows
        var legacyVehicle = r.vehicle_id ? vehicleMap[r.vehicle_id] : null;
        var legacyDriver = r.driver_id ? driverMap[r.driver_id] : null;

        var nonCancelledAllocs = allocations.filter(function (a) {
            return a.unitStatusCode !== "cancelled";
        });
        var effectiveAllocs = nonCancelledAllocs.length > 0 ? nonCancelledAllocs : allocations;

        var unitCount = effectiveAllocs.length > 0 ? effectiveAllocs.length : 1;
        var assignedVehicleCount = effectiveAllocs.filter(function (a) { return !!a.vehicleId; }).length;
        var assignedDriverCount = effectiveAllocs.filter(function (a) { return !!a.driverId; }).length;
        var fullyAssignedCount = effectiveAllocs.filter(function (a) { return !!a.vehicleId && !!a.driverId; }).length;

        if (allocations.length === 0) {
            assignedVehicleCount = legacyVehicle ? 1 : 0;
            assignedDriverCount = legacyDriver ? 1 : 0;
            fullyAssignedCount = (legacyVehicle && legacyDriver) ? 1 : 0;
        }

        var unitSummary = allocations.length > 0
            ? formatUnitSummary(effectiveAllocs)
            : (legacyVehicle ? ("1 Unit (" + legacyVehicle.shortName + ")") : "1 Unit (Unassigned)");

        var assignmentProgressText = allocations.length > 0
            ? (fullyAssignedCount + " / " + effectiveAllocs.length + " Units Assigned")
            : ((legacyVehicle && legacyDriver) ? "1 / 1 Units Assigned" : "0 / 1 Units Assigned");

        var firstAlloc = effectiveAllocs[0] || null;
        var primaryVehicle = (firstAlloc && firstAlloc.vehicle) || legacyVehicle || null;
        var primaryDriver = (firstAlloc && firstAlloc.driver) || legacyDriver || null;

        var billableDays = computeBillableDays(r.start_datetime, r.end_datetime);
        var dailyRateSum = allocations.length > 0
            ? effectiveAllocs.reduce(function (sum, a) { return sum + Number(a.dailyRatePhp || 5500); }, 0)
            : (primaryVehicle ? Number(primaryVehicle.dailyRatePhp) : 5500);
        var estimatedBaseRatePhp = Math.round(dailyRateSum * billableDays * 100) / 100;
        var estimatedPax = allocations.length > 0
            ? effectiveAllocs.reduce(function (sum, a) { return sum + Number(a.capacity || 14); }, 0)
            : (primaryVehicle ? primaryVehicle.capacity : 14);
        var totalFleetCapacityLabel = estimatedPax + (estimatedPax === 1 ? " Seat" : " Seats") + " across " + unitCount + (unitCount === 1 ? " Unit" : " Units");
        var rawNotesStr = String(r.dispatch_notes || "");
        var costCenterMatch = rawNotesStr.match(/Cost Center:\s*([^|\n;]+)/i);
        var parsedCostCenter = String(r.cost_center || r.department || (costCenterMatch ? costCenterMatch[1] : "") || "").trim();
        var costCenterDisplay = parsedCostCenter || "Not Specified";

        var statusCode = String(r.status || "submitted").toLowerCase();
        var statusLabel = getReservationStatusLabel(statusCode);
        var displayId = shortCode(r.id, "RQ");
        if (displayId.charAt(0) !== "#") displayId = "#" + displayId;

        var totalOdoStart = null;
        var totalOdoEnd = null;
        if (r.start_odometer_km !== null && r.start_odometer_km !== undefined) {
            totalOdoStart = Number(r.start_odometer_km);
        } else if (firstAlloc && firstAlloc.startOdometerKm !== null) {
            totalOdoStart = firstAlloc.startOdometerKm;
        }
        if (r.end_odometer_km !== null && r.end_odometer_km !== undefined) {
            totalOdoEnd = Number(r.end_odometer_km);
        } else if (firstAlloc && firstAlloc.endOdometerKm !== null) {
            totalOdoEnd = firstAlloc.endOdometerKm;
        }

        var pickupLat = (r.pickup_lat !== null && r.pickup_lat !== undefined && r.pickup_lat !== "" && Number.isFinite(Number(r.pickup_lat)))
            ? Number(r.pickup_lat) : null;
        var pickupLng = (r.pickup_lng !== null && r.pickup_lng !== undefined && r.pickup_lng !== "" && Number.isFinite(Number(r.pickup_lng)))
            ? Number(r.pickup_lng) : null;
        var destLat = (r.destination_lat !== null && r.destination_lat !== undefined && r.destination_lat !== "" && Number.isFinite(Number(r.destination_lat)))
            ? Number(r.destination_lat) : null;
        var destLng = (r.destination_lng !== null && r.destination_lng !== undefined && r.destination_lng !== "" && Number.isFinite(Number(r.destination_lng)))
            ? Number(r.destination_lng) : null;
        var estDistanceKm = (r.estimated_distance_km !== null && r.estimated_distance_km !== undefined && r.estimated_distance_km !== "" && Number.isFinite(Number(r.estimated_distance_km)))
            ? Number(r.estimated_distance_km) : null;
        var estDurationText = r.estimated_duration_text ? String(r.estimated_duration_text).trim() : null;
        var rawStops = Array.isArray(r.route_stops) ? r.route_stops : [];
        var normalizedStops = rawStops.map(function (st) {
            if (!st || typeof st !== "object") return null;
            var addr = String(st.address || "").trim();
            var latVal = (st.lat !== null && st.lat !== undefined && st.lat !== "" && Number.isFinite(Number(st.lat))) ? Number(st.lat) : null;
            var lngVal = (st.lng !== null && st.lng !== undefined && st.lng !== "" && Number.isFinite(Number(st.lng))) ? Number(st.lng) : null;
            if (!addr && (latVal === null || lngVal === null)) return null;
            return { address: addr, lat: latVal, lng: lngVal };
        }).filter(Boolean);

        return Object.assign({}, r, {
            id: r.id,
            displayId: displayId,
            bareDisplayId: displayId.replace(/^#/, ""),
            statusCode: statusCode,
            status: statusLabel,
            dispatchStatus: statusLabel,
            auditStatus: statusLabel,
            client: clientProf ? (clientProf.company_name || clientProf.full_name || clientProf.email) : "Corporate Client",
            clientContact: clientProf ? (clientProf.full_name || clientProf.email || "") : "",
            clientProfile: clientProf,
            origin: r.origin || "Metro Manila Hub",
            pickup: r.origin || "Metro Manila Hub",
            destination: r.destination || "Destination Terminal",
            route: (r.origin || "Origin") + " \u2192 " + (normalizedStops.length > 0 ? (normalizedStops.map(function (s) { return s.address || "Stop"; }).join(" \u2192 ") + " \u2192 ") : "") + (r.destination || "Destination"),
            route_stops: normalizedStops,
            routeStops: normalizedStops,
            pickup_lat: pickupLat,
            pickup_lng: pickupLng,
            destination_lat: destLat,
            destination_lng: destLng,
            estimated_distance_km: estDistanceKm,
            estimated_duration_text: estDurationText,
            pickupLat: pickupLat,
            pickupLng: pickupLng,
            destinationLat: destLat,
            destinationLng: destLng,
            estimatedDistanceKm: estDistanceKm,
            estimatedDurationText: estDurationText,
            startTime: r.start_datetime,
            endTime: r.end_datetime,
            billableDays: billableDays,
            schedule: formatDateTimeRange(r.start_datetime, r.end_datetime),
            pickupWindow: formatDateTimeRange(r.start_datetime, r.end_datetime),
            start: formatSingleDateTime(r.start_datetime),
            return: formatSingleDateTime(r.end_datetime),
            allocations: allocations,
            activeAllocations: effectiveAllocs,
            units: unitCount,
            unitCount: unitCount,
            unitSummary: unitSummary,
            assignedVehicleCount: assignedVehicleCount,
            assignedDriverCount: assignedDriverCount,
            fullyAssignedCount: fullyAssignedCount,
            assignmentProgressText: assignmentProgressText,
            estimatedBaseRatePhp: estimatedBaseRatePhp,
            estimatedPax: estimatedPax,
            totalFleetCapacity: estimatedPax,
            totalFleetCapacityLabel: totalFleetCapacityLabel,
            costCenter: parsedCostCenter || null,
            costCenterDisplay: costCenterDisplay,
            vehicleId: primaryVehicle ? primaryVehicle.id : (r.vehicle_id || null),
            assignedVehicle: primaryVehicle ? primaryVehicle.id : (r.vehicle_id || null),
            vehicle: primaryVehicle,
            vehicleModel: primaryVehicle ? primaryVehicle.model : (firstAlloc ? firstAlloc.requestedModel : "Pending Allocation"),
            vehicleType: unitSummary,
            vehiclePlate: primaryVehicle ? primaryVehicle.plate_number : "Unassigned",
            driverId: primaryDriver ? primaryDriver.id : (r.driver_id || null),
            driver: primaryDriver,
            driverName: primaryDriver ? primaryDriver.name : null,
            assignedDriver: primaryDriver ? primaryDriver.name : null,
            driverLicense: primaryDriver ? primaryDriver.license : null,
            notes: r.dispatch_notes || "",
            dispatchNotes: r.dispatch_notes || "",
            cancellationReason: r.cancellation_reason || "",
            odometerStart: totalOdoStart,
            odometerEnd: totalOdoEnd,
            confirmedByName: confirmedProf ? (confirmedProf.full_name || confirmedProf.email) : (r.confirmed_by ? "System Administrator" : null),
            statusHistory: logs.map(function (lg) {
                return {
                    id: lg.id,
                    allocationId: lg.allocation_id || null,
                    status: formatLabel(lg.status),
                    rawStatus: lg.status,
                    timestamp: lg.logged_at,
                    odometer: lg.odometer_km !== null && lg.odometer_km !== undefined ? Number(lg.odometer_km) : null,
                    remarks: lg.remarks || "",
                    updatedBy: lg.logged_by || "ROVER Terminal"
                };
            }),
            invoice: invoice,
            invoiceId: invoice ? invoice.displayId : null,
            billingStatus: invoice ? invoice.status : null
        });
    }

    function normalizeInvoice(inv, maps) {
        if (!inv) return null;
        var resMap = (maps && maps.reservationsById) || {};
        var profMap = (maps && maps.profilesById) || {};
        var res = inv.reservation_id ? resMap[inv.reservation_id] : null;
        var genProf = inv.generated_by ? profMap[inv.generated_by] : null;
        var revProf = inv.reviewed_by ? profMap[inv.reviewed_by] : null;

        var baseRate = Number(inv.base_rate_php || 0);
        var mileageCharge = Number(inv.excess_mileage_php || 0);
        var tollFees = Number(inv.toll_fees_php || 0);
        var overtimeSurcharge = Number(inv.overtime_surcharge_php || 0);
        var discountAmount = Number(inv.discount_php || 0);
        var rawDiscType = String(inv.discount_type || "fixed").trim().toLowerCase();
        var discountType = (rawDiscType === "percentage" || rawDiscType === "percent") ? "percentage" : "fixed";
        var discountValue = (inv.discount_value !== undefined && inv.discount_value !== null && inv.discount_value !== "")
            ? Number(inv.discount_value)
            : discountAmount;
        if (!Number.isFinite(discountValue) || discountValue < 0) discountValue = 0;
        var discountNotes = String(inv.discount_notes || inv.discount_reason || "").trim();
        var discountTypeLabel = discountType === "percentage" ? "Percentage (%)" : "Fixed Amount (PHP)";
        var discountValueLabel = discountType === "percentage"
            ? (Number(discountValue.toFixed(2)) + "%")
            : formatCurrencyPhp(discountValue);
        var vatAmount = Number(inv.vat_php || 0);
        var netTotal = Number(inv.net_total_php || 0);
        var grossSubtotal = Math.round((baseRate + mileageCharge + tollFees + overtimeSurcharge) * 100) / 100;

        var unitDesc = res ? res.unitSummary : "Commercial Fleet";
        var invDisp = shortCode(inv.id, "INV");

        return Object.assign({}, inv, {
            id: inv.id,
            invoiceId: invDisp,
            displayId: invDisp,
            reservationId: res ? res.displayId : shortCode(inv.reservation_id, "RQ"),
            reservationUuid: inv.reservation_id,
            reservation: res,
            clientId: res ? res.client_id : null,
            clientName: res ? res.client : "Corporate Client",
            vehicleId: res ? (res.vehicleId || "") : "",
            vehicleModel: unitDesc,
            plate: res ? (res.allocations && res.allocations.length > 1 ? (res.allocations.length + " Fleet Units") : res.vehiclePlate) : "LTO Verified",
            route: res ? res.route : "Metro Manila Corridor",
            baseRate: baseRate,
            mileageCharge: mileageCharge,
            tollFees: tollFees,
            overtimeSurcharge: overtimeSurcharge,
            grossSubtotal: grossSubtotal,
            discountType: discountType,
            discountValue: Math.round(discountValue * 100) / 100,
            discountAmount: discountAmount,
            discountNotes: discountNotes,
            discountReason: discountNotes,
            discountTypeLabel: discountTypeLabel,
            discountValueLabel: discountValueLabel,
            vatAmount: vatAmount,
            netTotal: netTotal,
            billingStatusCode: String(inv.billing_status || "draft").toLowerCase(),
            status: getBillingStatusLabel(inv.billing_status),
            adminAuditNotes: inv.review_notes || "",
            generatedAt: inv.generated_at || null,
            generatedBy: genProf ? (genProf.full_name || genProf.email) : "Operations Manager",
            reviewedAt: inv.reviewed_at || null,
            reviewedBy: revProf ? (revProf.full_name || revProf.email) : (inv.reviewed_by ? "System Administrator" : null)
        });
    }

    async function fetchTableSafe(table, orderCol, ascending) {
        var sb = getClient();
        var q = sb.from(table).select("*");
        if (orderCol) {
            q = q.order(orderCol, { ascending: ascending !== false });
        }
        var res = await q;
        if (res.error) {
            var code = String(res.error.code || "");
            if (code === "42501") return [];
            throw makeSafeError(res.error);
        }
        return Array.isArray(res.data) ? res.data : [];
    }

    function syncHeaderUserIdentity(sessionCtx) {
        if (!sessionCtx || !sessionCtx.profile || typeof document === "undefined") return;
        var profile = sessionCtx.profile;
        var driver = sessionCtx.driver;
        var roleLower = String(profile.role || "").toLowerCase();
        var displayName = profile.full_name || profile.email || "ROVER User";

        var initials = "RV";
        if (roleLower === "admin") {
            initials = "OP";
        } else {
            var parts = displayName.split(" ").filter(function (p) { return p.length > 0 && p !== "\u2022"; });
            if (parts.length > 1) {
                initials = parts[0][0] + parts[parts.length - 1][0];
            } else if (parts.length === 1) {
                initials = parts[0].substring(0, 2);
            }
        }
        initials = initials.toUpperCase();

        function applyAvatarNode(el, avatarUrl, fallbackInitials, isAdmin) {
            if (!el) return;
            if (isAdmin) el.style.backgroundColor = "#D32F2F";
            var cleanUrl = avatarUrl ? String(avatarUrl).trim() : "";
            el.textContent = "";
            if (cleanUrl && /^https?:\/\//i.test(cleanUrl)) {
                el.style.overflow = "hidden";
                el.style.padding = "0";
                var img = document.createElement("img");
                img.src = cleanUrl;
                img.alt = "Profile avatar";
                img.style.cssText = "width: 100%; height: 100%; object-fit: cover; display: block; border-radius: inherit;";
                img.addEventListener("error", function () {
                    el.textContent = fallbackInitials;
                });
                el.appendChild(img);
            } else {
                el.textContent = fallbackInitials;
            }
        }

        var el;
        el = document.getElementById("userFullName");
        if (el) el.textContent = displayName;

        el = document.getElementById("userRoleText");
        if (el) {
            if (roleLower === "admin") el.textContent = "SYSTEM ADMINISTRATOR";
            else if (roleLower === "manager") el.textContent = "OPERATIONS MANAGER";
            else el.textContent = formatLabel(roleLower).toUpperCase();
        }

        applyAvatarNode(document.getElementById("userAvatarInitials"), profile.avatar_url, initials, roleLower === "admin");
        applyAvatarNode(document.getElementById("topNavAvatar"), profile.avatar_url, initials, roleLower === "admin");

        el = document.getElementById("clientNameWelcomeDisplay");
        if (el) el.textContent = displayName;

        el = document.getElementById("clientNameSidebarDisplay");
        if (el) el.textContent = displayName;

        el = document.getElementById("clientCompanyNameDisplay");
        if (el && profile.company_name) el.textContent = profile.company_name;

        el = document.getElementById("driverName");
        if (el) el.textContent = (driver && driver.full_name) ? driver.full_name : displayName;

        el = document.getElementById("topDriverName");
        if (el) el.textContent = (driver && driver.full_name) ? driver.full_name : displayName;
    }

    function bindLogoutButtons() {
        if (typeof document === "undefined") return;
        var buttons = [
            "logoutBtn",
            "adminLogoutBtn",
            "managerLogoutBtn",
            "clientLogoutBtn",
            "driverLogoutBtn",
            "navProfileLogout"
        ];
        buttons.forEach(function (id) {
            var btn = document.getElementById(id);
            if (btn && (!btn.dataset || !btn.dataset.roverLogoutBound)) {
                if (btn.dataset) btn.dataset.roverLogoutBound = "true";
                btn.addEventListener("click", function (e) {
                    e.preventDefault();
                    window.RoverDB.signOut();
                });
            }
        });
    }

    var activeSessionCache = null;

    function getLoginThrottleKey(userId) {
        return "rover_login_recorded_" + String(userId || "");
    }

    function readSessionStorageSafe(key) {
        try {
            if (typeof window !== "undefined" && window.sessionStorage) {
                return window.sessionStorage.getItem(key);
            }
        } catch (_e) {}
        return null;
    }

    function writeSessionStorageSafe(key, val) {
        try {
            if (typeof window !== "undefined" && window.sessionStorage) {
                if (val === null) window.sessionStorage.removeItem(key);
                else window.sessionStorage.setItem(key, String(val));
            }
        } catch (_e) {}
    }

    async function recordUserLogin(userId, forceRecord) {
        if (!userId) return false;
        var key = getLoginThrottleKey(userId);
        if (!forceRecord && readSessionStorageSafe(key) === "1") {
            return false;
        }
        try {
            var sb = getClient();
            if (!sb || typeof sb.rpc !== "function") return false;
            var res = await safeQuery(sb.rpc("record_user_login"));
            if (!res || !res.error) {
                writeSessionStorageSafe(key, "1");
                var nowIso = new Date().toISOString();
                if (activeSessionCache && activeSessionCache.user && String(activeSessionCache.user.id) === String(userId) && activeSessionCache.profile) {
                    activeSessionCache.profile.last_login_at = nowIso;
                }
                return true;
            }
        } catch (_e) {}
        return false;
    }

    var RoverDBObj = {
        APPROVED_VEHICLE_MODELS: APPROVED_VEHICLE_MODELS,
        VEHICLE_SPECS: VEHICLE_SPECS,
        VEHICLE_CATALOG: RoverVehicleCatalog,
        PLATE_REGEX: PLATE_REGEX,
        ALLOWED_KYC_MIMES: ALLOWED_KYC_MIMES,
        MAX_KYC_BYTES: MAX_KYC_BYTES,
        ALLOWED_PAYMENT_MIMES: ALLOWED_PAYMENT_MIMES,
        MAX_PAYMENT_BYTES: MAX_PAYMENT_BYTES,
        CANCELLABLE_CLIENT_STATUSES: CANCELLABLE_CLIENT_STATUSES,
        createDomainError: createDomainError,
        recordUserLogin: recordUserLogin,
        sanitizeError: sanitizeError,
        validateKycFile: validateKycFile,
        validatePaymentProofFile: validatePaymentProofFile,
        validateFutureScheduleWindow: validateFutureScheduleWindow,
        isClientCancellableStatus: isClientCancellableStatus,
        evaluateCancellationEligibility: evaluateCancellationEligibility,
        validateVehiclePayload: validateVehiclePayload,
        resolveCanonicalModel: resolveCanonicalModel,
        inferVehicleMeta: inferVehicleMeta,
        computeBillableDays: computeBillableDays,
        shortCode: shortCode,
        formatDateTimeRange: formatDateTimeRange,
        formatSingleDateTime: formatSingleDateTime,
        getReservationStatusLabel: getReservationStatusLabel,
        getBillingStatusLabel: getBillingStatusLabel,

        getCurrentContext: function () {
            return activeSessionCache;
        },

        updateCachedProfile: function (patch) {
            if (!activeSessionCache || !activeSessionCache.profile) return null;
            if (patch && typeof patch === "object") {
                Object.assign(activeSessionCache.profile, patch);
                if (activeSessionCache.profile.role !== undefined) {
                    activeSessionCache.profile.role = String(activeSessionCache.profile.role || "").trim().toLowerCase();
                }
                if (activeSessionCache.profile.account_status !== undefined) {
                    activeSessionCache.profile.account_status = String(activeSessionCache.profile.account_status || "").trim().toLowerCase();
                }
                if (patch.full_name && activeSessionCache.driver) {
                    activeSessionCache.driver.full_name = patch.full_name;
                    activeSessionCache.driver.name = patch.full_name;
                }
            }
            syncHeaderUserIdentity(activeSessionCache);
            return activeSessionCache.profile;
        },

        // =====================================================================
        // AUTHENTICATION & ZERO-TRUST RBAC
        // =====================================================================

        signIn: async function (email, password) {
            var sb = getClient();
            var cleanEmail = String(email || "").trim().toLowerCase();
            if (!cleanEmail || !password) {
                throw makeSafeError("Please enter both your corporate email address and password.");
            }

            var authRes = await sb.auth.signInWithPassword({
                email: cleanEmail,
                password: String(password)
            });
            if (authRes.error || !authRes.data || !authRes.data.user) {
                throw makeSafeError(authRes.error, "Invalid corporate email or password.");
            }

            var user = authRes.data.user;
            var profRes = await sb
                .from("profiles")
                .select("id, email, full_name, role, account_status, company_name, contact_number")
                .eq("id", user.id)
                .single();

            if (profRes.error || !profRes.data) {
                await sb.auth.signOut().catch(function () {});
                throw makeSafeError(profRes.error, "Corporate profile record not found. Contact ROVER Compliance.");
            }

            var profile = profRes.data;
            var status = String(profile.account_status || "").toLowerCase();
            if (status !== "active") {
                if (status === "rejected") {
                    var kycRes = await safeQuery(
                        sb.from("kyc_submissions")
                            .select("*")
                            .eq("user_id", user.id)
                            .order("submitted_at", { ascending: false })
                            .limit(1)
                    );
                    var latestKyc = (kycRes && Array.isArray(kycRes.data) && kycRes.data[0]) || null;
                    var rawReason = latestKyc ? (latestKyc.review_notes || latestKyc.rejection_reason || "") : "";
                    var cleanReason = String(rawReason || "").trim() ||
                        "No specific reason was provided by the administrator. Please contact operations.";
                    await safeQuery(sb.auth.signOut());
                    var rejErr = makeSafeError("Account Registration Rejected: " + cleanReason);
                    rejErr.authAlertType = "rejected";
                    rejErr.authAlertTitle = "Account Registration Rejected";
                    rejErr.authAlertDetail = cleanReason;
                    throw rejErr;
                }
                await safeQuery(sb.auth.signOut());
                if (status === "pending") {
                    var pendDetail = "Your corporate KYC submission is currently under Administrator review. Portal login will be unlocked once approved.";
                    var pendErr = makeSafeError("Account Pending Admin Approval: " + pendDetail);
                    pendErr.authAlertType = "pending";
                    pendErr.authAlertTitle = "Account Pending Admin Approval";
                    pendErr.authAlertDetail = pendDetail;
                    throw pendErr;
                }
                if (status === "suspended") {
                    var suspErr = makeSafeError("Account suspended by System Administrator. Contact ROVER Compliance.");
                    suspErr.authAlertType = "suspended";
                    suspErr.authAlertTitle = "Account Suspended";
                    suspErr.authAlertDetail = "Your corporate access has been suspended by a System Administrator. Please contact ROVER Operations.";
                    throw suspErr;
                }
                throw makeSafeError("Account is inactive. Contact ROVER System Administrator.");
            }

            var role = String(profile.role || "").toLowerCase();
            var redirectUrl = ROLE_ROUTES[role];
            if (!redirectUrl) {
                await sb.auth.signOut().catch(function () {});
                throw makeSafeError("Unrecognized corporate role assigned to this account.");
            }

            await recordUserLogin(user.id, true);

            return {
                user: user,
                profile: profile,
                redirectUrl: redirectUrl
            };
        },

        signUpClient: async function (payload) {
            var sb = getClient();
            var email = String((payload && payload.email) || "").trim().toLowerCase();
            var password = String((payload && payload.password) || "");
            var fullName = String((payload && payload.full_name) || "").trim();
            var companyName = String((payload && payload.company_name) || "").trim();
            var contactNumber = String((payload && payload.contact_number) || "").trim();
            var privacyConsentAt = (payload && payload.privacy_consent_at) || new Date().toISOString();
            var files = Array.isArray(payload && payload.files) ? payload.files : [];

            if (!email || !password || !fullName || !companyName || !contactNumber) {
                throw makeSafeError("Please complete all required corporate registration fields.");
            }
            var hasValidComplexity = password.length >= 8 &&
                /[A-Z]/.test(password) &&
                /[a-z]/.test(password) &&
                /[0-9]/.test(password) &&
                /[!@#$%^&*()_+\-=\[\]{}|;:'",.<>\/?]/.test(password);
            if (!hasValidComplexity) {
                throw makeSafeError("Password must be at least 8 characters and include uppercase, lowercase, number, and special character.");
            }
            if (files.length === 0) {
                throw makeSafeError("Please attach at least one regulatory KYC document (SEC/DTI Certificate or BIR Form 2303).");
            }

            files.forEach(function (item) {
                validateKycFile(item.file);
            });

            var signUpRes = await sb.auth.signUp({
                email: email,
                password: password,
                options: {
                    data: {
                        full_name: fullName,
                        company_name: companyName,
                        contact_number: contactNumber,
                        privacy_consent_at: privacyConsentAt,
                        role: "client"
                    }
                }
            });

            if (signUpRes.error || !signUpRes.data || !signUpRes.data.user) {
                throw makeSafeError(signUpRes.error, "Corporate registration could not be submitted.");
            }

            if (Array.isArray(signUpRes.data.user.identities) && signUpRes.data.user.identities.length === 0) {
                throw makeSafeError("An account with this email address already exists.");
            }

            var newUserId = signUpRes.data.user.id;
            var hasSession = !!(signUpRes.data.session && signUpRes.data.session.access_token);
            var referenceId = "REF-" + shortCode(newUserId, "APP").replace(/^APP-/, "");

            if (!hasSession) {
                return {
                    userId: newUserId,
                    referenceId: referenceId,
                    kycUploadedCount: 0,
                    requiresEmailConfirmation: true
                };
            }

            var upsertRes = await safeQuery(
                sb.from("profiles").upsert({
                    id: newUserId,
                    email: email,
                    full_name: fullName,
                    company_name: companyName,
                    contact_number: contactNumber,
                    privacy_consent_at: privacyConsentAt,
                    role: "client",
                    account_status: "pending"
                }, { onConflict: "id" })
            );

            if (upsertRes && upsertRes.error) {
                await safeQuery(
                    sb.from("profiles")
                        .update({
                            full_name: fullName,
                            company_name: companyName,
                            contact_number: contactNumber,
                            privacy_consent_at: privacyConsentAt
                        })
                        .eq("id", newUserId)
                );
            }

            for (var i = 0; i < files.length; i++) {
                var entry = files[i];
                var safeName = sanitizeFileName(entry.file.name);
                var storagePath = newUserId + "/" + Date.now() + "_" + i + "_" + safeName;

                var uploadRes = await sb.storage
                    .from("kyc-docs")
                    .upload(storagePath, entry.file, {
                        contentType: entry.file.type,
                        upsert: false
                    });

                if (uploadRes.error) {
                    await safeQuery(sb.auth.signOut());
                    throw makeSafeError(uploadRes.error, "KYC document upload failed. Please check file permissions or sign-up confirmation settings.");
                }

                var subRes = await sb.from("kyc_submissions").insert({
                    user_id: newUserId,
                    document_type: String(entry.document_type || "Regulatory Document"),
                    storage_path: storagePath,
                    review_status: "pending"
                });

                if (subRes.error) {
                    await safeQuery(sb.auth.signOut());
                    throw makeSafeError(subRes.error, "Failed to record KYC submission dossier.");
                }
            }

            await safeQuery(sb.auth.signOut());
            return {
                userId: newUserId,
                referenceId: referenceId,
                kycUploadedCount: files.length,
                requiresEmailConfirmation: false
            };
        },

        requireAuth: async function (allowedRoles) {
            var roles = (Array.isArray(allowedRoles) ? allowedRoles : [allowedRoles])
                .map(function (r) { return String(r || "").trim().toLowerCase(); })
                .filter(Boolean);

            try {
                var sb = getClient();
                var userRes = await sb.auth.getUser();
                if (userRes.error || !userRes.data || !userRes.data.user) {
                    await sb.auth.signOut().catch(function () {});
                    window.location.replace("index.html");
                    return null;
                }

                var user = userRes.data.user;
                var profRes = await sb
                    .from("profiles")
                    .select("*")
                    .eq("id", user.id)
                    .single();

                if (profRes.error || !profRes.data) {
                    await sb.auth.signOut().catch(function () {});
                    window.location.replace("index.html");
                    return null;
                }

                var profile = profRes.data;
                var role = String(profile.role || "").trim().toLowerCase();
                var status = String(profile.account_status || "").trim().toLowerCase();

                if (status !== "active" || (roles.length > 0 && roles.indexOf(role) === -1)) {
                    await sb.auth.signOut().catch(function () {});
                    window.location.replace("index.html");
                    return null;
                }

                var driverRow = null;
                if (role === "driver") {
                    var drvRes = await sb
                        .from("drivers")
                        .select("*")
                        .eq("user_id", user.id)
                        .maybeSingle();
                    if (!drvRes.error && drvRes.data) {
                        driverRow = normalizeDriver(drvRes.data);
                    }
                }

                var ctx = {
                    user: user,
                    profile: Object.assign({}, profile, {
                        role: role,
                        account_status: status
                    }),
                    driver: driverRow
                };
                activeSessionCache = ctx;

                await recordUserLogin(user.id, false);

                syncHeaderUserIdentity(ctx);
                bindLogoutButtons();

                var badgeEl = document.getElementById("sidebarActiveBookingsCount");
                if (badgeEl && role === "client") {
                    sb.from("reservations")
                        .select("id, status")
                        .eq("client_id", user.id)
                        .in("status", ["confirmed", "pending_dispatch", "driver_assigned", "en_route", "in_transit"])
                        .then(function (r) {
                            if (!r.error && Array.isArray(r.data)) {
                                badgeEl.textContent = String(r.data.length);
                            }
                        })
                        .catch(function () {});
                }

                if (typeof document !== "undefined" && document.body) {
                    document.body.classList.remove("auth-pending");
                    document.body.style.visibility = "visible";
                }

                return ctx;
            } catch (e) {
                window.location.replace("index.html");
                return null;
            }
        },

        signOut: async function () {
            try {
                if (window.supabaseClient) {
                    await window.supabaseClient.auth.signOut();
                }
            } catch (e) {
                // ignore sign-out transport errors
            }
            if (activeSessionCache && activeSessionCache.user && activeSessionCache.user.id) {
                writeSessionStorageSafe(getLoginThrottleKey(activeSessionCache.user.id), null);
            }
            activeSessionCache = null;
            purgeLegacyStorage();
            window.location.replace("index.html");
        },

        // =====================================================================
        // ADMIN KYC VERIFICATION & PRIVATE SIGNED URLS
        // =====================================================================

        getKycSubmissions: async function () {
            var results = await Promise.all([
                fetchTableSafe("kyc_submissions", "submitted_at", false),
                fetchTableSafe("profiles", "created_at", false)
            ]);
            var submissions = results[0];
            var profiles = results[1];
            var profilesById = {};
            profiles.forEach(function (p) { profilesById[p.id] = p; });

            var enriched = submissions.map(function (sub) {
                var applicant = profilesById[sub.user_id] || null;
                var reviewer = sub.reviewed_by ? (profilesById[sub.reviewed_by] || null) : null;
                return Object.assign({}, sub, {
                    displayId: shortCode(sub.id, "KYC"),
                    documentTypeLabel: formatLabel(sub.document_type || "Regulatory Document"),
                    reviewStatusLabel: formatLabel(sub.review_status || "pending"),
                    applicant: applicant,
                    reviewer: reviewer
                });
            });

            return {
                submissions: enriched,
                profiles: profiles
            };
        },

        getKycSignedUrl: async function (storagePath) {
            if (!storagePath) return null;
            var sb = getClient();
            var res = await sb.storage.from("kyc-docs").createSignedUrl(storagePath, 300);
            if (res.error || !res.data || !res.data.signedUrl) {
                throw makeSafeError(res.error, "Unable to generate encrypted preview URL for KYC document.");
            }
            return res.data.signedUrl;
        },

        reviewKycSubmission: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            var submissionIds = Array.isArray(params.submissionIds)
                ? params.submissionIds
                : (params.submissionId ? [params.submissionId] : []);
            var userId = params.userId;
            var reviewStatus = String(params.reviewStatus || "approved").toLowerCase();
            var reviewNotes = String(params.reviewNotes || "").trim();

            if (!userId) {
                throw makeSafeError("Target applicant user ID is required.");
            }

            var accountStatus = reviewStatus === "approved"
                ? "active"
                : (reviewStatus === "rejected" ? "rejected" : "pending");

            var nowIso = new Date().toISOString();
            if (submissionIds.length > 0) {
                var kycUpdate = await sb
                    .from("kyc_submissions")
                    .update({
                        review_status: reviewStatus,
                        review_notes: reviewNotes || null,
                        reviewed_by: ctx && ctx.user ? ctx.user.id : null,
                        reviewed_at: nowIso
                    })
                    .in("id", submissionIds);
                if (kycUpdate.error) throw makeSafeError(kycUpdate.error, "Failed to update KYC dossier status.");
            }

            var profUpdate = await sb
                .from("profiles")
                .update({ account_status: accountStatus })
                .eq("id", userId);
            if (profUpdate.error) throw makeSafeError(profUpdate.error, "Failed to update corporate account status.");

            return { ok: true, account_status: accountStatus, review_status: reviewStatus };
        },

        // =====================================================================
        // ADMIN USER PROVISIONING & RBAC MANAGEMENT
        // =====================================================================

        getProfiles: async function () {
            var results = await Promise.all([
                fetchTableSafe("profiles", "created_at", false),
                fetchTableSafe("drivers", "full_name", true)
            ]);
            var profiles = results[0];
            var driversByUserId = {};
            results[1].forEach(function (d) {
                if (d && d.user_id) driversByUserId[d.user_id] = d;
            });
            return profiles.map(function (p) {
                var r = String(p.role || "client").toLowerCase();
                var st = String(p.account_status || "active").toLowerCase();
                var drv = driversByUserId[p.id] || null;
                return Object.assign({}, p, {
                    role: r,
                    roleLabel: formatLabel(r),
                    account_status: st,
                    accountStatusLabel: formatLabel(st),
                    company_name: p.company_name || null,
                    contact_number: p.contact_number || null,
                    license_number: p.license_number || (drv && drv.license_number) || null,
                    license_expiry: p.license_expiry || (drv && drv.license_expiry) || null,
                    assigned_hub: p.assigned_hub || null,
                    department: p.department || null,
                    created_at: p.created_at || null,
                    last_login_at: p.last_login_at || null
                });
            });
        },

        updateProfile: async function (userId, patch) {
            var sb = getClient();
            var currentUserId = activeSessionCache && activeSessionCache.user ? activeSessionCache.user.id : null;
            var isSelf = Boolean(currentUserId && String(userId) === String(currentUserId));

            if (isSelf) {
                if (patch.account_status !== undefined && String(patch.account_status).trim().toLowerCase() !== "active") {
                    throw makeSafeError("You cannot suspend or deactivate your own active account.");
                }
                if (patch.role !== undefined) {
                    var nextSelfRole = String(patch.role).trim().toLowerCase();
                    var currentSelfRole = activeSessionCache && activeSessionCache.profile && activeSessionCache.profile.role
                        ? String(activeSessionCache.profile.role).trim().toLowerCase()
                        : "";
                    if (!currentSelfRole) {
                        var selfCheck = await sb.from("profiles").select("role").eq("id", userId).maybeSingle();
                        if (!selfCheck.error && selfCheck.data && selfCheck.data.role) {
                            currentSelfRole = String(selfCheck.data.role).trim().toLowerCase();
                        }
                    }
                    if (currentSelfRole && nextSelfRole !== currentSelfRole) {
                        throw makeSafeError("You cannot change your own role assignment to prevent account lockout.");
                    }
                }
            }

            var cleanPatch = {};
            if (patch.full_name !== undefined) cleanPatch.full_name = String(patch.full_name).trim();
            if (patch.role !== undefined) cleanPatch.role = String(patch.role).trim().toLowerCase();
            if (patch.account_status !== undefined) cleanPatch.account_status = String(patch.account_status).trim().toLowerCase();
            if (patch.company_name !== undefined) {
                var compVal = String(patch.company_name || "").trim();
                cleanPatch.company_name = compVal || null;
            }
            if (patch.contact_number !== undefined) {
                var phoneVal = String(patch.contact_number || "").trim();
                cleanPatch.contact_number = phoneVal || null;
            }
            if (patch.license_number !== undefined) {
                var licVal = String(patch.license_number || "").trim();
                cleanPatch.license_number = licVal || null;
            }
            if (patch.license_expiry !== undefined) {
                var expVal = String(patch.license_expiry || "").trim();
                cleanPatch.license_expiry = expVal || null;
            }
            if (patch.assigned_hub !== undefined) {
                var hubVal = String(patch.assigned_hub || "").trim();
                cleanPatch.assigned_hub = hubVal || null;
            }

            var res = await sb
                .from("profiles")
                .update(cleanPatch)
                .eq("id", userId)
                .select()
                .single();
            if (res.error) throw makeSafeError(res.error, "Failed to save user account changes.");

            var effectiveRole = String((res.data && res.data.role) || cleanPatch.role || "").toLowerCase();
            if (effectiveRole === "driver") {
                var drvCheck = await sb.from("drivers").select("id").eq("user_id", userId).maybeSingle();
                if (!drvCheck.error && drvCheck.data) {
                    var drvPatch = {};
                    if (cleanPatch.full_name) drvPatch.full_name = cleanPatch.full_name;
                    if (cleanPatch.license_number) drvPatch.license_number = cleanPatch.license_number;
                    if (cleanPatch.license_expiry) drvPatch.license_expiry = cleanPatch.license_expiry;
                    if (Object.keys(drvPatch).length > 0) {
                        await safeQuery(
                            sb.from("drivers")
                                .update(drvPatch)
                                .eq("user_id", userId)
                        );
                    }
                } else if (!drvCheck.error && !drvCheck.data) {
                    var drvId = await nextPrefixedId("drivers", "DRV-", 3, 101);
                    await safeQuery(
                        sb.from("drivers").insert({
                            id: drvId,
                            user_id: userId,
                            full_name: cleanPatch.full_name || res.data.full_name || "ROVER Duty Driver",
                            license_number: cleanPatch.license_number || ("N01-" + String(Date.now()).slice(-8)),
                            license_expiry: cleanPatch.license_expiry || "2028-12-31",
                            rating: 4.9,
                            duty_status: "available"
                        })
                    );
                }
            }
            return res.data;
        },

        createUserByAdmin: async function (payload) {
            var sbAdmin = getClient();

            var email = String((payload && payload.email) || "").trim().toLowerCase();
            var password = String((payload && payload.password) || "");
            var fullName = String((payload && payload.full_name) || "").trim();
            var role = String((payload && payload.role) || "driver").trim().toLowerCase();
            var companyName = String((payload && payload.company_name) || "").trim();
            var contactNumber = String((payload && payload.contact_number) || "").trim();
            var licenseNumber = String((payload && payload.license_number) || "").trim();
            var licenseExpiry = String((payload && payload.license_expiry) || "").trim();
            var assignedHub = String((payload && payload.assigned_hub) || "").trim();

            if (!email || !password || !fullName) {
                throw makeSafeError("Full name, email address, and password are required.");
            }
            if (password.length < 6) {
                throw makeSafeError("Temporary password must be at least 6 characters.");
            }
            if (role === "driver" && (!licenseNumber || !licenseExpiry || !assignedHub)) {
                throw makeSafeError("Driver license number, license expiry date, and assigned operational hub are required for Driver accounts.");
            }
            if (role === "client" && !companyName) {
                throw makeSafeError("Company name is required for Client accounts.");
            }

            var fnRes;
            try {
                fnRes = await sbAdmin.functions.invoke("admin-create-user", {
                    body: {
                        email: email,
                        password: password,
                        full_name: fullName,
                        role: role,
                        company_name: role === "client" ? (companyName || null) : null,
                        contact_number: contactNumber || null,
                        license_number: role === "driver" ? (licenseNumber || null) : null,
                        license_expiry: role === "driver" ? (licenseExpiry || null) : null,
                        assigned_hub: role === "driver" ? (assignedHub || null) : null
                    }
                });
            } catch (invokeErr) {
                var netMsg = (invokeErr && invokeErr.message) ? String(invokeErr.message) : "Edge Function admin-create-user could not be reached.";
                throw makeSafeError(netMsg);
            }

            if (fnRes && fnRes.error) {
                var errObj = fnRes.error;
                var exactMsg = "";
                if (errObj.context && typeof errObj.context.json === "function") {
                    try {
                        var errBody = await errObj.context.json();
                        if (errBody && (errBody.error || errBody.message)) {
                            exactMsg = String(errBody.error || errBody.message);
                        }
                    } catch (_e) {}
                }
                if (!exactMsg && errObj.message) {
                    exactMsg = String(errObj.message);
                }
                if (/failed to send a request to the edge function|not found|404/i.test(exactMsg)) {
                    exactMsg = "Edge Function 'admin-create-user' is not deployed or unreachable (" + exactMsg + "). Deploy supabase/functions/admin-create-user to create accounts server-side without disrupting the Admin session.";
                }
                throw makeSafeError(exactMsg || "Edge Function admin-create-user returned an error.");
            }

            if (fnRes && fnRes.data && fnRes.data.error) {
                throw makeSafeError(String(fnRes.data.error));
            }

            var createdUser = (fnRes && fnRes.data && (fnRes.data.user || fnRes.data.profile || fnRes.data)) || {};
            var newUserId = createdUser.id || createdUser.user_id || null;

            if (newUserId) {
                var extraProfilePatch = {
                    contact_number: contactNumber || null,
                    company_name: role === "client" ? (companyName || null) : null,
                    license_number: role === "driver" ? (licenseNumber || null) : null,
                    license_expiry: role === "driver" ? (licenseExpiry || null) : null,
                    assigned_hub: role === "driver" ? (assignedHub || null) : null
                };
                await safeQuery(
                    sbAdmin.from("profiles")
                        .update(extraProfilePatch)
                        .eq("id", newUserId)
                );
            }

            if (newUserId && role === "driver") {
                var existingDrv = await safeQuery(
                    sbAdmin.from("drivers").select("id").eq("user_id", newUserId).maybeSingle()
                );
                if (!existingDrv.error && existingDrv.data) {
                    await safeQuery(
                        sbAdmin.from("drivers")
                            .update({
                                full_name: fullName,
                                license_number: licenseNumber,
                                license_expiry: licenseExpiry
                            })
                            .eq("user_id", newUserId)
                    );
                } else if (!existingDrv.error && !existingDrv.data) {
                    var drvId = await nextPrefixedId("drivers", "DRV-", 3, 101);
                    await safeQuery(
                        sbAdmin.from("drivers").insert({
                            id: drvId,
                            user_id: newUserId,
                            full_name: fullName,
                            license_number: licenseNumber || ("N01-" + String(Date.now()).slice(-8)),
                            license_expiry: licenseExpiry || "2028-12-31",
                            rating: 4.9,
                            duty_status: "available"
                        })
                    );
                }
            }

            return createdUser;
        },

        provisionUser: async function (payload) {
            return await this.createUserByAdmin(payload);
        },

        sendPasswordReset: async function (email) {
            var sb = getClient();
            var cleanEmail = String(email || "").trim().toLowerCase();
            if (!cleanEmail) throw makeSafeError("Valid user email is required for password reset.");
            var redirectTo = (typeof window !== "undefined" && window.location && window.location.origin ? window.location.origin : "") + "/index.html";
            var res = await sb.auth.resetPasswordForEmail(cleanEmail, { redirectTo: redirectTo });
            if (res && res.error) {
                var code = String(res.error.code || res.error.status || "").toLowerCase();
                var msg = String(res.error.message || "").toLowerCase();
                if (
                    code === "429" ||
                    code === "over_email_send_rate_limit" ||
                    msg.indexOf("rate limit") !== -1 ||
                    msg.indexOf("over_email_send_rate_limit") !== -1 ||
                    msg.indexOf("security purposes") !== -1
                ) {
                    var rlErr = makeSafeError("Email rate limit reached on default SMTP. Wait before retrying or configure custom SMTP in Supabase Auth settings.");
                    rlErr.isRateLimit = true;
                    throw rlErr;
                }
                throw makeSafeError(res.error, "Could not dispatch password reset email.");
            }
            return true;
        },

        // =====================================================================
        // FLEET REGISTRY CRUD
        // =====================================================================

        getVehicles: async function () {
            var rows = await fetchTableSafe("vehicles", "plate_number", true);
            return rows.map(function (v, idx) { return normalizeVehicle(v, idx); });
        },

        normalizeImageTransform: normalizeImageTransform,

        uploadVehiclePhoto: async function (file, plateOrId) {
            var sb = getClient();
            if (!file) {
                throw makeSafeError("Please select a vehicle image file (JPG, PNG, or WEBP).");
            }
            var mime = String(file.type || "").toLowerCase();
            var nameLower = String(file.name || "").toLowerCase();
            var ext = "";
            if (mime === "image/jpeg" || (!mime && (nameLower.endsWith(".jpg") || nameLower.endsWith(".jpeg")))) {
                ext = "jpg";
                mime = "image/jpeg";
            } else if (mime === "image/png" || (!mime && nameLower.endsWith(".png"))) {
                ext = "png";
                mime = "image/png";
            } else if (mime === "image/webp" || (!mime && nameLower.endsWith(".webp"))) {
                ext = "webp";
                mime = "image/webp";
            }
            if (!ext || ALLOWED_VEHICLE_IMAGE_MIMES.indexOf(mime) === -1) {
                throw makeSafeError("Unsupported image format. Please upload a JPG, PNG, or WEBP photo.");
            }
            if (!Number.isFinite(file.size) || file.size <= 0 || file.size > MAX_VEHICLE_IMAGE_BYTES) {
                throw makeSafeError("Vehicle photo exceeds the 5 MB upload limit.");
            }
            var sanitizedKey = String(plateOrId || "unit").toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "") || "unit";
            var ts = Date.now();
            var filePath = sanitizedKey + "-" + ts + "." + ext;
            var uploadRes = await sb.storage.from("vehicle-images").upload(filePath, file, {
                upsert: true,
                contentType: mime
            });
            if (uploadRes.error) {
                throw makeSafeError(uploadRes.error, "Failed to upload vehicle photo to storage.");
            }
            var pubRes = sb.storage.from("vehicle-images").getPublicUrl(filePath);
            var publicUrl = (pubRes && pubRes.data && pubRes.data.publicUrl) ? pubRes.data.publicUrl : "";
            if (!publicUrl) {
                throw makeSafeError("Uploaded vehicle photo, but failed to retrieve its public URL.");
            }
            var sep = publicUrl.indexOf("?") === -1 ? "?" : "&";
            return {
                path: filePath,
                publicUrl: publicUrl + sep + "t=" + ts
            };
        },

        createVehicle: async function (payload) {
            var sb = getClient();
            var validated = validateVehiclePayload(payload);
            var hub = String((payload && (payload.gps_hub || payload.hub)) || "Manila Port Area").trim();
            var zone = ROVER_GPS_HUB_ZONES[hub] || ROVER_GPS_HUB_ZONES["Manila Port Area"];

            var cond = String((payload && payload.condition_status) || "operational").toLowerCase();
            if (cond !== "operational" && cond !== "damaged" && cond !== "maintenance") cond = "operational";
            var avail = String((payload && payload.availability_status) || (cond === "operational" ? "available" : "unavailable")).toLowerCase();
            if (avail !== "available" && avail !== "dispatched" && avail !== "in_transit" && avail !== "unavailable") {
                avail = cond === "operational" ? "available" : "unavailable";
            }

            var installedFeatures = normalizeInstalledFeatures(payload && payload.installed_features, null);
            var legacyRfidJoined = buildLegacyRfidString(installedFeatures);
            var imageUrl = (payload && typeof payload.image_url === "string" && payload.image_url.trim()) ? payload.image_url.trim() : null;
            var imageTransform = normalizeImageTransform(payload && payload.image_transform);
            var variantVal = (payload && typeof payload.variant === "string" && payload.variant.trim())
                ? payload.variant.trim()
                : null;
            var matchedVar = variantVal ? RoverVehicleCatalog.findVariant(validated.model, variantVal) : null;
            var hasExplicitCap = Boolean(payload && (payload.seating_capacity !== undefined || payload.capacity !== undefined));
            var capVal = parseValidSeatingCapacity(payload && (payload.seating_capacity !== undefined ? payload.seating_capacity : payload.capacity));
            if (hasExplicitCap && (capVal === null || capVal < 1 || capVal > 30)) {
                throw makeSafeError("Seating capacity must be a valid integer between 1 and 30 passengers.");
            }
            var fallbackCap = matchedVar ? matchedVar.defaultCapacity : inferVehicleMeta(validated.model).capacity;

            var vehId = await nextPrefixedId("vehicles", "RV-VAN-", 3, 101);
            var insertObj = {
                id: vehId,
                model: validated.model,
                variant: variantVal,
                plate_number: validated.plate_number,
                daily_rate_php: validated.daily_rate_php,
                seating_capacity: capVal !== null ? capVal : fallbackCap,
                condition_status: cond,
                availability_status: avail,
                odometer_km: validated.odometer_km,
                gps_hub: zone.gpsHub,
                corridor: zone.corridor,
                lat: zone.lat,
                lng: zone.lng,
                speed_kmh: 0,
                ignition_status: cond === "operational" ? "idle" : "off",
                last_ping_at: new Date().toISOString(),
                installed_features: installedFeatures,
                rfid_systems: legacyRfidJoined,
                image_url: imageUrl,
                image_transform: imageTransform
            };

            var res = await executeVehicleMutationWithOptionalColumns(function (attemptObj) {
                return sb.from("vehicles").insert(attemptObj).select().single();
            }, insertObj);
            if (res.error) {
                var createErrCode = String(res.error.code || "");
                var createErrMsg = String(res.error.message || "");
                if ((createErrCode === "42703" || createErrCode === "PGRST204") && createErrMsg.indexOf("seating_capacity") !== -1) {
                    throw makeSafeError("Database column 'seating_capacity' is missing on public.vehicles. Run: ALTER TABLE public.vehicles ADD COLUMN IF NOT EXISTS seating_capacity INTEGER;");
                }
                if ((createErrCode === "42703" || createErrCode === "PGRST204") && createErrMsg.indexOf("variant") !== -1) {
                    throw makeSafeError("Database column 'variant' is missing on public.vehicles. Run: ALTER TABLE public.vehicles ADD COLUMN IF NOT EXISTS variant TEXT;");
                }
                throw makeSafeError(res.error, "Failed to register fleet vehicle.");
            }
            return normalizeVehicle(res.data, 0);
        },

        updateVehicle: async function (vehicleId, patch) {
            var sb = getClient();
            var cleanPatch = {};
            var needsExisting = (
                patch.model !== undefined ||
                patch.plate_number !== undefined ||
                patch.daily_rate_php !== undefined ||
                patch.odometer_km !== undefined ||
                patch.condition_status !== undefined ||
                patch.availability_status !== undefined
            );
            var existingData = null;
            if (needsExisting) {
                var existing = await sb.from("vehicles").select("*").eq("id", vehicleId).single();
                if (existing.error || !existing.data) throw makeSafeError(existing.error, "Vehicle record not found.");
                existingData = existing.data;
            }
            if (patch.model !== undefined || patch.plate_number !== undefined || patch.daily_rate_php !== undefined || patch.odometer_km !== undefined) {
                var merged = validateVehiclePayload({
                    model: patch.model !== undefined ? patch.model : existingData.model,
                    plate_number: patch.plate_number !== undefined ? patch.plate_number : existingData.plate_number,
                    daily_rate_php: patch.daily_rate_php !== undefined ? patch.daily_rate_php : existingData.daily_rate_php,
                    odometer_km: patch.odometer_km !== undefined ? patch.odometer_km : existingData.odometer_km
                });
                if (patch.model !== undefined) cleanPatch.model = merged.model;
                if (patch.plate_number !== undefined) cleanPatch.plate_number = merged.plate_number;
                if (patch.daily_rate_php !== undefined) cleanPatch.daily_rate_php = merged.daily_rate_php;
                if (patch.odometer_km !== undefined) cleanPatch.odometer_km = merged.odometer_km;
            }
            if (patch.condition_status !== undefined) {
                var c = String(patch.condition_status).toLowerCase();
                if (c === "operational" || c === "damaged" || c === "maintenance") {
                    if (c === "maintenance") {
                        var curAvail = existingData ? String(existingData.availability_status || "").toLowerCase() : "";
                        if (curAvail === "in_transit" || curAvail === "en_route") {
                            throw makeSafeError("Cannot place vehicle on PMS Hold while it is En Route or In Transit.");
                        }
                        var activeAllocCheck = await safeQuery(
                            sb.from("reservation_allocations")
                                .select("id, unit_status")
                                .eq("vehicle_id", vehicleId)
                                .in("unit_status", ["en_route", "in_transit"])
                                .limit(1)
                        );
                        if (activeAllocCheck && Array.isArray(activeAllocCheck.data) && activeAllocCheck.data.length > 0) {
                            throw makeSafeError("Cannot place vehicle on PMS Hold while it is assigned to an active En Route or In Transit trip.");
                        }
                    }
                    cleanPatch.condition_status = c;
                }
            }
            if (patch.availability_status !== undefined) {
                var av = String(patch.availability_status).toLowerCase();
                if (av === "available" || av === "dispatched" || av === "in_transit" || av === "unavailable") {
                    cleanPatch.availability_status = av;
                }
            }
            if (patch.variant !== undefined) {
                cleanPatch.variant = (typeof patch.variant === "string" && patch.variant.trim())
                    ? patch.variant.trim()
                    : null;
            }
            if (patch.ignition_status !== undefined) {
                var ig = String(patch.ignition_status).toLowerCase();
                if (ig === "on" || ig === "off" || ig === "idle") {
                    cleanPatch.ignition_status = ig;
                }
            }
            if (patch.gps_hub !== undefined) {
                var nextHub = String(patch.gps_hub).trim();
                cleanPatch.gps_hub = nextHub;
                if (patch.corridor === undefined && ROVER_GPS_HUB_ZONES[nextHub]) {
                    cleanPatch.corridor = ROVER_GPS_HUB_ZONES[nextHub].corridor;
                    cleanPatch.lat = ROVER_GPS_HUB_ZONES[nextHub].lat;
                    cleanPatch.lng = ROVER_GPS_HUB_ZONES[nextHub].lng;
                }
            }
            if (patch.corridor !== undefined) cleanPatch.corridor = String(patch.corridor);
            if (patch.installed_features !== undefined) {
                var normFeatures = normalizeInstalledFeatures(patch.installed_features, null);
                cleanPatch.installed_features = normFeatures;
                cleanPatch.rfid_systems = buildLegacyRfidString(normFeatures);
            }
            if (patch.image_url !== undefined) {
                cleanPatch.image_url = (typeof patch.image_url === "string" && patch.image_url.trim()) ? patch.image_url.trim() : null;
            }
            if (patch.image_transform !== undefined) {
                cleanPatch.image_transform = normalizeImageTransform(patch.image_transform);
            }
            if (patch.seating_capacity !== undefined || patch.capacity !== undefined) {
                var capPatch = parseValidSeatingCapacity(patch.seating_capacity !== undefined ? patch.seating_capacity : patch.capacity);
                if (capPatch === null || capPatch < 1 || capPatch > 30) {
                    throw makeSafeError("Seating capacity must be an integer between 1 and 30 passengers.");
                }
                cleanPatch.seating_capacity = capPatch;
            }

            var res = await executeVehicleMutationWithOptionalColumns(function (attemptObj) {
                return sb.from("vehicles").update(attemptObj).eq("id", vehicleId).select().single();
            }, cleanPatch);
            if (res.error) {
                var updErrCode = String(res.error.code || "");
                var updErrMsg = String(res.error.message || "");
                if ((updErrCode === "42703" || updErrCode === "PGRST204") && updErrMsg.indexOf("seating_capacity") !== -1) {
                    throw makeSafeError("Database column 'seating_capacity' is missing on public.vehicles. Run: ALTER TABLE public.vehicles ADD COLUMN IF NOT EXISTS seating_capacity INTEGER;");
                }
                if ((updErrCode === "42703" || updErrCode === "PGRST204") && updErrMsg.indexOf("variant") !== -1) {
                    throw makeSafeError("Database column 'variant' is missing on public.vehicles. Run: ALTER TABLE public.vehicles ADD COLUMN IF NOT EXISTS variant TEXT;");
                }
                throw makeSafeError(res.error, "Failed to update vehicle asset.");
            }
            return normalizeVehicle(res.data, 0);
        },

        getVehicleReservations: async function (vehicleId) {
            var all = await this.getReservations();
            return all.filter(function (r) {
                if (r.vehicle_id === vehicleId) return true;
                return Array.isArray(r.allocations) && r.allocations.some(function (a) {
                    return a.vehicleId === vehicleId && a.unitStatusCode !== "cancelled";
                });
            });
        },

        // =====================================================================
        // MULTI-VEHICLE RESERVATIONS & RPCs
        // =====================================================================

        getDrivers: async function () {
            var rows = await fetchTableSafe("drivers", "full_name", true);
            return rows.map(normalizeDriver);
        },

        getReservations: async function () {
            var results = await Promise.all([
                fetchTableSafe("reservations", "created_at", false),
                fetchTableSafe("reservation_allocations", "slot_number", true),
                fetchTableSafe("vehicles", "plate_number", true),
                fetchTableSafe("drivers", "full_name", true),
                fetchTableSafe("profiles", "created_at", false),
                fetchTableSafe("trip_status_logs", "logged_at", true),
                fetchTableSafe("invoices", "generated_at", false)
            ]);

            var resRows = results[0];
            var allocRows = results[1];

            var vehiclesById = {};
            results[2].forEach(function (v, idx) {
                vehiclesById[v.id] = normalizeVehicle(v, idx);
            });

            var driversById = {};
            results[3].forEach(function (d) {
                driversById[d.id] = normalizeDriver(d);
            });

            var profilesById = {};
            results[4].forEach(function (p) { profilesById[p.id] = p; });

            var allocsByResId = {};
            allocRows.forEach(function (a) {
                if (!allocsByResId[a.reservation_id]) allocsByResId[a.reservation_id] = [];
                allocsByResId[a.reservation_id].push(a);
            });

            var logsByResId = {};
            results[5].forEach(function (lg) {
                if (!logsByResId[lg.reservation_id]) logsByResId[lg.reservation_id] = [];
                logsByResId[lg.reservation_id].push(lg);
            });

            var invByResId = {};
            results[6].forEach(function (inv) {
                if (inv.reservation_id) {
                    invByResId[inv.reservation_id] = Object.assign({}, inv, {
                        displayId: shortCode(inv.id, "INV"),
                        status: getBillingStatusLabel(inv.billing_status)
                    });
                }
            });

            var maps = {
                vehiclesById: vehiclesById,
                driversById: driversById,
                profilesById: profilesById,
                allocsByResId: allocsByResId,
                logsByResId: logsByResId,
                invByResId: invByResId
            };

            return resRows.map(function (r) { return normalizeReservation(r, maps); });
        },

        getReservationById: async function (id) {
            var clean = String(id || "").trim();
            if (!clean) return null;
            var all = await this.getReservations();
            return all.find(function (r) {
                return r.id === clean || r.displayId === clean || r.bareDisplayId === clean.replace(/^#/, "");
            }) || null;
        },

        createReservation: async function (payload) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Authentication required to submit a reservation.");

            var origin = String((payload && payload.origin) || "").trim();
            var destination = String((payload && payload.destination) || "").trim();
            var startDt = payload && payload.start_datetime ? new Date(payload.start_datetime) : null;
            var endDt = payload && payload.end_datetime ? new Date(payload.end_datetime) : null;

            if (!origin || !destination || !startDt || !endDt || Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
                throw makeSafeError("Origin, destination, pickup time, and return time are required.");
            }
            validateFutureScheduleWindow(startDt, endDt);

            var rawLines = Array.isArray(payload && payload.vehicleLines) && payload.vehicleLines.length > 0
                ? payload.vehicleLines
                : [{ model: (payload && payload.requested_model) || "Toyota HiAce Commuter", quantity: Number((payload && payload.unitQuantity) || 1) }];

            var expandedSlots = [];
            rawLines.forEach(function (line) {
                var canonical = resolveCanonicalModel((line && (line.canonicalModel || line.baseModel || line.model)) || "");
                if (!canonical) {
                    throw makeSafeError("Select an approved commercial vehicle model for each shuttle line.");
                }
                var qty = Math.floor(Number(line && line.quantity));
                if (!Number.isFinite(qty) || qty < 1 || qty > 10) {
                    throw makeSafeError("Each vehicle line quantity must be between 1 and 10 units.");
                }
                var variantLabel = String((line && (line.variantFullLabel || line.variantLabel)) || "").trim();
                for (var i = 0; i < qty; i++) {
                    expandedSlots.push({
                        canonicalModel: canonical,
                        variantNote: variantLabel ? ("Variant: " + variantLabel) : null
                    });
                }
            });

            if (expandedSlots.length === 0 || expandedSlots.length > 30) {
                throw makeSafeError("Reservations must request between 1 and 30 fleet units.");
            }

            var insertedRes = null;
            var candidateId = await nextPrefixedId("reservations", "RQ-", 4, 1001);
            var cleanStops = Array.isArray(payload && payload.route_stops)
                ? payload.route_stops.slice(0, 5).map(function (st) {
                    if (!st || typeof st !== "object") return null;
                    var addr = String(st.address || "").trim();
                    var latVal = (st.lat !== null && st.lat !== undefined && st.lat !== "" && Number.isFinite(Number(st.lat))) ? Number(st.lat) : null;
                    var lngVal = (st.lng !== null && st.lng !== undefined && st.lng !== "" && Number.isFinite(Number(st.lng))) ? Number(st.lng) : null;
                    if (!addr && (latVal === null || lngVal === null)) return null;
                    return { address: addr, lat: latVal, lng: lngVal };
                }).filter(Boolean)
                : [];

            var routeMetaPatch = {};
            if (payload && Number.isFinite(Number(payload.pickup_lat)) && payload.pickup_lat !== null && payload.pickup_lat !== "") {
                routeMetaPatch.pickup_lat = Number(payload.pickup_lat);
            }
            if (payload && Number.isFinite(Number(payload.pickup_lng)) && payload.pickup_lng !== null && payload.pickup_lng !== "") {
                routeMetaPatch.pickup_lng = Number(payload.pickup_lng);
            }
            if (payload && Number.isFinite(Number(payload.destination_lat)) && payload.destination_lat !== null && payload.destination_lat !== "") {
                routeMetaPatch.destination_lat = Number(payload.destination_lat);
            }
            if (payload && Number.isFinite(Number(payload.destination_lng)) && payload.destination_lng !== null && payload.destination_lng !== "") {
                routeMetaPatch.destination_lng = Number(payload.destination_lng);
            }
            if (payload && Number.isFinite(Number(payload.estimated_distance_km)) && payload.estimated_distance_km !== null && payload.estimated_distance_km !== "") {
                routeMetaPatch.estimated_distance_km = Number(payload.estimated_distance_km);
            }
            if (payload && payload.estimated_duration_text) {
                routeMetaPatch.estimated_duration_text = String(payload.estimated_duration_text).trim();
            }
            if (cleanStops.length > 0) {
                routeMetaPatch.route_stops = cleanStops;
            }

            for (var attempt = 0; attempt < 4; attempt++) {
                var baseNotes = String((payload && payload.dispatch_notes) || "").trim();
                var insertObj = Object.assign({
                    id: candidateId,
                    client_id: (payload && payload.client_id) || ctx.user.id,
                    vehicle_id: null,
                    driver_id: null,
                    origin: origin,
                    destination: destination,
                    start_datetime: startDt.toISOString(),
                    end_datetime: endDt.toISOString(),
                    status: (payload && payload.status) || "submitted",
                    dispatch_notes: baseNotes || null
                }, routeMetaPatch);
                var res = await executeReservationMutationWithRouteColumns(function (attemptObj) {
                    return sb.from("reservations").insert(attemptObj).select().single();
                }, insertObj, cleanStops, baseNotes);
                if (!res.error && res.data) {
                    insertedRes = res.data;
                    break;
                }
                if (res.error && String(res.error.code || "") === "23505" && attempt < 3) {
                    candidateId = "RQ-" + String(Math.floor(1000 + Math.random() * 9000));
                    continue;
                }
                throw makeSafeError(res.error, "Failed to submit reservation request.");
            }

            var allocInserts = expandedSlots.map(function (slotSpec, idx) {
                return {
                    reservation_id: insertedRes.id,
                    slot_number: idx + 1,
                    requested_model: slotSpec.canonicalModel,
                    vehicle_id: null,
                    driver_id: null,
                    unit_status: "pending_vehicle",
                    dispatch_notes: slotSpec.variantNote
                };
            });

            var allocRes = await sb.from("reservation_allocations").insert(allocInserts);
            if (allocRes.error) {
                throw makeSafeError(allocRes.error, "Reservation created, but vehicle allocation slots could not be saved.");
            }

            return await this.getReservationById(insertedRes.id);
        },

        updateClientReservation: async function (reservationId, payload) {
            var sb = getClient();
            var existing = await sb.from("reservations").select("id, status").eq("id", reservationId).single();
            if (existing.error || !existing.data) throw makeSafeError(existing.error, "Reservation not found.");

            var st = String(existing.data.status || "").toLowerCase();
            if (st !== "submitted" && st !== "needs_correction") {
                throw makeSafeError("Only Submitted or Needs Correction reservations can be modified by client.");
            }

            var origin = String((payload && payload.origin) || "").trim();
            var destination = String((payload && payload.destination) || "").trim();
            var startDt = payload && payload.start_datetime ? new Date(payload.start_datetime) : null;
            var endDt = payload && payload.end_datetime ? new Date(payload.end_datetime) : null;
            if (startDt && endDt) {
                validateFutureScheduleWindow(startDt, endDt);
            }

            var patch = {
                vehicle_id: null,
                driver_id: null
            };
            if (origin) patch.origin = origin;
            if (destination) patch.destination = destination;
            if (startDt && !Number.isNaN(startDt.getTime())) patch.start_datetime = startDt.toISOString();
            if (endDt && !Number.isNaN(endDt.getTime())) patch.end_datetime = endDt.toISOString();
            if (payload.dispatch_notes !== undefined) patch.dispatch_notes = String(payload.dispatch_notes || "").trim() || null;
            if (payload && payload.pickup_lat !== undefined) {
                patch.pickup_lat = (payload.pickup_lat !== null && payload.pickup_lat !== "" && Number.isFinite(Number(payload.pickup_lat)))
                    ? Number(payload.pickup_lat) : null;
            }
            if (payload && payload.pickup_lng !== undefined) {
                patch.pickup_lng = (payload.pickup_lng !== null && payload.pickup_lng !== "" && Number.isFinite(Number(payload.pickup_lng)))
                    ? Number(payload.pickup_lng) : null;
            }
            if (payload && payload.destination_lat !== undefined) {
                patch.destination_lat = (payload.destination_lat !== null && payload.destination_lat !== "" && Number.isFinite(Number(payload.destination_lat)))
                    ? Number(payload.destination_lat) : null;
            }
            if (payload && payload.destination_lng !== undefined) {
                patch.destination_lng = (payload.destination_lng !== null && payload.destination_lng !== "" && Number.isFinite(Number(payload.destination_lng)))
                    ? Number(payload.destination_lng) : null;
            }
            if (payload && payload.estimated_distance_km !== undefined) {
                patch.estimated_distance_km = (payload.estimated_distance_km !== null && payload.estimated_distance_km !== "" && Number.isFinite(Number(payload.estimated_distance_km)))
                    ? Number(payload.estimated_distance_km) : null;
            }
            if (payload && payload.estimated_duration_text !== undefined) {
                patch.estimated_duration_text = payload.estimated_duration_text ? String(payload.estimated_duration_text).trim() : null;
            }
            var patchStops = null;
            if (payload && payload.route_stops !== undefined) {
                patchStops = Array.isArray(payload.route_stops)
                    ? payload.route_stops.slice(0, 5).map(function (st) {
                        if (!st || typeof st !== "object") return null;
                        var addr = String(st.address || "").trim();
                        var latVal = (st.lat !== null && st.lat !== undefined && st.lat !== "" && Number.isFinite(Number(st.lat))) ? Number(st.lat) : null;
                        var lngVal = (st.lng !== null && st.lng !== undefined && st.lng !== "" && Number.isFinite(Number(st.lng))) ? Number(st.lng) : null;
                        if (!addr && (latVal === null || lngVal === null)) return null;
                        return { address: addr, lat: latVal, lng: lngVal };
                    }).filter(Boolean)
                    : [];
                patch.route_stops = patchStops;
            }
            if (st === "needs_correction") {
                patch.status = "submitted";
            }

            var res = await executeReservationMutationWithRouteColumns(function (attemptObj) {
                return sb.from("reservations").update(attemptObj).eq("id", reservationId).select().single();
            }, patch, patchStops || [], patch.dispatch_notes || "");
            if (res.error) throw makeSafeError(res.error, "Failed to update reservation.");

            if (Array.isArray(payload && payload.vehicleLines) && payload.vehicleLines.length > 0) {
                var expandedSlots = [];
                payload.vehicleLines.forEach(function (line) {
                    var canonical = resolveCanonicalModel((line && (line.canonicalModel || line.baseModel || line.model)) || "");
                    if (!canonical) throw makeSafeError("Select an approved commercial vehicle model for each shuttle line.");
                    var qty = Math.floor(Number(line && line.quantity));
                    if (!Number.isFinite(qty) || qty < 1 || qty > 10) {
                        throw makeSafeError("Each vehicle line quantity must be between 1 and 10 units.");
                    }
                    var variantLabel = String((line && (line.variantFullLabel || line.variantLabel)) || "").trim();
                    for (var i = 0; i < qty; i++) {
                        expandedSlots.push({
                            canonicalModel: canonical,
                            variantNote: variantLabel ? ("Variant: " + variantLabel) : null
                        });
                    }
                });

                // RLS grants clients DELETE + INSERT (not UPDATE) on reservation_allocations
                var delRes = await sb.from("reservation_allocations").delete().eq("reservation_id", reservationId);
                if (delRes.error) {
                    throw makeSafeError(delRes.error, "Failed to reset previous vehicle allocations.");
                }

                var newSlots = expandedSlots.map(function (slotSpec, idx) {
                    return {
                        reservation_id: reservationId,
                        slot_number: idx + 1,
                        requested_model: slotSpec.canonicalModel,
                        vehicle_id: null,
                        driver_id: null,
                        unit_status: "pending_vehicle",
                        dispatch_notes: slotSpec.variantNote
                    };
                });
                var insRes = await sb.from("reservation_allocations").insert(newSlots);
                if (insRes.error) {
                    throw makeSafeError(insRes.error, "Failed to insert updated vehicle allocations.");
                }
            }

            return await this.getReservationById(res.data.id);
        },

        getScheduleAvailability: async function (startDatetime, endDatetime) {
            var sb = getClient();
            var startDt = startDatetime ? new Date(startDatetime) : null;
            var endDt = endDatetime ? new Date(endDatetime) : null;
            if (!startDt || !endDt || Number.isNaN(startDt.getTime()) || Number.isNaN(endDt.getTime())) {
                throw makeSafeError("Valid pickup and return date/time values are required.");
            }
            if (endDt.getTime() <= startDt.getTime()) {
                throw makeSafeError("Return date and time must be later than the pickup date and time.");
            }

            var res = await sb.rpc("get_schedule_availability", {
                p_start_datetime: startDt.toISOString(),
                p_end_datetime: endDt.toISOString()
            });
            if (res.error) {
                throw makeSafeError(res.error, "Unable to verify fleet schedule availability.");
            }

            var rawRow = Array.isArray(res.data) ? (res.data[0] || {}) : (res.data || {});
            var rawRem = rawRow.remaining_capacity !== undefined && rawRow.remaining_capacity !== null
                ? rawRow.remaining_capacity
                : (rawRow.available_units !== undefined && rawRow.available_units !== null ? rawRow.available_units : 0);
            var remainingCap = Math.max(0, Math.floor(Number(rawRem) || 0));
            var isFull = Boolean(rawRow.is_full === true || remainingCap <= 0);

            return {
                total_capacity: rawRow.total_capacity !== undefined && rawRow.total_capacity !== null ? Number(rawRow.total_capacity) : null,
                booked_units: rawRow.booked_units !== undefined && rawRow.booked_units !== null ? Number(rawRow.booked_units) : null,
                remaining_capacity: isFull ? 0 : remainingCap,
                is_full: isFull
            };
        },

        cancelClientReservation: async function (reservationId, reason) {
            var sb = getClient();
            var cleanReason = String(reason || "").trim();
            if (!reservationId) {
                throw createDomainError("Reservation ID is required.");
            }
            if (cleanReason.length < 10) {
                throw createDomainError("Please enter a cancellation reason of at least 10 characters.");
            }
            var checkRes = await sb.from("reservations").select("id, status, start_datetime").eq("id", reservationId).single();
            if (checkRes.error || !checkRes.data) {
                throw makeSafeError(checkRes.error, "Reservation not found.");
            }
            var elig = evaluateCancellationEligibility({
                statusCode: checkRes.data.status,
                start_datetime: checkRes.data.start_datetime
            });
            if (!elig.showButton) {
                throw createDomainError("This reservation can no longer be cancelled because it is " + formatLabel(checkRes.data.status) + ".");
            }
            if (!elig.allowed) {
                throw createDomainError("Cancellations must be submitted at least 24 hours before scheduled pickup.");
            }
            var rpcRes = await sb.rpc("cancel_client_reservation", {
                p_reservation_id: reservationId,
                p_reason: cleanReason
            });
            if (rpcRes.error) {
                var rpcErr = rpcRes.error;
                if (rpcErr && typeof rpcErr.message === "string" && rpcErr.message.trim() && !/\b(select|insert|update|delete)\b[\s\S]*\b(from|into|set)\b|pg_catalog/i.test(rpcErr.message)) {
                    throw createDomainError(rpcErr.message.trim());
                }
                throw makeSafeError(rpcErr, "Unable to cancel reservation.");
            }
            return await this.getReservationById(reservationId);
        },

        cancelReservation: async function (reservationId, reason) {
            var cleanReason = String(reason || "").trim();
            if (!cleanReason) {
                throw makeSafeError("A cancellation reason is required.");
            }
            if (cleanReason.length < 10) {
                throw makeSafeError("Please enter a cancellation reason of at least 10 characters.");
            }
            return await this.cancelClientReservation(reservationId, cleanReason);
        },

        getNotifications: async function () {
            return await fetchTableSafe("notifications", "created_at", false);
        },

        markNotificationsRead: async function (notificationIds) {
            var sb = getClient();
            var ids = Array.isArray(notificationIds) ? notificationIds : [notificationIds];
            if (ids.length === 0) return;
            var res = await sb.from("notifications").update({ is_read: true }).in("id", ids);
            if (res.error) throw makeSafeError(res.error, "Failed to dismiss notifications.");
        },

        checkVehicleConflict: async function (params) {
            var sb = getClient();
            if (!params || !params.vehicleId || !params.start || !params.end) {
                return { hasConflict: false, conflicts: [], primary: null };
            }
            var res = await sb.rpc("check_vehicle_conflict", {
                p_vehicle_id: params.vehicleId,
                p_start: new Date(params.start).toISOString(),
                p_end: new Date(params.end).toISOString(),
                p_exclude_allocation_id: params.excludeAllocationId || null
            });
            if (res.error) throw makeSafeError(res.error, "Vehicle schedule conflict verification failed.");
            var rows = (Array.isArray(res.data) ? res.data : (res.data ? [res.data] : [])).map(function (c) {
                return Object.assign({}, c, {
                    conflict_status_label: formatLabel(c.conflict_status || "")
                });
            });
            return {
                hasConflict: rows.length > 0,
                conflicts: rows,
                primary: rows[0] || null
            };
        },

        checkDriverConflict: async function (params) {
            var sb = getClient();
            if (!params || !params.driverId || !params.start || !params.end) {
                return { hasConflict: false, conflicts: [], primary: null };
            }
            var res = await sb.rpc("check_driver_conflict", {
                p_driver_id: params.driverId,
                p_start: new Date(params.start).toISOString(),
                p_end: new Date(params.end).toISOString(),
                p_exclude_allocation_id: params.excludeAllocationId || null
            });
            if (res.error) throw makeSafeError(res.error, "Driver shift concurrency verification failed.");
            var rows = (Array.isArray(res.data) ? res.data : (res.data ? [res.data] : [])).map(function (c) {
                return Object.assign({}, c, {
                    conflict_type_label: formatLabel(c.conflict_type || "direct_overlap")
                });
            });
            return {
                hasConflict: rows.length > 0,
                conflicts: rows,
                primary: rows[0] || null
            };
        },

        assignAllocations: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            var reservationId = params && params.reservationId;
            var slotAssignments = Array.isArray(params && params.slotAssignments) ? params.slotAssignments : [];
            var dispatchNotes = String((params && params.dispatchNotes) || "").trim();
            var confirmGatePass = !!(params && params.confirmGatePass);

            if (!reservationId) throw makeSafeError("Target reservation ID is required.");

            var resQuery = await sb.from("reservations").select("*").eq("id", reservationId).single();
            if (resQuery.error || !resQuery.data) throw makeSafeError(resQuery.error, "Target reservation not found.");
            var targetRes = resQuery.data;
            var parentStatusCode = String(targetRes.status || "").toLowerCase();
            if (["en_route", "in_transit", "completed", "cancelled"].indexOf(parentStatusCode) !== -1) {
                throw makeSafeError("Cannot modify fleet allocations: reservation is already " + formatLabel(parentStatusCode) + ".");
            }

            var allocQuery = await sb
                .from("reservation_allocations")
                .select("*")
                .eq("reservation_id", reservationId)
                .order("slot_number", { ascending: true });
            if (allocQuery.error) throw makeSafeError(allocQuery.error, "Failed to load vehicle allocation slots.");

            var existingAllocs = Array.isArray(allocQuery.data) ? allocQuery.data : [];
            if (existingAllocs.length === 0) {
                throw makeSafeError("This reservation has no vehicle allocation slots configured.");
            }
            var hasActiveOrDoneSlot = existingAllocs.some(function (s) {
                var sc = String(s.unit_status || "").toLowerCase();
                return sc === "en_route" || sc === "in_transit" || sc === "completed";
            });
            if (hasActiveOrDoneSlot) {
                throw makeSafeError("Cannot modify fleet allocations while one or more units are En Route, In Transit, or Completed.");
            }

            var assignBySlotId = {};
            slotAssignments.forEach(function (sa) {
                if (sa && sa.allocationId) assignBySlotId[sa.allocationId] = sa;
            });

            // Detect duplicate vehicles or drivers across non-cancelled slots
            var seenVehicles = {};
            var seenDrivers = {};
            var mergedSlots = existingAllocs.map(function (slot) {
                var override = assignBySlotId[slot.id] || {};
                var nextVehId = override.vehicleId !== undefined ? (override.vehicleId || null) : (slot.vehicle_id || null);
                var nextDrvId = override.driverId !== undefined ? (override.driverId || null) : (slot.driver_id || null);
                var nextNotes = override.dispatchNotes !== undefined ? String(override.dispatchNotes || "").trim() : (slot.dispatch_notes || "");
                if (!nextNotes && dispatchNotes) nextNotes = dispatchNotes;

                var unitStatus = String(slot.unit_status || "pending_vehicle").toLowerCase();
                if (unitStatus !== "cancelled" && unitStatus !== "completed" && unitStatus !== "en_route" && unitStatus !== "in_transit") {
                    if (nextVehId && nextDrvId) unitStatus = "driver_assigned";
                    else if (nextVehId) unitStatus = "pending_driver";
                    else unitStatus = "pending_vehicle";
                }

                if (unitStatus !== "cancelled") {
                    if (nextVehId) {
                        if (seenVehicles[nextVehId]) {
                            throw makeSafeError("Duplicate vehicle selected across multiple shuttle slots (" + nextVehId + "). Assign a unique unit per slot.");
                        }
                        seenVehicles[nextVehId] = true;
                    }
                    if (nextDrvId) {
                        if (seenDrivers[nextDrvId]) {
                            throw makeSafeError("Duplicate driver selected across multiple shuttle slots. Assign a distinct driver per unit.");
                        }
                        seenDrivers[nextDrvId] = true;
                    }
                }

                return {
                    id: slot.id,
                    slot_number: slot.slot_number,
                    vehicle_id: nextVehId,
                    driver_id: nextDrvId,
                    unit_status: unitStatus,
                    dispatch_notes: nextNotes || null
                };
            });

            // Run PostgreSQL RPC conflict validation & live vehicle/driver health checks on every active slot
            var liveVehIds = mergedSlots
                .filter(function (m) { return m.unit_status !== "cancelled" && !!m.vehicle_id; })
                .map(function (m) { return m.vehicle_id; });
            var liveVehMap = {};
            if (liveVehIds.length > 0) {
                var liveVehRes = await sb.from("vehicles").select("id, condition_status, availability_status, plate_number").in("id", liveVehIds);
                if (!liveVehRes.error && Array.isArray(liveVehRes.data)) {
                    liveVehRes.data.forEach(function (lv) { liveVehMap[lv.id] = lv; });
                }
            }
            var origVehBySlotId = {};
            existingAllocs.forEach(function (ea) { origVehBySlotId[ea.id] = ea.vehicle_id || null; });

            for (var i = 0; i < mergedSlots.length; i++) {
                var item = mergedSlots[i];
                if (item.unit_status === "cancelled") continue;

                if (item.vehicle_id) {
                    var liveVeh = liveVehMap[item.vehicle_id];
                    if (liveVeh) {
                        var lvCond = String(liveVeh.condition_status || "operational").toLowerCase();
                        var lvAvail = String(liveVeh.availability_status || "available").toLowerCase();
                        if (lvCond !== "operational") {
                            throw makeSafeError("Unit " + item.slot_number + ": Vehicle " + (liveVeh.plate_number || item.vehicle_id) + " is currently " + formatLabel(lvCond) + " and cannot be assigned.");
                        }
                        if ((lvAvail === "unavailable" || lvAvail === "in_transit") && origVehBySlotId[item.id] !== item.vehicle_id) {
                            throw makeSafeError("Unit " + item.slot_number + ": Vehicle " + (liveVeh.plate_number || item.vehicle_id) + " is currently " + formatLabel(lvAvail) + " and cannot be assigned.");
                        }
                    }
                    var vc = await this.checkVehicleConflict({
                        vehicleId: item.vehicle_id,
                        start: targetRes.start_datetime,
                        end: targetRes.end_datetime,
                        excludeAllocationId: item.id
                    });
                    if (vc.hasConflict) {
                        var cp = vc.primary || {};
                        throw makeSafeError(
                            "Unit " + item.slot_number + ": Vehicle conflict with Booking " + (cp.conflict_reservation_id || "active shift") + " (" + formatLabel(cp.conflict_status || "dispatched") + ")."
                        );
                    }
                }

                if (item.driver_id) {
                    var dc = await this.checkDriverConflict({
                        driverId: item.driver_id,
                        start: targetRes.start_datetime,
                        end: targetRes.end_datetime,
                        excludeAllocationId: item.id
                    });
                    if (dc.hasConflict) {
                        var dp = dc.primary || {};
                        var earliest = dp.earliest_eligible_start ? formatSingleDateTime(dp.earliest_eligible_start) : "later window";
                        throw makeSafeError(
                            "Unit " + item.slot_number + ": " + formatLabel(dp.conflict_type || "direct_overlap") + " detected. Earliest eligible start: " + earliest + "."
                        );
                    }
                }
            }

            // Persist slot updates sequentially or in parallel
            await Promise.all(mergedSlots.map(function (m) {
                return sb
                    .from("reservation_allocations")
                    .update({
                        vehicle_id: m.vehicle_id,
                        driver_id: m.driver_id,
                        unit_status: m.unit_status,
                        dispatch_notes: m.dispatch_notes
                    })
                    .eq("id", m.id)
                    .then(function (r) {
                        if (r.error) throw makeSafeError(r.error, "Failed to update allocation slot " + m.slot_number + ".");
                    });
            }));

            // Compute rolled-up parent status (never downgrade active-transit or terminal reservations)
            var activeSlots = mergedSlots.filter(function (m) { return m.unit_status !== "cancelled"; });
            var allHaveBoth = activeSlots.length > 0 && activeSlots.every(function (m) { return !!m.vehicle_id && !!m.driver_id; });
            var anyAssigned = activeSlots.some(function (m) { return !!m.vehicle_id || !!m.driver_id; });

            var parentStatus = targetRes.status;
            if (["en_route", "in_transit", "completed", "cancelled"].indexOf(parentStatusCode) === -1) {
                if (confirmGatePass && allHaveBoth) {
                    parentStatus = "driver_assigned";
                } else if (allHaveBoth) {
                    parentStatus = "driver_assigned";
                } else if (anyAssigned || parentStatusCode === "driver_assigned" || parentStatusCode === "pending_dispatch") {
                    parentStatus = "pending_dispatch";
                }
            }

            var parentPatch = { status: parentStatus };
            if (dispatchNotes) parentPatch.dispatch_notes = dispatchNotes;
            if ((confirmGatePass || parentStatus === "confirmed") && ctx && ctx.user) {
                parentPatch.confirmed_by = ctx.user.id;
                parentPatch.confirmed_at = new Date().toISOString();
            }

            var upParent = await sb.from("reservations").update(parentPatch).eq("id", reservationId);
            if (upParent.error) throw makeSafeError(upParent.error, "Failed to update parent reservation status.");

            // Update assigned vehicle availability_status best-effort (never overwrite maintenance/damaged units)
            await Promise.all(activeSlots.filter(function (m) { return !!m.vehicle_id; }).map(function (m) {
                return safeQuery(
                    sb.from("vehicles")
                        .update({ availability_status: "dispatched" })
                        .eq("id", m.vehicle_id)
                        .eq("condition_status", "operational")
                );
            }));

            // Restore any removed/swapped vehicles back to available when operational and unused elsewhere
            var nextVehSet = {};
            activeSlots.forEach(function (m) {
                if (m.vehicle_id) nextVehSet[m.vehicle_id] = true;
            });
            var removedVehIds = [];
            var seenRemoved = {};
            existingAllocs.forEach(function (ea) {
                if (ea.vehicle_id && !nextVehSet[ea.vehicle_id] && !seenRemoved[ea.vehicle_id]) {
                    seenRemoved[ea.vehicle_id] = true;
                    removedVehIds.push(ea.vehicle_id);
                }
            });
            await Promise.all(removedVehIds.map(async function (vid) {
                var other = await safeQuery(
                    sb.from("reservation_allocations")
                        .select("id")
                        .eq("vehicle_id", vid)
                        .neq("reservation_id", reservationId)
                        .in("unit_status", ["driver_assigned", "en_route", "in_transit"])
                        .limit(1)
                );
                if (other && Array.isArray(other.data) && other.data.length > 0) return null;
                return safeQuery(
                    sb.from("vehicles")
                        .update({ availability_status: "available" })
                        .eq("id", vid)
                        .eq("condition_status", "operational")
                        .neq("availability_status", "in_transit")
                );
            }));

            return await this.getReservationById(reservationId);
        },

        createManualDispatch: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Authentication required.");

            var origin = String((params && params.origin) || "").trim();
            var destination = String((params && params.destination) || "").trim();
            var startDateObj = new Date(params.start_datetime);
            var endDateObj = new Date(params.end_datetime);
            if (Number.isNaN(startDateObj.getTime()) || Number.isNaN(endDateObj.getTime())) {
                throw createDomainError("Valid departure and return timestamps are required.");
            }
            if (startDateObj.getTime() < Date.now()) {
                throw createDomainError("Departure date and time cannot be in the past.");
            }
            if (endDateObj.getTime() <= startDateObj.getTime()) {
                throw createDomainError("Return date and time must be later than the departure window.");
            }
            var startIso = startDateObj.toISOString();
            var endIso = endDateObj.toISOString();
            var dispatchNotes = String((params && params.dispatchNotes) || "").trim();
            var rows = Array.isArray(params && params.rows) ? params.rows : [];
            var confirmGatePass = !!(params && params.confirmGatePass);

            if (!origin || !destination || rows.length === 0) {
                throw makeSafeError("Route details and at least one vehicle/driver pair are required.");
            }

            // Duplicate check + RPC checks across rows
            var seenVeh = {};
            var seenDrv = {};
            for (var i = 0; i < rows.length; i++) {
                var row = rows[i];
                if (!row.vehicleId || !row.driverId) {
                    throw makeSafeError("Unit " + (i + 1) + ": Select both an available vehicle and a certified driver.");
                }
                if (seenVeh[row.vehicleId]) {
                    throw makeSafeError("Duplicate vehicle selected across dispatch rows (" + row.vehicleId + ").");
                }
                if (seenDrv[row.driverId]) {
                    throw makeSafeError("Duplicate driver selected across dispatch rows.");
                }
                seenVeh[row.vehicleId] = true;
                seenDrv[row.driverId] = true;

                var vc = await this.checkVehicleConflict({
                    vehicleId: row.vehicleId,
                    start: startIso,
                    end: endIso,
                    excludeAllocationId: null
                });
                if (vc.hasConflict) {
                    throw makeSafeError("Unit " + (i + 1) + ": Selected vehicle has an overlapping reservation.");
                }

                var dc = await this.checkDriverConflict({
                    driverId: row.driverId,
                    start: startIso,
                    end: endIso,
                    excludeAllocationId: null
                });
                if (dc.hasConflict) {
                    var dp = dc.primary || {};
                    throw makeSafeError("Unit " + (i + 1) + ": Selected driver has a " + formatLabel(dp.conflict_type || "direct_overlap") + " conflict.");
                }
            }

            // Look up vehicles to capture model & variant names accurately
            var allVehs = await fetchTableSafe("vehicles", "plate_number", true);
            var vehModelById = {};
            var vehVariantById = {};
            allVehs.forEach(function (v) {
                vehModelById[v.id] = v.model;
                vehVariantById[v.id] = v.variant || "";
            });

            var costCenter = String((params && params.cost_center) || "").trim();
            var combinedNotes = dispatchNotes;
            if (costCenter && combinedNotes.toLowerCase().indexOf(costCenter.toLowerCase()) === -1) {
                combinedNotes = combinedNotes ? ("Cost Center: " + costCenter + " | " + combinedNotes) : ("Cost Center: " + costCenter);
            }

            var cleanStops = Array.isArray(params && params.route_stops)
                ? params.route_stops.slice(0, 5).map(function (st) {
                    if (!st || typeof st !== "object") return null;
                    var addr = String(st.address || "").trim();
                    var latVal = (st.lat !== null && st.lat !== undefined && st.lat !== "" && Number.isFinite(Number(st.lat))) ? Number(st.lat) : null;
                    var lngVal = (st.lng !== null && st.lng !== undefined && st.lng !== "" && Number.isFinite(Number(st.lng))) ? Number(st.lng) : null;
                    if (!addr && (latVal === null || lngVal === null)) return null;
                    return { address: addr, lat: latVal, lng: lngVal };
                }).filter(Boolean)
                : [];

            var newResId = await nextPrefixedId("reservations", "RQ-", 4, 1001);
            var insertRes = {
                id: newResId,
                client_id: (params && params.client_id) || ctx.user.id,
                vehicle_id: null,
                driver_id: null,
                origin: origin,
                destination: destination,
                start_datetime: startIso,
                end_datetime: endIso,
                status: confirmGatePass ? "driver_assigned" : "driver_assigned",
                dispatch_notes: combinedNotes || null
            };
            if (confirmGatePass) {
                insertRes.confirmed_by = ctx.user.id;
                insertRes.confirmed_at = new Date().toISOString();
            }

            var routeMeta = {};
            if (params && params.pickup_lat !== null && params.pickup_lat !== undefined && params.pickup_lat !== "" && Number.isFinite(Number(params.pickup_lat))) {
                routeMeta.pickup_lat = Number(params.pickup_lat);
            }
            if (params && params.pickup_lng !== null && params.pickup_lng !== undefined && params.pickup_lng !== "" && Number.isFinite(Number(params.pickup_lng))) {
                routeMeta.pickup_lng = Number(params.pickup_lng);
            }
            if (params && params.destination_lat !== null && params.destination_lat !== undefined && params.destination_lat !== "" && Number.isFinite(Number(params.destination_lat))) {
                routeMeta.destination_lat = Number(params.destination_lat);
            }
            if (params && params.destination_lng !== null && params.destination_lng !== undefined && params.destination_lng !== "" && Number.isFinite(Number(params.destination_lng))) {
                routeMeta.destination_lng = Number(params.destination_lng);
            }
            if (params && params.estimated_distance_km !== null && params.estimated_distance_km !== undefined && params.estimated_distance_km !== "" && Number.isFinite(Number(params.estimated_distance_km))) {
                routeMeta.estimated_distance_km = Number(params.estimated_distance_km);
            }
            if (params && params.estimated_duration_text) {
                routeMeta.estimated_duration_text = String(params.estimated_duration_text).trim();
            }
            if (cleanStops.length > 0) {
                routeMeta.route_stops = cleanStops;
            }
            Object.assign(insertRes, routeMeta);

            var resOut = await executeReservationMutationWithRouteColumns(function (attemptObj) {
                return sb.from("reservations").insert(attemptObj).select().single();
            }, insertRes, cleanStops, combinedNotes);
            if (resOut.error) throw makeSafeError(resOut.error, "Failed to create manual dispatch reservation.");

            var allocInserts = rows.map(function (row, idx) {
                var rawModel = vehModelById[row.vehicleId] || "Toyota HiAce Commuter";
                var rawVar = vehVariantById[row.vehicleId] || "";
                var catMatch = RoverVehicleCatalog.resolveSelectionFromStored(rawModel, "", rawVar);
                var varTag = catMatch && catMatch.variant ? ("Variant: " + catMatch.variant.fullLabel) : "";
                var slotNote = varTag && combinedNotes ? (varTag + " | " + combinedNotes) : (varTag || combinedNotes || null);
                return {
                    reservation_id: resOut.data.id,
                    slot_number: idx + 1,
                    requested_model: resolveCanonicalModel(rawModel) || "Toyota HiAce Commuter",
                    vehicle_id: row.vehicleId,
                    driver_id: row.driverId,
                    unit_status: "driver_assigned",
                    dispatch_notes: slotNote
                };
            });

            var insAllocs = await sb.from("reservation_allocations").insert(allocInserts);
            if (insAllocs.error) throw makeSafeError(insAllocs.error, "Reservation created, but unit allocations failed.");

            await Promise.all(rows.map(function (row) {
                return safeQuery(
                    sb.from("vehicles")
                        .update({ availability_status: "dispatched" })
                        .eq("id", row.vehicleId)
                );
            }));

            return await this.getReservationById(resOut.data.id);
        },

        flagReservationNeedsCorrection: async function (reservationId, notes) {
            var sb = getClient();
            var cleanNotes = String(notes || "").trim();
            if (!cleanNotes) throw createDomainError("Correction remarks are required.");
            var cur = await sb.from("reservations").select("id, status, confirmed_at").eq("id", reservationId).single();
            if (cur.error || !cur.data) throw makeSafeError(cur.error, "Reservation not found.");
            var curStatus = String(cur.data.status || "").toLowerCase();
            if (cur.data.confirmed_at || ["submitted", "pending_dispatch"].indexOf(curStatus) === -1) {
                throw createDomainError("Cannot request corrections for a booking that is already " + formatLabel(curStatus) + ".");
            }
            var res = await sb
                .from("reservations")
                .update({
                    status: "needs_correction",
                    dispatch_notes: cleanNotes
                })
                .eq("id", reservationId)
                .select()
                .single();
            if (res.error) throw makeSafeError(res.error, "Unable to return reservation for client correction.");
            return await this.getReservationById(res.data.id);
        },

        confirmDispatchGatePass: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Admin authentication required.");

            var reservation = await this.getReservationById(params.reservationId);
            if (!reservation) throw makeSafeError("Reservation not found.");

            var resStatusCode = String(reservation.statusCode || "").toLowerCase();
            if (["en_route", "in_transit", "completed", "cancelled", "needs_correction"].indexOf(resStatusCode) !== -1) {
                throw makeSafeError("Cannot confirm Gate Pass: reservation is currently " + formatLabel(resStatusCode) + ".");
            }

            var activeSlots = reservation.activeAllocations || [];
            if (activeSlots.length === 0) {
                throw makeSafeError("Cannot issue Gate Pass: reservation has zero active vehicle slots.");
            }
            var incomplete = activeSlots.filter(function (a) { return !a.vehicleId || !a.driverId; });
            if (incomplete.length > 0) {
                throw makeSafeError(
                    "Cannot issue Gate Pass: " + incomplete.length + " unit slot(s) still require vehicle or driver assignment."
                );
            }

            // Validate live vehicle condition/availability and driver duty status before Gate Pass release
            var slotVehIds = activeSlots.map(function (a) { return a.vehicleId; }).filter(Boolean);
            var slotDrvIds = activeSlots.map(function (a) { return a.driverId; }).filter(Boolean);
            var liveVehCheck = slotVehIds.length > 0
                ? await sb.from("vehicles").select("id, plate_number, condition_status, availability_status").in("id", slotVehIds)
                : { data: [], error: null };
            var liveDrvCheck = slotDrvIds.length > 0
                ? await sb.from("drivers").select("id, full_name, duty_status").in("id", slotDrvIds)
                : { data: [], error: null };
            if (liveVehCheck.error) throw makeSafeError(liveVehCheck.error, "Unable to verify assigned vehicle status.");
            if (liveDrvCheck.error) throw makeSafeError(liveDrvCheck.error, "Unable to verify assigned driver status.");

            var liveVehById = {};
            (liveVehCheck.data || []).forEach(function (v) { liveVehById[v.id] = v; });
            var liveDrvById = {};
            (liveDrvCheck.data || []).forEach(function (d) { liveDrvById[d.id] = d; });

            for (var k = 0; k < activeSlots.length; k++) {
                var checkSlot = activeSlots[k];
                var vRec = liveVehById[checkSlot.vehicleId];
                if (!vRec) {
                    throw makeSafeError("Gate Pass blocked: Unit " + checkSlot.slotNumber + " vehicle record could not be verified.");
                }
                var vCond = String(vRec.condition_status || "operational").toLowerCase();
                var vAvail = String(vRec.availability_status || "available").toLowerCase();
                if (vCond !== "operational") {
                    throw makeSafeError("Gate Pass blocked: Unit " + checkSlot.slotNumber + " vehicle " + (vRec.plate_number || vRec.id) + " is currently " + formatLabel(vCond) + ".");
                }
                if (vAvail === "unavailable" || vAvail === "in_transit") {
                    throw makeSafeError("Gate Pass blocked: Unit " + checkSlot.slotNumber + " vehicle " + (vRec.plate_number || vRec.id) + " is currently " + formatLabel(vAvail) + ".");
                }
                var dRec = liveDrvById[checkSlot.driverId];
                if (!dRec) {
                    throw makeSafeError("Gate Pass blocked: Unit " + checkSlot.slotNumber + " driver record could not be verified.");
                }
                var dDuty = String(dRec.duty_status || "available").toLowerCase();
                if (dDuty !== "available") {
                    throw makeSafeError("Gate Pass blocked: Unit " + checkSlot.slotNumber + " driver " + (dRec.full_name || dRec.id) + " is currently " + formatLabel(dDuty) + ".");
                }
            }

            // Re-run RPC checks immediately prior to release
            for (var i = 0; i < activeSlots.length; i++) {
                var slot = activeSlots[i];
                var vc = await this.checkVehicleConflict({
                    vehicleId: slot.vehicleId,
                    start: reservation.startTime,
                    end: reservation.endTime,
                    excludeAllocationId: slot.id
                });
                if (vc.hasConflict) {
                    throw makeSafeError("Gate Pass blocked: Unit " + slot.slotNumber + " vehicle conflict detected.");
                }
                var dc = await this.checkDriverConflict({
                    driverId: slot.driverId,
                    start: reservation.startTime,
                    end: reservation.endTime,
                    excludeAllocationId: slot.id
                });
                if (dc.hasConflict) {
                    var dp = dc.primary || {};
                    throw makeSafeError("Gate Pass blocked: Unit " + slot.slotNumber + " driver " + formatLabel(dp.conflict_type || "direct_overlap") + ".");
                }
            }

            var res = await sb
                .from("reservations")
                .update({
                    status: "driver_assigned",
                    dispatch_notes: String(params.dispatchNotes || "").trim() || reservation.dispatch_notes || null,
                    confirmed_by: ctx.user.id,
                    confirmed_at: new Date().toISOString()
                })
                .eq("id", reservation.id)
                .select()
                .single();

            if (res.error) throw makeSafeError(res.error, "Failed to confirm gate pass release.");

            await Promise.all(activeSlots.map(function (slot) {
                return safeQuery(
                    sb.from("vehicles")
                        .update({ availability_status: "dispatched" })
                        .eq("id", slot.vehicleId)
                        .eq("condition_status", "operational")
                );
            }));

            return await this.getReservationById(res.data.id);
        },

        revokeDispatchStaging: async function (params) {
            var sb = getClient();
            var reservation = await this.getReservationById(params.reservationId);
            if (!reservation) throw makeSafeError("Reservation not found.");

            var revStatusCode = String(reservation.statusCode || "").toLowerCase();
            if (["en_route", "in_transit", "completed", "cancelled"].indexOf(revStatusCode) !== -1) {
                throw makeSafeError("Cannot revoke dispatch staging: reservation is already " + formatLabel(revStatusCode) + ".");
            }
            var lockedAlloc = (reservation.allocations || []).some(function (a) {
                var sc = String(a.unitStatusCode || "").toLowerCase();
                return sc === "en_route" || sc === "in_transit" || sc === "completed";
            });
            if (lockedAlloc) {
                throw makeSafeError("Cannot revoke dispatch staging while one or more units are En Route, In Transit, or Completed.");
            }

            var prevVehMap = {};
            (reservation.allocations || []).forEach(function (a) {
                if (a.vehicleId) prevVehMap[a.vehicleId] = true;
            });
            var prevVehIds = Object.keys(prevVehMap);

            var allocReset = await sb
                .from("reservation_allocations")
                .update({
                    vehicle_id: null,
                    driver_id: null,
                    unit_status: "pending_vehicle"
                })
                .eq("reservation_id", reservation.id)
                .neq("unit_status", "cancelled");
            if (allocReset.error) throw makeSafeError(allocReset.error, "Failed to clear unit allocations.");

            var res = await sb
                .from("reservations")
                .update({
                    status: "submitted",
                    dispatch_notes: String(params.dispatchNotes || "Staging revoked by System Administrator.").trim(),
                    confirmed_by: null,
                    confirmed_at: null
                })
                .eq("id", reservation.id)
                .select()
                .single();
            if (res.error) throw makeSafeError(res.error, "Failed to revoke dispatch staging.");

            await Promise.all(prevVehIds.map(async function (vid) {
                var otherActive = await safeQuery(
                    sb.from("reservation_allocations")
                        .select("id")
                        .eq("vehicle_id", vid)
                        .neq("reservation_id", reservation.id)
                        .in("unit_status", ["driver_assigned", "en_route", "in_transit"])
                        .limit(1)
                );
                if (otherActive && Array.isArray(otherActive.data) && otherActive.data.length > 0) {
                    return null;
                }
                return safeQuery(
                    sb.from("vehicles")
                        .update({ availability_status: "available" })
                        .eq("id", vid)
                        .eq("condition_status", "operational")
                        .neq("availability_status", "in_transit")
                );
            }));

            return await this.getReservationById(res.data.id);
        },

        // =====================================================================
        // DRIVER TERMINAL (SCOPED TO reservation_allocations)
        // =====================================================================

        getDriverAllocations: async function (driverId) {
            if (!driverId) return [];
            var allRes = await this.getReservations();
            var assigned = [];
            allRes.forEach(function (res) {
                if (res.statusCode === "cancelled" || res.statusCode === "needs_correction") return;
                var allocs = Array.isArray(res.allocations) ? res.allocations : [];
                allocs.forEach(function (alloc) {
                    if (
                        alloc.driverId === driverId &&
                        ["cancelled", "pending_vehicle", "pending_driver"].indexOf(alloc.unitStatusCode) === -1
                    ) {
                        var unitLogs = (res.statusHistory || []).filter(function (lg) {
                            return !lg.allocationId || lg.allocationId === alloc.id;
                        });
                        assigned.push({
                            allocationId: alloc.id,
                            reservationId: res.id,
                            displayId: res.displayId,
                            manifestTitle: res.displayId + " \u2014 " + alloc.slotLabel,
                            slotNumber: alloc.slotNumber,
                            totalSlots: alloc.totalSlots,
                            slotLabel: alloc.slotLabel,
                            client: res.client,
                            route: res.route,
                            origin: res.origin,
                            destination: res.destination,
                            pickup_lat: res.pickup_lat,
                            pickup_lng: res.pickup_lng,
                            destination_lat: res.destination_lat,
                            destination_lng: res.destination_lng,
                            estimated_distance_km: res.estimated_distance_km,
                            estimated_duration_text: res.estimated_duration_text,
                            route_stops: res.route_stops || [],
                            pickupLat: res.pickupLat,
                            pickupLng: res.pickupLng,
                            destinationLat: res.destinationLat,
                            destinationLng: res.destinationLng,
                            estimatedDistanceKm: res.estimatedDistanceKm,
                            estimatedDurationText: res.estimatedDurationText,
                            routeStops: res.routeStops || [],
                            startTime: res.startTime,
                            endTime: res.endTime,
                            schedule: res.schedule,
                            vehicleModel: alloc.vehicle ? alloc.vehicle.model : alloc.requestedModel,
                            vehiclePlate: alloc.vehicle ? alloc.vehicle.plate_number : "Unassigned",
                            unitStatusCode: alloc.unitStatusCode,
                            unitStatusLabel: alloc.unitStatusLabel,
                            startOdometerKm: alloc.startOdometerKm,
                            endOdometerKm: alloc.endOdometerKm,
                            dispatchNotes: alloc.dispatchNotes || res.dispatchNotes || "",
                            confirmedByName: res.confirmedByName,
                            statusHistory: unitLogs
                        });
                    }
                });
            });
            return assigned;
        },

        advanceAllocationTripStatus: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Driver authentication required.");

            var allocationId = params && params.allocationId;
            var nextStatus = String((params && params.nextStatus) || "").trim().toLowerCase();
            var odometerKm = params.odometerKm !== null && params.odometerKm !== undefined && params.odometerKm !== ""
                ? Number(params.odometerKm)
                : null;
            var remarks = String((params && params.remarks) || "").trim();

            if (!allocationId) throw makeSafeError("Target allocation ID is required.");
            if (odometerKm !== null && (!Number.isFinite(odometerKm) || odometerKm < 0)) {
                throw makeSafeError("Odometer reading must be a valid non-negative integer.");
            }

            var currentAlloc = await sb
                .from("reservation_allocations")
                .select("*")
                .eq("id", allocationId)
                .single();
            if (currentAlloc.error || !currentAlloc.data) {
                throw makeSafeError(currentAlloc.error, "Assigned unit dispatch record not found.");
            }
            var cur = currentAlloc.data;
            if (!cur.vehicle_id) {
                throw createDomainError("Cannot advance trip status: no vehicle is assigned to this slot.");
            }
            var curRole = ctx.profile && ctx.profile.role ? String(ctx.profile.role).trim().toLowerCase() : "";
            if (curRole === "driver" && ctx.driver && cur.driver_id !== ctx.driver.id) {
                throw createDomainError("You are not authorized to advance another driver's trip allocation.");
            }
            var parentCheck = await sb.from("reservations").select("id, status").eq("id", cur.reservation_id).single();
            if (parentCheck.error || !parentCheck.data) {
                throw makeSafeError(parentCheck.error, "Parent reservation record not found.");
            }
            var pSt = String(parentCheck.data.status || "").toLowerCase();
            if (pSt === "cancelled" || pSt === "needs_correction") {
                throw createDomainError("Cannot advance trip status while reservation is " + formatLabel(pSt) + ".");
            }
            var curStatus = String(cur.unit_status || "").toLowerCase();

            var allowedNext = null;
            if (curStatus === "driver_assigned") allowedNext = "en_route";
            else if (curStatus === "en_route") allowedNext = "in_transit";
            else if (curStatus === "in_transit") allowedNext = "completed";

            if (!allowedNext || nextStatus !== allowedNext) {
                throw makeSafeError("Invalid milestone transition. Expected next status: " + (allowedNext ? formatLabel(allowedNext) : "None (Terminal State)") + ".");
            }

            if (nextStatus === "completed" && cur.start_odometer_km !== null && cur.start_odometer_km !== undefined && odometerKm !== null) {
                if (odometerKm < Number(cur.start_odometer_km)) {
                    throw makeSafeError("Completion odometer (" + odometerKm + " km) cannot be lower than start odometer (" + cur.start_odometer_km + " km).");
                }
            }

            var allocPatch = { unit_status: nextStatus };
            if (odometerKm !== null) {
                if ((nextStatus === "en_route" || nextStatus === "in_transit") && (cur.start_odometer_km === null || cur.start_odometer_km === undefined)) {
                    allocPatch.start_odometer_km = Math.round(odometerKm);
                }
                if (nextStatus === "completed") {
                    allocPatch.end_odometer_km = Math.round(odometerKm);
                }
            }
            if (remarks) {
                var prevNotes = String(cur.dispatch_notes || "").trim();
                var varPrefixMatch = prevNotes.match(/Variant:\s*[^|;\n]+/i);
                var varPrefix = varPrefixMatch ? varPrefixMatch[0].trim() : "";
                allocPatch.dispatch_notes = varPrefix && remarks.indexOf(varPrefix) === -1
                    ? (varPrefix + " | " + remarks)
                    : remarks;
            }

            // Update ONLY reservation_allocations; PostgreSQL trg_sync_allocation_state handles vehicle/parent rollup
            var upAlloc = await sb
                .from("reservation_allocations")
                .update(allocPatch)
                .eq("id", allocationId)
                .select()
                .single();
            if (upAlloc.error) throw makeSafeError(upAlloc.error, "Failed to update unit milestone.");

            var logRes = await sb.from("trip_status_logs").insert({
                reservation_id: cur.reservation_id,
                allocation_id: allocationId,
                status: nextStatus,
                odometer_km: odometerKm !== null ? Math.round(odometerKm) : null,
                remarks: remarks || ("Progressed to " + formatLabel(nextStatus)),
                logged_by: ctx.user.id,
                logged_at: new Date().toISOString()
            });
            if (logRes.error) throw makeSafeError(logRes.error, "Unit status updated, but audit log write failed.");

            return upAlloc.data;
        },

        // =====================================================================
        // GPS CORRIDOR TELEMETRY (MULTI-UNIT AWARE)
        // =====================================================================

        getFleetTelemetry: async function () {
            var results = await Promise.all([
                this.getVehicles(),
                this.getReservations()
            ]);
            var vehicles = results[0];
            var reservations = results[1];

            return vehicles.map(function (unit) {
                var activeAllocs = [];
                reservations.forEach(function (res) {
                    (res.allocations || []).forEach(function (alloc) {
                        if (
                            alloc.vehicleId === unit.id &&
                            ["driver_assigned", "en_route", "in_transit"].indexOf(alloc.unitStatusCode) !== -1
                        ) {
                            activeAllocs.push({ res: res, alloc: alloc });
                        }
                    });
                });

                var livePair = activeAllocs.find(function (p) {
                    return p.alloc.unitStatusCode === "in_transit" || p.alloc.unitStatusCode === "en_route";
                });
                var assignedPair = !livePair ? (activeAllocs[0] || null) : null;
                var activePair = livePair || assignedPair || null;
                var activeTrip = activePair ? activePair.res : null;
                var activeAlloc = activePair ? activePair.alloc : null;

                var telemetryCategory = "available";
                var operationalStatus = "Available";
                var speedKmh = unit.speedKmh || 0;
                var ignitionCode = unit.ignition_status || "idle";
                var corridor = unit.corridor || unit.gpsHub;

                if (unit.condition_status === "maintenance" || unit.condition_status === "damaged" || unit.availability_status === "unavailable") {
                    telemetryCategory = "maintenance";
                    operationalStatus = formatLabel(unit.condition_status !== "operational" ? unit.condition_status : "unavailable");
                    speedKmh = 0;
                    ignitionCode = "off";
                } else if (livePair) {
                    telemetryCategory = "intransit";
                    operationalStatus = activeAlloc.unitStatusLabel;
                    speedKmh = speedKmh > 0 ? speedKmh : (activeAlloc.unitStatusCode === "en_route" ? 38 : 56);
                    ignitionCode = "on";
                    corridor = activeTrip.route + " (" + operationalStatus + ")";
                } else if (assignedPair || unit.availability_status === "dispatched" || unit.availability_status === "in_transit") {
                    telemetryCategory = "staged";
                    operationalStatus = "Dispatched";
                    speedKmh = 0;
                    ignitionCode = "on";
                }

                var driverDisplay = activeAlloc && activeAlloc.driverName
                    ? activeAlloc.driverName + (activeAlloc.driver ? " (" + activeAlloc.driver.displayId + ")" : "")
                    : "Unassigned (Standby)";

                return Object.assign({}, unit, {
                    corridor: corridor,
                    speedKmh: speedKmh,
                    ignition_status: ignitionCode,
                    ignitionStatus: formatIgnitionLabel(ignitionCode),
                    telemetryCategory: telemetryCategory,
                    operationalStatus: operationalStatus,
                    activeTrip: activeTrip,
                    activeAllocation: activeAlloc,
                    slotLabel: activeAlloc ? (activeTrip.displayId + " \u2022 " + activeAlloc.slotLabel) : null,
                    driverDisplay: driverDisplay
                });
            });
        },

        refreshGpsPing: async function () {
            var sb = getClient();
            var telemetry = await this.getFleetTelemetry();
            var nowIso = new Date().toISOString();
            var updatedCount = 0;
            var movingCount = 0;

            var updates = telemetry.map(function (unit, idx) {
                if (!unit.transponderOnline) return Promise.resolve();
                updatedCount += 1;

                var patch = { last_ping_at: nowIso };
                if (unit.telemetryCategory === "intransit") {
                    movingCount += 1;
                    var step = ((idx % 3) + 1) * 0.0022;
                    var speedChoices = [46, 52, 58, 63, 49, 55];
                    var curSpeedIdx = speedChoices.indexOf(unit.speedKmh);
                    patch.lat = Number((unit.lat + (idx % 2 === 0 ? step : -step)).toFixed(4));
                    patch.lng = Number((unit.lng + (idx % 2 === 0 ? -step * 0.6 : step * 0.6)).toFixed(4));
                    patch.speed_kmh = speedChoices[(curSpeedIdx + 1 + idx) % speedChoices.length];
                    patch.ignition_status = "on";
                } else if (unit.telemetryCategory === "available") {
                    patch.speed_kmh = 0;
                    patch.ignition_status = "idle";
                }

                return sb.from("vehicles").update(patch).eq("id", unit.id).then(function (res) {
                    if (res.error) throw makeSafeError(res.error);
                });
            });

            await Promise.all(updates);
            return { updatedCount: updatedCount, movingCount: movingCount, timestamp: nowIso };
        },

        // =====================================================================
        // CONSOLIDATED MULTI-UNIT INVOICING & ADMIN AUDIT
        // =====================================================================

        getBillingLedger: async function () {
            var results = await Promise.all([
                this.getReservations(),
                fetchTableSafe("invoices", "generated_at", false),
                fetchTableSafe("profiles", "created_at", false)
            ]);
            var reservations = results[0];
            var rawInvoices = results[1];
            var profMap = {};
            results[2].forEach(function (p) { profMap[p.id] = p; });

            var resById = {};
            reservations.forEach(function (r) { resById[r.id] = r; });

            var invoices = rawInvoices.map(function (inv) {
                return normalizeInvoice(inv, { reservationsById: resById, profilesById: profMap });
            });

            var completedTrips = reservations.filter(function (r) {
                return r.statusCode === "completed";
            });

            return {
                completedTrips: completedTrips,
                invoices: invoices,
                reservations: reservations
            };
        },

        upsertInvoice: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Manager authentication required.");

            var reservationId = params.reservationId;
            if (!reservationId) throw createDomainError("Completed trip reservation ID is required.");

            var resStatusCheck = await sb.from("reservations").select("id, status").eq("id", reservationId).single();
            if (resStatusCheck.error || !resStatusCheck.data) {
                throw makeSafeError(resStatusCheck.error, "Reservation record not found.");
            }
            if (String(resStatusCheck.data.status || "").toLowerCase() !== "completed") {
                throw createDomainError("Invoices can only be generated for Completed trips.");
            }

            var nums = {
                base_rate_php: Number(params.base_rate_php || 0),
                excess_mileage_php: Number(params.excess_mileage_php || 0),
                toll_fees_php: Number(params.toll_fees_php || 0),
                overtime_surcharge_php: Number(params.overtime_surcharge_php || 0),
                discount_php: Number(params.discount_php || 0),
                vat_php: Number(params.vat_php || 0),
                net_total_php: Number(params.net_total_php || 0)
            };

            Object.keys(nums).forEach(function (k) {
                if (!Number.isFinite(nums[k]) || nums[k] < 0) {
                    throw makeSafeError("All invoice monetary fields must be valid non-negative amounts.");
                }
                nums[k] = Math.round(nums[k] * 100) / 100;
            });

            var rawDiscType = String(params.discount_type || "fixed").trim().toLowerCase();
            var discountType = (rawDiscType === "percentage" || rawDiscType === "percent") ? "percentage" : "fixed";
            var grossSubtotal = Math.round((nums.base_rate_php + nums.excess_mileage_php + nums.toll_fees_php + nums.overtime_surcharge_php) * 100) / 100;
            var rawDiscVal = params.discount_value !== undefined && params.discount_value !== null
                ? Number(params.discount_value)
                : nums.discount_php;
            if (!Number.isFinite(rawDiscVal) || rawDiscVal < 0) {
                throw makeSafeError("Discount value must be a non-negative number.");
            }
            var discountValue = discountType === "percentage"
                ? Math.min(100, Math.round(rawDiscVal * 100) / 100)
                : Math.min(grossSubtotal, Math.round(rawDiscVal * 100) / 100);

            var discountNotes = String(params.discount_notes !== undefined ? params.discount_notes : (params.discount_reason || "")).trim();
            if ((discountValue > 0 || nums.discount_php > 0) && !discountNotes) {
                throw makeSafeError("Discount Remarks are mandatory whenever a discount is applied.");
            }

            var targetStatus = params.billing_status === "draft" ? "draft" : "pending_admin_review";
            var existing = await sb
                .from("invoices")
                .select("id, billing_status")
                .eq("reservation_id", reservationId)
                .maybeSingle();

            var optionalDiscountFields = {
                discount_type: discountType,
                discount_value: discountValue,
                discount_notes: discountNotes || null,
                discount_reason: discountNotes || null
            };

            function stripMissingColumn(payloadObj, errObj) {
                var msg = String((errObj && (errObj.message || errObj.details)) || "");
                var code = String((errObj && errObj.code) || "");
                if (code !== "PGRST204" && code !== "42703" && !/column .* does not exist|could not find the/i.test(msg)) {
                    return null;
                }
                var next = Object.assign({}, payloadObj);
                var stripped = false;
                ["discount_type", "discount_value", "discount_notes", "discount_reason"].forEach(function (col) {
                    if (Object.prototype.hasOwnProperty.call(next, col) && msg.indexOf(col) !== -1) {
                        delete next[col];
                        stripped = true;
                    }
                });
                if (!stripped) {
                    ["discount_type", "discount_value", "discount_notes"].forEach(function (col) {
                        if (Object.prototype.hasOwnProperty.call(next, col)) {
                            delete next[col];
                            stripped = true;
                        }
                    });
                }
                return stripped ? next : null;
            }

            if (existing.data) {
                var curSt = String(existing.data.billing_status || "").toLowerCase();
                if (curSt === "pending_admin_review" || curSt === "confirmed_released") {
                    throw makeSafeError("This invoice is already submitted or released and locked from edits.");
                }
                var updPayload = Object.assign({}, nums, optionalDiscountFields, {
                    billing_status: targetStatus,
                    generated_by: ctx.user.id,
                    generated_at: new Date().toISOString()
                });
                var upd = await sb
                    .from("invoices")
                    .update(updPayload)
                    .eq("id", existing.data.id)
                    .select()
                    .single();
                for (var uTry = 0; uTry < 4 && upd.error; uTry++) {
                    var fallbackUpd = stripMissingColumn(updPayload, upd.error);
                    if (!fallbackUpd) break;
                    updPayload = fallbackUpd;
                    upd = await sb
                        .from("invoices")
                        .update(updPayload)
                        .eq("id", existing.data.id)
                        .select()
                        .single();
                }
                if (upd.error) throw makeSafeError(upd.error, "Failed to update billing record.");
                return upd.data;
            }

            var invId = await nextPrefixedId("invoices", "INV-", 4, 1001);
            var insPayload = Object.assign({}, nums, optionalDiscountFields, {
                id: invId,
                reservation_id: reservationId,
                billing_status: targetStatus,
                generated_by: ctx.user.id,
                generated_at: new Date().toISOString()
            });
            var ins = await sb
                .from("invoices")
                .insert(insPayload)
                .select()
                .single();
            for (var iTry = 0; iTry < 4 && ins.error; iTry++) {
                var fallbackIns = stripMissingColumn(insPayload, ins.error);
                if (!fallbackIns) break;
                insPayload = fallbackIns;
                ins = await sb
                    .from("invoices")
                    .insert(insPayload)
                    .select()
                    .single();
            }
            if (ins.error) throw makeSafeError(ins.error, "Failed to save billing record.");
            return ins.data;
        },

        getAdminBillingQueue: async function () {
            var ledger = await this.getBillingLedger();
            var auditable = ledger.invoices.filter(function (inv) {
                return inv.billingStatusCode !== "draft";
            });
            return {
                invoices: auditable,
                allInvoices: ledger.invoices,
                reservations: ledger.reservations
            };
        },

        confirmAndReleaseInvoice: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Admin authentication required.");

            var invoiceId = params.invoiceId;
            var reviewNotes = String(params.reviewNotes || "").trim() || "Audited and confirmed for corporate client billing release.";
            var nowIso = new Date().toISOString();

            var cur = await sb.from("invoices").select("*").eq("id", invoiceId).single();
            if (cur.error || !cur.data) throw makeSafeError(cur.error, "Invoice record not found.");
            if (String(cur.data.billing_status || "").toLowerCase() !== "pending_admin_review") {
                throw makeSafeError("Only invoices Pending Admin Review can be confirmed and released.");
            }

            var upd = await sb
                .from("invoices")
                .update({
                    billing_status: "confirmed_released",
                    reviewed_by: ctx.user.id,
                    reviewed_at: nowIso,
                    review_notes: reviewNotes
                })
                .eq("id", invoiceId)
                .eq("billing_status", "pending_admin_review")
                .select()
                .single();
            if (upd.error || !upd.data) {
                throw makeSafeError(upd.error, "Invoice could not be released because it is no longer Pending Admin Review.");
            }

            if (cur.data.reservation_id) {
                var resRow = await sb
                    .from("reservations")
                    .select("id, client_id")
                    .eq("id", cur.data.reservation_id)
                    .single();
                if (!resRow.error && resRow.data && resRow.data.client_id) {
                    var dispInv = shortCode(invoiceId, "INV");
                    var dispRes = "#" + shortCode(resRow.data.id, "RQ");
                    await safeQuery(
                        sb.from("notifications").insert({
                            user_id: resRow.data.client_id,
                            title: "Official Billing Statement Released",
                            message: "Invoice " + dispInv + " (" + formatCurrencyPhp(cur.data.net_total_php) + ") for Booking " + dispRes + " has been confirmed by Admin and released for settlement.",
                            entity_type: "invoice",
                            entity_id: invoiceId,
                            is_read: false
                        })
                    );
                }
            }

            return upd.data;
        },

        returnInvoiceForRevision: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Admin authentication required.");

            var invoiceId = params.invoiceId;
            var reviewNotes = String(params.reviewNotes || "").trim();
            if (!reviewNotes) {
                throw makeSafeError("Admin Audit Remarks / Sign-Off Note is mandatory when returning an invoice for Manager revision.");
            }

            var cur = await sb.from("invoices").select("*").eq("id", invoiceId).single();
            if (cur.error || !cur.data) throw makeSafeError(cur.error, "Invoice record not found.");
            if (String(cur.data.billing_status || "").toLowerCase() !== "pending_admin_review") {
                throw makeSafeError("Only invoices Pending Admin Review can be returned for revision.");
            }

            var upd = await sb
                .from("invoices")
                .update({
                    billing_status: "returned_for_revision",
                    reviewed_by: ctx.user.id,
                    reviewed_at: new Date().toISOString(),
                    review_notes: reviewNotes
                })
                .eq("id", invoiceId)
                .select()
                .single();
            if (upd.error) throw makeSafeError(upd.error, "Failed to return invoice for revision.");
            return upd.data;
        },

        // =====================================================================
        // CLIENT PAYMENT SUBMISSION & ADMIN VERIFICATION
        // =====================================================================

        getClientBillingAndPayments: async function () {
            var ctx = activeSessionCache;
            var currentUserId = ctx && ctx.user ? ctx.user.id : null;
            var results = await Promise.all([
                this.getReservations(),
                fetchTableSafe("invoices", "generated_at", false),
                fetchTableSafe("payments"),
                fetchTableSafe("profiles", "created_at", false)
            ]);
            var reservations = results[0];
            var rawInvoices = results[1];
            var rawPayments = results[2];
            var profMap = {};
            results[3].forEach(function (p) { profMap[p.id] = p; });

            var resById = {};
            reservations.forEach(function (r) { resById[r.id] = r; });

            var allInvoices = rawInvoices.map(function (inv) {
                return normalizeInvoice(inv, { reservationsById: resById, profilesById: profMap });
            });

            var releasedInvoices = allInvoices.filter(function (inv) {
                if (inv.billingStatusCode !== "confirmed_released") return false;
                if (currentUserId && inv.clientId && inv.clientId !== currentUserId) return false;
                return true;
            });

            var invById = {};
            releasedInvoices.forEach(function (inv) { invById[inv.id] = inv; });

            var normalizedPayments = rawPayments
                .filter(function (p) {
                    if (currentUserId && p.client_id && p.client_id !== currentUserId) return false;
                    return true;
                })
                .map(function (p) {
                    var inv = invById[p.invoice_id] || null;
                    var res = resById[p.reservation_id] || (inv ? inv.reservation : null);
                    var cProf = p.client_id ? profMap[p.client_id] : null;
                    var vProf = p.verified_by ? profMap[p.verified_by] : null;
                    var stCode = String(p.verification_status || "submitted").toLowerCase();
                    var mCode = String(p.payment_method || "online_deposit").toLowerCase();
                    return Object.assign({}, p, {
                        id: p.id,
                        displayId: shortCode(p.id, "PAY"),
                        invoiceId: p.invoice_id,
                        invoiceDisplayId: inv ? inv.displayId : shortCode(p.invoice_id, "INV"),
                        invoice: inv,
                        reservationId: p.reservation_id,
                        bookingDisplayId: res ? res.displayId : shortCode(p.reservation_id, "RQ"),
                        reservation: res,
                        clientId: p.client_id,
                        clientCompany: cProf ? (cProf.company_name || cProf.full_name || cProf.email) : (res ? res.client : "Corporate Client"),
                        clientName: cProf ? (cProf.full_name || cProf.email) : (res ? res.clientContact : ""),
                        paymentMethodCode: mCode,
                        paymentMethodLabel: formatLabel(mCode),
                        referenceNumber: p.reference_number || "",
                        amountPhp: Math.round(Number(p.amount_php || 0) * 100) / 100,
                        proofPath: p.proof_path || null,
                        verificationStatusCode: stCode,
                        verificationStatusLabel: formatLabel(stCode),
                        verificationNotes: p.verification_notes || "",
                        verifiedBy: p.verified_by || null,
                        verifiedByName: vProf ? (vProf.full_name || vProf.email) : (p.verified_by ? "System Administrator" : ""),
                        verifiedAt: p.verified_at || null,
                        submittedAt: p.submitted_at || p.created_at || null
                    });
                })
                .sort(function (a, b) {
                    return new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime();
                });

            var paymentsByInvoice = {};
            normalizedPayments.forEach(function (pay) {
                if (!paymentsByInvoice[pay.invoiceId]) paymentsByInvoice[pay.invoiceId] = [];
                paymentsByInvoice[pay.invoiceId].push(pay);
            });

            var rows = releasedInvoices.map(function (inv) {
                var list = paymentsByInvoice[inv.id] || [];
                var verifiedPay = list.find(function (p) { return p.verificationStatusCode === "verified"; }) || null;
                var submittedPay = list.find(function (p) { return p.verificationStatusCode === "submitted"; }) || null;
                var latestPay = list[0] || null;

                var paymentStatusCode = "unpaid";
                var activePayment = null;
                if (verifiedPay) {
                    paymentStatusCode = "verified";
                    activePayment = verifiedPay;
                } else if (submittedPay) {
                    paymentStatusCode = "submitted";
                    activePayment = submittedPay;
                } else if (latestPay && latestPay.verificationStatusCode === "failed") {
                    paymentStatusCode = "failed";
                    activePayment = latestPay;
                }

                return {
                    invoice: inv,
                    reservation: inv.reservation,
                    payments: list,
                    activePayment: activePayment,
                    paymentStatusCode: paymentStatusCode,
                    paymentStatusLabel: formatLabel(paymentStatusCode)
                };
            });

            var pendingPaymentCount = rows.filter(function (r) {
                return r.paymentStatusCode === "unpaid" || r.paymentStatusCode === "failed";
            }).length;
            var underVerificationCount = normalizedPayments.filter(function (p) {
                return p.verificationStatusCode === "submitted";
            }).length;
            var totalPaidPhp = normalizedPayments
                .filter(function (p) { return p.verificationStatusCode === "verified"; })
                .reduce(function (sum, p) { return sum + Number(p.amountPhp || 0); }, 0);

            return {
                rows: rows,
                payments: normalizedPayments,
                kpis: {
                    totalReleasedCount: rows.length,
                    pendingPaymentCount: pendingPaymentCount,
                    underVerificationCount: underVerificationCount,
                    totalPaidPhp: Math.round(totalPaidPhp * 100) / 100
                }
            };
        },

        submitClientPayment: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Client authentication required.");

            var invoiceId = String((params && params.invoiceId) || "").trim();
            var reservationId = String((params && params.reservationId) || "").trim();
            var method = String((params && params.paymentMethod) || "").trim().toLowerCase();
            var referenceNumber = String((params && params.referenceNumber) || "").trim();
            var amountNum = Math.round(Number(params && params.amountPhp) * 100) / 100;
            var proofFile = (params && params.proofFile) || null;

            if (!invoiceId) throw makeSafeError("Target invoice ID is required.");
            if (["cash", "bank_check", "online_deposit"].indexOf(method) === -1) {
                throw makeSafeError("Select a valid payment method (Cash, Bank Check, or Online Deposit).");
            }
            if ((method === "bank_check" || method === "online_deposit") && !referenceNumber) {
                throw makeSafeError("Reference, Check, or OR Number is required for " + formatLabel(method) + " payments.");
            }
            if (!Number.isFinite(amountNum) || amountNum <= 0) {
                throw makeSafeError("Enter a valid positive payment amount in PHP.");
            }
            if ((method === "bank_check" || method === "online_deposit") && !proofFile) {
                throw makeSafeError("Payment proof upload (.jpg, .png, or .pdf) is required for " + formatLabel(method) + " payments.");
            }

            var validatedProofMime = null;
            if (proofFile) {
                validatedProofMime = validatePaymentProofFile(proofFile);
            }

            var invCheck = await sb.from("invoices").select("id, reservation_id, billing_status, net_total_php").eq("id", invoiceId).single();
            if (invCheck.error || !invCheck.data) {
                throw makeSafeError(invCheck.error, "Invoice record could not be verified.");
            }
            if (String(invCheck.data.billing_status || "").toLowerCase() !== "confirmed_released") {
                throw makeSafeError("Payments can only be submitted against Confirmed & Released invoices.");
            }
            if (!reservationId && invCheck.data.reservation_id) {
                reservationId = invCheck.data.reservation_id;
            }

            var existingCheck = await safeQuery(
                sb.from("payments")
                    .select("id, verification_status")
                    .eq("invoice_id", invoiceId)
                    .in("verification_status", ["submitted", "verified"])
            );
            if (existingCheck && Array.isArray(existingCheck.data) && existingCheck.data.length > 0) {
                throw makeSafeError("An active or verified payment record already exists for this invoice.");
            }

            var proofPath = null;
            if (proofFile) {
                var safeName = sanitizeFileName(proofFile.name);
                proofPath = ctx.user.id + "/" + invoiceId + "_" + Date.now() + "_" + safeName;
                var upRes = await sb.storage
                    .from("payment-proofs")
                    .upload(proofPath, proofFile, {
                        contentType: validatedProofMime || "application/octet-stream",
                        upsert: false
                    });
                if (upRes.error) {
                    throw makeSafeError(upRes.error, "Unable to upload payment proof file to encrypted storage.");
                }
            }

            var insRes = await sb
                .from("payments")
                .insert({
                    invoice_id: invoiceId,
                    reservation_id: reservationId || null,
                    client_id: ctx.user.id,
                    payment_method: method,
                    reference_number: referenceNumber || null,
                    amount_php: amountNum,
                    proof_path: proofPath,
                    verification_status: "submitted"
                })
                .select()
                .single();

            if (insRes.error) {
                throw makeSafeError(insRes.error, "Failed to submit payment record.");
            }
            return insRes.data;
        },

        getPaymentProofSignedUrl: async function (proofPath) {
            var sb = getClient();
            var cleanPath = String(proofPath || "").trim();
            if (!cleanPath) throw makeSafeError("No proof file path is linked to this payment.");
            var res = await sb.storage.from("payment-proofs").createSignedUrl(cleanPath, 300);
            if (res.error || !res.data || !res.data.signedUrl) {
                throw makeSafeError(res.error, "Unable to generate temporary signed URL for payment proof.");
            }
            return res.data.signedUrl;
        },

        getAdminPaymentsQueue: async function () {
            var results = await Promise.all([
                fetchTableSafe("payments"),
                fetchTableSafe("invoices", "generated_at", false),
                this.getReservations(),
                fetchTableSafe("profiles", "created_at", false)
            ]);
            var rawPayments = results[0];
            var rawInvoices = results[1];
            var reservations = results[2];
            var profMap = {};
            results[3].forEach(function (p) { profMap[p.id] = p; });

            var resById = {};
            reservations.forEach(function (r) { resById[r.id] = r; });

            var invById = {};
            rawInvoices.forEach(function (rawInv) {
                var norm = normalizeInvoice(rawInv, { reservationsById: resById, profilesById: profMap });
                invById[norm.id] = norm;
            });

            var payments = rawPayments
                .map(function (p) {
                    var inv = invById[p.invoice_id] || null;
                    var res = resById[p.reservation_id] || (inv ? inv.reservation : null);
                    var cProf = p.client_id ? profMap[p.client_id] : (res ? res.clientProfile : null);
                    var vProf = p.verified_by ? profMap[p.verified_by] : null;
                    var stCode = String(p.verification_status || "submitted").toLowerCase();
                    var mCode = String(p.payment_method || "online_deposit").toLowerCase();
                    return Object.assign({}, p, {
                        id: p.id,
                        displayId: shortCode(p.id, "PAY"),
                        invoiceId: p.invoice_id,
                        invoiceDisplayId: inv ? inv.displayId : shortCode(p.invoice_id, "INV"),
                        invoice: inv,
                        reservationId: p.reservation_id,
                        bookingDisplayId: res ? res.displayId : shortCode(p.reservation_id, "RQ"),
                        reservation: res,
                        clientId: p.client_id,
                        clientCompany: cProf ? (cProf.company_name || cProf.full_name || cProf.email) : (res ? res.client : "Corporate Client"),
                        clientName: cProf ? (cProf.full_name || cProf.email || "") : (res ? res.clientContact : ""),
                        paymentMethodCode: mCode,
                        paymentMethodLabel: formatLabel(mCode),
                        referenceNumber: p.reference_number || "",
                        amountPhp: Math.round(Number(p.amount_php || 0) * 100) / 100,
                        proofPath: p.proof_path || null,
                        verificationStatusCode: stCode,
                        verificationStatusLabel: formatLabel(stCode),
                        verificationNotes: p.verification_notes || "",
                        verifiedBy: p.verified_by || null,
                        verifiedByName: vProf ? (vProf.full_name || vProf.email) : (p.verified_by ? "System Administrator" : ""),
                        verifiedAt: p.verified_at || null,
                        submittedAt: p.submitted_at || p.created_at || null
                    });
                })
                .sort(function (a, b) {
                    return new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime();
                });

            var pendingCount = payments.filter(function (p) { return p.verificationStatusCode === "submitted"; }).length;
            var verifiedCount = payments.filter(function (p) { return p.verificationStatusCode === "verified"; }).length;
            var failedCount = payments.filter(function (p) { return p.verificationStatusCode === "failed"; }).length;
            var totalCollectedPhp = payments
                .filter(function (p) { return p.verificationStatusCode === "verified"; })
                .reduce(function (sum, p) { return sum + Number(p.amountPhp || 0); }, 0);

            return {
                payments: payments,
                kpis: {
                    pendingCount: pendingCount,
                    verifiedCount: verifiedCount,
                    failedCount: failedCount,
                    totalCollectedPhp: Math.round(totalCollectedPhp * 100) / 100
                }
            };
        },

        reviewClientPayment: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Admin authentication required.");

            var paymentId = String((params && params.paymentId) || "").trim();
            var decision = String((params && params.decision) || "").trim().toLowerCase();
            var remarks = String((params && params.remarks) || "").trim();

            if (!paymentId) throw makeSafeError("Payment record ID is required.");
            if (decision !== "verified" && decision !== "failed") {
                throw makeSafeError("Verification decision must be Verified or Failed.");
            }
            if (decision === "failed" && !remarks) {
                throw makeSafeError("Verification Remarks are required when marking a payment as Failed.");
            }

            var cur = await sb.from("payments").select("*").eq("id", paymentId).single();
            if (cur.error || !cur.data) {
                throw makeSafeError(cur.error, "Payment record not found.");
            }
            var curStatus = String(cur.data.verification_status || "").toLowerCase();
            if (curStatus === "verified") {
                throw makeSafeError("This payment is already verified and receipted and cannot be changed to Failed or modified.");
            }
            if (curStatus !== "submitted") {
                throw makeSafeError("Only Submitted payments can be reviewed (current status: " + formatLabel(cur.data.verification_status) + ").");
            }

            var nowIso = new Date().toISOString();
            var finalNotes = remarks || (decision === "verified" ? "Payment verified and Official Receipt issued." : "");

            var upd = await sb
                .from("payments")
                .update({
                    verification_status: decision,
                    verification_notes: finalNotes,
                    verified_by: ctx.user.id,
                    verified_at: nowIso
                })
                .eq("id", paymentId)
                .eq("verification_status", "submitted")
                .select()
                .single();

            if (upd.error || !upd.data) {
                throw makeSafeError(upd.error, "Payment could not be updated because it is no longer in Submitted status.");
            }

            if (cur.data.client_id) {
                var dispInv = shortCode(cur.data.invoice_id, "INV");
                var amtStr = formatCurrencyPhp(cur.data.amount_php);
                var ntfTitle = decision === "verified" ? "Payment Verified" : "Payment Failed";
                var ntfMsg = decision === "verified"
                    ? ("Payment Verified for Invoice " + dispInv + " (" + amtStr + "). Official Receipt OR-" + dispInv + " is now available in Billing & Payments.")
                    : ("Payment Failed: " + finalNotes + " (Invoice " + dispInv + ", " + amtStr + "). Please review and resubmit in Billing & Payments.");

                var ntfRes = await safeQuery(
                    sb.from("notifications").insert({
                        user_id: cur.data.client_id,
                        title: ntfTitle,
                        message: ntfMsg,
                        entity_type: "payment",
                        entity_id: String(paymentId),
                        is_read: false
                    })
                );
                if (ntfRes && ntfRes.error) {
                    await safeQuery(
                        sb.from("notifications").insert({
                            user_id: cur.data.client_id,
                            title: ntfTitle,
                            message: ntfMsg,
                            entity_type: "invoice",
                            entity_id: String(cur.data.invoice_id || paymentId),
                            is_read: false
                        })
                    );
                }
            }

            return upd.data;
        }
    };

    if (typeof window !== "undefined") {
        window.RoverDB = RoverDBObj;
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            RoverFormat: RoverFormat,
            RoverVehicleCatalog: RoverVehicleCatalog,
            RoverPagination: RoverPagination,
            RoverAvailability: RoverAvailability,
            RoverDB: RoverDBObj,
            APPROVED_VEHICLE_MODELS: APPROVED_VEHICLE_MODELS,
            VEHICLE_SPECS: VEHICLE_SPECS
        };
    }

    // =========================================================================
    // SHARED PRINTABLE OFFICIAL RECEIPT, INVOICE PREVIEW & CANCELLATION MODALS
    // =========================================================================

    function ensureDomElement(id, createFn) {
        if (typeof document === "undefined" || !document.body) return null;
        var existing = document.getElementById(id);
        if (existing) return existing;
        var created = createFn();
        document.body.appendChild(created);
        return created;
    }

    function makeFieldItem(labelText, valueText, isMono) {
        var wrap = document.createElement("div");
        var lbl = document.createElement("div");
        lbl.className = "modal-label";
        lbl.style.marginBottom = "3px";
        lbl.textContent = labelText;
        var val = document.createElement("div");
        val.style.cssText = "font-size: 0.9375rem; font-weight: 600; color: #0F172A;" + (isMono ? " font-variant-numeric: tabular-nums;" : "");
        val.textContent = valueText || "\u2014";
        wrap.appendChild(lbl);
        wrap.appendChild(val);
        return wrap;
    }

    function makeBreakdownRow(label, amountText, isHighlight) {
        var row = document.createElement("div");
        row.className = "receipt-breakdown-row";
        if (isHighlight) {
            row.style.color = "#15803D";
            row.style.fontWeight = "600";
        }
        var sp1 = document.createElement("span");
        sp1.textContent = label;
        var sp2 = document.createElement("strong");
        sp2.textContent = amountText;
        row.appendChild(sp1);
        row.appendChild(sp2);
        return row;
    }

    var RoverUIHelpers = {
        openOfficialReceiptModal: function (invoice, payment) {
            if (!invoice || !payment || typeof document === "undefined") return;

            var modal = ensureDomElement("officialReceiptModal", function () {
                var overlay = document.createElement("div");
                overlay.id = "officialReceiptModal";
                overlay.className = "modal-overlay rover-modal-backdrop";
                overlay.style.cssText = "display: none; position: fixed; inset: 0; background: rgba(15, 23, 42, 0.58); z-index: 2200; justify-content: center; align-items: center; padding: 20px;";

                var win = document.createElement("div");
                win.className = "rover-modal-window";
                win.style.width = "min(92vw, 720px)";

                var hdr = document.createElement("div");
                hdr.className = "rover-modal-header";
                var hdrLeft = document.createElement("div");
                var h2 = document.createElement("h2");
                h2.id = "officialReceiptModalTitle";
                h2.textContent = "Official Payment Receipt";
                var sub = document.createElement("p");
                sub.className = "rover-modal-subtitle";
                sub.id = "officialReceiptModalSub";
                sub.textContent = "Verified corporate settlement record";
                hdrLeft.appendChild(h2);
                hdrLeft.appendChild(sub);

                var closeX = document.createElement("button");
                closeX.type = "button";
                closeX.className = "btn-icon-close";
                closeX.style.color = "#FFFFFF";
                closeX.textContent = "\u00D7";
                closeX.addEventListener("click", function () {
                    overlay.style.display = "none";
                });
                hdr.appendChild(hdrLeft);
                hdr.appendChild(closeX);

                var body = document.createElement("div");
                body.className = "rover-modal-body";
                body.id = "officialReceiptModalBody";

                var ftr = document.createElement("div");
                ftr.className = "rover-modal-footer";
                var closeBtn = document.createElement("button");
                closeBtn.type = "button";
                closeBtn.className = "btn btn-secondary";
                closeBtn.textContent = "Close";
                closeBtn.addEventListener("click", function () {
                    overlay.style.display = "none";
                });

                var printBtn = document.createElement("button");
                printBtn.type = "button";
                printBtn.className = "btn btn-primary";
                printBtn.id = "printOfficialReceiptBtn";
                printBtn.textContent = "Print Receipt";
                printBtn.addEventListener("click", function () {
                    document.body.classList.add("printing-official-receipt");
                    var cleanup = function () {
                        document.body.classList.remove("printing-official-receipt");
                        window.removeEventListener("afterprint", cleanup);
                    };
                    window.addEventListener("afterprint", cleanup);
                    window.print();
                    window.setTimeout(cleanup, 1200);
                });

                ftr.appendChild(closeBtn);
                ftr.appendChild(printBtn);

                win.appendChild(hdr);
                win.appendChild(body);
                win.appendChild(ftr);
                overlay.appendChild(win);

                overlay.addEventListener("click", function (e) {
                    if (e.target === overlay) overlay.style.display = "none";
                });
                return overlay;
            });

            var invDisp = invoice.displayId || shortCode(invoice.id, "INV");
            var orNumber = "OR-" + invDisp;
            var res = invoice.reservation || payment.reservation || null;
            var bookingRef = (res && res.displayId) || invoice.reservationId || payment.bookingDisplayId || "\u2014";
            var corridor = (res && res.route) || invoice.route || "Metro Manila Corridor";
            var clientCompany = payment.clientCompany || invoice.clientName || (res && res.client) || "Corporate Client";
            var verifiedDateStr = formatSingleDateTime(payment.verifiedAt || payment.submittedAt || new Date().toISOString());

            var titleEl = document.getElementById("officialReceiptModalTitle");
            var subEl = document.getElementById("officialReceiptModalSub");
            if (titleEl) titleEl.textContent = "Official Receipt: " + orNumber;
            if (subEl) subEl.textContent = "ROVER Transport Incorporation \u2022 Audited Settlement Voucher";

            var bodyEl = document.getElementById("officialReceiptModalBody");
            if (!bodyEl) return;
            while (bodyEl.firstChild) bodyEl.removeChild(bodyEl.firstChild);

            var sheet = document.createElement("div");
            sheet.className = "official-receipt-sheet";

            var topRow = document.createElement("div");
            topRow.className = "receipt-top-row";
            var brandLeft = document.createElement("div");
            var bTitle = document.createElement("div");
            bTitle.className = "receipt-brand-title";
            bTitle.textContent = "ROVER TRANSPORT INCORPORATION";
            var bSub = document.createElement("div");
            bSub.className = "receipt-brand-sub";
            bSub.textContent = "Enterprise Fleet Operations \u2022 Official Acknowledgement Receipt";
            var bOr = document.createElement("div");
            bOr.style.cssText = "font-size: 0.9375rem; font-weight: 700; color: #B91C1C; margin-top: 6px; font-variant-numeric: tabular-nums;";
            bOr.textContent = "Receipt Reference: " + orNumber;
            brandLeft.appendChild(bTitle);
            brandLeft.appendChild(bSub);
            brandLeft.appendChild(bOr);

            var stamp = document.createElement("div");
            stamp.className = "receipt-verified-stamp";
            var dot = document.createElement("span");
            dot.className = "status-static-dot";
            stamp.appendChild(dot);
            stamp.appendChild(document.createTextNode("Verified Settlement"));

            topRow.appendChild(brandLeft);
            topRow.appendChild(stamp);
            sheet.appendChild(topRow);

            var metaGrid = document.createElement("div");
            metaGrid.className = "receipt-meta-grid";
            metaGrid.appendChild(makeFieldItem("Client Company", clientCompany, false));
            metaGrid.appendChild(makeFieldItem("Verification Date", verifiedDateStr, true));
            metaGrid.appendChild(makeFieldItem("Invoice Reference", invDisp, true));
            metaGrid.appendChild(makeFieldItem("Booking Reference & Corridor", bookingRef + " \u2022 " + corridor, false));
            metaGrid.appendChild(makeFieldItem("Payment Method", formatLabel(payment.paymentMethodCode || payment.payment_method), false));
            metaGrid.appendChild(makeFieldItem("Reference / Check / OR No.", payment.referenceNumber || payment.reference_number || "Cash Settlement", true));
            sheet.appendChild(metaGrid);

            var breakdownList = document.createElement("div");
            breakdownList.className = "receipt-breakdown-list";
            breakdownList.appendChild(makeBreakdownRow("Base Fleet Charter Rate", formatCurrencyPhp(invoice.baseRate !== undefined ? invoice.baseRate : invoice.base_rate_php), false));
            breakdownList.appendChild(makeBreakdownRow("Excess Mileage Surcharge", formatCurrencyPhp(invoice.mileageCharge !== undefined ? invoice.mileageCharge : invoice.excess_mileage_php), false));
            breakdownList.appendChild(makeBreakdownRow("Expressway Toll Fees", formatCurrencyPhp(invoice.tollFees !== undefined ? invoice.tollFees : invoice.toll_fees_php), false));
            breakdownList.appendChild(makeBreakdownRow("Overtime Surcharge", formatCurrencyPhp(invoice.overtimeSurcharge !== undefined ? invoice.overtimeSurcharge : invoice.overtime_surcharge_php), false));
            var discVal = Number(invoice.discountAmount !== undefined ? invoice.discountAmount : (invoice.discount_php || 0));
            var discType = String(invoice.discountType || invoice.discount_type || "fixed").toLowerCase();
            var discInputVal = invoice.discountValue !== undefined ? Number(invoice.discountValue) : (invoice.discount_value !== undefined ? Number(invoice.discount_value) : discVal);
            var discNotes = String(invoice.discountNotes || invoice.discount_notes || invoice.discountReason || invoice.discount_reason || "").trim();
            var discLabel = discVal > 0
                ? ("Corporate Discount (" + (discType === "percentage" ? ("Percentage: " + Number((discInputVal || 0).toFixed(2)) + "%") : ("Fixed Amount: " + formatCurrencyPhp(discInputVal || discVal))) + ")")
                : "Corporate Discount";
            breakdownList.appendChild(makeBreakdownRow(discLabel, "-" + formatCurrencyPhp(discVal), discVal > 0));
            if (discVal > 0 && discNotes) {
                var discNoteRow = document.createElement("div");
                discNoteRow.style.cssText = "font-size: 0.8125rem; color: #475569; padding: 2px 0 6px 0;";
                discNoteRow.textContent = "Discount Remarks: " + discNotes;
                breakdownList.appendChild(discNoteRow);
            }
            breakdownList.appendChild(makeBreakdownRow("Philippine VAT (12%)", formatCurrencyPhp(invoice.vatAmount !== undefined ? invoice.vatAmount : invoice.vat_php), false));
            sheet.appendChild(breakdownList);

            var totalRow = document.createElement("div");
            totalRow.className = "receipt-total-row";
            var totLbl = document.createElement("span");
            totLbl.textContent = "NET INVOICE TOTAL / VERIFIED AMOUNT PAID (PHP)";
            var totVal = document.createElement("span");
            var paidVal = payment.amountPhp !== undefined ? payment.amountPhp : payment.amount_php;
            totVal.textContent = formatCurrencyPhp(paidVal);
            totalRow.appendChild(totLbl);
            totalRow.appendChild(totVal);
            sheet.appendChild(totalRow);

            var footNote = document.createElement("div");
            footNote.style.cssText = "display: flex; justify-content: space-between; align-items: center; font-size: 0.75rem; color: #475569; flex-wrap: wrap; gap: 8px;";
            var fnLeft = document.createElement("span");
            fnLeft.textContent = "Verified by: " + (payment.verifiedByName || "ROVER System Administrator");
            var fnRight = document.createElement("span");
            fnRight.textContent = "System-Generated Official Receipt \u2022 Valid for Corporate Accounting";
            footNote.appendChild(fnLeft);
            footNote.appendChild(fnRight);
            sheet.appendChild(footNote);

            bodyEl.appendChild(sheet);
            modal.style.display = "flex";
        },

        openInvoiceBreakdownModal: function (invoice) {
            if (!invoice || typeof document === "undefined") return;
            var modal = ensureDomElement("invoiceBreakdownModal", function () {
                var overlay = document.createElement("div");
                overlay.id = "invoiceBreakdownModal";
                overlay.className = "modal-overlay rover-modal-backdrop";
                overlay.style.cssText = "display: none; position: fixed; inset: 0; background: rgba(15, 23, 42, 0.58); z-index: 2150; justify-content: center; align-items: center; padding: 20px;";

                var win = document.createElement("div");
                win.className = "rover-modal-window";
                win.style.width = "min(92vw, 640px)";

                var hdr = document.createElement("div");
                hdr.className = "rover-modal-header";
                var hdrLeft = document.createElement("div");
                var h2 = document.createElement("h2");
                h2.id = "invBreakdownModalTitle";
                h2.textContent = "Invoice Statement";
                var sub = document.createElement("p");
                sub.className = "rover-modal-subtitle";
                sub.id = "invBreakdownModalSub";
                sub.textContent = "Audited corporate billing breakdown";
                hdrLeft.appendChild(h2);
                hdrLeft.appendChild(sub);

                var closeX = document.createElement("button");
                closeX.type = "button";
                closeX.className = "btn-icon-close";
                closeX.style.color = "#FFFFFF";
                closeX.textContent = "\u00D7";
                closeX.addEventListener("click", function () {
                    overlay.style.display = "none";
                });
                hdr.appendChild(hdrLeft);
                hdr.appendChild(closeX);

                var body = document.createElement("div");
                body.className = "rover-modal-body";
                body.id = "invBreakdownModalBody";

                var ftr = document.createElement("div");
                ftr.className = "rover-modal-footer";
                var closeBtn = document.createElement("button");
                closeBtn.type = "button";
                closeBtn.className = "btn btn-secondary";
                closeBtn.textContent = "Close";
                closeBtn.addEventListener("click", function () {
                    overlay.style.display = "none";
                });
                ftr.appendChild(closeBtn);

                win.appendChild(hdr);
                win.appendChild(body);
                win.appendChild(ftr);
                overlay.appendChild(win);
                overlay.addEventListener("click", function (e) {
                    if (e.target === overlay) overlay.style.display = "none";
                });
                return overlay;
            });

            var invDisp = invoice.displayId || shortCode(invoice.id, "INV");
            var res = invoice.reservation || null;
            var titleEl = document.getElementById("invBreakdownModalTitle");
            var subEl = document.getElementById("invBreakdownModalSub");
            if (titleEl) titleEl.textContent = "Billing Statement: " + invDisp;
            if (subEl) subEl.textContent = "Booking " + (invoice.reservationId || "\u2014") + " \u2022 " + (invoice.route || "Metro Manila Corridor");

            var bodyEl = document.getElementById("invBreakdownModalBody");
            if (!bodyEl) return;
            while (bodyEl.firstChild) bodyEl.removeChild(bodyEl.firstChild);

            var card = document.createElement("div");
            card.className = "official-receipt-sheet";
            card.style.padding = "18px 20px";

            var meta = document.createElement("div");
            meta.className = "receipt-meta-grid";
            meta.appendChild(makeFieldItem("Invoice ID", invDisp, true));
            meta.appendChild(makeFieldItem("Billing Status", formatLabel(invoice.billingStatusCode || invoice.billing_status), false));
            meta.appendChild(makeFieldItem("Booking Reference", invoice.reservationId || (res && res.displayId) || "\u2014", true));
            meta.appendChild(makeFieldItem("Fleet Allocation", invoice.vehicleModel || (res && res.unitSummary) || "Commercial Shuttle", false));
            card.appendChild(meta);

            var bList = document.createElement("div");
            bList.className = "receipt-breakdown-list";
            bList.appendChild(makeBreakdownRow("Base Charter Rate", formatCurrencyPhp(invoice.baseRate !== undefined ? invoice.baseRate : invoice.base_rate_php), false));
            bList.appendChild(makeBreakdownRow("Excess Mileage", formatCurrencyPhp(invoice.mileageCharge !== undefined ? invoice.mileageCharge : invoice.excess_mileage_php), false));
            bList.appendChild(makeBreakdownRow("Expressway Tolls", formatCurrencyPhp(invoice.tollFees !== undefined ? invoice.tollFees : invoice.toll_fees_php), false));
            bList.appendChild(makeBreakdownRow("Overtime Surcharge", formatCurrencyPhp(invoice.overtimeSurcharge !== undefined ? invoice.overtimeSurcharge : invoice.overtime_surcharge_php), false));
            var disc = Number(invoice.discountAmount !== undefined ? invoice.discountAmount : (invoice.discount_php || 0));
            var bDiscType = String(invoice.discountType || invoice.discount_type || "fixed").toLowerCase();
            var bDiscVal = invoice.discountValue !== undefined ? Number(invoice.discountValue) : (invoice.discount_value !== undefined ? Number(invoice.discount_value) : disc);
            var bDiscNotes = String(invoice.discountNotes || invoice.discount_notes || invoice.discountReason || invoice.discount_reason || "").trim();
            var bDiscLabel = disc > 0
                ? ("Corporate Discount (" + (bDiscType === "percentage" ? ("Percentage: " + Number((bDiscVal || 0).toFixed(2)) + "%") : ("Fixed Amount: " + formatCurrencyPhp(bDiscVal || disc))) + ")")
                : "Corporate Discount";
            bList.appendChild(makeBreakdownRow(bDiscLabel, "-" + formatCurrencyPhp(disc), disc > 0));
            if (disc > 0 && bDiscNotes) {
                var bDiscNoteRow = document.createElement("div");
                bDiscNoteRow.style.cssText = "font-size: 0.8125rem; color: #475569; padding: 2px 0 6px 0;";
                bDiscNoteRow.textContent = "Discount Remarks: " + bDiscNotes;
                bList.appendChild(bDiscNoteRow);
            }
            bList.appendChild(makeBreakdownRow("PH VAT (12%)", formatCurrencyPhp(invoice.vatAmount !== undefined ? invoice.vatAmount : invoice.vat_php), false));
            card.appendChild(bList);

            var tot = document.createElement("div");
            tot.className = "receipt-total-row";
            var tl = document.createElement("span");
            tl.textContent = "NET PAYABLE TOTAL (PHP)";
            var tv = document.createElement("span");
            tv.textContent = formatCurrencyPhp(invoice.netTotal !== undefined ? invoice.netTotal : invoice.net_total_php);
            tot.appendChild(tl);
            tot.appendChild(tv);
            card.appendChild(tot);

            bodyEl.appendChild(card);
            modal.style.display = "flex";
        },

        openCancelReservationModal: function (booking, onCancelled) {
            if (!booking || typeof document === "undefined") return;
            var modal = ensureDomElement("cancelReservationModal", function () {
                var overlay = document.createElement("div");
                overlay.id = "cancelReservationModal";
                overlay.className = "modal-overlay rover-modal-backdrop";
                overlay.style.cssText = "display: none; position: fixed; inset: 0; background: rgba(15, 23, 42, 0.58); z-index: 2150; justify-content: center; align-items: center; padding: 20px;";

                var win = document.createElement("div");
                win.className = "rover-modal-window";
                win.style.width = "min(92vw, 520px)";

                var hdr = document.createElement("div");
                hdr.className = "rover-modal-header";
                var hdrLeft = document.createElement("div");
                var h2 = document.createElement("h2");
                h2.id = "cancelResModalHeading";
                h2.textContent = "Cancel Reservation";
                var sub = document.createElement("p");
                sub.className = "rover-modal-subtitle";
                sub.textContent = "Release allocated shuttle units and cancel dispatch order";
                hdrLeft.appendChild(h2);
                hdrLeft.appendChild(sub);

                var closeX = document.createElement("button");
                closeX.type = "button";
                closeX.className = "btn-icon-close";
                closeX.style.color = "#FFFFFF";
                closeX.textContent = "\u00D7";
                closeX.addEventListener("click", function () {
                    overlay.style.display = "none";
                });
                hdr.appendChild(hdrLeft);
                hdr.appendChild(closeX);

                var body = document.createElement("div");
                body.className = "rover-modal-body";

                var policyNotice = document.createElement("div");
                policyNotice.id = "cancelResModalPolicyNotice";
                policyNotice.className = "cancel-policy-banner";
                policyNotice.textContent = "Confirmed or dispatched bookings require at least 24 hours notice prior to scheduled pickup.";

                var summaryCard = document.createElement("div");
                summaryCard.className = "receipt-meta-grid";
                summaryCard.style.gridTemplateColumns = "1fr";
                summaryCard.id = "cancelResModalSummary";

                var fieldWrap = document.createElement("div");
                var lbl = document.createElement("label");
                lbl.className = "modal-label";
                lbl.setAttribute("for", "cancelReservationReasonInput");
                lbl.appendChild(document.createTextNode("Cancellation Reason "));
                var reqStar = document.createElement("span");
                reqStar.className = "required-asterisk";
                reqStar.setAttribute("aria-hidden", "true");
                reqStar.textContent = "*";
                lbl.appendChild(reqStar);
                lbl.appendChild(document.createTextNode(" (Minimum 10 characters)"));
                var ta = document.createElement("textarea");
                ta.id = "cancelReservationReasonInput";
                ta.className = "modal-input";
                ta.rows = 3;
                ta.placeholder = "Provide the operational reason for cancelling this reservation (at least 10 characters)...";
                fieldWrap.appendChild(lbl);
                fieldWrap.appendChild(ta);

                var errBox = document.createElement("div");
                errBox.id = "cancelReservationModalError";
                errBox.className = "rover-callout-danger";
                errBox.style.display = "none";

                body.appendChild(summaryCard);
                body.appendChild(policyNotice);
                body.appendChild(fieldWrap);
                body.appendChild(errBox);

                var ftr = document.createElement("div");
                ftr.className = "rover-modal-footer";
                var keepBtn = document.createElement("button");
                keepBtn.type = "button";
                keepBtn.id = "keepBookingModalBtn";
                keepBtn.className = "btn btn-secondary";
                keepBtn.textContent = "Keep Booking";
                keepBtn.addEventListener("click", function () {
                    overlay.style.display = "none";
                });

                var confirmBtn = document.createElement("button");
                confirmBtn.type = "button";
                confirmBtn.id = "confirmCancelBookingModalBtn";
                confirmBtn.className = "btn btn-primary";
                confirmBtn.textContent = "Confirm Cancellation";

                ftr.appendChild(keepBtn);
                ftr.appendChild(confirmBtn);

                win.appendChild(hdr);
                win.appendChild(body);
                win.appendChild(ftr);
                overlay.appendChild(win);

                overlay.addEventListener("click", function (e) {
                    if (e.target === overlay) overlay.style.display = "none";
                });
                return overlay;
            });

            var dispId = booking.displayId || ("#" + shortCode(booking.id || booking.rawId, "RQ"));
            var rawUuid = booking.id || booking.rawId;
            var corridor = booking.route || booking.corridor || ((booking.origin || "") + " \u2192 " + (booking.destination || ""));
            var sched = booking.schedule || "\u2014";

            var hEl = document.getElementById("cancelResModalHeading");
            if (hEl) hEl.textContent = "Cancel Booking " + dispId;

            var sumEl = document.getElementById("cancelResModalSummary");
            if (sumEl) {
                while (sumEl.firstChild) sumEl.removeChild(sumEl.firstChild);
                sumEl.appendChild(makeFieldItem("Booking Reference", dispId, true));
                sumEl.appendChild(makeFieldItem("Route Corridor", corridor, false));
                sumEl.appendChild(makeFieldItem("Scheduled Date & Time", sched, false));
            }

            var taEl = document.getElementById("cancelReservationReasonInput");
            var errEl = document.getElementById("cancelReservationModalError");
            var confirmEl = document.getElementById("confirmCancelBookingModalBtn");
            if (taEl) taEl.value = "";
            if (errEl) {
                errEl.style.display = "none";
                errEl.textContent = "";
            }

            if (confirmEl) {
                var freshBtn = confirmEl.cloneNode(true);
                confirmEl.parentNode.replaceChild(freshBtn, confirmEl);
                freshBtn.disabled = false;
                freshBtn.textContent = "Confirm Cancellation";
                freshBtn.addEventListener("click", async function () {
                    var reason = taEl ? taEl.value.trim() : "";
                    if (reason.length < 10) {
                        if (errEl) {
                            errEl.textContent = "Please provide a cancellation reason of at least 10 characters.";
                            errEl.style.display = "block";
                        }
                        return;
                    }
                    if (errEl) errEl.style.display = "none";
                    freshBtn.disabled = true;
                    freshBtn.textContent = "Cancelling...";
                    try {
                        var updated = await RoverDBObj.cancelClientReservation(rawUuid, reason);
                        modal.style.display = "none";
                        if (window.ROVER_UI && typeof window.ROVER_UI.showToast === "function") {
                            window.ROVER_UI.showToast("Booking " + dispId + " has been cancelled.", "success");
                        }
                        if (typeof onCancelled === "function") {
                            await onCancelled(updated);
                        }
                    } catch (err) {
                        if (errEl) {
                            errEl.textContent = sanitizeError(err, "Unable to cancel booking.");
                            errEl.style.display = "block";
                        }
                    } finally {
                        freshBtn.disabled = false;
                        freshBtn.textContent = "Confirm Cancellation";
                    }
                });
            }

            modal.style.display = "flex";
        }
    };

    if (typeof window !== "undefined") {
        window.RoverUIHelpers = RoverUIHelpers;
    }

    // =========================================================================
    // GLOBAL CSP-SAFE DOM LISTENERS & LOGIN PORTAL HANDLER (index.html)
    // =========================================================================

    if (typeof document !== "undefined") {
        document.addEventListener("DOMContentLoaded", function () {
            document.addEventListener("click", function (e) {
                if (!e || !e.target || typeof e.target.closest !== "function") return;

                var upcomingLink = e.target.closest(".nav-item-upcoming");
                if (upcomingLink) {
                    e.preventDefault();
                    var moduleLabel = (upcomingLink.textContent || "").trim() || "Upcoming";
                    window.ROVER_UI.showToast(moduleLabel + " module is scheduled for the next release.", "info");
                    return;
                }

                var hashLink = e.target.closest('a[href="#"]');
                if (hashLink) {
                    e.preventDefault();
                }
            });

            var loginForm = document.getElementById("loginForm");
            if (loginForm) {
                var errorDiv = document.getElementById("errorMessage");
                var submitBtn = loginForm.querySelector('button[type="submit"]');

                loginForm.addEventListener("submit", async function (event) {
                    event.preventDefault();
                    if (errorDiv) {
                        errorDiv.style.display = "none";
                        errorDiv.className = "error-message";
                        while (errorDiv.firstChild) errorDiv.removeChild(errorDiv.firstChild);
                    }

                    var emailVal = document.getElementById("email") ? document.getElementById("email").value.trim() : "";
                    var passVal = document.getElementById("password") ? document.getElementById("password").value : "";

                    if (submitBtn) {
                        submitBtn.disabled = true;
                        submitBtn.textContent = "SIGNING IN...";
                    }

                    try {
                        var result = await window.RoverDB.signIn(emailVal, passVal);
                        window.location.href = result.redirectUrl;
                    } catch (err) {
                        if (errorDiv) {
                            while (errorDiv.firstChild) errorDiv.removeChild(errorDiv.firstChild);
                            if (err && err.authAlertType === "rejected") {
                                errorDiv.className = "error-message auth-banner-rejected";
                                var rejTitle = document.createElement("span");
                                rejTitle.className = "auth-banner-title";
                                rejTitle.textContent = err.authAlertTitle || "Account Registration Rejected";
                                var rejDetail = document.createElement("span");
                                rejDetail.className = "auth-banner-detail";
                                rejDetail.textContent = err.authAlertDetail || "No specific reason was provided by the administrator. Please contact operations.";
                                errorDiv.appendChild(rejTitle);
                                errorDiv.appendChild(rejDetail);
                            } else if (err && err.authAlertType === "pending") {
                                errorDiv.className = "error-message auth-banner-pending";
                                var pendTitle = document.createElement("span");
                                pendTitle.className = "auth-banner-title";
                                pendTitle.textContent = err.authAlertTitle || "Account Pending Admin Approval";
                                var pendDetail = document.createElement("span");
                                pendDetail.className = "auth-banner-detail";
                                pendDetail.textContent = err.authAlertDetail || "Your corporate KYC submission is awaiting Administrator verification.";
                                errorDiv.appendChild(pendTitle);
                                errorDiv.appendChild(pendDetail);
                            } else {
                                errorDiv.className = "error-message auth-banner-rejected";
                                errorDiv.textContent = window.RoverDB.sanitizeError(err, "Authentication failed.");
                            }
                            errorDiv.style.display = "block";
                        }
                        if (submitBtn) {
                            submitBtn.disabled = false;
                            submitBtn.textContent = "LOG IN";
                        }
                    }
                });

                var tertiaryBtns = document.querySelectorAll(".secondary-auth .btn-tertiary");
                tertiaryBtns.forEach(function (btn) {
                    btn.addEventListener("click", function (e) {
                        e.preventDefault();
                        window.ROVER_UI.showToast(
                            "SSO / Hardware Key federation is managed by your corporate Identity Provider. Please sign in with your verified credentials.",
                            "info"
                        );
                    });
                });
            }
        });
    }
})();

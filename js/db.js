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

        // Billing Statuses
        draft: "Draft",
        pending_admin_review: "Pending Admin Review",
        returned_for_revision: "Returned for Revision",
        confirmed_released: "Confirmed & Released",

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
        aml: "AML"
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
        "Toyota HiAce Commuter": { type: "Passenger Van", shortName: "HiAce", capacity: 14, dailyRatePhp: 5500 },
        "Nissan NV350 Urvan": { type: "Passenger Van", shortName: "NV350", capacity: 15, dailyRatePhp: 5200 },
        "Hyundai Grand Starex": { type: "Executive Shuttle", shortName: "Grand Starex", capacity: 10, dailyRatePhp: 7200 },
        "Mitsubishi L300 FB": { type: "Utility Shuttle", shortName: "L300 FB", capacity: 16, dailyRatePhp: 4200 },
        "Isuzu Traviz": { type: "Commercial Shuttle", shortName: "Traviz", capacity: 16, dailyRatePhp: 4500 }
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

    var RoverFormat = {
        formatLabel: formatLabel,
        formatStatus: formatLabel,
        formatConflictType: formatLabel,
        formatUnitSummary: formatUnitSummary,
        formatIgnitionLabel: formatIgnitionLabel,
        formatCurrencyPhp: formatCurrencyPhp
    };

    if (typeof window !== "undefined") {
        window.RoverFormat = RoverFormat;
    }

    // Deterministic Metro Manila & Luzon Corridor Zones for PB-011 SVG Map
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

    function getClient() {
        if (typeof window === "undefined" || !window.supabaseClient) {
            throw new Error("Supabase client is not initialized. Verify js/supabase-config.js and network access.");
        }
        return window.supabaseClient;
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

    function sanitizeError(err, fallback) {
        var defaultMsg = fallback || "Operation could not be completed. Please try again.";
        if (!err) return defaultMsg;
        if (typeof err === "string") {
            return /select |insert |update |delete |postgres|pg_/i.test(err) ? defaultMsg : err;
        }
        if (err.isSanitized) return err.message || defaultMsg;

        var code = String(err.code || err.status || "").trim();
        var rawMsg = String(err.message || "").toLowerCase();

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
        if (!startIso) return "Scheduled Window";
        var s = new Date(startIso);
        if (Number.isNaN(s.getTime())) return String(startIso);
        var mon = s.toLocaleDateString("en-PH", { month: "short", day: "2-digit", year: "numeric" });
        var st = s.toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit", hour12: false });
        if (!endIso) return mon + " \u2022 " + st + " PHT";
        var e = new Date(endIso);
        if (Number.isNaN(e.getTime())) return mon + " \u2022 " + st + " PHT";
        var et = e.toLocaleTimeString("en-PH", { hour: "2-digit", minute: "2-digit", hour12: false });
        return mon + " \u2022 " + st + " \u2013 " + et + " PHT";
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

    function normalizeVehicle(v, idx) {
        if (!v) return null;
        var meta = inferVehicleMeta(v.model);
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

        return Object.assign({}, v, {
            id: v.id,
            displayId: shortCode(v.id, "RV"),
            plate: v.plate_number || "N/A",
            plate_number: v.plate_number || "N/A",
            model: v.model || "Toyota HiAce Commuter",
            type: meta.type,
            shortName: meta.shortName,
            capacity: meta.capacity,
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
            transponderOnline: condCode === "operational"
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
            name: d.full_name || "ROVER Duty Pilot",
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
        var slotNum = Number(a.slot_number || 1);
        var total = Number(totalSlots || 1);

        return Object.assign({}, a, {
            id: a.id,
            reservationId: a.reservation_id,
            slotNumber: slotNum,
            totalSlots: total,
            slotLabel: "Unit " + slotNum + " of " + total,
            requestedModel: modelName,
            shortModel: meta.shortName,
            dailyRatePhp: vehicle ? Number(vehicle.dailyRatePhp) : meta.dailyRatePhp,
            capacity: vehicle ? Number(vehicle.capacity) : meta.capacity,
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
            route: (r.origin || "Origin") + " \u2192 " + (r.destination || "Destination"),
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
            discountAmount: discountAmount,
            discountReason: inv.discount_reason || "",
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

        var el;
        el = document.getElementById("userFullName");
        if (el) el.textContent = displayName;

        el = document.getElementById("userRoleText");
        if (el) {
            if (roleLower === "admin") el.textContent = "SYSTEM ADMINISTRATOR";
            else if (roleLower === "manager") el.textContent = "OPERATIONS MANAGER";
            else el.textContent = formatLabel(roleLower).toUpperCase();
        }

        el = document.getElementById("userAvatarInitials");
        if (el) {
            el.textContent = initials;
            if (roleLower === "admin") el.style.backgroundColor = "#D32F2F";
        }

        el = document.getElementById("topNavAvatar");
        if (el) {
            el.textContent = initials;
            if (roleLower === "admin") el.style.backgroundColor = "#D32F2F";
        }

        el = document.getElementById("clientNameWelcomeDisplay");
        if (el) el.textContent = displayName;

        el = document.getElementById("clientNameSidebarDisplay");
        if (el) el.textContent = displayName;

        el = document.getElementById("clientCompanyNameDisplay");
        if (el && profile.company_name) el.textContent = profile.company_name;

        el = document.getElementById("driverName");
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

    var RoverDBObj = {
        APPROVED_VEHICLE_MODELS: APPROVED_VEHICLE_MODELS,
        VEHICLE_SPECS: VEHICLE_SPECS,
        PLATE_REGEX: PLATE_REGEX,
        ALLOWED_KYC_MIMES: ALLOWED_KYC_MIMES,
        MAX_KYC_BYTES: MAX_KYC_BYTES,
        sanitizeError: sanitizeError,
        validateKycFile: validateKycFile,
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

        // =====================================================================
        // PB-001 & PB-003: AUTHENTICATION & ZERO-TRUST RBAC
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
                await sb.auth.signOut().catch(function () {});
                if (status === "pending") {
                    throw makeSafeError("Your corporate KYC application is pending Administrator verification.");
                }
                if (status === "rejected") {
                    throw makeSafeError("Your KYC registration was declined by ROVER Compliance. Contact support.");
                }
                if (status === "suspended") {
                    throw makeSafeError("Account suspended by System Administrator. Contact ROVER Compliance.");
                }
                throw makeSafeError("Account is inactive. Contact ROVER System Administrator.");
            }

            var role = String(profile.role || "").toLowerCase();
            var redirectUrl = ROLE_ROUTES[role];
            if (!redirectUrl) {
                await sb.auth.signOut().catch(function () {});
                throw makeSafeError("Unrecognized corporate role assigned to this account.");
            }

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

            if (!email || !password || !fullName || !companyName) {
                throw makeSafeError("Please fill in company name, authorized representative, corporate email, and password.");
            }
            if (password.length < 8) {
                throw makeSafeError("Password must be at least 8 characters.");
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

            var newUserId = signUpRes.data.user.id;
            var hasSession = !!(signUpRes.data.session && signUpRes.data.session.access_token);

            if (hasSession) {
                await sb.from("profiles").upsert({
                    id: newUserId,
                    email: email,
                    full_name: fullName,
                    company_name: companyName,
                    contact_number: contactNumber,
                    privacy_consent_at: privacyConsentAt,
                    role: "client",
                    account_status: "pending"
                }, { onConflict: "id" }).catch(function () {});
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
                    await sb.auth.signOut().catch(function () {});
                    throw makeSafeError(uploadRes.error, "KYC document upload failed. Please check file permissions or sign-up confirmation settings.");
                }

                var subRes = await sb.from("kyc_submissions").insert({
                    user_id: newUserId,
                    document_type: String(entry.document_type || "Regulatory Document"),
                    storage_path: storagePath,
                    review_status: "pending"
                });

                if (subRes.error) {
                    await sb.auth.signOut().catch(function () {});
                    throw makeSafeError(subRes.error, "Failed to record KYC submission dossier.");
                }
            }

            await sb.auth.signOut().catch(function () {});
            return {
                userId: newUserId,
                referenceId: "REF-" + shortCode(newUserId, "APP").replace(/^APP-/, "")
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
                    .select("id, email, full_name, role, account_status, company_name, contact_number, privacy_consent_at, created_at")
                    .eq("id", user.id)
                    .single();

                if (profRes.error || !profRes.data) {
                    await sb.auth.signOut().catch(function () {});
                    window.location.replace("index.html");
                    return null;
                }

                var profile = profRes.data;
                var role = String(profile.role || "").toLowerCase();
                var status = String(profile.account_status || "").toLowerCase();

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
            activeSessionCache = null;
            purgeLegacyStorage();
            window.location.replace("index.html");
        },

        // =====================================================================
        // PB-002: ADMIN KYC VERIFICATION & PRIVATE SIGNED URLS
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
            if (reviewStatus === "rejected" && !reviewNotes) {
                reviewNotes = "Deficient or unverifiable regulatory credentials.";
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
                        review_notes: reviewNotes,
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
        // PB-004: ADMIN USER PROVISIONING & RBAC MANAGEMENT
        // =====================================================================

        getProfiles: async function () {
            var profiles = await fetchTableSafe("profiles", "created_at", false);
            return profiles.map(function (p) {
                var r = String(p.role || "client").toLowerCase();
                var st = String(p.account_status || "active").toLowerCase();
                return Object.assign({}, p, {
                    role: r,
                    roleLabel: formatLabel(r),
                    account_status: st,
                    accountStatusLabel: formatLabel(st)
                });
            });
        },

        updateProfile: async function (userId, patch) {
            var sb = getClient();
            var cleanPatch = {};
            if (patch.full_name !== undefined) cleanPatch.full_name = String(patch.full_name).trim();
            if (patch.role !== undefined) cleanPatch.role = String(patch.role).trim().toLowerCase();
            if (patch.account_status !== undefined) cleanPatch.account_status = String(patch.account_status).trim().toLowerCase();
            if (patch.company_name !== undefined) cleanPatch.company_name = String(patch.company_name).trim();
            if (patch.contact_number !== undefined) cleanPatch.contact_number = String(patch.contact_number).trim();

            var res = await sb
                .from("profiles")
                .update(cleanPatch)
                .eq("id", userId)
                .select()
                .single();
            if (res.error) throw makeSafeError(res.error, "Failed to update user account.");

            if (cleanPatch.role === "driver") {
                var drvCheck = await sb.from("drivers").select("id").eq("user_id", userId).maybeSingle();
                if (!drvCheck.error && drvCheck.data && cleanPatch.full_name) {
                    await sb
                        .from("drivers")
                        .update({ full_name: cleanPatch.full_name })
                        .eq("user_id", userId)
                        .catch(function () {});
                } else if (!drvCheck.error && !drvCheck.data) {
                    var drvId = await nextPrefixedId("drivers", "DRV-", 3, 101);
                    await sb.from("drivers").insert({
                        id: drvId,
                        user_id: userId,
                        full_name: cleanPatch.full_name || res.data.full_name || "ROVER Duty Pilot",
                        license_number: "N01-" + String(Date.now()).slice(-8),
                        license_expiry: "2028-12-31",
                        rating: 4.9,
                        duty_status: "available"
                    }).catch(function () {});
                }
            }
            return res.data;
        },

        provisionUser: async function (payload) {
            var sbAdmin = getClient();
            if (typeof window.createNonPersistingSupabaseClient !== "function") {
                throw makeSafeError("Non-persisting provisioning client factory is unavailable.");
            }
            var ephemeral = window.createNonPersistingSupabaseClient();

            var email = String((payload && payload.email) || "").trim().toLowerCase();
            var password = String((payload && payload.password) || "");
            var fullName = String((payload && payload.full_name) || "").trim();
            var role = String((payload && payload.role) || "driver").trim().toLowerCase();
            var companyName = String((payload && payload.company_name) || "").trim();
            var contactNumber = String((payload && payload.contact_number) || "").trim();

            if (!email || !password || !fullName) {
                throw makeSafeError("Full name, email address, and password are required.");
            }
            if (password.length < 6) {
                throw makeSafeError("Temporary password must be at least 6 characters.");
            }

            var authRes = await ephemeral.auth.signUp({
                email: email,
                password: password,
                options: {
                    data: {
                        full_name: fullName,
                        role: role,
                        company_name: companyName || null,
                        contact_number: contactNumber || null,
                        account_status: "active"
                    }
                }
            });

            if (authRes.error || !authRes.data || !authRes.data.user) {
                throw makeSafeError(authRes.error, "Unable to provision user account.");
            }

            var newUserId = authRes.data.user.id;

            var profRes = await sbAdmin
                .from("profiles")
                .upsert({
                    id: newUserId,
                    email: email,
                    full_name: fullName,
                    role: role,
                    account_status: "active",
                    company_name: companyName || null,
                    contact_number: contactNumber || null
                }, { onConflict: "id" })
                .select()
                .single();

            if (profRes.error) {
                throw makeSafeError(profRes.error, "Auth account created, but profile role assignment failed.");
            }

            if (role === "driver") {
                var existingDrv = await sbAdmin
                    .from("drivers")
                    .select("id")
                    .eq("user_id", newUserId)
                    .maybeSingle();
                if (!existingDrv.data) {
                    var drvId = await nextPrefixedId("drivers", "DRV-", 3, 101);
                    var drvRes = await sbAdmin.from("drivers").insert({
                        id: drvId,
                        user_id: newUserId,
                        full_name: fullName,
                        license_number: (payload && payload.license_number) || ("N01-" + String(Date.now()).slice(-8)),
                        license_expiry: (payload && payload.license_expiry) || "2028-12-31",
                        rating: 4.9,
                        duty_status: "available"
                    });
                    if (drvRes.error) {
                        throw makeSafeError(drvRes.error, "User provisioned, but driver roster record failed.");
                    }
                }
            }

            return profRes.data;
        },

        sendPasswordReset: async function (email) {
            var sb = getClient();
            var cleanEmail = String(email || "").trim().toLowerCase();
            if (!cleanEmail) throw makeSafeError("Valid user email is required for password reset.");
            var redirectTo = window.location.origin + "/index.html";
            var res = await sb.auth.resetPasswordForEmail(cleanEmail, { redirectTo: redirectTo });
            if (res.error) throw makeSafeError(res.error, "Could not dispatch password reset email.");
            return true;
        },

        // =====================================================================
        // PB-007: FLEET REGISTRY CRUD
        // =====================================================================

        getVehicles: async function () {
            var rows = await fetchTableSafe("vehicles", "plate_number", true);
            return rows.map(function (v, idx) { return normalizeVehicle(v, idx); });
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

            var vehId = await nextPrefixedId("vehicles", "RV-VAN-", 3, 101);
            var insertObj = {
                id: vehId,
                model: validated.model,
                plate_number: validated.plate_number,
                daily_rate_php: validated.daily_rate_php,
                condition_status: cond,
                availability_status: avail,
                odometer_km: validated.odometer_km,
                gps_hub: zone.gpsHub,
                corridor: zone.corridor,
                lat: zone.lat,
                lng: zone.lng,
                speed_kmh: 0,
                ignition_status: cond === "operational" ? "idle" : "off",
                last_ping_at: new Date().toISOString()
            };

            var res = await sb.from("vehicles").insert(insertObj).select().single();
            if (res.error) throw makeSafeError(res.error, "Failed to register fleet vehicle.");
            return normalizeVehicle(res.data, 0);
        },

        updateVehicle: async function (vehicleId, patch) {
            var sb = getClient();
            var cleanPatch = {};
            if (patch.model !== undefined || patch.plate_number !== undefined) {
                var existing = await sb.from("vehicles").select("*").eq("id", vehicleId).single();
                if (existing.error) throw makeSafeError(existing.error, "Vehicle record not found.");
                var merged = validateVehiclePayload({
                    model: patch.model !== undefined ? patch.model : existing.data.model,
                    plate_number: patch.plate_number !== undefined ? patch.plate_number : existing.data.plate_number,
                    daily_rate_php: patch.daily_rate_php !== undefined ? patch.daily_rate_php : existing.data.daily_rate_php,
                    odometer_km: patch.odometer_km !== undefined ? patch.odometer_km : existing.data.odometer_km
                });
                cleanPatch.model = merged.model;
                cleanPatch.plate_number = merged.plate_number;
                cleanPatch.daily_rate_php = merged.daily_rate_php;
                cleanPatch.odometer_km = merged.odometer_km;
            }
            if (patch.condition_status !== undefined) {
                var c = String(patch.condition_status).toLowerCase();
                if (c === "operational" || c === "damaged" || c === "maintenance") {
                    cleanPatch.condition_status = c;
                }
            }
            if (patch.availability_status !== undefined) {
                var av = String(patch.availability_status).toLowerCase();
                if (av === "available" || av === "dispatched" || av === "in_transit" || av === "unavailable") {
                    cleanPatch.availability_status = av;
                }
            }
            if (patch.ignition_status !== undefined) {
                var ig = String(patch.ignition_status).toLowerCase();
                if (ig === "on" || ig === "off" || ig === "idle") {
                    cleanPatch.ignition_status = ig;
                }
            }
            if (patch.gps_hub !== undefined) cleanPatch.gps_hub = String(patch.gps_hub);
            if (patch.corridor !== undefined) cleanPatch.corridor = String(patch.corridor);

            var res = await sb.from("vehicles").update(cleanPatch).eq("id", vehicleId).select().single();
            if (res.error) throw makeSafeError(res.error, "Failed to update vehicle asset.");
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
        // PB-005, PB-006, PB-008, PB-009: MULTI-VEHICLE RESERVATIONS & RPCs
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
            if (endDt.getTime() <= startDt.getTime()) {
                throw makeSafeError("Return date and time must be later than the pickup date and time.");
            }

            var rawLines = Array.isArray(payload && payload.vehicleLines) && payload.vehicleLines.length > 0
                ? payload.vehicleLines
                : [{ model: (payload && payload.requested_model) || "Toyota HiAce Commuter", quantity: Number((payload && payload.unitQuantity) || 1) }];

            var expandedModels = [];
            rawLines.forEach(function (line) {
                var canonical = resolveCanonicalModel(line && line.model);
                if (!canonical) {
                    throw makeSafeError("Select an approved commercial vehicle model for each shuttle line.");
                }
                var qty = Math.floor(Number(line && line.quantity));
                if (!Number.isFinite(qty) || qty < 1 || qty > 10) {
                    throw makeSafeError("Each vehicle line quantity must be between 1 and 10 units.");
                }
                for (var i = 0; i < qty; i++) {
                    expandedModels.push(canonical);
                }
            });

            if (expandedModels.length === 0 || expandedModels.length > 30) {
                throw makeSafeError("Reservations must request between 1 and 30 fleet units.");
            }

            var insertedRes = null;
            var candidateId = await nextPrefixedId("reservations", "RQ-", 4, 1001);
            for (var attempt = 0; attempt < 4; attempt++) {
                var insertObj = {
                    id: candidateId,
                    client_id: (payload && payload.client_id) || ctx.user.id,
                    vehicle_id: null,
                    driver_id: null,
                    origin: origin,
                    destination: destination,
                    start_datetime: startDt.toISOString(),
                    end_datetime: endDt.toISOString(),
                    status: (payload && payload.status) || "submitted",
                    dispatch_notes: String((payload && payload.dispatch_notes) || "").trim() || null
                };
                var res = await sb.from("reservations").insert(insertObj).select().single();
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

            var allocInserts = expandedModels.map(function (modelName, idx) {
                return {
                    reservation_id: insertedRes.id,
                    slot_number: idx + 1,
                    requested_model: modelName,
                    vehicle_id: null,
                    driver_id: null,
                    unit_status: "pending_vehicle"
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
            if (startDt && endDt && endDt.getTime() <= startDt.getTime()) {
                throw makeSafeError("Return date and time must be later than the pickup date and time.");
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
            if (st === "needs_correction") {
                patch.status = "submitted";
            }

            var res = await sb.from("reservations").update(patch).eq("id", reservationId).select().single();
            if (res.error) throw makeSafeError(res.error, "Failed to update reservation.");

            if (Array.isArray(payload && payload.vehicleLines) && payload.vehicleLines.length > 0) {
                var expandedModels = [];
                payload.vehicleLines.forEach(function (line) {
                    var canonical = resolveCanonicalModel(line && line.model);
                    if (!canonical) throw makeSafeError("Select an approved commercial vehicle model for each shuttle line.");
                    var qty = Math.floor(Number(line && line.quantity));
                    if (!Number.isFinite(qty) || qty < 1 || qty > 10) {
                        throw makeSafeError("Each vehicle line quantity must be between 1 and 10 units.");
                    }
                    for (var i = 0; i < qty; i++) {
                        expandedModels.push(canonical);
                    }
                });

                // RLS grants clients DELETE + INSERT (not UPDATE) on reservation_allocations
                var delRes = await sb.from("reservation_allocations").delete().eq("reservation_id", reservationId);
                if (delRes.error) {
                    throw makeSafeError(delRes.error, "Failed to reset previous vehicle allocations.");
                }

                var newSlots = expandedModels.map(function (modelName, idx) {
                    return {
                        reservation_id: reservationId,
                        slot_number: idx + 1,
                        requested_model: modelName,
                        vehicle_id: null,
                        driver_id: null,
                        unit_status: "pending_vehicle"
                    };
                });
                var insRes = await sb.from("reservation_allocations").insert(newSlots);
                if (insRes.error) {
                    throw makeSafeError(insRes.error, "Failed to insert updated vehicle allocations.");
                }
            }

            return await this.getReservationById(res.data.id);
        },

        cancelReservation: async function (reservationId, reason) {
            var sb = getClient();
            var cleanReason = String(reason || "").trim();
            if (!cleanReason) {
                throw makeSafeError("A cancellation reason is required.");
            }
            var res = await sb
                .from("reservations")
                .update({
                    status: "cancelled",
                    cancellation_reason: cleanReason
                })
                .eq("id", reservationId)
                .select()
                .single();
            if (res.error) throw makeSafeError(res.error, "Unable to cancel reservation.");

            // Best-effort cancellation of child allocations (when caller role has UPDATE)
            await sb
                .from("reservation_allocations")
                .update({ unit_status: "cancelled" })
                .eq("reservation_id", reservationId)
                .neq("unit_status", "completed")
                .catch(function () {});

            return await this.getReservationById(res.data.id);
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
                            throw makeSafeError("Duplicate driver selected across multiple shuttle slots. Assign a distinct pilot per unit.");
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

            // Run PostgreSQL RPC conflict validation on every active slot
            for (var i = 0; i < mergedSlots.length; i++) {
                var item = mergedSlots[i];
                if (item.unit_status === "cancelled") continue;

                if (item.vehicle_id) {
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

            // Compute rolled-up parent status
            var activeSlots = mergedSlots.filter(function (m) { return m.unit_status !== "cancelled"; });
            var allHaveBoth = activeSlots.length > 0 && activeSlots.every(function (m) { return !!m.vehicle_id && !!m.driver_id; });
            var anyHasVehicle = activeSlots.some(function (m) { return !!m.vehicle_id; });

            var parentStatus = targetRes.status;
            if (confirmGatePass && allHaveBoth) {
                parentStatus = "driver_assigned";
            } else if (allHaveBoth) {
                parentStatus = "driver_assigned";
            } else if (anyHasVehicle) {
                parentStatus = "pending_dispatch";
            }

            var parentPatch = { status: parentStatus };
            if (dispatchNotes) parentPatch.dispatch_notes = dispatchNotes;
            if ((confirmGatePass || parentStatus === "confirmed") && ctx && ctx.user) {
                parentPatch.confirmed_by = ctx.user.id;
                parentPatch.confirmed_at = new Date().toISOString();
            }

            var upParent = await sb.from("reservations").update(parentPatch).eq("id", reservationId);
            if (upParent.error) throw makeSafeError(upParent.error, "Failed to update parent reservation status.");

            // Update assigned vehicle availability_status best-effort
            await Promise.all(activeSlots.filter(function (m) { return !!m.vehicle_id; }).map(function (m) {
                return sb
                    .from("vehicles")
                    .update({ availability_status: "dispatched" })
                    .eq("id", m.vehicle_id)
                    .catch(function () {});
            }));

            return await this.getReservationById(reservationId);
        },

        createManualDispatch: async function (params) {
            var sb = getClient();
            var ctx = activeSessionCache;
            if (!ctx || !ctx.user) throw makeSafeError("Authentication required.");

            var origin = String((params && params.origin) || "").trim();
            var destination = String((params && params.destination) || "").trim();
            var startIso = new Date(params.start_datetime).toISOString();
            var endIso = new Date(params.end_datetime).toISOString();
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

            // Look up vehicles to capture model names accurately
            var allVehs = await fetchTableSafe("vehicles", "plate_number", true);
            var vehModelById = {};
            allVehs.forEach(function (v) { vehModelById[v.id] = v.model; });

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
                dispatch_notes: dispatchNotes || null
            };
            if (confirmGatePass) {
                insertRes.confirmed_by = ctx.user.id;
                insertRes.confirmed_at = new Date().toISOString();
            }

            var resOut = await sb.from("reservations").insert(insertRes).select().single();
            if (resOut.error) throw makeSafeError(resOut.error, "Failed to create manual dispatch reservation.");

            var allocInserts = rows.map(function (row, idx) {
                return {
                    reservation_id: resOut.data.id,
                    slot_number: idx + 1,
                    requested_model: resolveCanonicalModel(vehModelById[row.vehicleId]) || "Toyota HiAce Commuter",
                    vehicle_id: row.vehicleId,
                    driver_id: row.driverId,
                    unit_status: "driver_assigned",
                    dispatch_notes: dispatchNotes || null
                };
            });

            var insAllocs = await sb.from("reservation_allocations").insert(allocInserts);
            if (insAllocs.error) throw makeSafeError(insAllocs.error, "Reservation created, but unit allocations failed.");

            await Promise.all(rows.map(function (row) {
                return sb
                    .from("vehicles")
                    .update({ availability_status: "dispatched" })
                    .eq("id", row.vehicleId)
                    .catch(function () {});
            }));

            return await this.getReservationById(resOut.data.id);
        },

        flagReservationNeedsCorrection: async function (reservationId, notes) {
            var sb = getClient();
            var cleanNotes = String(notes || "").trim();
            if (!cleanNotes) throw makeSafeError("Correction remarks are required.");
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

            var activeSlots = reservation.activeAllocations || [];
            if (activeSlots.length === 0) {
                throw makeSafeError("Cannot issue Gate Pass: reservation has zero active vehicle slots.");
            }
            var incomplete = activeSlots.filter(function (a) { return !a.vehicleId || !a.driverId; });
            if (incomplete.length > 0) {
                throw makeSafeError(
                    "Cannot issue Gate Pass: " + incomplete.length + " unit slot(s) still require vehicle or driver assignment in PB-008/PB-009."
                );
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
                return sb
                    .from("vehicles")
                    .update({ availability_status: "dispatched" })
                    .eq("id", slot.vehicleId)
                    .catch(function () {});
            }));

            return await this.getReservationById(res.data.id);
        },

        revokeDispatchStaging: async function (params) {
            var sb = getClient();
            var reservation = await this.getReservationById(params.reservationId);
            if (!reservation) throw makeSafeError("Reservation not found.");

            var prevVehIds = (reservation.allocations || [])
                .map(function (a) { return a.vehicleId; })
                .filter(Boolean);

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

            await Promise.all(prevVehIds.map(function (vid) {
                return sb
                    .from("vehicles")
                    .update({ availability_status: "available" })
                    .eq("id", vid)
                    .catch(function () {});
            }));

            return await this.getReservationById(res.data.id);
        },

        // =====================================================================
        // PB-010: DRIVER TERMINAL (SCOPED TO reservation_allocations)
        // =====================================================================

        getDriverAllocations: async function (driverId) {
            if (!driverId) return [];
            var allRes = await this.getReservations();
            var assigned = [];
            allRes.forEach(function (res) {
                var allocs = Array.isArray(res.allocations) ? res.allocations : [];
                allocs.forEach(function (alloc) {
                    if (alloc.driverId === driverId && alloc.unitStatusCode !== "cancelled") {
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
                allocPatch.dispatch_notes = remarks;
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
        // PB-011: GPS CORRIDOR TELEMETRY (MULTI-UNIT AWARE)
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
        // PB-012 & PB-013: CONSOLIDATED MULTI-UNIT INVOICING & ADMIN AUDIT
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
            if (!reservationId) throw makeSafeError("Completed trip reservation ID is required.");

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

            var discountReason = String(params.discount_reason || "").trim();
            if (nums.discount_php > 0 && !discountReason) {
                throw makeSafeError("A Discount Justification Note is mandatory whenever a discount is applied.");
            }

            var targetStatus = params.billing_status === "draft" ? "draft" : "pending_admin_review";
            var existing = await sb
                .from("invoices")
                .select("id, billing_status")
                .eq("reservation_id", reservationId)
                .maybeSingle();

            if (existing.data) {
                var curSt = String(existing.data.billing_status || "").toLowerCase();
                if (curSt === "pending_admin_review" || curSt === "confirmed_released") {
                    throw makeSafeError("This invoice is already submitted or released and locked from edits.");
                }
                var upd = await sb
                    .from("invoices")
                    .update(Object.assign({}, nums, {
                        discount_reason: discountReason || null,
                        billing_status: targetStatus,
                        generated_by: ctx.user.id,
                        generated_at: new Date().toISOString()
                    }))
                    .eq("id", existing.data.id)
                    .select()
                    .single();
                if (upd.error) throw makeSafeError(upd.error, "Failed to update billing record.");
                return upd.data;
            }

            var invId = await nextPrefixedId("invoices", "INV-", 4, 1001);
            var ins = await sb
                .from("invoices")
                .insert(Object.assign({}, nums, {
                    id: invId,
                    reservation_id: reservationId,
                    discount_reason: discountReason || null,
                    billing_status: targetStatus,
                    generated_by: ctx.user.id,
                    generated_at: new Date().toISOString()
                }))
                .select()
                .single();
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
                .select()
                .single();
            if (upd.error) throw makeSafeError(upd.error, "Failed to confirm and release invoice.");

            if (cur.data.reservation_id) {
                var resRow = await sb
                    .from("reservations")
                    .select("id, client_id")
                    .eq("id", cur.data.reservation_id)
                    .single();
                if (!resRow.error && resRow.data && resRow.data.client_id) {
                    var dispInv = shortCode(invoiceId, "INV");
                    var dispRes = "#" + shortCode(resRow.data.id, "RQ");
                    var ntf = await sb.from("notifications").insert({
                        user_id: resRow.data.client_id,
                        title: "Official Billing Statement Released",
                        message: "Invoice " + dispInv + " (" + formatCurrencyPhp(cur.data.net_total_php) + ") for Booking " + dispRes + " has been confirmed by Admin and released for settlement.",
                        entity_type: "invoice",
                        entity_id: invoiceId,
                        is_read: false
                    });
                    if (ntf.error) {
                        throw makeSafeError(ntf.error, "Invoice released, but client notification dispatch failed.");
                    }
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
        }
    };

    if (typeof window !== "undefined") {
        window.RoverDB = RoverDBObj;
    }

    if (typeof module !== "undefined" && module.exports) {
        module.exports = {
            RoverFormat: RoverFormat,
            RoverDB: RoverDBObj,
            APPROVED_VEHICLE_MODELS: APPROVED_VEHICLE_MODELS,
            VEHICLE_SPECS: VEHICLE_SPECS
        };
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
                    var pbCode = upcomingLink.getAttribute("data-upcoming-pb") || "Upcoming Module";
                    if (pbCode === "PB-014" && window.supabaseClient) {
                        window.supabaseClient
                            .from("invoices")
                            .select("id", { count: "exact", head: true })
                            .eq("billing_status", "confirmed_released")
                            .then(function (r) {
                                var count = !r.error && typeof r.count === "number" ? r.count : 0;
                                window.ROVER_UI.showToast(
                                    "Client Payment & Settlement (PB-014): " + count + " confirmed invoice(s) released and queued for settlement.",
                                    "info"
                                );
                            })
                            .catch(function () {
                                window.ROVER_UI.showToast("PB-014 settlement ledger is scheduled for the next release.", "info");
                            });
                    } else {
                        window.ROVER_UI.showToast(pbCode + " module is scheduled for the next sprint release.", "info");
                    }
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
                    if (errorDiv) errorDiv.style.display = "none";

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
                            errorDiv.textContent = window.RoverDB.sanitizeError(err, "Authentication failed.");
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

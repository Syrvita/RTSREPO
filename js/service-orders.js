/**
 * js/service-orders.js
 * PB-008 Multi-Unit Vehicle Allocation & Overlap Detection + PB-009 Driver Shift & Rest-Period Audit
 * Manager Dispatch Staging Portal
 */

(function () {
    'use strict';

    let currentSession = null;
    let allReservations = [];
    let allVehicles = [];
    let allDrivers = [];
    let allClients = [];

    let activeFilter = 'all';
    let activeSearch = '';
    let activeHub = 'all';

    let currentPb008ReservationId = null;
    let currentPb009ReservationId = null;
    let currentCorrectionReservationId = null;
    let manualRowsState = [];

    function el(tag, className, text) {
        const node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    function showToast(message, isError) {
        let container = document.getElementById('roverToastContainer');
        if (!container) {
            container = el('div', '');
            container.id = 'roverToastContainer';
            container.style.cssText = 'position:fixed;bottom:24px;right:24px;z-index:9999;display:flex;flex-direction:column;gap:8px;';
            document.body.appendChild(container);
        }
        const toast = el('div', '');
        toast.style.cssText =
            'padding:12px 18px;border-radius:6px;font-size:13px;font-weight:600;box-shadow:0 10px 25px rgba(15,23,42,0.18);max-width:420px;color:#FFFFFF;background:' +
            (isError ? '#D32F2F' : '#1E293B') + ';';
        toast.textContent = message;
        container.appendChild(toast);
        setTimeout(() => {
            if (toast.parentNode) toast.parentNode.removeChild(toast);
        }, 4200);
    }

    function formatBadgeClass(statusCode) {
        const code = String(statusCode || '').toLowerCase();
        if (code === 'confirmed' || code === 'completed') return 'badge badge-success';
        if (code === 'in_transit' || code === 'en_route') return 'badge badge-info';
        if (code === 'driver_assigned' || code === 'pending_dispatch' || code === 'submitted') return 'badge badge-warning';
        if (code === 'needs_correction' || code === 'cancelled') return 'badge badge-danger';
        return 'badge badge-neutral';
    }

    function formatWindowDisplay(startIso, endIso) {
        if (!startIso) return '--';
        const s = new Date(startIso);
        const e = endIso ? new Date(endIso) : null;
        if (Number.isNaN(s.getTime())) return String(startIso);
        const datePart = s.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        const startTime = s.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
        if (!e || Number.isNaN(e.getTime())) return datePart + ' ' + startTime;
        const sameDay = s.toDateString() === e.toDateString();
        const endPart = sameDay
            ? e.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
            : e.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + e.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
        return datePart + ' (' + startTime + ' - ' + endPart + ')';
    }

    function getGatePassRef(r) {
        return r && r.confirmed_at ? ('GP-' + r.bareDisplayId) : null;
    }

    function updateLiveClock() {
        const node = document.getElementById('liveDatetime');
        if (!node) return;
        const now = new Date();
        node.textContent = now.toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        }) + ' PHT';
    }

    async function loadDataset() {
        const [reservations, vehicles, drivers, profiles] = await Promise.all([
            window.RoverDB.getReservations(),
            window.RoverDB.getVehicles(),
            window.RoverDB.getDrivers(),
            window.RoverDB.getProfiles()
        ]);
        allReservations = Array.isArray(reservations) ? reservations : [];
        allVehicles = Array.isArray(vehicles) ? vehicles : [];
        allDrivers = Array.isArray(drivers) ? drivers : [];

        const clientProfiles = (Array.isArray(profiles) ? profiles : []).filter((p) => p.role === 'client');
        allClients = clientProfiles.length > 0 ? clientProfiles : [{
            id: currentSession.user.id,
            company_name: currentSession.profile.company_name || currentSession.profile.full_name || 'ROVER Corporate Client',
            full_name: currentSession.profile.full_name || currentSession.profile.email || 'Operations User',
            email: currentSession.profile.email || ''
        }];

        renderKpis();
        renderTable();
    }

    function renderKpis() {
        const active = allReservations.filter((r) => !r.archived && r.statusCode !== 'cancelled');
        const pendingAlloc = active.filter((r) => ['submitted', 'pending_dispatch', 'needs_correction'].includes(r.statusCode));
        const staged = active.filter((r) => r.statusCode === 'driver_assigned' && !r.confirmed_at);
        const cleared = active.filter((r) => Boolean(r.confirmed_at) || ['in_transit', 'completed'].includes(r.statusCode));

        const setTxt = (id, val) => {
            const node = document.getElementById(id);
            if (node) node.textContent = String(val);
        };
        setTxt('kpiTotalRequests', active.length);
        setTxt('kpiPendingAllocation', pendingAlloc.length);
        setTxt('kpiDriverAssigned', staged.length);
        setTxt('kpiConfirmed', cleared.length);
    }

    function getFilteredReservations() {
        const query = activeSearch.trim().toLowerCase();
        return allReservations.filter((r) => {
            if (r.archived) return false;
            if (activeFilter !== 'all' && r.statusCode !== activeFilter) return false;
            if (activeHub !== 'all') {
                const slotHubs = (r.allocations || []).map((s) => String((s.vehicle && s.vehicle.gpsHub) || '').toLowerCase());
                const routeText = String(r.route || '').toLowerCase();
                if (!slotHubs.includes(activeHub.toLowerCase()) && !routeText.includes(activeHub.toLowerCase().replace(' hub', '').replace(' port area', ''))) {
                    return false;
                }
            }
            if (query) {
                const haystack = [
                    r.displayId,
                    r.id,
                    r.client,
                    r.route,
                    r.unitSummary,
                    r.vehiclePlate,
                    r.driverName,
                    getGatePassRef(r) || '',
                    window.RoverFormat.formatLabel(r.statusCode)
                ].join(' ').toLowerCase();
                if (!haystack.includes(query)) return false;
            }
            return true;
        });
    }

    function renderTable() {
        const tbody = document.getElementById('dispatchTableBody');
        if (!tbody) return;
        tbody.textContent = '';

        const rows = getFilteredReservations();
        if (!rows.length) {
            const tr = el('tr');
            const td = el('td', '', 'No service orders match the selected filter criteria.');
            td.colSpan = 6;
            td.style.cssText = 'text-align:center;padding:2rem;color:#64748B;font-size:0.875rem;';
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }

        rows.forEach((r) => {
            const tr = el('tr');
            const gpRef = getGatePassRef(r);

            // 1. Reference
            const tdRef = el('td');
            const refStrong = el('div', '', r.displayId);
            refStrong.style.cssText = 'font-weight:700;color:#1E293B;font-size:0.875rem;';
            const subGate = el('div', '', gpRef ? 'Gate Pass: ' + gpRef : 'Queue Order');
            subGate.style.cssText = 'font-size:0.75rem;color:#64748B;margin-top:2px;';
            tdRef.appendChild(refStrong);
            tdRef.appendChild(subGate);

            // 2. Client & Corridor
            const tdClient = el('td');
            const clientEl = el('div', '', r.client);
            clientEl.style.cssText = 'font-weight:600;color:#1E293B;font-size:0.875rem;';
            const routeEl = el('div', '', r.route);
            routeEl.style.cssText = 'font-size:0.8125rem;color:#475569;margin-top:2px;';
            const winEl = el('div', '', formatWindowDisplay(r.startTime, r.endTime));
            winEl.style.cssText = 'font-size:0.75rem;color:#64748B;margin-top:2px;';
            tdClient.appendChild(clientEl);
            tdClient.appendChild(routeEl);
            tdClient.appendChild(winEl);

            // 3. Unit Requests
            const tdUnits = el('td');
            const summaryEl = el('div', '', r.unitSummary);
            summaryEl.style.cssText = 'font-weight:600;color:#1E293B;font-size:0.8125rem;';
            const progressEl = el('div', '', r.assignmentProgressText || '0 / 1 Units Assigned');
            progressEl.style.cssText = 'font-size:0.75rem;color:#64748B;margin-top:2px;';
            const paxEl = el('div', '', String(r.estimatedPax || 14) + ' Capacity Seats');
            paxEl.style.cssText = 'font-size:0.75rem;color:#64748B;';
            tdUnits.appendChild(summaryEl);
            tdUnits.appendChild(progressEl);
            tdUnits.appendChild(paxEl);

            // 4. Allocated Units & Pilots
            const tdAlloc = el('td');
            const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
            if (!activeSlots.length || activeSlots.every((s) => !s.vehicleId && !s.driverId)) {
                tdAlloc.appendChild(el('span', 'badge badge-neutral', 'Awaiting Resource Staging'));
            } else {
                const list = el('div', '');
                list.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
                activeSlots.slice(0, 3).forEach((slot) => {
                    const vText = slot.vehiclePlate !== 'Unassigned' ? slot.vehiclePlate : 'Unassigned Unit';
                    const dText = slot.driverName || 'No Pilot';
                    const line = el('div', '', 'Unit ' + slot.slotNumber + ': ' + vText + ' — ' + dText);
                    line.style.cssText = 'font-size:0.75rem;color:#334155;';
                    list.appendChild(line);
                });
                if (activeSlots.length > 3) {
                    const more = el('div', '', '+' + (activeSlots.length - 3) + ' additional unit(s)');
                    more.style.cssText = 'font-size:0.75rem;color:#64748B;font-weight:500;';
                    list.appendChild(more);
                }
                tdAlloc.appendChild(list);
            }

            // 5. Status Badge
            const tdStatus = el('td');
            const badgeText = gpRef && r.statusCode === 'driver_assigned'
                ? 'Gate Pass Cleared'
                : window.RoverFormat.formatLabel(r.statusCode);
            const badgeCls = gpRef && r.statusCode === 'driver_assigned'
                ? 'badge badge-success'
                : formatBadgeClass(r.statusCode);
            tdStatus.appendChild(el('span', badgeCls, badgeText));

            // 6. Actions
            const tdActions = el('td');
            tdActions.style.textAlign = 'right';
            const btnGroup = el('div', '');
            btnGroup.style.cssText = 'display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;';

            const editable = !['completed', 'cancelled', 'in_transit', 'en_route'].includes(r.statusCode) && !r.confirmed_at;
            if (editable) {
                const btnVehicles = el('button', 'btn btn-secondary btn-sm', 'Assign Units');
                btnVehicles.type = 'button';
                btnVehicles.addEventListener('click', () => openPb008Modal(r.id));
                btnGroup.appendChild(btnVehicles);

                const btnDrivers = el('button', 'btn btn-primary btn-sm', 'Assign Drivers');
                btnDrivers.type = 'button';
                btnDrivers.addEventListener('click', () => openPb009Modal(r.id));
                btnGroup.appendChild(btnDrivers);

                const btnCorr = el('button', 'btn btn-danger-outline btn-sm', 'Flag Correction');
                btnCorr.type = 'button';
                btnCorr.addEventListener('click', () => openCorrectionModal(r.id));
                btnGroup.appendChild(btnCorr);
            }

            const btnManifest = el('button', 'btn btn-secondary btn-sm', 'Manifest');
            btnManifest.type = 'button';
            btnManifest.addEventListener('click', () => openTripDetailsModal(r.id));
            btnGroup.appendChild(btnManifest);

            tdActions.appendChild(btnGroup);

            tr.appendChild(tdRef);
            tr.appendChild(tdClient);
            tr.appendChild(tdUnits);
            tr.appendChild(tdAlloc);
            tr.appendChild(tdStatus);
            tr.appendChild(tdActions);
            tbody.appendChild(tr);
        });
    }

    // =========================================================================
    // PB-008 MULTI-UNIT VEHICLE ALLOCATION MODAL
    // =========================================================================
    async function validatePb008Slots() {
        const r = allReservations.find((x) => x.id === currentPb008ReservationId);
        if (!r) return;

        const container = document.getElementById('pb008SlotsContainer');
        const banner = document.getElementById('conflictAlertBanner');
        const saveBtn = document.getElementById('confirmVehicleAssignBtn');
        if (!container || !banner || !saveBtn) return;

        const selects = Array.from(container.querySelectorAll('select[data-slot-id]'));
        const selectedByVehicle = new Map();
        const duplicateSet = new Set();
        const errors = [];

        selects.forEach((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            const slotNo = sel.getAttribute('data-slot-number');
            const badge = container.querySelector('[data-slot-status="' + slotId + '"]');
            if (badge) {
                badge.className = 'badge badge-neutral';
                badge.textContent = sel.value ? 'Validating...' : 'Unassigned';
            }
            if (!sel.value) {
                errors.push('All shuttle slots must have a fleet unit selected.');
                return;
            }
            if (selectedByVehicle.has(sel.value)) {
                const firstSlot = selectedByVehicle.get(sel.value);
                const vObj = allVehicles.find((v) => v.id === sel.value);
                const plate = vObj ? vObj.plate : sel.value;
                errors.push('Unit ' + plate + ' is duplicated across slots ' + firstSlot + ' and ' + slotNo + '.');
                duplicateSet.add(slotId);
                duplicateSet.add(firstSlot);
                if (badge) {
                    badge.className = 'badge badge-danger';
                    badge.textContent = 'Duplicate Selection';
                }
            } else {
                selectedByVehicle.set(sel.value, slotNo);
            }
        });

        await Promise.all(selects.map(async (sel) => {
            if (!sel.value) return;
            const slotId = sel.getAttribute('data-slot-id');
            if (duplicateSet.has(slotId)) return;
            const slotNo = sel.getAttribute('data-slot-number');
            const badge = container.querySelector('[data-slot-status="' + slotId + '"]');
            const res = await window.RoverDB.checkVehicleConflict({
                vehicleId: sel.value,
                start: r.startTime,
                end: r.endTime,
                excludeAllocationId: slotId
            });
            if (res.hasConflict && res.primary) {
                const cLabel = window.RoverFormat.formatLabel(res.primary.conflict_type || 'direct_overlap');
                const vObj = allVehicles.find((v) => v.id === sel.value);
                const plate = vObj ? vObj.plate : sel.value;
                const conflictResId = res.primary.conflicting_reservation_id || res.primary.conflict_reservation_id;
                const ref = conflictResId ? ' (Conflicts with #' + String(conflictResId).replace(/^#/, '') + ')' : '';
                errors.push('Unit ' + slotNo + ' (' + plate + '): ' + cLabel + ref);
                if (badge) {
                    badge.className = 'badge badge-danger';
                    badge.textContent = cLabel;
                }
            } else if (badge) {
                badge.className = 'badge badge-success';
                badge.textContent = 'Schedule Clear';
            }
        }));

        if (errors.length) {
            banner.style.display = 'block';
            banner.textContent = errors.join(' | ');
            saveBtn.disabled = true;
        } else {
            banner.style.display = 'none';
            banner.textContent = '';
            saveBtn.disabled = false;
        }
    }

    function openPb008Modal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentPb008ReservationId = r.id;

        document.getElementById('conflictBookingId').textContent = r.displayId;
        document.getElementById('conflictClientRoute').textContent = r.client + ' — ' + r.route;
        document.getElementById('conflictScheduleWindow').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('conflictUnitsSummary').textContent = r.unitSummary;
        document.getElementById('dispatchNotesInput').value = r.dispatchNotes || '';

        const container = document.getElementById('pb008SlotsContainer');
        container.textContent = '';

        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
        activeSlots.forEach((slot) => {
            const card = el('div', 'allocation-slot-card');

            const head = el('div', '');
            head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;gap:0.5rem;';
            const title = el('div', '', slot.slotLabel + ' — Requested: ' + slot.requestedModel + ' (' + slot.capacity + ' Seats)');
            title.style.cssText = 'font-size:0.8125rem;font-weight:600;color:#1E293B;';
            const statusPill = el('span', 'badge badge-neutral', 'Checking...');
            statusPill.setAttribute('data-slot-status', slot.id);
            head.appendChild(title);
            head.appendChild(statusPill);

            const select = el('select');
            select.setAttribute('data-slot-id', slot.id);
            select.setAttribute('data-slot-number', String(slot.slotNumber));
            select.style.width = '100%';

            const blank = el('option', '', '-- Select Available Fleet Unit --');
            blank.value = '';
            select.appendChild(blank);

            allVehicles.forEach((v) => {
                if (v.condition_status === 'maintenance' || v.condition_status === 'damaged') return;
                const opt = el('option', '', v.plate + ' — ' + v.model + ' (' + v.capacity + ' Seats • ' + v.gpsHub + ' • ' + window.RoverFormat.formatLabel(v.availability_status) + ')');
                opt.value = v.id;
                if (slot.vehicleId && slot.vehicleId === v.id) opt.selected = true;
                select.appendChild(opt);
            });

            select.addEventListener('change', () => {
                validatePb008Slots();
            });

            card.appendChild(head);
            card.appendChild(select);
            container.appendChild(card);
        });

        document.getElementById('conflictModal').style.display = 'flex';
        validatePb008Slots();
    }

    async function handleConfirmPb008() {
        const r = allReservations.find((x) => x.id === currentPb008ReservationId);
        if (!r) return;

        const container = document.getElementById('pb008SlotsContainer');
        const selects = Array.from(container.querySelectorAll('select[data-slot-id]'));
        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');

        const slotAssignments = selects.map((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            const existing = activeSlots.find((s) => s.id === slotId);
            return {
                allocationId: slotId,
                vehicleId: sel.value || null,
                driverId: existing ? (existing.driverId || null) : null
            };
        });

        const dispatchNotes = document.getElementById('dispatchNotesInput').value.trim();
        const saveBtn = document.getElementById('confirmVehicleAssignBtn');
        saveBtn.disabled = true;
        saveBtn.textContent = 'Saving...';

        try {
            await window.RoverDB.assignAllocations({
                reservationId: r.id,
                slotAssignments,
                dispatchNotes,
                confirmGatePass: false
            });
            document.getElementById('conflictModal').style.display = 'none';
            showToast('Vehicle allocations saved for ' + r.displayId + '.');
            await loadDataset();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Failed to save vehicle allocations.'), true);
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Save Vehicle Allocations';
        }
    }

    // =========================================================================
    // PB-009 MULTI-UNIT DRIVER SHIFT & REST PERIOD MODAL
    // =========================================================================
    async function validatePb009Slots() {
        const r = allReservations.find((x) => x.id === currentPb009ReservationId);
        if (!r) return;

        const container = document.getElementById('pb009SlotsContainer');
        const banner = document.getElementById('driverConflictAlertBanner');
        const saveBtn = document.getElementById('confirmDriverAssignBtn');
        if (!container || !banner || !saveBtn) return;

        const selects = Array.from(container.querySelectorAll('select[data-slot-id]'));
        const selectedByDriver = new Map();
        const duplicateSet = new Set();
        const errors = [];

        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
        const missingVehicle = activeSlots.some((s) => !s.vehicleId);
        if (missingVehicle) {
            errors.push('Assign a fleet unit to every booking slot before confirming drivers.');
        }

        selects.forEach((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            const slotNo = sel.getAttribute('data-slot-number');
            const badge = container.querySelector('[data-driver-status="' + slotId + '"]');
            if (badge) {
                badge.className = 'badge badge-neutral';
                badge.textContent = sel.value ? 'Checking Shift...' : 'Unassigned';
            }
            if (!sel.value) {
                errors.push('All vehicle units require an assigned licensed pilot.');
                return;
            }
            if (selectedByDriver.has(sel.value)) {
                const firstSlot = selectedByDriver.get(sel.value);
                const dObj = allDrivers.find((d) => d.id === sel.value);
                const dName = dObj ? dObj.name : sel.value;
                errors.push('Pilot ' + dName + ' cannot drive both Unit ' + firstSlot + ' and Unit ' + slotNo + ' simultaneously.');
                duplicateSet.add(slotId);
                if (badge) {
                    badge.className = 'badge badge-danger';
                    badge.textContent = 'Duplicate Pilot';
                }
            } else {
                selectedByDriver.set(sel.value, slotNo);
            }
        });

        await Promise.all(selects.map(async (sel) => {
            if (!sel.value) return;
            const slotId = sel.getAttribute('data-slot-id');
            if (duplicateSet.has(slotId)) return;
            const slotNo = sel.getAttribute('data-slot-number');
            const badge = container.querySelector('[data-driver-status="' + slotId + '"]');
            const res = await window.RoverDB.checkDriverConflict({
                driverId: sel.value,
                start: r.startTime,
                end: r.endTime,
                excludeAllocationId: slotId
            });

            if (res.hasConflict && res.primary) {
                const cLabel = window.RoverFormat.formatLabel(res.primary.conflict_type || 'rest_period_violation');
                const dObj = allDrivers.find((d) => d.id === sel.value);
                const dName = dObj ? dObj.name : sel.value;
                let detail = 'Unit ' + slotNo + ' (' + dName + '): ' + cLabel;
                const conflictResId = res.primary.conflicting_reservation_id || res.primary.conflict_reservation_id;
                if (conflictResId) {
                    detail += ' with #' + String(conflictResId).replace(/^#/, '');
                }
                if (res.primary.earliest_eligible_start) {
                    const eligibleDt = new Date(res.primary.earliest_eligible_start);
                    if (!Number.isNaN(eligibleDt.getTime())) {
                        detail += ' — Eligible start: ' + eligibleDt.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true });
                    }
                }
                errors.push(detail);
                if (badge) {
                    badge.className = 'badge badge-danger';
                    badge.textContent = cLabel;
                }
            } else if (badge) {
                badge.className = 'badge badge-success';
                badge.textContent = 'Rest Compliant';
            }
        }));

        if (errors.length) {
            banner.style.display = 'block';
            banner.textContent = errors.join(' | ');
            saveBtn.disabled = true;
        } else {
            banner.style.display = 'none';
            banner.textContent = '';
            saveBtn.disabled = false;
        }
    }

    function openPb009Modal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentPb009ReservationId = r.id;

        document.getElementById('driverModalBookingId').textContent = r.displayId;
        document.getElementById('driverModalClientRoute').textContent = r.client + ' — ' + r.route;
        document.getElementById('driverModalScheduleWindow').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('driverDispatchNotesInput').value = r.dispatchNotes || '';

        const container = document.getElementById('pb009SlotsContainer');
        container.textContent = '';

        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
        activeSlots.forEach((slot) => {
            const card = el('div', 'allocation-slot-card');

            const head = el('div', '');
            head.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;gap:0.5rem;';
            const vInfo = slot.vehiclePlate !== 'Unassigned'
                ? slot.vehiclePlate + ' (' + slot.vehicleModel + ')'
                : 'No Fleet Unit Assigned Yet';
            const title = el('div', '', slot.slotLabel + ' — ' + vInfo);
            title.style.cssText = 'font-size:0.8125rem;font-weight:600;color:#1E293B;';
            const statusPill = el('span', 'badge badge-neutral', 'Checking...');
            statusPill.setAttribute('data-driver-status', slot.id);
            head.appendChild(title);
            head.appendChild(statusPill);

            const select = el('select');
            select.setAttribute('data-slot-id', slot.id);
            select.setAttribute('data-slot-number', String(slot.slotNumber));
            select.style.width = '100%';

            const blank = el('option', '', '-- Select Licensed Pilot --');
            blank.value = '';
            select.appendChild(blank);

            allDrivers.forEach((d) => {
                if (d.duty_status === 'off_duty') return;
                const opt = el('option', '', d.name + ' — License ' + d.license + ' (' + window.RoverFormat.formatLabel(d.duty_status) + ')');
                opt.value = d.id;
                if (slot.driverId && slot.driverId === d.id) opt.selected = true;
                select.appendChild(opt);
            });

            select.addEventListener('change', () => {
                validatePb009Slots();
            });

            card.appendChild(head);
            card.appendChild(select);
            container.appendChild(card);
        });

        document.getElementById('driverAssignmentModal').style.display = 'flex';
        validatePb009Slots();
    }

    async function handleConfirmPb009() {
        const r = allReservations.find((x) => x.id === currentPb009ReservationId);
        if (!r) return;

        const container = document.getElementById('pb009SlotsContainer');
        const selects = Array.from(container.querySelectorAll('select[data-slot-id]'));
        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');

        const slotAssignments = selects.map((sel) => {
            const slotId = sel.getAttribute('data-slot-id');
            const existing = activeSlots.find((s) => s.id === slotId);
            return {
                allocationId: slotId,
                vehicleId: existing ? (existing.vehicleId || null) : null,
                driverId: sel.value || null
            };
        });

        const dispatchNotes = document.getElementById('driverDispatchNotesInput').value.trim();
        const saveBtn = document.getElementById('confirmDriverAssignBtn');
        saveBtn.disabled = true;
        saveBtn.textContent = 'Confirming...';

        try {
            await window.RoverDB.assignAllocations({
                reservationId: r.id,
                slotAssignments,
                dispatchNotes,
                confirmGatePass: false
            });
            document.getElementById('driverAssignmentModal').style.display = 'none';
            showToast('Pilot shift roster staged for Admin gate clearance on ' + r.displayId + '.');
            await loadDataset();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Failed to save driver shift assignments.'), true);
        } finally {
            saveBtn.disabled = false;
            saveBtn.textContent = 'Confirm Pilot Assignments';
        }
    }

    // =========================================================================
    // MANUAL MULTI-UNIT DISPATCH MODAL
    // =========================================================================
    function populateManualClientSelect() {
        const sel = document.getElementById('manualClientSelect');
        if (!sel) return;
        sel.textContent = '';
        allClients.forEach((c) => {
            const org = c.company_name || c.full_name || c.email || 'Corporate Client';
            const contact = c.full_name || c.email || '';
            const opt = el('option', '', contact && contact !== org ? (org + ' (' + contact + ')') : org);
            opt.value = c.id;
            sel.appendChild(opt);
        });
    }

    function renderManualVehicleRows() {
        const container = document.getElementById('manualVehicleRowsContainer');
        if (!container) return;
        container.textContent = '';

        manualRowsState.forEach((row, index) => {
            const line = el('div', 'vehicle-line-row');
            line.style.cssText = 'display:grid;grid-template-columns:1fr 1fr auto;gap:0.5rem;align-items:center;';

            const vSel = el('select');
            const vBlank = el('option', '', '-- Select Vehicle --');
            vBlank.value = '';
            vSel.appendChild(vBlank);
            allVehicles.forEach((v) => {
                if (v.condition_status === 'maintenance' || v.condition_status === 'damaged') return;
                const opt = el('option', '', v.plate + ' — ' + v.model + ' (' + v.capacity + ' Seats)');
                opt.value = v.id;
                if (row.vehicleId === v.id) opt.selected = true;
                vSel.appendChild(opt);
            });
            vSel.addEventListener('change', () => {
                manualRowsState[index].vehicleId = vSel.value;
            });

            const dSel = el('select');
            const dBlank = el('option', '', '-- Select Pilot --');
            dBlank.value = '';
            dSel.appendChild(dBlank);
            allDrivers.forEach((d) => {
                if (d.duty_status === 'off_duty') return;
                const opt = el('option', '', d.name + ' (' + window.RoverFormat.formatLabel(d.duty_status) + ')');
                opt.value = d.id;
                if (row.driverId === d.id) opt.selected = true;
                dSel.appendChild(opt);
            });
            dSel.addEventListener('change', () => {
                manualRowsState[index].driverId = dSel.value;
            });

            const removeBtn = el('button', 'btn btn-danger-outline btn-sm', 'Remove');
            removeBtn.type = 'button';
            removeBtn.disabled = manualRowsState.length <= 1;
            removeBtn.addEventListener('click', () => {
                if (manualRowsState.length > 1) {
                    manualRowsState.splice(index, 1);
                    renderManualVehicleRows();
                }
            });

            line.appendChild(vSel);
            line.appendChild(dSel);
            line.appendChild(removeBtn);
            container.appendChild(line);
        });
    }

    function openManualDispatchModal() {
        populateManualClientSelect();
        const now = new Date(Date.now() + 2 * 3600000);
        const end = new Date(now.getTime() + 6 * 3600000);
        const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

        document.getElementById('manualStartInput').value = toLocalInput(now);
        document.getElementById('manualEndInput').value = toLocalInput(end);
        document.getElementById('manualOriginInput').value = '';
        document.getElementById('manualDestinationInput').value = '';
        document.getElementById('manualPaxInput').value = '12';
        document.getElementById('manualDispatchNotes').value = '';
        const alertBanner = document.getElementById('manualDispatchAlertBanner');
        alertBanner.style.display = 'none';
        alertBanner.textContent = '';

        manualRowsState = [{ vehicleId: '', driverId: '' }];
        renderManualVehicleRows();
        document.getElementById('manualDispatchModal').style.display = 'flex';
    }

    async function handleManualDispatchSubmit() {
        const banner = document.getElementById('manualDispatchAlertBanner');
        const showErr = (msg) => {
            banner.style.display = 'block';
            banner.textContent = msg;
        };

        const origin = document.getElementById('manualOriginInput').value.trim();
        const destination = document.getElementById('manualDestinationInput').value.trim();
        const startRaw = document.getElementById('manualStartInput').value;
        const endRaw = document.getElementById('manualEndInput').value;
        const pax = parseInt(document.getElementById('manualPaxInput').value, 10) || 1;
        const clientId = document.getElementById('manualClientSelect').value;
        const notes = document.getElementById('manualDispatchNotes').value.trim();

        if (!origin || !destination || !startRaw || !endRaw) {
            return showErr('Origin, destination, start time, and return time are required.');
        }
        const startDate = new Date(startRaw);
        const endDate = new Date(endRaw);
        if (endDate <= startDate) {
            return showErr('Return date and time must be after the departure window.');
        }
        if (manualRowsState.some((r) => !r.vehicleId || !r.driverId)) {
            return showErr('Select both a fleet vehicle and a pilot for every unit row.');
        }

        const vSet = new Set();
        const dSet = new Set();
        for (const row of manualRowsState) {
            if (vSet.has(row.vehicleId)) return showErr('Each unit row must assign a distinct vehicle.');
            if (dSet.has(row.driverId)) return showErr('Each unit row must assign a distinct pilot.');
            vSet.add(row.vehicleId);
            dSet.add(row.driverId);
        }

        const submitBtn = document.getElementById('submitManualDispatchBtn');
        submitBtn.disabled = true;
        submitBtn.textContent = 'Validating...';

        try {
            const conflicts = [];
            await Promise.all(manualRowsState.map(async (row, idx) => {
                const [vc, dc] = await Promise.all([
                    window.RoverDB.checkVehicleConflict({ vehicleId: row.vehicleId, start: startDate.toISOString(), end: endDate.toISOString(), excludeAllocationId: null }),
                    window.RoverDB.checkDriverConflict({ driverId: row.driverId, start: startDate.toISOString(), end: endDate.toISOString(), excludeAllocationId: null })
                ]);
                if (vc.hasConflict && vc.primary) {
                    conflicts.push('Row ' + (idx + 1) + ' Vehicle: ' + window.RoverFormat.formatLabel(vc.primary.conflict_type || 'direct_overlap'));
                }
                if (dc.hasConflict && dc.primary) {
                    conflicts.push('Row ' + (idx + 1) + ' Pilot: ' + window.RoverFormat.formatLabel(dc.primary.conflict_type || 'rest_period_violation'));
                }
            }));

            if (conflicts.length) {
                submitBtn.disabled = false;
                submitBtn.textContent = 'Stage Manual Dispatch';
                return showErr(conflicts.join(' | '));
            }

            await window.RoverDB.createManualDispatch({
                client_id: clientId || undefined,
                origin,
                destination,
                start_datetime: startDate.toISOString(),
                end_datetime: endDate.toISOString(),
                passengers: pax,
                rows: manualRowsState,
                dispatchNotes: notes,
                confirmGatePass: false
            });

            document.getElementById('manualDispatchModal').style.display = 'none';
            showToast('Manual dispatch order staged for Admin clearance.');
            await loadDataset();
        } catch (err) {
            showErr(window.RoverDB.sanitizeError(err, 'Unable to create manual dispatch.'));
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = 'Stage Manual Dispatch';
        }
    }

    // =========================================================================
    // CORRECTION MODAL, TRIP DETAILS & AUDIT LOG
    // =========================================================================
    function openCorrectionModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentCorrectionReservationId = r.id;
        document.getElementById('corrBookingId').textContent = r.displayId;
        document.getElementById('corrClientSummary').textContent = r.client + ' — ' + r.route + ' (' + r.unitSummary + ')';
        document.getElementById('corrReasonInput').value = r.dispatchNotes || '';
        document.getElementById('correctionRequestModal').style.display = 'flex';
    }

    async function handleConfirmCorrection() {
        const notes = document.getElementById('corrReasonInput').value.trim();
        if (!notes) {
            showToast('Provide a clear correction reason for the corporate client.', true);
            return;
        }
        const btn = document.getElementById('confirmCorrectionBtn');
        btn.disabled = true;
        btn.textContent = 'Sending...';
        try {
            await window.RoverDB.flagReservationNeedsCorrection(currentCorrectionReservationId, notes);
            document.getElementById('correctionRequestModal').style.display = 'none';
            showToast('Booking flagged for client correction.');
            await loadDataset();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Failed to flag reservation.'), true);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Send Correction Notice';
        }
    }

    function openTripDetailsModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        const gpRef = getGatePassRef(r);

        document.getElementById('tripModalBookingId').textContent = r.displayId;
        const pill = document.getElementById('tripModalStatusPill');
        pill.className = formatBadgeClass(r.statusCode);
        pill.textContent = window.RoverFormat.formatLabel(r.statusCode);

        document.getElementById('tripModalClientName').textContent = r.client;
        document.getElementById('tripModalClientContact').textContent = r.clientContact || 'Corporate Representative';
        document.getElementById('tripModalRoute').textContent = r.route;
        document.getElementById('tripModalCheckpoints').textContent = 'Primary Hub Corridor: ' + (r.origin || '--') + ' to ' + (r.destination || '--');
        document.getElementById('tripModalPax').textContent = String(r.estimatedPax || 14) + ' Capacity Seats';
        document.getElementById('tripModalVehiclePref').textContent = '(' + r.unitSummary + ')';
        document.getElementById('tripModalSchedule').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('tripModalDuration').textContent = 'Schedule Window Verified — ' + r.assignmentProgressText;

        document.getElementById('tripModalVehicleModel').textContent = r.vehicleModel || 'Awaiting Unit Assignment';
        document.getElementById('tripModalVehiclePlate').textContent = r.vehiclePlate && r.vehiclePlate !== 'Unassigned'
            ? ('Plate: ' + r.vehiclePlate + ' • ' + ((r.vehicle && r.vehicle.gpsHub) || 'Manila Port Area'))
            : 'Unassigned';
        document.getElementById('tripModalDriverName').textContent = r.driverName || 'Awaiting Pilot Assignment';
        document.getElementById('tripModalDriverLic').textContent = r.driverLicense ? ('License: ' + r.driverLicense) : 'Pending Roster';
        document.getElementById('tripModalDriverDuty').textContent = r.driverId ? 'Rest Period & Shift Schedule Cleared' : 'Pilot roster pending';

        const list = document.getElementById('tripModalAllocationsList');
        list.textContent = '';
        (r.allocations || []).forEach((slot) => {
            const item = el('div', '');
            item.style.cssText = 'padding:0.5rem 0.625rem;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;font-size:0.75rem;color:#334155;';
            const unitTxt = slot.slotLabel + ': ' + (slot.vehiclePlate !== 'Unassigned' ? slot.vehiclePlate : 'Unassigned Vehicle') + ' (' + slot.vehicleModel + ')';
            const pilotTxt = 'Pilot: ' + (slot.driverName || 'Unassigned') + ' • Status: ' + window.RoverFormat.formatLabel(slot.unitStatusCode);
            item.appendChild(el('div', '', unitTxt)).style.fontWeight = '600';
            item.appendChild(el('div', '', pilotTxt));
            list.appendChild(item);
        });

        document.getElementById('tripModalStagedBy').textContent = 'Staged by: Operations Dispatch';
        document.getElementById('tripModalGatePass').textContent = gpRef || 'Pending Clearance';
        document.getElementById('tripModalNotes').textContent = r.dispatchNotes || 'Standard corridor compliance protocol.';

        document.getElementById('tripDetailsModal').style.display = 'flex';
    }

    function openDispatchAuditModal() {
        const container = document.getElementById('dispatchAuditList');
        container.textContent = '';

        const entries = [];
        allReservations.forEach((r) => {
            const history = Array.isArray(r.statusHistory) ? r.statusHistory : [];
            if (history.length > 0) {
                history.forEach((log) => {
                    const slot = log.allocationId ? (r.allocations || []).find((a) => a.id === log.allocationId) : null;
                    entries.push({
                        timestamp: log.timestamp,
                        ref: r.displayId + (slot ? (' (' + slot.slotLabel + ')') : ''),
                        status: log.status || window.RoverFormat.formatLabel(log.rawStatus),
                        actor: log.updatedBy || 'ROVER Terminal',
                        notes: log.remarks || ''
                    });
                });
            } else {
                entries.push({
                    timestamp: r.updated_at || r.created_at,
                    ref: r.displayId,
                    status: window.RoverFormat.formatLabel(r.statusCode),
                    actor: r.client,
                    notes: r.unitSummary
                });
            }
        });

        entries.sort((a, b) => new Date(b.timestamp || 0) - new Date(a.timestamp || 0));
        if (!entries.length) {
            container.appendChild(el('div', '', 'No dispatch activity logged yet.'));
        } else {
            entries.slice(0, 25).forEach((entry) => {
                const row = el('div', 'card');
                row.style.cssText = 'padding:0.75rem 1rem;';
                const top = el('div', '');
                top.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:0.5rem;';
                top.appendChild(el('strong', '', entry.ref + ' — ' + entry.status)).style.fontSize = '0.8125rem';
                const dt = entry.timestamp ? new Date(entry.timestamp).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '--';
                top.appendChild(el('span', '', dt)).style.cssText = 'font-size:0.75rem;color:#64748B;';
                const sub = el('div', '', 'Recorded by ' + entry.actor + (entry.notes ? ' — ' + entry.notes : ''));
                sub.style.cssText = 'font-size:0.75rem;color:#475569;margin-top:4px;';
                row.appendChild(top);
                row.appendChild(sub);
                container.appendChild(row);
            });
        }
        document.getElementById('dispatchAuditModal').style.display = 'flex';
    }

    function exportDispatchCsv() {
        const rows = getFilteredReservations();
        const headers = ['Reference ID', 'Client', 'Origin', 'Destination', 'Start Time', 'End Time', 'Units Summary', 'Allocation Progress', 'Status', 'Gate Pass'];
        const csvLines = [headers.join(',')];
        rows.forEach((r) => {
            const vals = [
                r.displayId,
                r.client,
                r.origin,
                r.destination,
                r.startTime,
                r.endTime,
                r.unitSummary,
                r.assignmentProgressText,
                window.RoverFormat.formatLabel(r.statusCode),
                getGatePassRef(r) || 'Pending'
            ].map((v) => '"' + String(v || '').replace(/"/g, '""') + '"');
            csvLines.push(vals.join(','));
        });
        const blob = new Blob([csvLines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = 'rover-service-orders-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
    }

    function bindEvents() {
        document.querySelectorAll('.nav-item-upcoming').forEach((item) => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                showToast('Maintenance Logs (PB-016) module is scheduled for the next release phase.');
            });
        });

        document.querySelectorAll('#dispatchFilterTabs .filter-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#dispatchFilterTabs .filter-btn').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                activeFilter = btn.getAttribute('data-status') || 'all';
                renderTable();
            });
        });

        document.getElementById('dispatchSearchInput')?.addEventListener('input', (e) => {
            activeSearch = e.target.value || '';
            renderTable();
        });
        document.getElementById('hubSelector')?.addEventListener('change', (e) => {
            activeHub = e.target.value || 'all';
            renderTable();
        });

        document.getElementById('closeConflictModalBtn')?.addEventListener('click', () => { document.getElementById('conflictModal').style.display = 'none'; });
        document.getElementById('cancelConflictModalBtn')?.addEventListener('click', () => { document.getElementById('conflictModal').style.display = 'none'; });
        document.getElementById('confirmVehicleAssignBtn')?.addEventListener('click', handleConfirmPb008);

        document.getElementById('closeDriverModalBtn')?.addEventListener('click', () => { document.getElementById('driverAssignmentModal').style.display = 'none'; });
        document.getElementById('cancelDriverModalBtn')?.addEventListener('click', () => { document.getElementById('driverAssignmentModal').style.display = 'none'; });
        document.getElementById('confirmDriverAssignBtn')?.addEventListener('click', handleConfirmPb009);

        document.getElementById('btnManualDispatchTrigger')?.addEventListener('click', openManualDispatchModal);
        document.getElementById('btnAddVehicleRow')?.addEventListener('click', () => {
            manualRowsState.push({ vehicleId: '', driverId: '' });
            renderManualVehicleRows();
        });
        document.getElementById('closeManualModalBtn')?.addEventListener('click', () => { document.getElementById('manualDispatchModal').style.display = 'none'; });
        document.getElementById('cancelManualModalBtn')?.addEventListener('click', () => { document.getElementById('manualDispatchModal').style.display = 'none'; });
        document.getElementById('submitManualDispatchBtn')?.addEventListener('click', handleManualDispatchSubmit);

        document.getElementById('closeCorrectionModalBtn')?.addEventListener('click', () => { document.getElementById('correctionRequestModal').style.display = 'none'; });
        document.getElementById('cancelCorrectionModalBtn')?.addEventListener('click', () => { document.getElementById('correctionRequestModal').style.display = 'none'; });
        document.getElementById('confirmCorrectionBtn')?.addEventListener('click', handleConfirmCorrection);

        document.getElementById('serviceOrdersAuditLogBtn')?.addEventListener('click', openDispatchAuditModal);
        document.getElementById('closeDispatchAuditBtn')?.addEventListener('click', () => { document.getElementById('dispatchAuditModal').style.display = 'none'; });
        document.getElementById('dismissDispatchAuditBtn')?.addEventListener('click', () => { document.getElementById('dispatchAuditModal').style.display = 'none'; });

        document.getElementById('exportServiceOrdersCsvBtn')?.addEventListener('click', exportDispatchCsv);

        document.getElementById('closeTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('dismissTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('printTripManifestBtn')?.addEventListener('click', () => window.print());
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            currentSession = await window.RoverDB.requireAuth(['manager', 'admin']);
            if (!currentSession) return;

            updateLiveClock();
            setInterval(updateLiveClock, 30000);
            bindEvents();
            await loadDataset();
        } catch (err) {
            console.error('[service-orders.js] Initialization failed:', err);
            showToast(window.RoverDB.sanitizeError(err, 'Unable to load service orders.'), true);
        }
    });
})();

/**
 * js/admin-service-orders.js
 * Admin Dispatch Confirmation, Gate Pass Issuance & Executive Override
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
    let currentGatePassReservationId = null;
    let adminManualRows = [];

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

    function formatBadgeClass(statusCode, confirmedAt) {
        const code = String(statusCode || '').toLowerCase();
        if (confirmedAt || code === 'completed') return 'badge badge-success';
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

    function updateClock() {
        const elClock = document.getElementById('adminLiveDate');
        if (!elClock) return;
        elClock.textContent = new Date().toLocaleString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            hour12: true
        }) + ' PHT';
    }

    async function loadData() {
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
            full_name: currentSession.profile.full_name || currentSession.profile.email || 'Admin User',
            email: currentSession.profile.email || ''
        }];

        renderKpis();
        renderTable();
    }

    function renderKpis() {
        const active = allReservations.filter((r) => !r.archived && r.statusCode !== 'cancelled');
        const setTxt = (id, v) => {
            const node = document.getElementById(id);
            if (node) node.textContent = String(v);
        };
        setTxt('adminKpiPending', active.filter((r) => ['submitted', 'pending_dispatch', 'needs_correction'].includes(r.statusCode)).length);
        setTxt('adminKpiReady', active.filter((r) => r.statusCode === 'driver_assigned' && !r.confirmed_at).length);
        setTxt('adminKpiConfirmed', active.filter((r) => r.statusCode === 'driver_assigned' && Boolean(r.confirmed_at)).length);
        setTxt('adminKpiInTransit', active.filter((r) => r.statusCode === 'in_transit' || r.statusCode === 'en_route').length);
    }

    function getFilteredRows() {
        const query = activeSearch.trim().toLowerCase();
        return allReservations.filter((r) => {
            if (r.archived) return false;
            if (activeFilter === 'driver_assigned') {
                if (!(r.statusCode === 'driver_assigned' && !r.confirmed_at)) return false;
            } else if (activeFilter === 'confirmed') {
                if (!r.confirmed_at) return false;
            } else if (activeFilter !== 'all' && r.statusCode !== activeFilter) {
                return false;
            }
            if (activeHub !== 'all') {
                const slotHubs = (r.allocations || []).map((s) => String((s.vehicle && s.vehicle.gpsHub) || '').toLowerCase());
                const routeText = String(r.route || '').toLowerCase();
                if (!slotHubs.includes(activeHub.toLowerCase()) && !routeText.includes(activeHub.toLowerCase().replace(' hub', '').replace(' port area', ''))) {
                    return false;
                }
            }
            if (query) {
                const hay = [
                    r.displayId,
                    r.id,
                    r.client,
                    r.route,
                    r.unitSummary,
                    getGatePassRef(r) || '',
                    r.vehiclePlate,
                    r.driverName,
                    window.RoverFormat.formatLabel(r.statusCode)
                ].join(' ').toLowerCase();
                if (!hay.includes(query)) return false;
            }
            return true;
        });
    }

    function renderTable() {
        const tbody = document.getElementById('adminDispatchTableBody');
        if (!tbody) return;
        tbody.textContent = '';

        const rows = getFilteredRows();
        if (!rows.length) {
            const tr = el('tr');
            const td = el('td', '', 'No dispatch orders match the selected filter criteria.');
            td.colSpan = 6;
            td.style.cssText = 'text-align:center;padding:2rem;color:#64748B;font-size:0.875rem;';
            tr.appendChild(td);
            tbody.appendChild(tr);
            return;
        }

        rows.forEach((r) => {
            const tr = el('tr');
            const gpRef = getGatePassRef(r);

            const tdRef = el('td');
            const refEl = el('div', '', r.displayId);
            refEl.style.cssText = 'font-weight:700;color:#1E293B;font-size:0.875rem;';
            const gateEl = el('div', '', gpRef ? 'Gate Pass: ' + gpRef : 'Gate Pass Pending');
            gateEl.style.cssText = 'font-size:0.75rem;color:#64748B;margin-top:2px;';
            tdRef.appendChild(refEl);
            tdRef.appendChild(gateEl);

            const tdClient = el('td');
            const orgEl = el('div', '', r.client);
            orgEl.style.cssText = 'font-weight:600;color:#1E293B;font-size:0.875rem;';
            const routeEl = el('div', '', r.route);
            routeEl.style.cssText = 'font-size:0.8125rem;color:#475569;margin-top:2px;';
            const winEl = el('div', '', formatWindowDisplay(r.startTime, r.endTime));
            winEl.style.cssText = 'font-size:0.75rem;color:#64748B;margin-top:2px;';
            tdClient.appendChild(orgEl);
            tdClient.appendChild(routeEl);
            tdClient.appendChild(winEl);

            const tdReq = el('td');
            const sumEl = el('div', '', r.unitSummary);
            sumEl.style.cssText = 'font-weight:600;color:#1E293B;font-size:0.8125rem;';
            const progEl = el('div', '', r.assignmentProgressText || '0 / 1 Units Assigned');
            progEl.style.cssText = 'font-size:0.75rem;color:#64748B;margin-top:2px;';
            tdReq.appendChild(sumEl);
            tdReq.appendChild(progEl);

            const tdAlloc = el('td');
            const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
            if (!activeSlots.length || activeSlots.every((s) => !s.vehicleId && !s.driverId)) {
                tdAlloc.appendChild(el('span', 'badge badge-neutral', 'Unstaged'));
            } else {
                const stack = el('div', '');
                stack.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
                activeSlots.slice(0, 3).forEach((s) => {
                    const plateStr = s.vehiclePlate !== 'Unassigned' ? s.vehiclePlate : 'No Unit';
                    const line = el('div', '', 'Unit ' + s.slotNumber + ': ' + plateStr + ' — ' + (s.driverName || 'No Pilot'));
                    line.style.cssText = 'font-size:0.75rem;color:#334155;';
                    stack.appendChild(line);
                });
                if (activeSlots.length > 3) {
                    const extra = el('div', '', '+' + (activeSlots.length - 3) + ' more unit(s)');
                    extra.style.cssText = 'font-size:0.75rem;color:#64748B;';
                    stack.appendChild(extra);
                }
                tdAlloc.appendChild(stack);
            }

            const tdStatus = el('td');
            const statusText = gpRef && r.statusCode === 'driver_assigned'
                ? 'Gate Pass Cleared'
                : window.RoverFormat.formatLabel(r.statusCode);
            tdStatus.appendChild(el('span', formatBadgeClass(r.statusCode, r.confirmed_at), statusText));

            const tdActions = el('td');
            tdActions.style.textAlign = 'right';
            const btns = el('div', '');
            btns.style.cssText = 'display:inline-flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;';

            if (['driver_assigned', 'pending_dispatch', 'submitted'].includes(r.statusCode)) {
                const btnLabel = gpRef
                    ? 'Gate Pass Details'
                    : (r.statusCode === 'driver_assigned' ? 'Issue Gate Pass' : 'Review Staging');
                const btnGate = el('button', (r.statusCode === 'driver_assigned' && !gpRef) ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm', btnLabel);
                btnGate.type = 'button';
                btnGate.addEventListener('click', () => openGatePassModal(r.id));
                btns.appendChild(btnGate);
            }

            const btnManifest = el('button', 'btn btn-secondary btn-sm', 'Manifest');
            btnManifest.type = 'button';
            btnManifest.addEventListener('click', () => openTripDetailsModal(r.id));
            btns.appendChild(btnManifest);

            tdActions.appendChild(btns);

            tr.appendChild(tdRef);
            tr.appendChild(tdClient);
            tr.appendChild(tdReq);
            tr.appendChild(tdAlloc);
            tr.appendChild(tdStatus);
            tr.appendChild(tdActions);
            tbody.appendChild(tr);
        });
    }

    function openGatePassModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        currentGatePassReservationId = r.id;
        const gpRef = getGatePassRef(r);

        document.getElementById('gatePassBookingId').textContent = r.displayId;
        document.getElementById('gatePassClientRoute').textContent = r.client + ' — ' + r.route;
        document.getElementById('gatePassScheduleWindow').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('gatePassUnitsSummary').textContent = r.unitSummary;
        document.getElementById('gatePassProgressLabel').textContent = r.assignmentProgressText;
        document.getElementById('gatePassAdminNotes').value = r.dispatchNotes || '';

        const list = document.getElementById('gatePassUnitsList');
        list.textContent = '';

        const activeSlots = (r.allocations || []).filter((s) => s.unitStatusCode !== 'cancelled');
        const allSlotsReady = activeSlots.length > 0 && activeSlots.every((s) => Boolean(s.vehicleId && s.driverId));

        activeSlots.forEach((slot) => {
            const card = el('div', 'allocation-slot-card');
            card.style.cssText = 'display:flex;justify-content:space-between;align-items:center;gap:0.75rem;flex-wrap:wrap;';

            const left = el('div', '');
            const heading = el('div', '', slot.slotLabel + ' — ' + (slot.vehicleModel || slot.requestedModel));
            heading.style.cssText = 'font-size:0.875rem;font-weight:600;color:#1E293B;';
            const sub = el('div', '', 'Plate: ' + slot.vehiclePlate + ' • Pilot: ' + (slot.driverName || 'Unassigned') + (slot.driverLicense ? ' (' + slot.driverLicense + ')' : ''));
            sub.style.cssText = 'font-size:0.8125rem;color:#475569;margin-top:2px;';
            left.appendChild(heading);
            left.appendChild(sub);

            const readyBadge = el('span', slot.vehicleId && slot.driverId ? 'badge badge-success' : 'badge badge-danger', slot.vehicleId && slot.driverId ? 'Ready for Gate Clearance' : 'Incomplete Slot');
            card.appendChild(left);
            card.appendChild(readyBadge);
            list.appendChild(card);
        });

        const banner = document.getElementById('gatePassReadinessBanner');
        const confirmBtn = document.getElementById('confirmGatePassBtn');
        const rejectBtn = document.getElementById('rejectGatePassBtn');

        if (gpRef) {
            banner.style.display = 'block';
            banner.style.cssText = 'display:block;padding:0.75rem 1rem;border-radius:6px;font-size:0.8125rem;font-weight:500;background:#F0FDF4;border:1px solid #BBF7D0;color:#166534;';
            banner.textContent = 'Gate Pass ' + gpRef + ' is already confirmed and authorized for departure.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Already Confirmed';
            rejectBtn.disabled = false;
        } else if (!allSlotsReady) {
            banner.style.display = 'block';
            banner.style.cssText = 'display:block;padding:0.75rem 1rem;border-radius:6px;font-size:0.8125rem;font-weight:500;background:#FEF2F2;border:1px solid #FECACA;color:#B91C1C;';
            banner.textContent = 'Gate Pass clearance blocked: Operations Manager must stage both a fleet unit and a licensed pilot for every requested vehicle slot.';
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Confirm Dispatch & Issue Gate Pass';
            rejectBtn.disabled = false;
        } else {
            banner.style.display = 'block';
            banner.style.cssText = 'display:block;padding:0.75rem 1rem;border-radius:6px;font-size:0.8125rem;font-weight:500;background:#F0FDF4;border:1px solid #BBF7D0;color:#166534;';
            banner.textContent = 'All ' + activeSlots.length + ' fleet unit(s) and licensed pilots are conflict-checked and cleared for Gate Pass issuance.';
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirm Dispatch & Issue Gate Pass';
            rejectBtn.disabled = false;
        }

        document.getElementById('gatePassModal').style.display = 'flex';
    }

    async function handleConfirmGatePass() {
        if (!currentGatePassReservationId) return;
        const btn = document.getElementById('confirmGatePassBtn');
        btn.disabled = true;
        btn.textContent = 'Issuing Gate Pass...';
        try {
            const notes = document.getElementById('gatePassAdminNotes').value.trim();
            const updated = await window.RoverDB.confirmDispatchGatePass({
                reservationId: currentGatePassReservationId,
                dispatchNotes: notes
            });
            const gpRef = getGatePassRef(updated) || ('GP-' + updated.bareDisplayId);
            document.getElementById('gatePassModal').style.display = 'none';
            showToast('Gate Pass ' + gpRef + ' issued for ' + updated.displayId + '.');
            await loadData();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Unable to confirm gate pass.'), true);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirm Dispatch & Issue Gate Pass';
        }
    }

    async function handleRevokeStaging() {
        if (!currentGatePassReservationId) return;
        const notes = document.getElementById('gatePassAdminNotes').value.trim();
        if (!notes) {
            showToast('Enter revision instructions before returning staging to the Operations Manager.', true);
            return;
        }
        const btn = document.getElementById('rejectGatePassBtn');
        btn.disabled = true;
        try {
            await window.RoverDB.revokeDispatchStaging({
                reservationId: currentGatePassReservationId,
                dispatchNotes: notes
            });
            document.getElementById('gatePassModal').style.display = 'none';
            showToast('Dispatch staging returned to Operations Manager for revision.');
            await loadData();
        } catch (err) {
            showToast(window.RoverDB.sanitizeError(err, 'Unable to return dispatch staging.'), true);
        } finally {
            btn.disabled = false;
        }
    }

    // =========================================================================
    // EXECUTIVE MANUAL MULTI-UNIT DISPATCH
    // =========================================================================
    function populateAdminClientSelect() {
        const sel = document.getElementById('adminManualClientSelect');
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

    function renderAdminManualRows() {
        const container = document.getElementById('adminManualVehicleRows');
        if (!container) return;
        container.textContent = '';

        adminManualRows.forEach((row, index) => {
            const line = el('div', 'vehicle-line-row');
            line.style.cssText = 'display:grid;grid-template-columns:1fr 1fr auto;gap:0.5rem;align-items:center;';

            const vSel = el('select');
            const vBlank = el('option', '', '-- Select Fleet Unit --');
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
                adminManualRows[index].vehicleId = vSel.value;
            });

            const dSel = el('select');
            const dBlank = el('option', '', '-- Select Licensed Pilot --');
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
                adminManualRows[index].driverId = dSel.value;
            });

            const rem = el('button', 'btn btn-danger-outline btn-sm', 'Remove');
            rem.type = 'button';
            rem.disabled = adminManualRows.length <= 1;
            rem.addEventListener('click', () => {
                if (adminManualRows.length > 1) {
                    adminManualRows.splice(index, 1);
                    renderAdminManualRows();
                }
            });

            line.appendChild(vSel);
            line.appendChild(dSel);
            line.appendChild(rem);
            container.appendChild(line);
        });
    }

    function openAdminManualModal() {
        populateAdminClientSelect();
        const now = new Date(Date.now() + 2 * 3600000);
        const end = new Date(now.getTime() + 6 * 3600000);
        const toLocalInput = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);

        document.getElementById('adminManualStartInput').value = toLocalInput(now);
        document.getElementById('adminManualEndInput').value = toLocalInput(end);
        document.getElementById('adminManualOriginInput').value = '';
        document.getElementById('adminManualDestinationInput').value = '';
        document.getElementById('adminManualPaxInput').value = '12';
        document.getElementById('adminManualNotes').value = '';
        const alertBanner = document.getElementById('adminManualAlertBanner');
        alertBanner.style.display = 'none';
        alertBanner.textContent = '';

        adminManualRows = [{ vehicleId: '', driverId: '' }];
        renderAdminManualRows();
        document.getElementById('adminManualDispatchModal').style.display = 'flex';
    }

    async function handleAdminManualSubmit() {
        const banner = document.getElementById('adminManualAlertBanner');
        const showErr = (msg) => {
            banner.style.display = 'block';
            banner.textContent = msg;
        };

        const clientId = document.getElementById('adminManualClientSelect').value;
        const origin = document.getElementById('adminManualOriginInput').value.trim();
        const destination = document.getElementById('adminManualDestinationInput').value.trim();
        const startRaw = document.getElementById('adminManualStartInput').value;
        const endRaw = document.getElementById('adminManualEndInput').value;
        const pax = parseInt(document.getElementById('adminManualPaxInput').value, 10) || 1;
        const notes = document.getElementById('adminManualNotes').value.trim();

        if (!origin || !destination || !startRaw || !endRaw) {
            return showErr('Origin, destination, departure time, and return time are required.');
        }
        const startDate = new Date(startRaw);
        const endDate = new Date(endRaw);
        if (endDate <= startDate) {
            return showErr('Return window must be after the departure window.');
        }
        if (adminManualRows.some((r) => !r.vehicleId || !r.driverId)) {
            return showErr('Select both a vehicle and a pilot for every unit row.');
        }

        const vSet = new Set();
        const dSet = new Set();
        for (const r of adminManualRows) {
            if (vSet.has(r.vehicleId)) return showErr('Select a distinct vehicle per unit row.');
            if (dSet.has(r.driverId)) return showErr('Select a distinct pilot per unit row.');
            vSet.add(r.vehicleId);
            dSet.add(r.driverId);
        }

        const btn = document.getElementById('submitAdminManualBtn');
        btn.disabled = true;
        btn.textContent = 'Validating...';

        try {
            const conflicts = [];
            await Promise.all(adminManualRows.map(async (row, idx) => {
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
                btn.disabled = false;
                btn.textContent = 'Confirm & Issue Gate Pass';
                return showErr(conflicts.join(' | '));
            }

            const created = await window.RoverDB.createManualDispatch({
                client_id: clientId || undefined,
                origin,
                destination,
                start_datetime: startDate.toISOString(),
                end_datetime: endDate.toISOString(),
                passengers: pax,
                rows: adminManualRows,
                dispatchNotes: notes,
                confirmGatePass: true
            });

            document.getElementById('adminManualDispatchModal').style.display = 'none';
            showToast('Executive dispatch ' + created.displayId + ' confirmed with Gate Pass ' + (getGatePassRef(created) || ('GP-' + created.bareDisplayId)) + '.');
            await loadData();
        } catch (err) {
            showErr(window.RoverDB.sanitizeError(err, 'Unable to execute manual dispatch.'));
        } finally {
            btn.disabled = false;
            btn.textContent = 'Confirm & Issue Gate Pass';
        }
    }

    function openTripDetailsModal(reservationId) {
        const r = allReservations.find((x) => x.id === reservationId);
        if (!r) return;
        const gpRef = getGatePassRef(r);

        document.getElementById('tripModalBookingId').textContent = r.displayId;
        const pill = document.getElementById('tripModalStatusPill');
        pill.className = formatBadgeClass(r.statusCode, r.confirmed_at);
        pill.textContent = gpRef && r.statusCode === 'driver_assigned' ? 'Gate Pass Cleared' : window.RoverFormat.formatLabel(r.statusCode);

        document.getElementById('tripModalClientName').textContent = r.client;
        document.getElementById('tripModalClientContact').textContent = r.clientContact || 'Corporate Representative';
        document.getElementById('tripModalRoute').textContent = r.route;
        document.getElementById('tripModalCheckpoints').textContent = 'Primary Hub Corridor: ' + (r.origin || '--') + ' to ' + (r.destination || '--');
        document.getElementById('tripModalPax').textContent = String(r.estimatedPax || 14) + ' Capacity Seats';
        document.getElementById('tripModalVehiclePref').textContent = '(' + r.unitSummary + ')';
        document.getElementById('tripModalSchedule').textContent = formatWindowDisplay(r.startTime, r.endTime);
        document.getElementById('tripModalDuration').textContent = 'Gate Clearance Status: ' + (gpRef ? 'Confirmed' : window.RoverFormat.formatLabel(r.statusCode));

        document.getElementById('tripModalVehicleModel').textContent = r.vehicleModel || 'Awaiting Unit Assignment';
        document.getElementById('tripModalVehiclePlate').textContent = r.vehiclePlate && r.vehiclePlate !== 'Unassigned'
            ? ('Plate: ' + r.vehiclePlate + ' • ' + ((r.vehicle && r.vehicle.gpsHub) || 'Manila Port Area'))
            : 'Unassigned';
        document.getElementById('tripModalDriverName').textContent = r.driverName || 'Awaiting Pilot Assignment';
        document.getElementById('tripModalDriverLic').textContent = r.driverLicense ? ('License: ' + r.driverLicense) : 'Pending Roster';
        document.getElementById('tripModalDriverDuty').textContent = r.driverId ? 'Rest Period & Shift Audit Cleared' : 'Pilot roster pending';

        const list = document.getElementById('tripModalAllocationsList');
        list.textContent = '';
        (r.allocations || []).forEach((slot) => {
            const card = el('div', '');
            card.style.cssText = 'padding:0.5rem 0.625rem;background:#F8FAFC;border:1px solid #E2E8F0;border-radius:6px;font-size:0.75rem;color:#334155;';
            card.appendChild(el('div', '', slot.slotLabel + ': ' + (slot.vehiclePlate !== 'Unassigned' ? slot.vehiclePlate : 'Unassigned') + ' (' + slot.vehicleModel + ')')).style.fontWeight = '600';
            card.appendChild(el('div', '', 'Pilot: ' + (slot.driverName || 'Unassigned') + ' • Status: ' + window.RoverFormat.formatLabel(slot.unitStatusCode)));
            list.appendChild(card);
        });

        document.getElementById('tripModalStagedBy').textContent = 'Staged by: Operations Dispatch';
        document.getElementById('tripModalGatePass').textContent = gpRef || 'Pending Clearance';
        document.getElementById('tripModalNotes').textContent = r.dispatchNotes || 'Standard corridor compliance protocol.';

        document.getElementById('tripDetailsModal').style.display = 'flex';
    }

    function exportAdminCsv() {
        const rows = getFilteredRows();
        const headers = ['Booking ID', 'Gate Pass', 'Client', 'Route', 'Units Summary', 'Progress', 'Status'];
        const lines = [headers.join(',')];
        rows.forEach((r) => {
            const gpRef = getGatePassRef(r);
            const vals = [
                r.displayId,
                gpRef || 'Pending',
                r.client,
                r.route,
                r.unitSummary,
                r.assignmentProgressText,
                gpRef && r.statusCode === 'driver_assigned' ? 'Gate Pass Cleared' : window.RoverFormat.formatLabel(r.statusCode)
            ].map((v) => '"' + String(v || '').replace(/"/g, '""') + '"');
            lines.push(vals.join(','));
        });
        const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = 'rover-admin-dispatch-' + new Date().toISOString().slice(0, 10) + '.csv';
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
        URL.revokeObjectURL(url);
    }

    function bindEvents() {
        document.querySelectorAll('.nav-item-upcoming').forEach((item) => {
            item.addEventListener('click', (e) => {
                e.preventDefault();
                showToast('Financial Reports (PB-015) module is scheduled for the next release phase.');
            });
        });

        document.querySelectorAll('#adminFilterTabs .filter-btn').forEach((btn) => {
            btn.addEventListener('click', () => {
                document.querySelectorAll('#adminFilterTabs .filter-btn').forEach((b) => b.classList.remove('active'));
                btn.classList.add('active');
                activeFilter = btn.getAttribute('data-status') || 'all';
                renderTable();
            });
        });

        document.getElementById('adminDispatchSearch')?.addEventListener('input', (e) => {
            activeSearch = e.target.value || '';
            renderTable();
        });
        document.getElementById('adminHubFilter')?.addEventListener('change', (e) => {
            activeHub = e.target.value || 'all';
            renderTable();
        });

        document.getElementById('closeGatePassModalBtn')?.addEventListener('click', () => { document.getElementById('gatePassModal').style.display = 'none'; });
        document.getElementById('confirmGatePassBtn')?.addEventListener('click', handleConfirmGatePass);
        document.getElementById('rejectGatePassBtn')?.addEventListener('click', handleRevokeStaging);
        document.getElementById('printGatePassBtn')?.addEventListener('click', () => window.print());

        document.getElementById('openAdminManualDispatchBtn')?.addEventListener('click', openAdminManualModal);
        document.getElementById('btnAddAdminVehicleRow')?.addEventListener('click', () => {
            adminManualRows.push({ vehicleId: '', driverId: '' });
            renderAdminManualRows();
        });
        document.getElementById('closeAdminManualBtn')?.addEventListener('click', () => { document.getElementById('adminManualDispatchModal').style.display = 'none'; });
        document.getElementById('cancelAdminManualBtn')?.addEventListener('click', () => { document.getElementById('adminManualDispatchModal').style.display = 'none'; });
        document.getElementById('submitAdminManualBtn')?.addEventListener('click', handleAdminManualSubmit);

        document.getElementById('adminExportCsvBtn')?.addEventListener('click', exportAdminCsv);

        document.getElementById('closeTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('dismissTripDetailsModalBtn')?.addEventListener('click', () => { document.getElementById('tripDetailsModal').style.display = 'none'; });
        document.getElementById('printTripManifestBtn')?.addEventListener('click', () => window.print());
    }

    document.addEventListener('DOMContentLoaded', async () => {
        try {
            currentSession = await window.RoverDB.requireAuth(['admin']);
            if (!currentSession) return;

            updateClock();
            setInterval(updateClock, 30000);
            bindEvents();
            await loadData();
        } catch (err) {
            console.error('[admin-service-orders.js] Init error:', err);
            showToast(window.RoverDB.sanitizeError(err, 'Failed to load dispatch confirmation console.'), true);
        }
    });
})();

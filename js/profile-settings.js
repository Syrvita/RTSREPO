/**
 * ROVER FLEET SYSTEMS - SHARED ROLE-AWARE ACCOUNT & PROFILE SETTINGS (js/profile-settings.js)
 * Zero-Trust RPC Profile Updates (public.update_my_profile) + Storage Avatars + Auth Password Update
 */
(function (window) {
    'use strict';

    var MAX_AVATAR_BYTES = 2 * 1024 * 1024;
    var ALLOWED_AVATAR_MIMES = ['image/jpeg', 'image/png', 'image/webp'];

    function evaluatePasswordRules(val) {
        var s = String(val || '');
        var length = s.length >= 8;
        var upper = /[A-Z]/.test(s);
        var lower = /[a-z]/.test(s);
        var number = /[0-9]/.test(s);
        var special = /[!@#$%^&*()_+\-=\[\]{}|;:'",.<>\/?]/.test(s);
        var metCount = [length, upper, lower, number, special].filter(Boolean).length;
        return {
            length: length,
            upper: upper,
            lower: lower,
            number: number,
            special: special,
            metCount: metCount,
            allMet: metCount === 5
        };
    }

    function validateAvatarFile(file) {
        if (!file) throw new Error('Select an image file to upload.');
        var mime = String(file.type || '').trim().toLowerCase();
        var name = String(file.name || '').trim().toLowerCase();
        var canonicalMime = null;
        if (mime) {
            if (ALLOWED_AVATAR_MIMES.indexOf(mime) === -1) {
                throw new Error('Only JPG, PNG, or WEBP profile photos are allowed.');
            }
            canonicalMime = mime;
        } else if (/\.jpe?g$/.test(name)) {
            canonicalMime = 'image/jpeg';
        } else if (/\.png$/.test(name)) {
            canonicalMime = 'image/png';
        } else if (/\.webp$/.test(name)) {
            canonicalMime = 'image/webp';
        } else {
            throw new Error('Only JPG, PNG, or WEBP profile photos are allowed.');
        }
        if (Number(file.size || 0) > MAX_AVATAR_BYTES) {
            throw new Error('Profile photo must not exceed 2 MB.');
        }
        var ext = canonicalMime === 'image/jpeg' ? 'jpg' : (canonicalMime === 'image/webp' ? 'webp' : 'png');
        return { ext: ext, contentType: canonicalMime };
    }

    function computeInitials(nameOrEmail) {
        var text = String(nameOrEmail || 'RO').trim();
        var parts = text.split(/\s+/).filter(function (p) { return p.length > 0 && p !== '\u2022'; });
        if (parts.length > 1) {
            return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
        }
        return text.substring(0, 2).toUpperCase();
    }

    function formatLabelSafe(val) {
        if (window.RoverFormat && typeof window.RoverFormat.formatLabel === 'function') {
            return window.RoverFormat.formatLabel(val);
        }
        return String(val || '').replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
    }

    function createCheckSvg() {
        var svgNs = 'http://www.w3.org/2000/svg';
        var svg = document.createElementNS(svgNs, 'svg');
        svg.setAttribute('width', '10');
        svg.setAttribute('height', '10');
        svg.setAttribute('viewBox', '0 0 24 24');
        svg.setAttribute('fill', 'none');
        svg.setAttribute('stroke', 'currentColor');
        svg.setAttribute('stroke-width', '3');
        svg.setAttribute('stroke-linecap', 'round');
        svg.setAttribute('stroke-linejoin', 'round');
        var poly = document.createElementNS(svgNs, 'polyline');
        poly.setAttribute('points', '20 6 9 17 4 12');
        svg.appendChild(poly);
        return svg;
    }

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text !== undefined && text !== null) node.textContent = String(text);
        return node;
    }

    var state = {
        initialized: false,
        profile: null,
        driver: null,
        pendingAvatarFile: null,
        previewObjectUrl: null,
        activeTab: 'profile',
        refs: {}
    };

    function getDbClient() {
        if (!window.supabaseClient) {
            throw new Error('Authentication service is unavailable. Reload the page and sign in again.');
        }
        return window.supabaseClient;
    }

    function renderAvatarContent(container, url, initials) {
        if (!container) return;
        container.textContent = '';
        var cleanUrl = url ? String(url).trim() : '';
        if (cleanUrl && (/^https?:\/\//i.test(cleanUrl) || /^blob:/i.test(cleanUrl))) {
            var img = document.createElement('img');
            img.src = cleanUrl;
            img.alt = 'User Avatar';
            img.addEventListener('error', function () {
                container.textContent = initials;
            });
            container.appendChild(img);
        } else {
            container.textContent = initials;
        }
    }

    function refreshNavbarTrigger() {
        var p = state.profile || {};
        var initials = computeInitials(p.full_name || p.email || 'RO');
        var btnAvatar = document.getElementById('topNavProfileTriggerAvatar');
        var btnName = document.getElementById('topNavProfileTriggerName');
        if (btnAvatar) renderAvatarContent(btnAvatar, p.avatar_url, initials);
        if (btnName) btnName.textContent = p.full_name || p.email || 'Account';
    }

    function wireTopNavTrigger() {
        var topRight = document.querySelector('.top-nav-right');
        var existingAvatar = document.getElementById('topNavAvatar');
        var p = state.profile || {};
        var initials = computeInitials(p.full_name || p.email || 'RO');

        if (existingAvatar) {
            existingAvatar.classList.add('rover-avatar-clickable');
            existingAvatar.setAttribute('role', 'button');
            existingAvatar.setAttribute('tabindex', '0');
            existingAvatar.setAttribute('title', 'Account & Profile Settings');
            existingAvatar.setAttribute('aria-label', 'Open Account & Profile Settings');
            if (!existingAvatar.dataset || !existingAvatar.dataset.roverProfileBound) {
                if (existingAvatar.dataset) existingAvatar.dataset.roverProfileBound = 'true';
                existingAvatar.addEventListener('click', function () { openModal(); });
                existingAvatar.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openModal();
                    }
                });
            }
            return;
        }

        var driverChip = document.querySelector('.driver-identity-chip');
        if (driverChip) {
            if (!driverChip.dataset || !driverChip.dataset.roverProfileBound) {
                if (driverChip.dataset) driverChip.dataset.roverProfileBound = 'true';
                driverChip.style.cursor = 'pointer';
                driverChip.setAttribute('role', 'button');
                driverChip.setAttribute('tabindex', '0');
                driverChip.setAttribute('title', 'Open Account & Profile Settings');
                driverChip.addEventListener('click', function () { openModal(); });
                driverChip.addEventListener('keydown', function (e) {
                    if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        openModal();
                    }
                });
            }
            return;
        }

        if (topRight && !document.getElementById('topNavProfileTrigger')) {
            var btn = document.createElement('button');
            btn.type = 'button';
            btn.id = 'topNavProfileTrigger';
            btn.className = 'rover-profile-trigger';
            btn.setAttribute('title', 'Account & Profile Settings');
            btn.setAttribute('aria-label', 'Open Account & Profile Settings');

            var avatarWrap = el('span', 'rover-profile-trigger-avatar');
            avatarWrap.id = 'topNavProfileTriggerAvatar';
            renderAvatarContent(avatarWrap, p.avatar_url, initials);

            var nameSpan = el('span', 'rover-profile-trigger-name', p.full_name || p.email || 'Profile');
            nameSpan.id = 'topNavProfileTriggerName';

            btn.appendChild(avatarWrap);
            btn.appendChild(nameSpan);
            btn.addEventListener('click', function () { openModal(); });
            topRight.appendChild(btn);
        }
    }

    function setAlert(elNode, type, message) {
        if (!elNode) return;
        elNode.className = 'profile-inline-alert';
        if (!message) {
            elNode.textContent = '';
            return;
        }
        elNode.textContent = message;
        elNode.classList.add(type === 'success' ? 'is-success' : 'is-error');
    }

    function switchTab(tabName) {
        state.activeTab = tabName === 'security' ? 'security' : 'profile';
        var isSec = state.activeTab === 'security';
        var r = state.refs;

        if (r.tabProfileBtn) r.tabProfileBtn.classList.toggle('active', !isSec);
        if (r.tabSecurityBtn) r.tabSecurityBtn.classList.toggle('active', isSec);
        if (r.profilePanel) r.profilePanel.style.display = isSec ? 'none' : 'flex';
        if (r.securityPanel) r.securityPanel.style.display = isSec ? 'flex' : 'none';
        if (r.saveProfileBtn) r.saveProfileBtn.style.display = isSec ? 'none' : 'inline-flex';
        if (r.savePasswordBtn) r.savePasswordBtn.style.display = isSec ? 'inline-flex' : 'none';
    }

    function updatePasswordUi() {
        var r = state.refs;
        var val = r.newPwInput ? r.newPwInput.value : '';
        var confirmVal = r.confirmPwInput ? r.confirmPwInput.value : '';
        var rules = evaluatePasswordRules(val);

        [
            { node: r.ruleLength, met: rules.length },
            { node: r.ruleUpper, met: rules.upper },
            { node: r.ruleLower, met: rules.lower },
            { node: r.ruleNumber, met: rules.number },
            { node: r.ruleSpecial, met: rules.special }
        ].forEach(function (item) {
            if (item.node) item.node.classList.toggle('is-met', item.met);
        });

        var tone = rules.metCount === 5
            ? 'strength-strong'
            : rules.metCount >= 3
            ? 'strength-medium'
            : rules.metCount >= 1
            ? 'strength-weak'
            : '';

        if (Array.isArray(r.pwBars)) {
            r.pwBars.forEach(function (bar, idx) {
                bar.className = 'profile-pw-bar';
                if (tone && idx < rules.metCount) bar.classList.add(tone);
            });
        }

        if (r.pwMatchHint) {
            if (!confirmVal && !val) {
                r.pwMatchHint.textContent = 'Enter matching password to update credentials.';
                r.pwMatchHint.style.color = '#64748B';
            } else if (!confirmVal) {
                r.pwMatchHint.textContent = 'Re-enter new password to confirm.';
                r.pwMatchHint.style.color = '#64748B';
            } else if (val === confirmVal) {
                r.pwMatchHint.textContent = 'Passwords match';
                r.pwMatchHint.style.color = '#15803D';
            } else {
                r.pwMatchHint.textContent = 'Passwords do not match';
                r.pwMatchHint.style.color = '#DC2626';
            }
        }
    }

    function populateRoleSpecificFields() {
        var r = state.refs;
        if (!r.roleFieldsWrap) return;
        r.roleFieldsWrap.textContent = '';
        r.costCenterInput = null;
        r.deptInput = null;
        r.emergNameInput = null;
        r.emergPhoneInput = null;

        var p = state.profile || {};
        var drv = state.driver || null;
        var role = String(p.role || 'client').toLowerCase();

        if (role === 'client') {
            var gridC = el('div', 'profile-grid-2');

            var compCol = el('div', 'profile-field');
            var compLbl = el('label', 'modal-label', 'Company Name (KYC Verified)');
            var compInput = document.createElement('input');
            compInput.type = 'text';
            compInput.className = 'modal-input profile-readonly-input';
            compInput.value = p.company_name || 'Verified Corporate Partner';
            compInput.disabled = true;
            compCol.appendChild(compLbl);
            compCol.appendChild(compInput);

            var ccCol = el('div', 'profile-field');
            var ccLbl = el('label', 'modal-label', 'Default Department / Cost Center (Optional)');
            ccLbl.setAttribute('for', 'profileCostCenterInput');
            var ccInput = document.createElement('input');
            ccInput.type = 'text';
            ccInput.id = 'profileCostCenterInput';
            ccInput.className = 'modal-input';
            ccInput.placeholder = 'e.g. Corporate Logistics / OPS-2026';
            ccInput.value = p.default_cost_center || p.department || '';
            ccCol.appendChild(ccLbl);
            ccCol.appendChild(ccInput);

            gridC.appendChild(compCol);
            gridC.appendChild(ccCol);
            r.roleFieldsWrap.appendChild(gridC);
            r.costCenterInput = ccInput;
        } else if (role === 'driver') {
            var licWrap = el('div', 'profile-field');
            var licLbl = el('label', 'modal-label', 'Driver License Number');
            var licInput = document.createElement('input');
            licInput.type = 'text';
            licInput.className = 'modal-input profile-readonly-input';
            licInput.value = (drv && (drv.license_number || drv.license)) || p.license_number || 'Pending LTO Record';
            licInput.disabled = true;
            licWrap.appendChild(licLbl);
            licWrap.appendChild(licInput);
            r.roleFieldsWrap.appendChild(licWrap);

            var gridD = el('div', 'profile-grid-2');
            var emNameCol = el('div', 'profile-field');
            var emNameLbl = el('label', 'modal-label', 'Emergency Contact Name');
            emNameLbl.setAttribute('for', 'profileEmergencyNameInput');
            var emNameIn = document.createElement('input');
            emNameIn.type = 'text';
            emNameIn.id = 'profileEmergencyNameInput';
            emNameIn.className = 'modal-input';
            emNameIn.placeholder = 'Full name of emergency contact';
            emNameIn.value = p.emergency_contact_name || '';
            emNameCol.appendChild(emNameLbl);
            emNameCol.appendChild(emNameIn);

            var emPhoneCol = el('div', 'profile-field');
            var emPhoneLbl = el('label', 'modal-label', 'Emergency Contact Number');
            emPhoneLbl.setAttribute('for', 'profileEmergencyPhoneInput');
            var emPhoneIn = document.createElement('input');
            emPhoneIn.type = 'tel';
            emPhoneIn.id = 'profileEmergencyPhoneInput';
            emPhoneIn.className = 'modal-input';
            emPhoneIn.placeholder = '+63 9XX XXX XXXX';
            emPhoneIn.value = p.emergency_contact_number || '';
            emPhoneCol.appendChild(emPhoneLbl);
            emPhoneCol.appendChild(emPhoneIn);

            gridD.appendChild(emNameCol);
            gridD.appendChild(emPhoneCol);
            r.roleFieldsWrap.appendChild(gridD);
            r.emergNameInput = emNameIn;
            r.emergPhoneInput = emPhoneIn;
        } else {
            var deptWrap = el('div', 'profile-field');
            var deptLbl = el('label', 'modal-label', 'Department / Operations Unit');
            deptLbl.setAttribute('for', 'profileDepartmentInput');
            var deptIn = document.createElement('input');
            deptIn.type = 'text';
            deptIn.id = 'profileDepartmentInput';
            deptIn.className = 'modal-input';
            deptIn.placeholder = role === 'admin' ? 'e.g. Executive Fleet Compliance' : 'e.g. Luzon Dispatch Operations';
            deptIn.value = p.department || '';
            deptWrap.appendChild(deptLbl);
            deptWrap.appendChild(deptIn);
            r.roleFieldsWrap.appendChild(deptWrap);
            r.deptInput = deptIn;
        }
    }

    function hydrateModalFields() {
        var p = state.profile || {};
        var r = state.refs;
        state.pendingAvatarFile = null;
        if (state.previewObjectUrl) {
            URL.revokeObjectURL(state.previewObjectUrl);
            state.previewObjectUrl = null;
        }
        if (r.avatarFileInput) r.avatarFileInput.value = '';
        if (r.avatarHint) r.avatarHint.textContent = 'JPG, PNG, or WEBP (Max 2 MB)';

        var initials = computeInitials(p.full_name || p.email || 'RO');
        renderAvatarContent(r.avatarPreview, p.avatar_url, initials);

        if (r.roleVal) r.roleVal.textContent = formatLabelSafe(p.role || 'client');
        if (r.emailVal) r.emailVal.textContent = p.email || '\u2014';
        if (r.statusVal) r.statusVal.textContent = formatLabelSafe(p.account_status || 'active');

        if (r.fullNameInput) r.fullNameInput.value = p.full_name || '';
        if (r.contactInput) r.contactInput.value = p.contact_number || '';

        populateRoleSpecificFields();

        if (r.newPwInput) r.newPwInput.value = '';
        if (r.confirmPwInput) r.confirmPwInput.value = '';
        updatePasswordUi();
        setAlert(r.profileAlert, '', '');
        setAlert(r.securityAlert, '', '');
    }

    function buildModalOnce() {
        if (document.getElementById('accountSettingsModal')) return;

        var backdrop = el('div', 'modal-overlay rover-modal-backdrop');
        backdrop.id = 'accountSettingsModal';
        backdrop.setAttribute('role', 'dialog');
        backdrop.setAttribute('aria-modal', 'true');
        backdrop.setAttribute('aria-labelledby', 'accountSettingsModalTitle');
        backdrop.style.cssText = 'display: none; position: fixed; inset: 0; background: rgba(15, 23, 42, 0.58); z-index: 3000; justify-content: center; align-items: center; padding: 20px;';

        var win = el('div', 'profile-settings-window');

        var header = el('div', 'rover-modal-header');
        var headerLeft = el('div');
        var title = el('h3', '', 'Account & Profile Settings');
        title.id = 'accountSettingsModalTitle';
        title.style.cssText = 'margin: 0; font-size: 1.125rem; font-weight: 600; color: #FFFFFF;';
        var sub = el('p', 'rover-modal-subtitle', 'Manage verified identity details, profile photo, and account password.');
        headerLeft.appendChild(title);
        headerLeft.appendChild(sub);

        var closeBtn = document.createElement('button');
        closeBtn.type = 'button';
        closeBtn.id = 'closeAccountSettingsBtn';
        closeBtn.className = 'btn-icon-close';
        closeBtn.style.color = '#FFFFFF';
        closeBtn.setAttribute('aria-label', 'Close settings modal');
        closeBtn.textContent = '\u00D7';
        header.appendChild(headerLeft);
        header.appendChild(closeBtn);

        var tabBar = el('div', 'profile-settings-tabs');
        var tabProfileBtn = el('button', 'profile-tab-btn active', 'Profile Information');
        tabProfileBtn.type = 'button';
        var tabSecurityBtn = el('button', 'profile-tab-btn', 'Security & Password');
        tabSecurityBtn.type = 'button';
        tabBar.appendChild(tabProfileBtn);
        tabBar.appendChild(tabSecurityBtn);

        var body = el('div', 'rover-modal-body');
        body.style.cssText = 'padding: 20px 24px; overflow-y: auto; max-height: calc(90vh - 185px); background: #FFFFFF;';

        // Tab 1: Profile Information
        var profilePanel = el('form');
        profilePanel.style.cssText = 'display: flex; flex-direction: column; gap: 16px;';
        profilePanel.addEventListener('submit', function (e) { e.preventDefault(); });

        var avatarRow = el('div', 'profile-avatar-row');
        var avatarPreview = el('div', 'profile-avatar-preview', 'RO');
        var avatarControls = el('div', 'profile-avatar-controls');
        var avatarTitle = el('div', 'modal-label', 'Profile Photo');
        var avatarBtnRow = el('div');
        avatarBtnRow.style.cssText = 'display: flex; align-items: center; gap: 10px; flex-wrap: wrap;';
        var avatarFileInput = document.createElement('input');
        avatarFileInput.type = 'file';
        avatarFileInput.accept = '.jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp';
        avatarFileInput.style.display = 'none';
        var uploadAvatarBtn = el('button', 'btn btn-secondary btn-sm', 'Upload Photo');
        uploadAvatarBtn.type = 'button';
        var avatarHint = el('span', 'subtext', 'JPG, PNG, or WEBP (Max 2 MB)');
        avatarBtnRow.appendChild(avatarFileInput);
        avatarBtnRow.appendChild(uploadAvatarBtn);
        avatarBtnRow.appendChild(avatarHint);
        avatarControls.appendChild(avatarTitle);
        avatarControls.appendChild(avatarBtnRow);
        avatarRow.appendChild(avatarPreview);
        avatarRow.appendChild(avatarControls);

        var idStrip = el('div', 'profile-identity-strip');
        function makeIdItem(lblText) {
            var item = el('div', 'profile-identity-item');
            var lbl = el('span', 'modal-label', lblText);
            var val = el('span', 'profile-identity-val', '\u2014');
            item.appendChild(lbl);
            item.appendChild(val);
            return { item: item, val: val };
        }
        var roleItem = makeIdItem('Account Role');
        var emailItem = makeIdItem('Email Address');
        var statusItem = makeIdItem('Account Status');
        idStrip.appendChild(roleItem.item);
        idStrip.appendChild(emailItem.item);
        idStrip.appendChild(statusItem.item);

        var sharedGrid = el('div', 'profile-grid-2');
        var nameField = el('div', 'profile-field');
        var nameLbl = el('label', 'modal-label', 'Full Name ');
        nameLbl.setAttribute('for', 'profileFullNameInput');
        var starEl = el('span', 'required-asterisk', '*');
        starEl.setAttribute('aria-hidden', 'true');
        nameLbl.appendChild(starEl);
        var fullNameInput = document.createElement('input');
        fullNameInput.type = 'text';
        fullNameInput.id = 'profileFullNameInput';
        fullNameInput.className = 'modal-input';
        fullNameInput.required = true;
        nameField.appendChild(nameLbl);
        nameField.appendChild(fullNameInput);

        var contactField = el('div', 'profile-field');
        var contactLbl = el('label', 'modal-label', 'Contact Number ');
        contactLbl.setAttribute('for', 'profileContactInput');
        var contactStarEl = el('span', 'required-asterisk', '*');
        contactStarEl.setAttribute('aria-hidden', 'true');
        contactLbl.appendChild(contactStarEl);
        var contactInput = document.createElement('input');
        contactInput.type = 'tel';
        contactInput.id = 'profileContactInput';
        contactInput.className = 'modal-input';
        contactInput.required = true;
        contactField.appendChild(contactLbl);
        contactField.appendChild(contactInput);

        sharedGrid.appendChild(nameField);
        sharedGrid.appendChild(contactField);

        var roleFieldsWrap = el('div');
        roleFieldsWrap.style.cssText = 'display: flex; flex-direction: column; gap: 14px;';

        var profileAlert = el('div', 'profile-inline-alert');

        profilePanel.appendChild(avatarRow);
        profilePanel.appendChild(idStrip);
        profilePanel.appendChild(sharedGrid);
        profilePanel.appendChild(roleFieldsWrap);
        profilePanel.appendChild(profileAlert);

        // Tab 2: Security & Password
        var securityPanel = el('form');
        securityPanel.style.cssText = 'display: none; flex-direction: column; gap: 14px;';
        securityPanel.addEventListener('submit', function (e) { e.preventDefault(); });

        var newPwField = el('div', 'profile-field');
        var newPwLbl = el('label', 'modal-label', 'New Password ');
        newPwLbl.setAttribute('for', 'profileNewPasswordInput');
        var newPwStarEl = el('span', 'required-asterisk', '*');
        newPwStarEl.setAttribute('aria-hidden', 'true');
        newPwLbl.appendChild(newPwStarEl);
        var newPwInput = document.createElement('input');
        newPwInput.type = 'password';
        newPwInput.id = 'profileNewPasswordInput';
        newPwInput.className = 'modal-input';
        newPwInput.autocomplete = 'new-password';
        newPwInput.placeholder = 'Enter new strong password';

        var meter = el('div', 'profile-pw-meter');
        var pwBars = [];
        for (var b = 0; b < 5; b++) {
            var bar = el('div', 'profile-pw-bar');
            pwBars.push(bar);
            meter.appendChild(bar);
        }

        var checklist = el('ul', 'profile-pw-checklist');
        function makeRuleRow(text) {
            var li = el('li', 'profile-pw-rule');
            var icon = el('span', 'profile-pw-check-icon');
            icon.appendChild(createCheckSvg());
            var txt = el('span', '', text);
            li.appendChild(icon);
            li.appendChild(txt);
            checklist.appendChild(li);
            return li;
        }
        var ruleLength = makeRuleRow('At least 8 characters');
        var ruleUpper = makeRuleRow('At least 1 uppercase letter (A-Z)');
        var ruleLower = makeRuleRow('At least 1 lowercase letter (a-z)');
        var ruleNumber = makeRuleRow('At least 1 number (0-9)');
        var ruleSpecial = makeRuleRow('At least 1 special character (!@#$%^&*...)');

        newPwField.appendChild(newPwLbl);
        newPwField.appendChild(newPwInput);
        newPwField.appendChild(meter);
        newPwField.appendChild(checklist);

        var confirmPwField = el('div', 'profile-field');
        var confirmPwLbl = el('label', 'modal-label', 'Confirm New Password ');
        confirmPwLbl.setAttribute('for', 'profileConfirmPasswordInput');
        var confirmPwStarEl = el('span', 'required-asterisk', '*');
        confirmPwStarEl.setAttribute('aria-hidden', 'true');
        confirmPwLbl.appendChild(confirmPwStarEl);
        var confirmPwInput = document.createElement('input');
        confirmPwInput.type = 'password';
        confirmPwInput.id = 'profileConfirmPasswordInput';
        confirmPwInput.className = 'modal-input';
        confirmPwInput.autocomplete = 'new-password';
        confirmPwInput.placeholder = 'Re-enter new password';
        var pwMatchHint = el('div', 'subtext', 'Enter matching password to update credentials.');
        confirmPwField.appendChild(confirmPwLbl);
        confirmPwField.appendChild(confirmPwInput);
        confirmPwField.appendChild(pwMatchHint);

        var securityAlert = el('div', 'profile-inline-alert');

        securityPanel.appendChild(newPwField);
        securityPanel.appendChild(confirmPwField);
        securityPanel.appendChild(securityAlert);

        body.appendChild(profilePanel);
        body.appendChild(securityPanel);

        var footer = el('div', 'rover-modal-footer');
        var cancelBtn = el('button', 'btn btn-danger-outline', 'Cancel');
        cancelBtn.type = 'button';
        var saveProfileBtn = el('button', 'btn profile-btn-save', 'Save Profile Changes');
        saveProfileBtn.type = 'button';
        var savePasswordBtn = el('button', 'btn profile-btn-save', 'Update Password');
        savePasswordBtn.type = 'button';
        savePasswordBtn.style.display = 'none';

        footer.appendChild(cancelBtn);
        footer.appendChild(saveProfileBtn);
        footer.appendChild(savePasswordBtn);

        win.appendChild(header);
        win.appendChild(tabBar);
        win.appendChild(body);
        win.appendChild(footer);
        backdrop.appendChild(win);
        document.body.appendChild(backdrop);

        state.refs = {
            backdrop: backdrop,
            closeBtn: closeBtn,
            cancelBtn: cancelBtn,
            tabProfileBtn: tabProfileBtn,
            tabSecurityBtn: tabSecurityBtn,
            profilePanel: profilePanel,
            securityPanel: securityPanel,
            avatarPreview: avatarPreview,
            avatarFileInput: avatarFileInput,
            avatarHint: avatarHint,
            roleVal: roleItem.val,
            emailVal: emailItem.val,
            statusVal: statusItem.val,
            fullNameInput: fullNameInput,
            contactInput: contactInput,
            roleFieldsWrap: roleFieldsWrap,
            profileAlert: profileAlert,
            newPwInput: newPwInput,
            confirmPwInput: confirmPwInput,
            pwBars: pwBars,
            ruleLength: ruleLength,
            ruleUpper: ruleUpper,
            ruleLower: ruleLower,
            ruleNumber: ruleNumber,
            ruleSpecial: ruleSpecial,
            pwMatchHint: pwMatchHint,
            securityAlert: securityAlert,
            saveProfileBtn: saveProfileBtn,
            savePasswordBtn: savePasswordBtn
        };

        closeBtn.addEventListener('click', closeModal);
        cancelBtn.addEventListener('click', closeModal);
        backdrop.addEventListener('click', function (e) {
            if (e.target === backdrop) closeModal();
        });
        document.addEventListener('keydown', function (e) {
            if (e.key === 'Escape' && backdrop.style.display === 'flex') closeModal();
        });

        tabProfileBtn.addEventListener('click', function () { switchTab('profile'); });
        tabSecurityBtn.addEventListener('click', function () { switchTab('security'); });

        uploadAvatarBtn.addEventListener('click', function () {
            avatarFileInput.click();
        });

        avatarFileInput.addEventListener('change', function () {
            var file = avatarFileInput.files && avatarFileInput.files[0];
            if (!file) return;
            setAlert(profileAlert, '', '');
            try {
                validateAvatarFile(file);
                state.pendingAvatarFile = file;
                if (state.previewObjectUrl) URL.revokeObjectURL(state.previewObjectUrl);
                state.previewObjectUrl = URL.createObjectURL(file);
                renderAvatarContent(avatarPreview, state.previewObjectUrl, computeInitials(fullNameInput.value));
                avatarHint.textContent = 'Ready: ' + file.name + ' (' + Math.max(1, Math.round(file.size / 1024)) + ' KB)';
            } catch (err) {
                avatarFileInput.value = '';
                state.pendingAvatarFile = null;
                setAlert(profileAlert, 'error', err.message);
            }
        });

        newPwInput.addEventListener('input', updatePasswordUi);
        confirmPwInput.addEventListener('input', updatePasswordUi);

        saveProfileBtn.addEventListener('click', handleSaveProfile);
        savePasswordBtn.addEventListener('click', handleSavePassword);
    }

    async function handleSaveProfile() {
        var r = state.refs;
        var p = state.profile || {};
        setAlert(r.profileAlert, '', '');

        var fullName = r.fullNameInput ? r.fullNameInput.value.trim() : '';
        var contactNumber = r.contactInput ? r.contactInput.value.trim() : '';

        if (fullName.length < 2) {
            setAlert(r.profileAlert, 'error', 'Full Name is required and must be at least 2 characters.');
            if (r.fullNameInput) r.fullNameInput.focus();
            return;
        }
        if (!contactNumber) {
            setAlert(r.profileAlert, 'error', 'Contact Number is required.');
            if (r.contactInput) r.contactInput.focus();
            return;
        }

        var role = String(p.role || 'client').toLowerCase();
        var deptVal = null;
        if (role === 'client' && r.costCenterInput) {
            deptVal = r.costCenterInput.value.trim() || null;
        } else if (r.deptInput) {
            deptVal = r.deptInput.value.trim() || null;
        }
        var emergName = role === 'driver' && r.emergNameInput ? (r.emergNameInput.value.trim() || null) : (p.emergency_contact_name || null);
        var emergPhone = role === 'driver' && r.emergPhoneInput ? (r.emergPhoneInput.value.trim() || null) : (p.emergency_contact_number || null);

        r.saveProfileBtn.disabled = true;
        var origLabel = r.saveProfileBtn.textContent;
        r.saveProfileBtn.textContent = 'Saving...';

        try {
            var sb = getDbClient();
            var nextAvatarUrl = p.avatar_url || null;

            if (state.pendingAvatarFile) {
                var meta = validateAvatarFile(state.pendingAvatarFile);
                var storagePath = p.id + '/avatar.' + meta.ext;
                var upRes = await sb.storage
                    .from('avatars')
                    .upload(storagePath, state.pendingAvatarFile, {
                        upsert: true,
                        contentType: meta.contentType
                    });
                if (upRes.error) {
                    throw new Error(upRes.error.message || 'Unable to upload profile photo.');
                }
                var pubRes = sb.storage.from('avatars').getPublicUrl(storagePath);
                var basePub = pubRes && pubRes.data && pubRes.data.publicUrl;
                if (basePub) {
                    nextAvatarUrl = basePub + (basePub.indexOf('?') === -1 ? '?t=' : '&t=') + Date.now();
                }
            }

            var rpcPayload = {
                p_full_name: fullName,
                p_contact_number: contactNumber,
                p_avatar_url: nextAvatarUrl,
                p_department: deptVal,
                p_emergency_contact_name: emergName,
                p_emergency_contact_number: emergPhone
            };

            var rpcRes = await sb.rpc('update_my_profile', rpcPayload);
            if (rpcRes.error) {
                throw new Error(rpcRes.error.message || 'Unable to update profile settings.');
            }

            var updatedPatch = {
                full_name: fullName,
                contact_number: contactNumber,
                avatar_url: nextAvatarUrl,
                department: deptVal,
                default_cost_center: role === 'client' ? deptVal : p.default_cost_center,
                emergency_contact_name: emergName,
                emergency_contact_number: emergPhone
            };

            if (rpcRes.data && typeof rpcRes.data === 'object' && !Array.isArray(rpcRes.data)) {
                Object.assign(updatedPatch, rpcRes.data);
            }

            Object.assign(state.profile, updatedPatch);
            if (window.RoverDB && typeof window.RoverDB.updateCachedProfile === 'function') {
                window.RoverDB.updateCachedProfile(updatedPatch);
            }
            refreshNavbarTrigger();

            state.pendingAvatarFile = null;
            if (r.avatarFileInput) r.avatarFileInput.value = '';
            if (r.avatarHint) r.avatarHint.textContent = 'JPG, PNG, or WEBP (Max 2 MB)';
            renderAvatarContent(r.avatarPreview, state.profile.avatar_url, computeInitials(state.profile.full_name || state.profile.email));
            setAlert(r.profileAlert, 'success', 'Profile information updated successfully.');
        } catch (err) {
            var safeMsg = window.RoverDB && typeof window.RoverDB.sanitizeError === 'function'
                ? window.RoverDB.sanitizeError(err, 'Unable to update profile settings.')
                : (err && err.message ? err.message : 'Unable to update profile settings.');
            setAlert(r.profileAlert, 'error', safeMsg);
        } finally {
            r.saveProfileBtn.disabled = false;
            r.saveProfileBtn.textContent = origLabel;
        }
    }

    async function handleSavePassword() {
        var r = state.refs;
        setAlert(r.securityAlert, '', '');

        var newPw = r.newPwInput ? r.newPwInput.value : '';
        var confirmPw = r.confirmPwInput ? r.confirmPwInput.value : '';
        var rules = evaluatePasswordRules(newPw);

        if (!rules.allMet) {
            setAlert(r.securityAlert, 'error', 'Password must meet all 5 security requirements before updating.');
            if (r.newPwInput) r.newPwInput.focus();
            return;
        }
        if (newPw !== confirmPw) {
            setAlert(r.securityAlert, 'error', 'Passwords do not match.');
            if (r.confirmPwInput) r.confirmPwInput.focus();
            return;
        }

        r.savePasswordBtn.disabled = true;
        var origLabel = r.savePasswordBtn.textContent;
        r.savePasswordBtn.textContent = 'Updating...';

        try {
            var sb = getDbClient();
            var res = await sb.auth.updateUser({ password: newPw });
            if (res.error) {
                throw new Error(res.error.message || 'Unable to update account password.');
            }
            if (r.newPwInput) r.newPwInput.value = '';
            if (r.confirmPwInput) r.confirmPwInput.value = '';
            updatePasswordUi();
            setAlert(r.securityAlert, 'success', 'Account password updated successfully.');
        } catch (err) {
            var safeMsg = window.RoverDB && typeof window.RoverDB.sanitizeError === 'function'
                ? window.RoverDB.sanitizeError(err, 'Unable to update account password.')
                : (err && err.message ? err.message : 'Unable to update account password.');
            setAlert(r.securityAlert, 'error', safeMsg);
        } finally {
            r.savePasswordBtn.disabled = false;
            r.savePasswordBtn.textContent = origLabel;
        }
    }

    function openModal(initialTab) {
        if (!state.profile) return;
        buildModalOnce();
        hydrateModalFields();
        switchTab(initialTab || 'profile');
        if (state.refs.backdrop) {
            state.refs.backdrop.style.display = 'flex';
        }
    }

    function closeModal() {
        if (state.refs.backdrop) {
            state.refs.backdrop.style.display = 'none';
        }
    }

    function init(profileOrCtx, driverOpt) {
        if (!profileOrCtx) return;
        var ctx = window.RoverDB && typeof window.RoverDB.getCurrentContext === 'function'
            ? window.RoverDB.getCurrentContext()
            : null;
        if (profileOrCtx.profile) {
            state.profile = Object.assign({}, profileOrCtx.profile);
            state.driver = driverOpt || profileOrCtx.driver || (ctx && ctx.driver) || null;
        } else {
            state.profile = Object.assign({}, profileOrCtx);
            state.driver = driverOpt || (ctx && ctx.driver) || null;
        }

        buildModalOnce();
        wireTopNavTrigger();
        refreshNavbarTrigger();
        state.initialized = true;
    }

    window.RoverProfileSettings = {
        init: init,
        open: openModal,
        close: closeModal,
        evaluatePasswordRules: evaluatePasswordRules,
        validateAvatarFile: validateAvatarFile
    };
})(window);

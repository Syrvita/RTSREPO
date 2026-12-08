/**
 * ROVER FLEET SYSTEMS - REGISTRATION CONTROLLER (js/register.js)
 * Scoped Multi-Page Architecture (MPA)
 * Handles Corporate Account Registration & Private KYC Onboarding
 */

document.addEventListener("DOMContentLoaded", function () {
    var step1 = document.getElementById("step1");
    var step2 = document.getElementById("step2");
    var successStep = document.getElementById("successStep");

    var btnNextStep = document.getElementById("btnNextStep");
    var btnPrevStep = document.getElementById("btnPrevStep");
    var btnSubmitReg = document.getElementById("btnSubmitReg");
    var btnCancel = document.getElementById("btnCancel");
    var btnReturnLogin = document.getElementById("btnReturnLogin");

    var kycSlots = [
        {
            dropEl: document.getElementById("kycDropSec"),
            inputEl: document.getElementById("kycFileSec"),
            statusEl: document.getElementById("kycStatusSec"),
            docType: "SEC Registration / DTI Certificate",
            file: null
        },
        {
            dropEl: document.getElementById("kycDropBir"),
            inputEl: document.getElementById("kycFileBir"),
            statusEl: document.getElementById("kycStatusBir"),
            docType: "BIR Form 2303",
            file: null
        }
    ];

    function notify(msg, type) {
        if (window.ROVER_UI && typeof window.ROVER_UI.showToast === "function") {
            window.ROVER_UI.showToast(msg, type || "info");
        }
    }

    function formatBytes(bytes) {
        if (bytes < 1024 * 1024) {
            return Math.max(1, Math.round(bytes / 1024)) + " KB";
        }
        return (bytes / (1024 * 1024)).toFixed(2) + " MB";
    }

    function attachKycSlot(slot) {
        if (!slot.dropEl || !slot.inputEl) return;

        function handleFileChoice(file) {
            if (!file) return;
            try {
                window.RoverDB.validateKycFile(file);
                slot.file = file;
                slot.dropEl.classList.add("file-selected");
                if (slot.statusEl) {
                    var cleanName = (window.RoverFormat && typeof window.RoverFormat.cleanFileName === "function")
                        ? window.RoverFormat.cleanFileName(file.name)
                        : file.name;
                    slot.statusEl.textContent = "Staged: " + cleanName + " (" + formatBytes(file.size) + ")";
                    slot.statusEl.title = cleanName;
                    slot.statusEl.style.color = "#15803D";
                    slot.statusEl.style.fontWeight = "600";
                }
            } catch (err) {
                slot.file = null;
                slot.inputEl.value = "";
                slot.dropEl.classList.remove("file-selected");
                var msg = window.RoverDB.sanitizeError(err, "Invalid KYC document selected.");
                if (slot.statusEl) {
                    slot.statusEl.textContent = msg;
                    slot.statusEl.title = "";
                    slot.statusEl.style.color = "#D32F2F";
                    slot.statusEl.style.fontWeight = "600";
                }
                notify(msg, "error");
            }
        }

        slot.dropEl.addEventListener("click", function (e) {
            if (e.target !== slot.inputEl) {
                slot.inputEl.click();
            }
        });

        slot.inputEl.addEventListener("change", function () {
            var chosen = slot.inputEl.files && slot.inputEl.files[0];
            handleFileChoice(chosen);
        });

        slot.dropEl.addEventListener("dragover", function (e) {
            e.preventDefault();
            slot.dropEl.style.borderColor = "#D32F2F";
        });

        slot.dropEl.addEventListener("dragleave", function () {
            slot.dropEl.style.borderColor = "";
        });

        slot.dropEl.addEventListener("drop", function (e) {
            e.preventDefault();
            slot.dropEl.style.borderColor = "";
            var dropped = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
            handleFileChoice(dropped);
        });
    }

    kycSlots.forEach(attachKycSlot);

    // Next Step: 1 -> 2
    if (btnNextStep) {
        btnNextStep.addEventListener("click", function () {
            var companyName = document.getElementById("regCompanyName") ? document.getElementById("regCompanyName").value.trim() : "";
            var repName = document.getElementById("regRepName") ? document.getElementById("regRepName").value.trim() : "";
            var email = document.getElementById("regEmail") ? document.getElementById("regEmail").value.trim() : "";

            if (!companyName || !repName || !email) {
                notify("Please enter your registered company name, authorized representative, and corporate email.", "error");
                return;
            }

            var hasAnyFile = kycSlots.some(function (s) { return !!s.file; });
            if (!hasAnyFile) {
                notify("Please upload at least one valid KYC document (SEC Registration / DTI or BIR Form 2303).", "error");
                return;
            }

            if (step1 && step2) {
                step1.style.display = "none";
                step2.style.display = "block";
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        });
    }

    // Previous Step: 2 -> 1
    if (btnPrevStep) {
        btnPrevStep.addEventListener("click", function () {
            if (step1 && step2) {
                step2.style.display = "none";
                step1.style.display = "block";
                window.scrollTo({ top: 0, behavior: "smooth" });
            }
        });
    }

    // Cancel Button
    if (btnCancel) {
        btnCancel.addEventListener("click", function () {
            window.location.href = "index.html";
        });
    }

    var regPwInput = document.getElementById("regPassword");
    var regPwConfirmInput = document.getElementById("regPasswordConfirm");

    function updatePasswordIndicators() {
        var val = regPwInput ? regPwInput.value : "";
        var confirmVal = regPwConfirmInput ? regPwConfirmInput.value : "";
        var bar1 = document.getElementById("pwBar1");
        var bar2 = document.getElementById("pwBar2");
        var bar3 = document.getElementById("pwBar3");
        var strengthLbl = document.getElementById("regPwStrengthLabel");
        var matchHint = document.getElementById("regPwMatchHint");

        var hasLen = val.length >= 8;
        var hasMix = /[0-9]/.test(val) && /[^A-Za-z0-9]/.test(val);
        var hasCase = /[A-Z]/.test(val) && /[a-z]/.test(val);

        var score = 0;
        if (val.length > 0) score = 1;
        if (hasLen) score = 2;
        if (hasLen && (hasMix || hasCase)) score = 3;

        if (bar1) bar1.classList.toggle("active", score >= 1);
        if (bar2) bar2.classList.toggle("active", score >= 2);
        if (bar3) bar3.classList.toggle("active", score >= 3);
        if (strengthLbl) {
            strengthLbl.textContent = score === 0 ? "Minimum 8 characters"
                : score === 1 ? "Weak (use 8+ characters)"
                : score === 2 ? "Good (add symbols/numbers)"
                : "Strong corporate password";
        }
        if (matchHint) {
            if (!confirmVal && !val) {
                matchHint.textContent = "Enter matching password to continue";
                matchHint.style.color = "#64748B";
            } else if (!confirmVal) {
                matchHint.textContent = "Re-enter password to confirm";
                matchHint.style.color = "#64748B";
            } else if (val === confirmVal && hasLen) {
                matchHint.textContent = "Passwords match and meet security policy";
                matchHint.style.color = "#15803D";
            } else if (val === confirmVal) {
                matchHint.textContent = "Passwords match (minimum 8 characters required)";
                matchHint.style.color = "#B45309";
            } else {
                matchHint.textContent = "Passwords do not match";
                matchHint.style.color = "#D32F2F";
            }
        }
    }

    if (regPwInput) regPwInput.addEventListener("input", updatePasswordIndicators);
    if (regPwConfirmInput) regPwConfirmInput.addEventListener("input", updatePasswordIndicators);

    // Submit Registration: 2 -> Success
    if (btnSubmitReg) {
        btnSubmitReg.addEventListener("click", async function () {
            var pass = document.getElementById("regPassword") ? document.getElementById("regPassword").value : "";
            var passConfirm = document.getElementById("regPasswordConfirm") ? document.getElementById("regPasswordConfirm").value : "";
            var agreement = document.getElementById("termsCheckbox");

            if (!pass || pass.length < 8) {
                notify("Please enter a valid corporate password (minimum 8 characters).", "error");
                return;
            }
            if (pass !== passConfirm) {
                notify("Password confirmation does not match. Please verify both fields.", "error");
                return;
            }
            if (agreement && !agreement.checked) {
                notify("Please accept the Terms of Service and Enterprise Master Services Agreement to proceed.", "error");
                return;
            }

            var files = kycSlots
                .filter(function (s) { return !!s.file; })
                .map(function (s) {
                    return { document_type: s.docType, file: s.file };
                });

            if (files.length === 0) {
                notify("Please attach at least one KYC compliance document.", "error");
                return;
            }

            var companyName = document.getElementById("regCompanyName") ? document.getElementById("regCompanyName").value.trim() : "";
            var repName = document.getElementById("regRepName") ? document.getElementById("regRepName").value.trim() : "";
            var email = document.getElementById("regEmail") ? document.getElementById("regEmail").value.trim() : "";
            var contactNumber = document.getElementById("regContact") ? document.getElementById("regContact").value.trim() : "";

            btnSubmitReg.disabled = true;
            var origLabel = btnSubmitReg.textContent;
            btnSubmitReg.textContent = "UPLOADING ENCRYPTED KYC...";

            try {
                var result = await window.RoverDB.signUpClient({
                    email: email,
                    password: pass,
                    full_name: repName,
                    company_name: companyName,
                    contact_number: contactNumber,
                    privacy_consent_at: new Date().toISOString(),
                    files: files
                });

                var refEl = document.getElementById("regGeneratedRefId");
                if (refEl) {
                    refEl.textContent = result.referenceId;
                }

                var statusPillEl = document.getElementById("regSuccessStatusPill");
                var msgEl = document.getElementById("regSuccessMessage");
                if (result.requiresEmailConfirmation) {
                    if (statusPillEl) statusPillEl.textContent = "PENDING ADMIN APPROVAL & EMAIL VERIFICATION";
                    if (msgEl) msgEl.textContent = "Your corporate account was registered and is Pending Admin Approval. Please verify your corporate email via the confirmation link we dispatched so Compliance can finalize KYC review.";
                } else {
                    if (statusPillEl) statusPillEl.textContent = "PENDING ADMIN APPROVAL";
                    if (msgEl) msgEl.textContent = "Your registration details and compliance documents have been securely uploaded and are Pending Admin Approval before portal login is enabled.";
                }

                if (step1) step1.style.display = "none";
                if (step2 && successStep) {
                    step2.style.display = "none";
                    successStep.style.display = "block";
                    window.scrollTo({ top: 0, behavior: "smooth" });
                }
                notify("Corporate KYC dossier " + result.referenceId + " submitted \u2014 Pending Admin Approval.", "success");
            } catch (err) {
                notify(window.RoverDB.sanitizeError(err, "Registration failed. Please verify inputs and try again."), "error");
                btnSubmitReg.disabled = false;
                btnSubmitReg.textContent = origLabel;
            }
        });
    }

    // Return to Login
    if (btnReturnLogin) {
        btnReturnLogin.addEventListener("click", function () {
            window.location.href = "index.html";
        });
    }
});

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
            var companyEl = document.getElementById("regCompanyName");
            var repEl = document.getElementById("regRepName");
            var emailEl = document.getElementById("regEmail");
            var contactEl = document.getElementById("regContact");
            var companyName = companyEl ? companyEl.value.trim() : "";
            var repName = repEl ? repEl.value.trim() : "";
            var email = emailEl ? emailEl.value.trim() : "";
            var contactNumber = contactEl ? contactEl.value.trim() : "";

            if (!companyName || !repName || !email || !contactNumber) {
                notify("Please complete all required corporate details (Company Name, Representative, Email, and Contact Number).", "error");
                if (!companyName && companyEl) companyEl.focus();
                else if (!repName && repEl) repEl.focus();
                else if (!email && emailEl) emailEl.focus();
                else if (!contactNumber && contactEl) contactEl.focus();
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

    function evaluatePasswordRules(val) {
        var s = String(val || "");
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

    function updatePasswordIndicators() {
        var val = regPwInput ? regPwInput.value : "";
        var confirmVal = regPwConfirmInput ? regPwConfirmInput.value : "";
        var rules = evaluatePasswordRules(val);

        var ruleElements = [
            { id: "pwRuleLength", met: rules.length },
            { id: "pwRuleUpper", met: rules.upper },
            { id: "pwRuleLower", met: rules.lower },
            { id: "pwRuleNumber", met: rules.number },
            { id: "pwRuleSpecial", met: rules.special }
        ];
        ruleElements.forEach(function (item) {
            var el = document.getElementById(item.id);
            if (el) el.classList.toggle("is-met", item.met);
        });

        var toneClass = rules.metCount === 5
            ? "strength-strong"
            : rules.metCount >= 3
            ? "strength-medium"
            : rules.metCount >= 1
            ? "strength-weak"
            : "";

        for (var i = 1; i <= 5; i++) {
            var bar = document.getElementById("pwBar" + i);
            if (!bar) continue;
            bar.classList.remove("strength-weak", "strength-medium", "strength-strong");
            if (toneClass && i <= rules.metCount) {
                bar.classList.add(toneClass);
            }
        }

        var strengthLbl = document.getElementById("regPwStrengthLabel");
        if (strengthLbl) {
            if (rules.allMet) {
                strengthLbl.textContent = "Strong password (5 of 5 met)";
                strengthLbl.style.color = "#15803D";
            } else {
                strengthLbl.textContent = "Password requirements (" + rules.metCount + " of 5 met)";
                strengthLbl.style.color = "#64748B";
            }
        }

        var matchHint = document.getElementById("regPwMatchHint");
        if (matchHint) {
            if (!confirmVal && !val) {
                matchHint.textContent = "Enter matching password to continue";
                matchHint.style.color = "#64748B";
                matchHint.style.fontWeight = "400";
            } else if (!confirmVal) {
                matchHint.textContent = "Re-enter password to confirm";
                matchHint.style.color = "#64748B";
                matchHint.style.fontWeight = "400";
            } else if (val === confirmVal) {
                matchHint.textContent = "Passwords match";
                matchHint.style.color = "#15803D";
                matchHint.style.fontWeight = "600";
            } else {
                matchHint.textContent = "Passwords do not match";
                matchHint.style.color = "#DC2626";
                matchHint.style.fontWeight = "600";
            }
        }
    }

    if (regPwInput) regPwInput.addEventListener("input", updatePasswordIndicators);
    if (regPwConfirmInput) regPwConfirmInput.addEventListener("input", updatePasswordIndicators);
    updatePasswordIndicators();

    // Submit Registration: 2 -> Success
    if (btnSubmitReg) {
        btnSubmitReg.addEventListener("click", async function () {
            var pass = regPwInput ? regPwInput.value : "";
            var passConfirm = regPwConfirmInput ? regPwConfirmInput.value : "";
            var agreement = document.getElementById("termsCheckbox");
            var pwRules = evaluatePasswordRules(pass);

            if (!pwRules.allMet) {
                updatePasswordIndicators();
                notify("Password must meet all 5 complexity requirements.", "error");
                if (regPwInput) regPwInput.focus();
                return;
            }
            if (pass !== passConfirm) {
                updatePasswordIndicators();
                notify("Passwords do not match. Please verify both fields.", "error");
                if (regPwConfirmInput) regPwConfirmInput.focus();
                return;
            }
            if (agreement && !agreement.checked) {
                notify("Please accept the Terms of Service and Enterprise Master Services Agreement to proceed.", "error");
                agreement.focus();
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

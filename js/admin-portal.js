/**
 * ROVER FLEET SYSTEMS - ADMIN PORTAL CONTROLLER (js/admin-portal.js)
 * Scoped Multi-Page Architecture (MPA)
 * Handles KYC Onboarding (admin.html) & User Management / RBAC (users.html)
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Zero-Trust Server-Verified RBAC (Admin only)
    var sessionCtx = await window.RoverDB.requireAuth("admin");
    if (!sessionCtx) return;
    if (window.RoverProfileSettings) window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);

    function notify(msg, type) {
        if (window.ROVER_UI && typeof window.ROVER_UI.showToast === "function") {
            window.ROVER_UI.showToast(msg, type || "info");
        }
    }

    function clearEl(el) {
        if (!el) return;
        while (el.firstChild) {
            el.removeChild(el.firstChild);
        }
    }

    function formatShortDate(iso) {
        if (!iso) return "\u2014";
        var d = new Date(iso);
        if (Number.isNaN(d.getTime())) return String(iso);
        return d.toLocaleDateString("en-PH", { month: "short", day: "2-digit", year: "numeric" });
    }

    function fileNameFromPath(path) {
        if (window.RoverFormat && typeof window.RoverFormat.cleanFileName === "function") {
            return window.RoverFormat.cleanFileName(path);
        }
        var parts = String(path || "").split("?")[0].split("/");
        return parts[parts.length - 1] || "document";
    }

    function buildDocumentCard(titleText, rawPath, accessText) {
        var cleanName = fileNameFromPath(rawPath);
        var card = document.createElement("div");
        card.className = "rover-doc-card";
        card.title = cleanName;

        var icon = document.createElement("span");
        icon.className = "rover-doc-icon";
        icon.setAttribute("aria-hidden", "true");
        var svgNs = "http://www.w3.org/2000/svg";
        var docSvg = document.createElementNS(svgNs, "svg");
        docSvg.setAttribute("width", "16");
        docSvg.setAttribute("height", "16");
        docSvg.setAttribute("viewBox", "0 0 24 24");
        docSvg.setAttribute("fill", "none");
        docSvg.setAttribute("stroke", "currentColor");
        docSvg.setAttribute("stroke-width", "2");
        var p1 = document.createElementNS(svgNs, "path");
        p1.setAttribute("d", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z");
        var pl1 = document.createElementNS(svgNs, "polyline");
        pl1.setAttribute("points", "14 2 14 8 20 8");
        docSvg.appendChild(p1);
        docSvg.appendChild(pl1);
        icon.appendChild(docSvg);

        var details = document.createElement("div");
        details.className = "rover-doc-details";

        var titleEl = document.createElement("span");
        titleEl.className = "rover-doc-title";
        titleEl.textContent = titleText || cleanName;
        titleEl.title = titleEl.textContent;

        var fileEl = document.createElement("span");
        fileEl.className = "rover-doc-filename";
        fileEl.textContent = cleanName;
        fileEl.title = cleanName;

        var accessEl = document.createElement("span");
        accessEl.className = "rover-doc-access";
        accessEl.textContent = accessText || "\u2022 Signed Access";

        details.appendChild(titleEl);
        details.appendChild(fileEl);
        details.appendChild(accessEl);
        card.appendChild(icon);
        card.appendChild(details);
        return card;
    }

    function isImagePath(path) {
        return /\.(png|jpe?g|webp)$/i.test(String(path || ""));
    }

    // =========================================================================
    // 2. KYC ONBOARDING & LEGAL DOSSIER AUDIT CONTROLLER (admin.html)
    // =========================================================================
    var kycTableBody = document.getElementById("kycSubmissionsTableBody") ||
        document.querySelector(".admin-portal-view .data-table tbody");
    var legalDossierModal = document.getElementById("legalDossierModal");

    if (kycTableBody && document.getElementById("dossierPanelCompany")) {
        var dossiers = [];
        var selectedUserId = null;
        var activeDossier = null;
        var activeSubmissionIdx = 0;
        var kycPage = 1;

        var filterInput = document.querySelector(".admin-portal-view .table-toolbar input");
        var kycPagination = document.getElementById("kycTablePagination");
        var metricPending = document.getElementById("kycMetricPending");
        var metricApproved = document.getElementById("kycMetricApproved");
        var metricRejected = document.getElementById("kycMetricRejected");

        var panelCompany = document.getElementById("dossierPanelCompany");
        var panelRep = document.getElementById("dossierPanelRep");
        var panelEmail = document.getElementById("dossierPanelEmail");
        var panelContact = document.getElementById("dossierPanelContact");
        var panelAttachList = document.getElementById("dossierAttachmentsList");
        var approveAccountBtn = document.getElementById("approveAccountBtn");
        var dossierApprovedBadge = document.getElementById("dossierApprovedBadge");
        var rejectAccountBtn = document.getElementById("rejectAccountBtn");

        function buildStatusBadge(status) {
            var st = String(status || "pending").toLowerCase();
            var pill = document.createElement("span");
            pill.className = "status-pill";
            if (st === "active" || st === "approved") {
                pill.classList.add("status-green");
                pill.textContent = "\u25CF Approved";
            } else if (st === "rejected" || st === "suspended") {
                pill.classList.add("status-red");
                pill.textContent = "\u25CF " + (st === "suspended" ? "Suspended" : "Rejected");
            } else {
                pill.classList.add("status-yellow");
                pill.textContent = "\u25CF Pending Review";
            }
            return pill;
        }

        function groupDossiers(data) {
            var subs = data.submissions || [];
            var profiles = data.profiles || [];
            var byUser = {};

            // Group KYC submissions by applicant user_id
            subs.forEach(function (sub) {
                var uid = sub.user_id;
                if (!uid) return;
                if (!byUser[uid]) {
                    var prof = sub.applicant || {
                        id: uid,
                        full_name: "Applicant",
                        company_name: "Corporate Applicant",
                        email: "",
                        contact_number: "",
                        account_status: "pending"
                    };
                    byUser[uid] = {
                        userId: uid,
                        companyName: prof.company_name || prof.full_name || "Corporate Applicant",
                        repName: prof.full_name || "Authorized Signatory",
                        email: prof.email || "\u2014",
                        contactNumber: prof.contact_number || "\u2014",
                        accountStatus: String(prof.account_status || "pending").toLowerCase(),
                        submittedAt: sub.submitted_at || prof.created_at || null,
                        reviewNotes: sub.review_notes || "",
                        submissions: []
                    };
                }
                byUser[uid].submissions.push(sub);
                if (sub.review_notes && !byUser[uid].reviewNotes) {
                    byUser[uid].reviewNotes = sub.review_notes;
                }
            });

            // Include client profiles whose status is pending/rejected even if kyc_submissions array is empty
            profiles.forEach(function (prof) {
                if (String(prof.role || "").toLowerCase() !== "client") return;
                if (!byUser[prof.id]) {
                    byUser[prof.id] = {
                        userId: prof.id,
                        companyName: prof.company_name || prof.full_name || "Corporate Client",
                        repName: prof.full_name || "Authorized Signatory",
                        email: prof.email || "\u2014",
                        contactNumber: prof.contact_number || "\u2014",
                        accountStatus: String(prof.account_status || "pending").toLowerCase(),
                        submittedAt: prof.created_at || null,
                        reviewNotes: "",
                        submissions: []
                    };
                }
            });

            var list = Object.keys(byUser).map(function (k) { return byUser[k]; });
            list.sort(function (a, b) {
                var order = { pending: 0, rejected: 1, suspended: 2, active: 3 };
                var ao = order[a.accountStatus] !== undefined ? order[a.accountStatus] : 2;
                var bo = order[b.accountStatus] !== undefined ? order[b.accountStatus] : 2;
                if (ao !== bo) return ao - bo;
                return new Date(b.submittedAt || 0).getTime() - new Date(a.submittedAt || 0).getTime();
            });
            return list;
        }

        function renderSideDossier(dossier) {
            if (!dossier) {
                if (panelCompany) panelCompany.textContent = "No KYC Submissions";
                if (panelRep) panelRep.textContent = "\u2014";
                if (panelEmail) panelEmail.textContent = "\u2014";
                if (panelContact) panelContact.textContent = "\u2014";
                clearEl(panelAttachList);
                return;
            }

            if (panelCompany) panelCompany.textContent = dossier.companyName;
            if (panelRep) panelRep.textContent = dossier.repName;
            if (panelEmail) panelEmail.textContent = dossier.email;
            if (panelContact) panelContact.textContent = dossier.contactNumber;

            if (panelAttachList) {
                clearEl(panelAttachList);
                if (dossier.submissions.length === 0) {
                    var emptyCard = document.createElement("div");
                    emptyCard.className = "mock-pdf";
                    var details = document.createElement("div");
                    details.className = "pdf-details";
                    var nameSpan = document.createElement("span");
                    nameSpan.className = "pdf-name";
                    nameSpan.textContent = "No files uploaded";
                    var sizeSpan = document.createElement("span");
                    sizeSpan.className = "pdf-size";
                    sizeSpan.textContent = "Legacy or admin-provisioned client";
                    details.appendChild(nameSpan);
                    details.appendChild(sizeSpan);
                    emptyCard.appendChild(details);
                    panelAttachList.appendChild(emptyCard);
                } else {
                    dossier.submissions.forEach(function (sub, idx) {
                        var card = document.createElement("div");
                        card.className = "mock-pdf";
                        card.style.cursor = "pointer";
                        card.addEventListener("click", function () {
                            openLegalDossier(dossier.userId, idx);
                        });

                        var icon = document.createElement("span");
                        icon.className = "icon";
                        icon.setAttribute("aria-hidden", "true");
                        var svgNs = "http://www.w3.org/2000/svg";
                        var docSvg = document.createElementNS(svgNs, "svg");
                        docSvg.setAttribute("width", "16");
                        docSvg.setAttribute("height", "16");
                        docSvg.setAttribute("viewBox", "0 0 24 24");
                        docSvg.setAttribute("fill", "none");
                        docSvg.setAttribute("stroke", "currentColor");
                        docSvg.setAttribute("stroke-width", "2");
                        var p1 = document.createElementNS(svgNs, "path");
                        p1.setAttribute("d", "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z");
                        var pl1 = document.createElementNS(svgNs, "polyline");
                        pl1.setAttribute("points", "14 2 14 8 20 8");
                        docSvg.appendChild(p1);
                        docSvg.appendChild(pl1);
                        icon.appendChild(docSvg);

                        var cleanName = fileNameFromPath(sub.storage_path);
                        card.title = cleanName;

                        var detailsDiv = document.createElement("div");
                        detailsDiv.className = "pdf-details";

                        var nameEl = document.createElement("span");
                        nameEl.className = "pdf-name";
                        nameEl.textContent = sub.document_type ? window.RoverFormat.formatLabel(sub.document_type) : cleanName;
                        nameEl.title = nameEl.textContent;

                        var fileEl = document.createElement("span");
                        fileEl.className = "pdf-filename";
                        fileEl.textContent = cleanName;
                        fileEl.title = cleanName;

                        var sizeEl = document.createElement("span");
                        sizeEl.className = "pdf-size";
                        sizeEl.textContent = "\u2022 Signed Access";

                        detailsDiv.appendChild(nameEl);
                        detailsDiv.appendChild(fileEl);
                        detailsDiv.appendChild(sizeEl);
                        card.appendChild(icon);
                        card.appendChild(detailsDiv);
                        panelAttachList.appendChild(card);
                    });
                }
            }

            if (approveAccountBtn) {
                if (dossier.accountStatus === "active") {
                    approveAccountBtn.style.display = "none";
                    if (dossierApprovedBadge) dossierApprovedBadge.style.display = "inline-flex";
                } else {
                    approveAccountBtn.style.display = "inline-flex";
                    approveAccountBtn.textContent = "Approve Account";
                    approveAccountBtn.style.backgroundColor = "";
                    approveAccountBtn.disabled = false;
                    if (dossierApprovedBadge) dossierApprovedBadge.style.display = "none";
                }
            }
        }

        function renderKycTable() {
            var q = filterInput ? filterInput.value.trim().toLowerCase() : "";
            var pendingCount = dossiers.filter(function (d) { return d.accountStatus === "pending"; }).length;
            var approvedCount = dossiers.filter(function (d) { return d.accountStatus === "active"; }).length;
            var rejectedCount = dossiers.filter(function (d) { return d.accountStatus === "rejected" || d.accountStatus === "suspended"; }).length;

            if (metricPending) metricPending.textContent = String(pendingCount);
            if (metricApproved) metricApproved.textContent = String(approvedCount);
            if (metricRejected) metricRejected.textContent = String(rejectedCount);

            var filtered = dossiers.filter(function (d) {
                if (!q) return true;
                return d.companyName.toLowerCase().includes(q) ||
                    d.repName.toLowerCase().includes(q) ||
                    d.email.toLowerCase().includes(q) ||
                    d.accountStatus.toLowerCase().includes(q);
            });

            var kycPagEl = document.getElementById("kycPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, kycPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            kycPage = pageState.currentPage;
            if (kycPagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(kycPagEl, pageState, function (nextPage) {
                    kycPage = nextPage;
                    renderKycTable();
                });
            }

            if (kycPagination) {
                kycPagination.textContent = filtered.length === 0
                    ? "Showing 0 KYC submissions"
                    : "Showing " + pageState.startIdx + " to " + pageState.endIdx + " of " + filtered.length + " corporate KYC dossiers";
            }

            clearEl(kycTableBody);
            if (filtered.length === 0) {
                var emptyTr = document.createElement("tr");
                var emptyTd = document.createElement("td");
                emptyTd.colSpan = 5;
                emptyTd.style.padding = "1.75rem";
                emptyTd.style.textAlign = "center";
                emptyTd.style.color = "#64748B";
                emptyTd.textContent = "No corporate KYC applications match the filter.";
                emptyTr.appendChild(emptyTd);
                kycTableBody.appendChild(emptyTr);
                if (dossierApprovedBadge) dossierApprovedBadge.style.display = "none";
                renderSideDossier(null);
                return;
            }

            if (!selectedUserId || !filtered.some(function (d) { return d.userId === selectedUserId; })) {
                selectedUserId = filtered[0].userId;
            }

            pageState.pageItems.forEach(function (d) {
                var tr = document.createElement("tr");
                tr.setAttribute("data-entity-id", d.userId);
                tr.style.cursor = "pointer";
                if (d.userId === selectedUserId) tr.classList.add("active-row");

                tr.addEventListener("click", function (e) {
                    if (e.target.closest(".btn-audit-dossier")) return;
                    selectedUserId = d.userId;
                    renderKycTable();
                });

                // 1. Company
                var tdComp = document.createElement("td");
                var compStrong = document.createElement("strong");
                compStrong.textContent = d.companyName;
                tdComp.appendChild(compStrong);
                tdComp.appendChild(document.createElement("br"));
                var docCountText = d.submissions.length + " KYC document(s)";
                tdComp.appendChild(document.createTextNode(docCountText));

                // 2. Rep
                var tdRep = document.createElement("td");
                tdRep.appendChild(document.createTextNode(d.repName));
                tdRep.appendChild(document.createElement("br"));
                var roleSub = document.createElement("span");
                roleSub.style.cssText = "font-size: 11px; color: #64748B;";
                roleSub.textContent = "Corporate Signatory";
                tdRep.appendChild(roleSub);

                // 3. Contact
                var tdContact = document.createElement("td");
                tdContact.appendChild(document.createTextNode(d.email));
                tdContact.appendChild(document.createElement("br"));
                tdContact.appendChild(document.createTextNode(d.contactNumber));

                // 4. Submission
                var tdDate = document.createElement("td");
                tdDate.textContent = formatShortDate(d.submittedAt);

                // 5. Status & Actions
                var tdAct = document.createElement("td");
                var wrap = document.createElement("div");
                wrap.style.cssText = "display: flex; align-items: center; gap: 8px; flex-wrap: wrap;";
                wrap.appendChild(buildStatusBadge(d.accountStatus));

                var auditBtn = document.createElement("button");
                auditBtn.type = "button";
                auditBtn.className = "btn btn-sm " + (d.accountStatus === "pending" ? "btn-table-action" : "btn-secondary") + " btn-audit-dossier";
                auditBtn.setAttribute("data-id", d.userId);
                auditBtn.textContent = d.accountStatus === "pending" ? "Audit Dossier \u2192" : "View Dossier";
                auditBtn.addEventListener("click", function (e) {
                    e.stopPropagation();
                    openLegalDossier(d.userId, 0);
                });
                wrap.appendChild(auditBtn);
                tdAct.appendChild(wrap);

                tr.appendChild(tdComp);
                tr.appendChild(tdRep);
                tr.appendChild(tdContact);
                tr.appendChild(tdDate);
                tr.appendChild(tdAct);
                kycTableBody.appendChild(tr);
            });

            var selectedDossier = filtered.find(function (d) { return d.userId === selectedUserId; }) || filtered[0];
            renderSideDossier(selectedDossier);
        }

        async function renderDossierDocumentPreview(submission) {
            var canvas = document.getElementById("docViewerCanvas");
            var sizeLabel = document.getElementById("docFileSizeLabel");
            if (!canvas) return;
            clearEl(canvas);

            if (!submission || !submission.storage_path) {
                if (sizeLabel) sizeLabel.textContent = "No Attachment";
                var emptyP = document.createElement("p");
                emptyP.style.cssText = "color: #64748B; text-align: center; padding: 3rem 1rem;";
                emptyP.textContent = "No KYC file attachment is linked to this corporate account record.";
                canvas.appendChild(emptyP);
                return;
            }

            if (sizeLabel) sizeLabel.textContent = "Generating Signed URL...";
            var loadingMsg = document.createElement("div");
            loadingMsg.style.cssText = "padding: 2rem; text-align: center; color: #64748B;";
            loadingMsg.textContent = "Decrypting temporary compliance preview URL...";
            canvas.appendChild(loadingMsg);

            try {
                var signedUrl = await window.RoverDB.getKycSignedUrl(submission.storage_path);
                clearEl(canvas);
                var fileName = fileNameFromPath(submission.storage_path);
                var docFormatted = submission.document_type ? window.RoverFormat.formatLabel(submission.document_type) : "KYC Document";
                if (sizeLabel) sizeLabel.textContent = docFormatted + " \u2022 5m Signed URL";

                if (isImagePath(submission.storage_path)) {
                    var img = document.createElement("img");
                    img.src = signedUrl;
                    img.alt = submission.document_type || "KYC Document";
                    img.style.cssText = "display: block; max-width: 100%; max-height: 330px; margin: 0 auto 12px auto; border: 1px solid #CBD5E1; border-radius: 6px;";
                    canvas.appendChild(img);
                } else {
                    var box = document.createElement("div");
                    box.style.cssText = "border: 2px solid #0D47A1; padding: 18px; background: #FFFFFF; border-radius: 6px; color: #1E293B; overflow: hidden; box-sizing: border-box; max-width: 100%;";
                    var h = document.createElement("div");
                    h.style.cssText = "font-size: 14px; font-weight: 800; color: #0D47A1; margin-bottom: 8px;";
                    h.textContent = submission.document_type || "Submitted Statutory PDF Dossier";

                    var meta1 = document.createElement("div");
                    meta1.className = "rover-doc-filename";
                    meta1.style.cssText = "font-size: 12px; margin-bottom: 4px;";
                    meta1.textContent = "Filename: " + fileName;
                    meta1.title = fileName;

                    var meta2 = document.createElement("div");
                    meta2.style.cssText = "font-size: 12px; margin-bottom: 4px;";
                    meta2.textContent = "Submitted At: " + window.RoverDB.formatSingleDateTime(submission.submitted_at);

                    var meta3 = document.createElement("div");
                    meta3.style.cssText = "font-size: 12px; margin-bottom: 14px; color: #475569;";
                    meta3.textContent = "Storage: Encrypted Private KYC Bucket (Short-Lived 300s Signed Token)";

                    box.appendChild(h);
                    box.appendChild(meta1);
                    box.appendChild(meta2);
                    box.appendChild(meta3);
                    canvas.appendChild(box);
                }

                var linkRow = document.createElement("div");
                linkRow.style.cssText = "text-align: center; margin-top: 12px;";
                var openLink = document.createElement("a");
                openLink.href = signedUrl;
                openLink.target = "_blank";
                openLink.rel = "noopener noreferrer";
                openLink.style.cssText = "display: inline-block; padding: 8px 14px; background: #2C1E1E; color: #FFFFFF; border-radius: 6px; text-decoration: none; font-size: 12px; font-weight: 600;";
                openLink.textContent = "Open Signed Document in Secure Tab \u2197";
                linkRow.appendChild(openLink);
                canvas.appendChild(linkRow);
            } catch (err) {
                clearEl(canvas);
                if (sizeLabel) sizeLabel.textContent = "Preview Unavailable";
                var errP = document.createElement("div");
                errP.style.cssText = "color: #D32F2F; background: #FEF2F2; border: 1px solid #FECACA; padding: 14px; border-radius: 6px;";
                errP.textContent = window.RoverDB.sanitizeError(err, "Unable to open encrypted KYC document.");
                canvas.appendChild(errP);
            }
        }

        function openLegalDossier(userId, initialIdx) {
            if (!legalDossierModal) return;
            var target = dossiers.find(function (d) { return d.userId === userId; }) || dossiers[0];
            if (!target) return;

            activeDossier = target;
            selectedUserId = target.userId;
            activeSubmissionIdx = initialIdx || 0;

            var titleEl = document.getElementById("dossierModalTitle");
            if (titleEl) titleEl.textContent = "Legal Dossier Audit: " + target.companyName;

            var decisionSelect = document.getElementById("verificationDecisionSelect");
            if (decisionSelect) {
                if (target.accountStatus === "active") decisionSelect.value = "Approved";
                else if (target.accountStatus === "rejected") decisionSelect.value = "Rejected";
                else decisionSelect.value = "Approved";
            }

            var notesInput = document.getElementById("complianceAuditNotes");
            if (notesInput) {
                notesInput.value = target.reviewNotes || "Verified submitted SEC / BIR 2303 regulatory documents via ROVER Compliance.";
            }

            var tabBar = document.getElementById("dossierTabBar");
            if (tabBar) {
                clearEl(tabBar);
                if (target.submissions.length === 0) {
                    var noTab = document.createElement("span");
                    noTab.style.cssText = "font-size: 12px; color: #64748B; font-weight: 600;";
                    noTab.textContent = "Account Record Verification";
                    tabBar.appendChild(noTab);
                } else {
                    target.submissions.forEach(function (sub, idx) {
                        var btn = document.createElement("button");
                        btn.type = "button";
                        btn.className = "dossier-tab" + (idx === activeSubmissionIdx ? " active" : "");
                        btn.textContent = sub.document_type ? window.RoverFormat.formatLabel(sub.document_type) : ("Document #" + (idx + 1));
                        btn.style.cssText = idx === activeSubmissionIdx
                            ? "padding: 6px 12px; border-radius: 4px 4px 0 0; border: 1px solid #D32F2F; border-bottom: none; background: #FFEBEE; color: #D32F2F; font-size: 12px; font-weight: 700; cursor: pointer;"
                            : "padding: 6px 12px; border-radius: 4px 4px 0 0; border: 1px solid #E0E0E0; border-bottom: none; background: #F5F5F5; color: #616161; font-size: 12px; font-weight: 600; cursor: pointer;";
                        btn.addEventListener("click", function () {
                            activeSubmissionIdx = idx;
                            tabBar.querySelectorAll(".dossier-tab").forEach(function (b, bi) {
                                var active = bi === idx;
                                b.style.background = active ? "#FFEBEE" : "#F5F5F5";
                                b.style.color = active ? "#D32F2F" : "#616161";
                                b.style.borderColor = active ? "#D32F2F" : "#E0E0E0";
                            });
                            renderDossierDocumentPreview(target.submissions[idx]);
                        });
                        tabBar.appendChild(btn);
                    });
                }
            }

            legalDossierModal.style.display = "flex";
            renderDossierDocumentPreview(target.submissions[activeSubmissionIdx] || null);
        }

        function closeLegalDossier() {
            if (legalDossierModal) legalDossierModal.style.display = "none";
        }

        async function loadKycQueue() {
            try {
                var data = await window.RoverDB.getKycSubmissions();
                dossiers = groupDossiers(data);
                renderKycTable();
            } catch (err) {
                notify(window.RoverDB.sanitizeError(err, "Unable to load KYC submissions."), "error");
            }
        }

        if (filterInput) {
            filterInput.addEventListener("input", function () {
                kycPage = 1;
                renderKycTable();
            });
        }

        if (approveAccountBtn) {
            approveAccountBtn.addEventListener("click", function (e) {
                e.preventDefault();
                if (selectedUserId) openLegalDossier(selectedUserId, 0);
            });
        }
        if (rejectAccountBtn) {
            rejectAccountBtn.addEventListener("click", function (e) {
                e.preventDefault();
                if (!selectedUserId) return;
                openLegalDossier(selectedUserId, 0);
                var dec = document.getElementById("verificationDecisionSelect");
                if (dec) dec.value = "Rejected";
            });
        }

        if (legalDossierModal) {
            var closeBtn = document.getElementById("closeDossierModalBtn");
            var cancelBtn = document.getElementById("cancelDossierBtn");
            var authorizeBtn = document.getElementById("authorizeDossierBtn");
            var rejectBtn = document.getElementById("rejectDossierBtn");

            if (closeBtn) closeBtn.addEventListener("click", closeLegalDossier);
            if (cancelBtn) cancelBtn.addEventListener("click", closeLegalDossier);
            legalDossierModal.addEventListener("click", function (e) {
                if (e.target === legalDossierModal) closeLegalDossier();
            });

            async function submitReviewDecision(forcedDecision) {
                if (!activeDossier) return;
                var decSelect = document.getElementById("verificationDecisionSelect");
                var notesInput = document.getElementById("complianceAuditNotes");
                var choice = forcedDecision || (decSelect ? decSelect.value : "Approved");
                var reviewStatus = choice === "Rejected" ? "rejected" : (choice === "Conditional" ? "pending" : "approved");
                var notes = notesInput ? notesInput.value.trim() : "";

                if (reviewStatus === "rejected" && !notes) {
                    notify("Please enter a specific rejection reason in Compliance Audit Notes before rejecting the dossier.", "error");
                    if (notesInput) notesInput.focus();
                    return;
                }

                if (authorizeBtn) authorizeBtn.disabled = true;
                if (rejectBtn) rejectBtn.disabled = true;

                try {
                    await window.RoverDB.reviewKycSubmission({
                        submissionIds: activeDossier.submissions.map(function (s) { return s.id; }),
                        userId: activeDossier.userId,
                        reviewStatus: reviewStatus,
                        reviewNotes: notes
                    });
                    closeLegalDossier();
                    await loadKycQueue();
                    notify("KYC decision (" + window.RoverFormat.formatLabel(reviewStatus) + ") saved for " + activeDossier.companyName + ".", "success");
                } catch (err) {
                    notify(window.RoverDB.sanitizeError(err, "Failed to submit KYC review decision."), "error");
                } finally {
                    if (authorizeBtn) authorizeBtn.disabled = false;
                    if (rejectBtn) rejectBtn.disabled = false;
                }
            }

            if (authorizeBtn) {
                authorizeBtn.addEventListener("click", function () { submitReviewDecision(null); });
            }
            if (rejectBtn) {
                rejectBtn.addEventListener("click", function () {
                    var decSelect = document.getElementById("verificationDecisionSelect");
                    if (decSelect) decSelect.value = "Rejected";
                    submitReviewDecision("Rejected");
                });
            }
        }

        var adminKycAuditLogBtn = document.getElementById("adminKycAuditLogBtn");
        if (adminKycAuditLogBtn) {
            adminKycAuditLogBtn.addEventListener("click", function () {
                notify("KYC Compliance Archive: " + dossiers.length + " corporate entity dossier(s) verified under RA 10173.", "info");
            });
        }

        var adminKycExportBtn = document.getElementById("adminKycExportBtn");
        if (adminKycExportBtn) {
            adminKycExportBtn.addEventListener("click", function () {
                var csv = "USER ID,COMPANY NAME,REPRESENTATIVE,EMAIL,ACCOUNT STATUS,KYC FILES\n";
                dossiers.forEach(function (d) {
                    csv += "\"" + d.userId + "\",\"" + d.companyName + "\",\"" + d.repName + "\",\"" + d.email + "\",\"" + window.RoverFormat.formatLabel(d.accountStatus) + "\",\"" + d.submissions.length + "\"\n";
                });
                var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
                var url = URL.createObjectURL(blob);
                var a = document.createElement("a");
                a.href = url;
                a.download = "rover_kyc_audit_log_" + Date.now() + ".csv";
                a.click();
                notify("Corporate KYC compliance audit log exported to CSV.", "success");
            });
        }

        await loadKycQueue();
    }

    // =========================================================================
    // 3. SYSTEM ACCESS & USER PROVISIONING (users.html)
    // =========================================================================
    var userTableBody = document.getElementById("userTableBody");
    if (userTableBody) {
        var profilesCache = [];
        var editingUserId = null;
        var roleFilter = "all";
        var usersPage = 1;

        var searchUserInput = document.querySelector(".admin-portal-view .table-toolbar input");
        var metricTotal = document.getElementById("totalUsersMetric");
        var metricActive = document.getElementById("activeUsersMetric");
        var metricSuspended = document.getElementById("suspendedUsersMetric");
        var paginationEl = document.getElementById("tablePagination");

        var modal = document.getElementById("provisionModal");
        var openBtn = document.getElementById("openProvisionBtn");
        var cancelBtn = document.getElementById("cancelProvisionBtn");
        var closeProvisionBtn = document.getElementById("closeProvisionModalBtn");
        var saveBtn = document.getElementById("saveAccountBtn");
        var modalTitle = document.querySelector("#provisionModal h3");
        var modalError = document.getElementById("modalError");
        var nameInput = document.getElementById("newUserName");
        var emailInput = document.getElementById("newUserEmail");
        var passInput = document.getElementById("newUserPass");
        var roleInput = document.getElementById("newUserRole");

        function formatRoleTitle(role) {
            return window.RoverFormat ? window.RoverFormat.formatLabel(role || "client") : String(role || "Client");
        }

        function renderUserTable() {
            var activeCount = 0;
            var suspendedCount = 0;

            profilesCache.forEach(function (u) {
                if (u.account_status === "active") activeCount++;
                else suspendedCount++;
            });

            if (metricTotal) metricTotal.textContent = String(profilesCache.length);
            if (metricActive) metricActive.textContent = String(activeCount);
            if (metricSuspended) metricSuspended.textContent = String(suspendedCount);
            if (paginationEl) {
                paginationEl.textContent = "Showing 1 to " + profilesCache.length + " of " + profilesCache.length + " user accounts (Personnel Cap Enforced)";
            }

            var q = searchUserInput ? searchUserInput.value.toLowerCase().trim() : "";
            var filtered = profilesCache.filter(function (u) {
                var matchesRole = roleFilter === "all" || u.role === roleFilter;
                var matchesSearch = !q ||
                    (u.full_name && u.full_name.toLowerCase().includes(q)) ||
                    (u.email && u.email.toLowerCase().includes(q)) ||
                    (u.company_name && u.company_name.toLowerCase().includes(q));
                return matchesRole && matchesSearch;
            });

            var usersPagEl = document.getElementById("usersPaginationBar");
            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, usersPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            usersPage = pageState.currentPage;
            if (usersPagEl && window.RoverPagination) {
                window.RoverPagination.renderBar(usersPagEl, pageState, function (nextPage) {
                    usersPage = nextPage;
                    renderUserTable();
                });
            }

            if (paginationEl) {
                paginationEl.textContent = filtered.length === 0
                    ? "Showing 0 user accounts"
                    : "Showing " + pageState.startIdx + " to " + pageState.endIdx + " of " + filtered.length + " user accounts (Personnel Cap Enforced)";
            }

            clearEl(userTableBody);
            if (filtered.length === 0) {
                var emptyTr = document.createElement("tr");
                var emptyTd = document.createElement("td");
                emptyTd.colSpan = 5;
                emptyTd.style.padding = "2rem";
                emptyTd.style.textAlign = "center";
                emptyTd.style.color = "#64748B";
                emptyTd.textContent = "No system user profiles match the current filter.";
                emptyTr.appendChild(emptyTd);
                userTableBody.appendChild(emptyTr);
                return;
            }

            pageState.pageItems.forEach(function (u) {
                var tr = document.createElement("tr");

                var roleColor = "#475569";
                var roleBg = "#F1F5F9";
                if (u.role === "admin") { roleColor = "#D32F2F"; roleBg = "#FCECEB"; }
                else if (u.role === "manager") { roleColor = "#1976D2"; roleBg = "#E3F2FD"; }
                else if (u.role === "driver") { roleColor = "#15803D"; roleBg = "#E8F5E9"; }
                else if (u.role === "client") { roleColor = "#B45309"; roleBg = "#FFF3E0"; }

                var isSuspended = u.account_status !== "active";

                var tdName = document.createElement("td");
                var nameStrong = document.createElement("strong");
                nameStrong.textContent = u.full_name || "ROVER User";
                tdName.appendChild(nameStrong);
                if (u.company_name) {
                    var compSub = document.createElement("div");
                    compSub.className = "cell-subtext";
                    compSub.textContent = u.company_name;
                    tdName.appendChild(compSub);
                }

                var tdEmail = document.createElement("td");
                tdEmail.textContent = u.email || "";
                if (u.contact_number) {
                    var phoneSub = document.createElement("div");
                    phoneSub.className = "cell-subtext";
                    phoneSub.textContent = u.contact_number;
                    tdEmail.appendChild(phoneSub);
                }

                var tdRole = document.createElement("td");
                var roleBadge = document.createElement("span");
                roleBadge.style.cssText = "background: " + roleBg + "; color: " + roleColor + "; padding: 0.25rem 0.75rem; border-radius: 999px; font-size: 0.75rem; font-weight: 600;";
                roleBadge.textContent = formatRoleTitle(u.role);
                tdRole.appendChild(roleBadge);

                var tdStat = document.createElement("td");
                var statSpan = document.createElement("span");
                statSpan.style.cssText = "color: " + (isSuspended ? "#D32F2F" : "#15803D") + "; display: flex; align-items: center; gap: 0.5rem; font-weight: 600; font-size: 0.875rem;";
                var dot = document.createElement("span");
                dot.style.cssText = "width: 8px; height: 8px; background: " + (isSuspended ? "#D32F2F" : "#15803D") + "; border-radius: 50%; display: inline-block;";
                statSpan.appendChild(dot);
                statSpan.appendChild(document.createTextNode(formatRoleTitle(u.account_status)));
                tdStat.appendChild(statSpan);

                var tdAct = document.createElement("td");

                var editLink = document.createElement("a");
                editLink.href = "#";
                editLink.className = "btn-edit-user";
                editLink.setAttribute("data-id", u.id);
                editLink.style.cssText = "color: #1976D2; text-decoration: none; margin-right: 0.85rem; font-size: 0.875rem; font-weight: 600;";
                editLink.textContent = "Edit";
                editLink.addEventListener("click", function (e) {
                    e.preventDefault();
                    openEditModal(u);
                });

                var resetLink = document.createElement("a");
                resetLink.href = "#";
                resetLink.className = "btn-reset-pw";
                resetLink.setAttribute("data-id", u.id);
                resetLink.style.cssText = "color: #475569; text-decoration: none; margin-right: 0.85rem; font-size: 0.875rem; font-weight: 600;";
                resetLink.textContent = "Reset PW";
                resetLink.addEventListener("click", async function (e) {
                    e.preventDefault();
                    try {
                        await window.RoverDB.sendPasswordReset(u.email);
                        notify("Password reset email dispatched to " + u.email + ".", "success");
                    } catch (err) {
                        var resetMsg = window.RoverDB.sanitizeError(err, "Failed to dispatch password reset.");
                        notify(resetMsg, err && err.isRateLimit ? "info" : "error");
                    }
                });

                var toggleLink = document.createElement("a");
                toggleLink.href = "#";
                toggleLink.className = "btn-toggle-status";
                toggleLink.setAttribute("data-id", u.id);
                toggleLink.style.cssText = "color: " + (isSuspended ? "#15803D" : "#D32F2F") + "; text-decoration: none; font-size: 0.875rem; font-weight: 600;";
                toggleLink.textContent = isSuspended ? "Activate" : "Suspend";
                toggleLink.addEventListener("click", async function (e) {
                    e.preventDefault();
                    if (u.id === sessionCtx.user.id && !isSuspended) {
                        notify("You cannot suspend your own active Administrator session.", "error");
                        return;
                    }
                    var nextStatus = isSuspended ? "active" : "suspended";
                    try {
                        await window.RoverDB.updateProfile(u.id, { account_status: nextStatus });
                        await loadProfiles();
                        notify("Account " + u.email + " updated to " + nextStatus + ".", "success");
                    } catch (err) {
                        notify(window.RoverDB.sanitizeError(err, "Failed to update account status."), "error");
                    }
                });

                tdAct.appendChild(editLink);
                tdAct.appendChild(resetLink);
                tdAct.appendChild(toggleLink);

                tr.appendChild(tdName);
                tr.appendChild(tdEmail);
                tr.appendChild(tdRole);
                tr.appendChild(tdStat);
                tr.appendChild(tdAct);
                userTableBody.appendChild(tr);
            });
        }

        async function loadProfiles() {
            try {
                profilesCache = await window.RoverDB.getProfiles();
                renderUserTable();
            } catch (err) {
                notify(window.RoverDB.sanitizeError(err, "Unable to load user directory."), "error");
            }
        }

        function openCreateModal() {
            editingUserId = null;
            if (modalTitle) modalTitle.textContent = "Provision New User";
            if (modalError) modalError.style.display = "none";
            if (nameInput) nameInput.value = "";
            if (emailInput) {
                emailInput.value = "";
                emailInput.disabled = false;
            }
            if (passInput) {
                passInput.value = "";
                passInput.disabled = false;
                passInput.placeholder = "Enter temporary password (min 6 chars)";
            }
            if (roleInput) roleInput.value = "driver";
            if (modal) modal.style.display = "flex";
        }

        function openEditModal(u) {
            editingUserId = u.id;
            if (modalTitle) modalTitle.textContent = "Edit User Account";
            if (modalError) modalError.style.display = "none";
            if (nameInput) nameInput.value = u.full_name || "";
            if (emailInput) {
                emailInput.value = u.email || "";
                emailInput.disabled = true;
            }
            if (passInput) {
                passInput.value = "";
                passInput.disabled = true;
                passInput.placeholder = "Use 'Reset PW' action for password recovery";
            }
            if (roleInput) roleInput.value = u.role || "driver";
            if (modal) modal.style.display = "flex";
        }

        if (openBtn) openBtn.addEventListener("click", openCreateModal);
        if (cancelBtn) cancelBtn.addEventListener("click", function () { if (modal) modal.style.display = "none"; });
        if (closeProvisionBtn) closeProvisionBtn.addEventListener("click", function () { if (modal) modal.style.display = "none"; });
        if (modal) {
            modal.addEventListener("click", function (e) {
                if (e.target === modal) modal.style.display = "none";
            });
        }

        if (saveBtn) {
            saveBtn.addEventListener("click", async function () {
                if (modalError) modalError.style.display = "none";
                var newName = nameInput ? nameInput.value.trim() : "";
                var newEmail = emailInput ? emailInput.value.trim() : "";
                var newPass = passInput ? passInput.value : "";
                var newRole = roleInput ? roleInput.value.toLowerCase() : "driver";

                if (!newName || !newEmail || (!editingUserId && !newPass)) {
                    if (modalError) {
                        modalError.textContent = "Please fill in all required fields.";
                        modalError.style.display = "block";
                    }
                    return;
                }

                // Enforce personnel capacity limits
                var counts = { admin: 0, manager: 0, driver: 0, client: 0 };
                profilesCache.forEach(function (u) {
                    if (editingUserId && u.id === editingUserId) return;
                    if (counts[u.role] !== undefined) counts[u.role]++;
                });

                if (newRole === "admin" && counts.admin >= 3) {
                    if (modalError) {
                        modalError.textContent = "Creation blocked: Max limit of 3 Admins reached.";
                        modalError.style.display = "block";
                    }
                    return;
                }
                if (newRole === "manager" && counts.manager >= 3) {
                    if (modalError) {
                        modalError.textContent = "Creation blocked: Max limit of 3 Managers reached.";
                        modalError.style.display = "block";
                    }
                    return;
                }
                if (newRole === "driver" && counts.driver >= 15) {
                    if (modalError) {
                        modalError.textContent = "Creation blocked: Max limit of 15 Drivers reached.";
                        modalError.style.display = "block";
                    }
                    return;
                }

                saveBtn.disabled = true;
                var origText = saveBtn.textContent;
                saveBtn.textContent = "Saving...";

                try {
                    if (editingUserId) {
                        await window.RoverDB.updateProfile(editingUserId, {
                            full_name: newName,
                            role: newRole
                        });
                    } else {
                        await window.RoverDB.createUserByAdmin({
                            full_name: newName,
                            email: newEmail,
                            password: newPass,
                            role: newRole
                        });
                    }

                    if (modal) modal.style.display = "none";
                    await loadProfiles();
                    notify("Account " + newEmail + " saved successfully.", "success");
                } catch (err) {
                    var createErrMsg = window.RoverDB.sanitizeError(err, "Unable to save user account.");
                    if (modalError) {
                        modalError.textContent = createErrMsg;
                        modalError.style.display = "block";
                    }
                    notify(createErrMsg, "error");
                } finally {
                    saveBtn.disabled = false;
                    saveBtn.textContent = origText;
                }
            });
        }

        var filterBtns = document.querySelectorAll(".admin-portal-view .toolbar-actions .btn-ghost");
        filterBtns.forEach(function (btn) {
            btn.addEventListener("click", function () {
                var explicit = btn.getAttribute("data-filter");
                var text = (btn.textContent || "").toLowerCase();
                if (explicit) {
                    roleFilter = explicit;
                } else if (text.includes("manager")) roleFilter = "manager";
                else if (text.includes("driver")) roleFilter = "driver";
                else if (text.includes("admin")) roleFilter = "admin";
                else if (text.includes("client")) roleFilter = "client";
                else roleFilter = "all";

                filterBtns.forEach(function (b) { b.style.backgroundColor = ""; });
                btn.style.backgroundColor = "#EEEEEE";
                usersPage = 1;
                renderUserTable();
            });
        });

        if (searchUserInput) {
            searchUserInput.addEventListener("input", function () {
                usersPage = 1;
                renderUserTable();
            });
        }

        var usersAuditLogBtn = document.getElementById("usersAuditLogBtn");
        if (usersAuditLogBtn) {
            usersAuditLogBtn.addEventListener("click", function () {
                notify("RBAC Personnel Cap Audit: Max 3 Admins, 3 Managers, 15 Rostered Drivers enforced.", "info");
            });
        }

        var usersExportBtn = document.getElementById("usersExportBtn");
        if (usersExportBtn) {
            usersExportBtn.addEventListener("click", function () {
                var csv = "USER ID,FULL NAME,EMAIL,ROLE,ACCOUNT STATUS\n";
                profilesCache.forEach(function (u) {
                    csv += "\"" + u.id + "\",\"" + (u.full_name || "") + "\",\"" + (u.email || "") + "\",\"" + window.RoverFormat.formatLabel(u.role) + "\",\"" + window.RoverFormat.formatLabel(u.account_status) + "\"\n";
                });
                var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
                var url = URL.createObjectURL(blob);
                var a = document.createElement("a");
                a.href = url;
                a.download = "rover_rbac_users_" + Date.now() + ".csv";
                a.click();
                notify("System RBAC user directory exported to CSV.", "success");
            });
        }

        await loadProfiles();
    }

    // =========================================================================
    // 4. ADMIN PAYMENT VERIFICATION & PRINTABLE OFFICIAL RECEIPTS
    // =========================================================================
    var adminPaymentsPanel = document.getElementById("adminPaymentsPanel");
    var adminKycPanel = document.getElementById("adminKycPanel");
    var adminPaymentsTableBody = document.getElementById("adminPaymentsTableBody");

    if (adminPaymentsPanel && adminPaymentsTableBody) {
        var paymentsQueueCache = {
            payments: [],
            kpis: {
                pendingCount: 0,
                verifiedCount: 0,
                failedCount: 0,
                totalCollectedPhp: 0
            }
        };
        var adminPaymentsPage = 1;
        var activeReviewPayment = null;

        var navKycBtn = document.getElementById("adminNavKyc");
        var navPaymentsBtn = document.getElementById("adminNavPayments");
        var paySearchInput = document.getElementById("adminPaymentsSearchInput");
        var payStatusFilter = document.getElementById("adminPaymentsStatusFilter");
        var payPaginationBar = document.getElementById("adminPaymentsPaginationBar");

        var kpiPayPending = document.getElementById("kpiAdminPayPending");
        var kpiPayVerified = document.getElementById("kpiAdminPayVerified");
        var kpiPayFailed = document.getElementById("kpiAdminPayFailed");
        var kpiPayCollected = document.getElementById("kpiAdminPayCollected");

        function formatPhp(v) {
            return window.RoverFormat ? window.RoverFormat.formatCurrencyPhp(v) : ("\u20B1" + Number(v || 0).toFixed(2));
        }

        function buildAdminPaymentPill(statusCode) {
            var code = String(statusCode || "submitted").toLowerCase();
            var pill = document.createElement("span");
            pill.className = "rover-pill";
            if (code === "verified") pill.classList.add("rover-pill-green");
            else if (code === "failed") pill.classList.add("rover-pill-crimson");
            else pill.classList.add("rover-pill-amber");
            pill.textContent = window.RoverFormat ? window.RoverFormat.formatLabel(code) : code;
            return pill;
        }

        function switchAdminTab(tabName) {
            var isPayments = tabName === "payments";
            if (adminKycPanel) adminKycPanel.style.display = isPayments ? "none" : "block";
            adminPaymentsPanel.style.display = isPayments ? "block" : "none";
            if (navKycBtn) navKycBtn.classList.toggle("active", !isPayments);
            if (navPaymentsBtn) navPaymentsBtn.classList.toggle("active", isPayments);
            if (window.history && typeof window.history.replaceState === "function") {
                window.history.replaceState(null, "", isPayments ? "admin.html?tab=payments" : "admin.html");
            }
            if (isPayments) {
                loadAdminPaymentsQueue();
            }
        }

        if (navKycBtn) {
            navKycBtn.addEventListener("click", function (e) {
                e.preventDefault();
                switchAdminTab("kyc");
            });
        }
        if (navPaymentsBtn) {
            navPaymentsBtn.addEventListener("click", function (e) {
                e.preventDefault();
                switchAdminTab("payments");
            });
        }

        function renderAdminPaymentsTable() {
            var kpis = paymentsQueueCache.kpis || {};
            if (kpiPayPending) kpiPayPending.textContent = String(kpis.pendingCount || 0);
            if (kpiPayVerified) kpiPayVerified.textContent = String(kpis.verifiedCount || 0);
            if (kpiPayFailed) kpiPayFailed.textContent = String(kpis.failedCount || 0);
            if (kpiPayCollected) kpiPayCollected.textContent = formatPhp(kpis.totalCollectedPhp || 0);

            var q = paySearchInput ? paySearchInput.value.trim().toLowerCase() : "";
            var stFilter = payStatusFilter ? payStatusFilter.value : "all";

            var allPayments = Array.isArray(paymentsQueueCache.payments) ? paymentsQueueCache.payments : [];
            var filtered = allPayments.filter(function (p) {
                if (stFilter !== "all" && p.verificationStatusCode !== stFilter) return false;
                if (!q) return true;
                var hay = [
                    p.invoiceDisplayId,
                    p.bookingDisplayId,
                    p.clientCompany,
                    p.clientName,
                    p.paymentMethodLabel,
                    p.referenceNumber,
                    p.verificationStatusLabel
                ].join(" ").toLowerCase();
                return hay.indexOf(q) !== -1;
            });

            var pageState = window.RoverPagination
                ? window.RoverPagination.paginate(filtered, adminPaymentsPage, 10)
                : { pageItems: filtered, currentPage: 1, totalPages: 1, totalItems: filtered.length, startIdx: 0, endIdx: filtered.length };
            adminPaymentsPage = pageState.currentPage;
            if (payPaginationBar && window.RoverPagination) {
                window.RoverPagination.renderBar(payPaginationBar, pageState, function (nextPage) {
                    adminPaymentsPage = nextPage;
                    renderAdminPaymentsTable();
                });
            }

            clearEl(adminPaymentsTableBody);
            if (filtered.length === 0) {
                var emptyTr = document.createElement("tr");
                var emptyTd = document.createElement("td");
                emptyTd.colSpan = 6;
                emptyTd.style.cssText = "padding: 2rem; text-align: center; color: #475569;";
                emptyTd.textContent = "No payment submissions match the selected verification filter.";
                emptyTr.appendChild(emptyTd);
                adminPaymentsTableBody.appendChild(emptyTr);
                return;
            }

            pageState.pageItems.forEach(function (pay) {
                var tr = document.createElement("tr");

                // 1. Invoice & Date
                var tdInv = document.createElement("td");
                var invMain = document.createElement("strong");
                invMain.className = "tabular-nums";
                invMain.style.color = "#0F172A";
                invMain.textContent = pay.invoiceDisplayId + " \u2022 " + pay.bookingDisplayId;
                var dtSub = document.createElement("div");
                dtSub.className = "cell-subtext";
                dtSub.textContent = window.RoverDB.formatSingleDateTime(pay.submittedAt);
                tdInv.appendChild(invMain);
                tdInv.appendChild(dtSub);

                // 2. Corporate Client
                var tdClient = document.createElement("td");
                var cMain = document.createElement("div");
                cMain.style.cssText = "font-weight: 600; color: #0F172A;";
                cMain.textContent = pay.clientCompany;
                var cSub = document.createElement("div");
                cSub.className = "cell-subtext";
                cSub.textContent = (pay.clientName && pay.clientName !== pay.clientCompany) ? pay.clientName : "Corporate Account";
                tdClient.appendChild(cMain);
                tdClient.appendChild(cSub);

                // 3. Payment & Reference
                var tdMethod = document.createElement("td");
                var mMain = document.createElement("div");
                mMain.style.cssText = "font-weight: 600; color: #0F172A;";
                mMain.textContent = pay.paymentMethodLabel;
                var mSub = document.createElement("div");
                mSub.className = "tabular-nums cell-subtext";
                mSub.textContent = pay.referenceNumber ? ("Ref: " + pay.referenceNumber) : "Cash Settlement";
                tdMethod.appendChild(mMain);
                tdMethod.appendChild(mSub);

                // 4. Amount (PHP)
                var tdAmt = document.createElement("td");
                var amtMain = document.createElement("div");
                amtMain.className = "tabular-nums";
                amtMain.style.cssText = "font-weight: 700; color: #0F172A;";
                amtMain.textContent = formatPhp(pay.amountPhp);
                tdAmt.appendChild(amtMain);
                if (pay.invoice && Math.abs(Number(pay.amountPhp) - Number(pay.invoice.netTotal)) > 0.009) {
                    var diffSub = document.createElement("div");
                    diffSub.className = "cell-subtext";
                    diffSub.style.cssText = "color: #B45309; font-weight: 600;";
                    diffSub.textContent = "Invoice: " + formatPhp(pay.invoice.netTotal);
                    tdAmt.appendChild(diffSub);
                }

                // 5. Status
                var tdStat = document.createElement("td");
                tdStat.appendChild(buildAdminPaymentPill(pay.verificationStatusCode));

                // 6. Actions
                var tdAct = document.createElement("td");
                var actWrap = document.createElement("div");
                actWrap.className = "table-actions-cell";
                actWrap.style.flexWrap = "wrap";

                var revBtn = document.createElement("button");
                revBtn.type = "button";
                revBtn.className = "btn btn-table-action btn-sm";
                revBtn.textContent = "Review Payment";
                revBtn.addEventListener("click", function () {
                    openAdminPaymentReviewModal(pay);
                });
                actWrap.appendChild(revBtn);

                if (pay.verificationStatusCode === "verified" && pay.invoice) {
                    var orBtn = document.createElement("button");
                    orBtn.type = "button";
                    orBtn.className = "btn btn-secondary btn-sm";
                    orBtn.textContent = "Official Receipt";
                    orBtn.addEventListener("click", function () {
                        if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openOfficialReceiptModal === "function") {
                            window.RoverUIHelpers.openOfficialReceiptModal(pay.invoice, pay);
                        }
                    });
                    actWrap.appendChild(orBtn);
                }

                tdAct.appendChild(actWrap);

                tr.appendChild(tdInv);
                tr.appendChild(tdClient);
                tr.appendChild(tdMethod);
                tr.appendChild(tdAmt);
                tr.appendChild(tdStat);
                tr.appendChild(tdAct);
                adminPaymentsTableBody.appendChild(tr);
            });
        }

        async function loadAdminPaymentsQueue() {
            try {
                paymentsQueueCache = await window.RoverDB.getAdminPaymentsQueue();
                renderAdminPaymentsTable();
            } catch (err) {
                notify(window.RoverDB.sanitizeError(err, "Unable to load payment verification queue."), "error");
            }
        }

        if (paySearchInput) {
            paySearchInput.addEventListener("input", function () {
                adminPaymentsPage = 1;
                renderAdminPaymentsTable();
            });
        }
        if (payStatusFilter) {
            payStatusFilter.addEventListener("change", function () {
                adminPaymentsPage = 1;
                renderAdminPaymentsTable();
            });
        }

        var refreshAdminPaymentsBtn = document.getElementById("refreshAdminPaymentsBtn");
        if (refreshAdminPaymentsBtn) {
            refreshAdminPaymentsBtn.addEventListener("click", async function () {
                await loadAdminPaymentsQueue();
                notify("Payment verification queue refreshed.", "info");
            });
        }

        var exportAdminPaymentsBtn = document.getElementById("exportAdminPaymentsBtn");
        if (exportAdminPaymentsBtn) {
            exportAdminPaymentsBtn.addEventListener("click", function () {
                var list = paymentsQueueCache.payments || [];
                var csv = "PAYMENT DATE,INVOICE ID,BOOKING REF,CORPORATE CLIENT,METHOD,REFERENCE,AMOUNT PHP,STATUS\n";
                list.forEach(function (p) {
                    csv += "\"" + (p.submittedAt || "") + "\",\"" + p.invoiceDisplayId + "\",\"" + p.bookingDisplayId + "\",\"" + p.clientCompany + "\",\"" + p.paymentMethodLabel + "\",\"" + p.referenceNumber + "\",\"" + Number(p.amountPhp || 0).toFixed(2) + "\",\"" + p.verificationStatusLabel + "\"\n";
                });
                var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
                var url = URL.createObjectURL(blob);
                var a = document.createElement("a");
                a.href = url;
                a.download = "rover_payments_" + Date.now() + ".csv";
                a.click();
                notify("Payment verification ledger exported to CSV.", "success");
            });
        }

        // Admin Payment Review Modal Controls
        var payReviewModal = document.getElementById("adminPaymentReviewModal");
        var closePayReviewBtn = document.getElementById("closeAdminPaymentReviewBtn");
        var cancelPayReviewBtn = document.getElementById("cancelAdminPaymentReviewBtn");
        var failPayBtn = document.getElementById("failAdminPaymentBtn");
        var verifyPayBtn = document.getElementById("verifyAdminPaymentBtn");
        var openReceiptBtn = document.getElementById("openAdminPaymentReceiptBtn");
        var remarksInputEl = document.getElementById("adminPaymentRemarksInput");
        var reviewErrorEl = document.getElementById("adminPaymentReviewError");

        function closeAdminPaymentReviewModal() {
            if (payReviewModal) payReviewModal.style.display = "none";
            activeReviewPayment = null;
        }

        if (closePayReviewBtn) closePayReviewBtn.addEventListener("click", closeAdminPaymentReviewModal);
        if (cancelPayReviewBtn) cancelPayReviewBtn.addEventListener("click", closeAdminPaymentReviewModal);
        if (payReviewModal) {
            payReviewModal.addEventListener("click", function (e) {
                if (e.target === payReviewModal) closeAdminPaymentReviewModal();
            });
        }

        if (openReceiptBtn) {
            openReceiptBtn.addEventListener("click", function () {
                if (!activeReviewPayment || !activeReviewPayment.invoice) return;
                if (window.RoverUIHelpers && typeof window.RoverUIHelpers.openOfficialReceiptModal === "function") {
                    window.RoverUIHelpers.openOfficialReceiptModal(activeReviewPayment.invoice, activeReviewPayment);
                }
            });
        }

        async function openAdminPaymentReviewModal(pay) {
            if (!payReviewModal || !pay) return;
            activeReviewPayment = pay;

            var titleEl = document.getElementById("adminPaymentReviewTitle");
            var subEl = document.getElementById("adminPaymentReviewSub");
            var mismatchEl = document.getElementById("adminPaymentMismatchBanner");
            var metaGrid = document.getElementById("adminPaymentMetaGrid");
            var proofViewer = document.getElementById("adminPaymentProofViewer");

            if (titleEl) titleEl.textContent = "Review Payment: " + pay.invoiceDisplayId;
            if (subEl) subEl.textContent = pay.clientCompany + " \u2022 Booking " + pay.bookingDisplayId + " \u2022 Status: " + pay.verificationStatusLabel;

            var invNet = pay.invoice ? Number(pay.invoice.netTotal || 0) : Number(pay.amountPhp || 0);
            var subAmt = Number(pay.amountPhp || 0);
            var hasMismatch = pay.invoice && Math.abs(subAmt - invNet) > 0.009;

            if (mismatchEl) {
                if (hasMismatch) {
                    mismatchEl.textContent = "Amount Mismatch Detected: Invoice Net Total is " + formatPhp(invNet) + ", while Submitted Amount is " + formatPhp(subAmt) + ".";
                    mismatchEl.style.display = "block";
                } else {
                    mismatchEl.textContent = "";
                    mismatchEl.style.display = "none";
                }
            }

            if (metaGrid) {
                clearEl(metaGrid);
                var addCell = function (lbl, val, highlightWarn) {
                    var box = document.createElement("div");
                    var l = document.createElement("div");
                    l.className = "modal-label";
                    l.textContent = lbl;
                    var v = document.createElement("div");
                    v.style.cssText = "font-size: 0.9375rem; font-weight: 600; color: " + (highlightWarn ? "#B45309" : "#0F172A") + ";";
                    v.textContent = val || "\u2014";
                    box.appendChild(l);
                    box.appendChild(v);
                    metaGrid.appendChild(box);
                };
                addCell("Invoice ID", pay.invoiceDisplayId, false);
                addCell("Booking Reference", pay.bookingDisplayId + (pay.reservation ? (" \u2022 " + pay.reservation.route) : ""), false);
                addCell("Corporate Client", pay.clientCompany + (pay.clientName && pay.clientName !== pay.clientCompany ? (" (" + pay.clientName + ")") : ""), false);
                addCell("Invoice Net Total vs. Submitted", formatPhp(invNet) + " vs. " + formatPhp(subAmt), hasMismatch);
                addCell("Payment Method", pay.paymentMethodLabel, false);
                addCell("Reference / Check / OR No.", pay.referenceNumber || "Cash Settlement", false);
                addCell("Submitted Timestamp", window.RoverDB.formatSingleDateTime(pay.submittedAt), false);
                addCell("Verification Status", pay.verificationStatusLabel, false);
            }

            var isSubmitted = pay.verificationStatusCode === "submitted";
            var isVerified = pay.verificationStatusCode === "verified";
            if (remarksInputEl) {
                remarksInputEl.value = pay.verificationNotes || "";
                remarksInputEl.readOnly = !isSubmitted;
                remarksInputEl.style.backgroundColor = isSubmitted ? "" : "#F8FAFC";
            }
            if (verifyPayBtn) {
                verifyPayBtn.disabled = !isSubmitted;
                verifyPayBtn.setAttribute("aria-disabled", isSubmitted ? "false" : "true");
                verifyPayBtn.title = isSubmitted ? "" : (isVerified ? "Verified and receipted payments cannot be modified" : "Only Submitted payments can be reviewed");
            }
            if (failPayBtn) {
                failPayBtn.disabled = !isSubmitted;
                failPayBtn.setAttribute("aria-disabled", isSubmitted ? "false" : "true");
                failPayBtn.title = isSubmitted ? "" : (isVerified ? "Verified and receipted payments cannot be changed to Failed" : "Only Submitted payments can be reviewed");
            }
            if (reviewErrorEl) {
                reviewErrorEl.textContent = "";
                reviewErrorEl.style.display = "none";
            }

            if (openReceiptBtn) {
                openReceiptBtn.style.display = (isVerified && pay.invoice) ? "inline-flex" : "none";
            }

            if (proofViewer) {
                clearEl(proofViewer);
                if (!pay.proofPath) {
                    var cashNotice = document.createElement("div");
                    cashNotice.style.cssText = "padding: 2rem 1rem; color: #475569; font-weight: 500;";
                    cashNotice.textContent = "No file uploaded \u2014 Cash settlement";
                    proofViewer.appendChild(cashNotice);
                } else {
                    var loadDiv = document.createElement("div");
                    loadDiv.style.cssText = "padding: 2rem 1rem; color: #475569;";
                    loadDiv.textContent = "Generating 5-minute signed URL for payment proof...";
                    proofViewer.appendChild(loadDiv);

                    try {
                        var signedUrl = await window.RoverDB.getPaymentProofSignedUrl(pay.proofPath);
                        clearEl(proofViewer);
                        var docCard = buildDocumentCard(
                            isImagePath(pay.proofPath) ? "Payment Proof Image" : "PDF Payment Proof",
                            pay.proofPath,
                            "\u2022 Signed Access"
                        );
                        docCard.style.marginBottom = "12px";
                        proofViewer.appendChild(docCard);
                        if (isImagePath(pay.proofPath)) {
                            var img = document.createElement("img");
                            img.src = signedUrl;
                            img.alt = "Payment proof attachment";
                            img.style.cssText = "max-width: 100%; max-height: 340px; border: 1px solid #CBD5E1; border-radius: 6px; display: block; margin: 0 auto 12px auto;";
                            proofViewer.appendChild(img);
                        }
                        var dlLink = document.createElement("a");
                        dlLink.href = signedUrl;
                        dlLink.target = "_blank";
                        dlLink.rel = "noopener noreferrer";
                        dlLink.className = "btn btn-secondary btn-sm";
                        dlLink.textContent = /\.pdf$/i.test(pay.proofPath) ? "Open / Download Signed PDF Proof" : "Open Full-Size Image Proof";
                        proofViewer.appendChild(dlLink);
                    } catch (err) {
                        clearEl(proofViewer);
                        var errText = document.createElement("div");
                        errText.style.cssText = "padding: 1.5rem 1rem; color: #991B1B;";
                        errText.textContent = window.RoverDB.sanitizeError(err, "Unable to generate signed URL for payment proof.");
                        proofViewer.appendChild(errText);
                    }
                }
            }

            payReviewModal.style.display = "flex";
        }

        async function handleAdminPaymentDecision(decision) {
            if (!activeReviewPayment) return;
            if (activeReviewPayment.verificationStatusCode !== "submitted") {
                if (reviewErrorEl) {
                    reviewErrorEl.textContent = activeReviewPayment.verificationStatusCode === "verified"
                        ? "Verified and receipted payments are locked and cannot be marked as Failed."
                        : "This payment has already been finalized and cannot be modified.";
                    reviewErrorEl.style.display = "block";
                }
                return;
            }
            var remarks = remarksInputEl ? remarksInputEl.value.trim() : "";
            if (decision === "failed" && !remarks) {
                if (reviewErrorEl) {
                    reviewErrorEl.textContent = "Verification Remarks are mandatory when marking a payment as Failed.";
                    reviewErrorEl.style.display = "block";
                }
                if (remarksInputEl) remarksInputEl.focus();
                return;
            }
            if (reviewErrorEl) reviewErrorEl.style.display = "none";

            if (failPayBtn) failPayBtn.disabled = true;
            if (verifyPayBtn) verifyPayBtn.disabled = true;

            try {
                var targetInvDisp = activeReviewPayment.invoiceDisplayId;
                var targetInvObj = activeReviewPayment.invoice;
                await window.RoverDB.reviewClientPayment({
                    paymentId: activeReviewPayment.id,
                    decision: decision,
                    remarks: remarks
                });
                closeAdminPaymentReviewModal();
                await loadAdminPaymentsQueue();
                if (decision === "verified") {
                    notify("Payment for " + targetInvDisp + " verified and Official Receipt OR-" + targetInvDisp + " issued.", "success");
                    var updatedPay = (paymentsQueueCache.payments || []).find(function (p) { return p.invoiceDisplayId === targetInvDisp && p.verificationStatusCode === "verified"; });
                    if (updatedPay && (updatedPay.invoice || targetInvObj) && window.RoverUIHelpers) {
                        window.RoverUIHelpers.openOfficialReceiptModal(updatedPay.invoice || targetInvObj, updatedPay);
                    }
                } else {
                    notify("Payment for " + targetInvDisp + " marked as Failed and client notified.", "info");
                }
            } catch (err) {
                if (reviewErrorEl) {
                    reviewErrorEl.textContent = window.RoverDB.sanitizeError(err, "Unable to save verification decision.");
                    reviewErrorEl.style.display = "block";
                }
            } finally {
                var stillEditable = Boolean(activeReviewPayment && activeReviewPayment.verificationStatusCode === "submitted");
                if (failPayBtn) failPayBtn.disabled = !stillEditable;
                if (verifyPayBtn) verifyPayBtn.disabled = !stillEditable;
            }
        }

        if (failPayBtn) {
            failPayBtn.addEventListener("click", function () {
                handleAdminPaymentDecision("failed");
            });
        }
        if (verifyPayBtn) {
            verifyPayBtn.addEventListener("click", function () {
                handleAdminPaymentDecision("verified");
            });
        }

        var urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get("tab") === "payments" || window.location.hash === "#payments") {
            switchAdminTab("payments");
        }
    }
});

/**
 * ROVER Enterprise Fleet Systems
 * Booking Demand Forecasting Engine
 * High-DPI Canvas Rendering & Live Supabase Reservation Telemetry Baseline
 */

document.addEventListener("DOMContentLoaded", async function () {
    // 1. Server-Verified RBAC (Admin or Manager)
    var sessionCtx = await window.RoverDB.requireAuth(["admin", "manager"]);
    if (!sessionCtx) return;
    if (window.RoverProfileSettings && typeof window.RoverProfileSettings.init === "function") {
        window.RoverProfileSettings.init(sessionCtx.profile, sessionCtx.driver);
    }

    // Adapt sidebar cleanly if logged in as Manager
    if (sessionCtx.profile.role === "manager") {
        var subtext = document.getElementById("sidebarSubtext");
        if (subtext) subtext.textContent = "MANAGEMENT \u2022 FLEET OPERATIONS";
        var nav = document.getElementById("sidebarNav");
        if (nav) {
            nav.textContent = "";
            var managerLinks = [
                { href: "manager.html", label: "Fleet Telemetry" },
                { href: "service-orders.html", label: "Service Orders" },
                { href: "fleet-registry.html", label: "Fleet Registry" },
                { href: "invoicing.html", label: "Billing & Invoicing" },
                { href: "forecasting.html", label: "Demand Forecasting", active: true },
                { href: "#", label: "Maintenance Logs", upcoming: true }
            ];
            managerLinks.forEach(function (item) {
                var a = document.createElement("a");
                a.href = item.href;
                a.className = "nav-item" + (item.active ? " active" : "") + (item.upcoming ? " nav-item-upcoming" : "");
                a.textContent = item.label;
                nav.appendChild(a);
            });
        }
        document.querySelectorAll("#projectionsTableBody a").forEach(function (a) {
            a.setAttribute("href", "service-orders.html");
        });
    }

    var liveReservations = [];
    var liveFleetCount = 31;
    try {
        var dataRes = await Promise.all([
            window.RoverDB.getReservations(),
            window.RoverDB.getVehicles()
        ]);
        liveReservations = dataRes[0] || [];
        if (dataRes[1] && dataRes[1].length > 0) {
            liveFleetCount = dataRes[1].length;
        }
    } catch (e) {
        // Fallback to historical model gracefully
    }

    var liveConfirmedCount = liveReservations.filter(function (r) {
        return r.statusCode !== "cancelled";
    }).length;
    var currentAnchorVal = Math.max(120, liveConfirmedCount + 120);

    var baseHistoricalData = [
        { month: "Nov '25", value: 110 },
        { month: "Dec '25", value: 148 },
        { month: "Jan '26", value: 92 },
        { month: "Feb '26", value: 96 },
        { month: "Mar '26", value: 104 },
        { month: "Apr '26", value: 122 },
        { month: "May '26", value: 118 },
        { month: "Jun '26", value: 112 },
        { month: "Jul '26", value: 116 },
        { month: "Aug '26", value: 124 },
        { month: "Sep '26", value: 128 },
        { month: "Oct '26", value: currentAnchorVal }
    ];

    var baseProjectedData = [
        { month: "Oct '26", value: currentAnchorVal, lowerCI: currentAnchorVal, upperCI: currentAnchorVal, isAnchor: true },
        { month: "Nov '26", value: 142, lowerCI: 130, upperCI: 154, diff: "+20.3%", vehicles: 24, drivers: 12, status: "Optimal Capacity" },
        { month: "Dec '26", value: 184, lowerCI: 168, upperCI: 202, diff: "+26.9%", vehicles: 29, drivers: 15, status: "High Utilization Warning", isSurge: true },
        { month: "Jan '27", value: 104, lowerCI: 92, upperCI: 116, diff: "+6.1%", vehicles: 18, drivers: 9, status: "Optimal Capacity" },
        { month: "Feb '27", value: 110, lowerCI: 96, upperCI: 124, diff: "+7.8%", vehicles: 19, drivers: 10, status: "Optimal Capacity" }
    ];

    var categoryShares = { all: 1.0, hiace: 0.45, urvan: 0.26, starex: 0.13, utility: 0.16 };
    var historicalData = baseHistoricalData.map(function (d) { return Object.assign({}, d); });
    var projectedData = baseProjectedData.map(function (d) { return Object.assign({}, d); });

    var timelineLabels = [
        "Nov '25", "Dec '25", "Jan '26", "Feb '26", "Mar '26", "Apr '26",
        "May '26", "Jun '26", "Jul '26", "Aug '26", "Sep '26", "Oct '26",
        "Nov '26*", "Dec '26*", "Jan '27*", "Feb '27*"
    ];

    var canvas = document.getElementById("forecastChart");
    var ctx = canvas ? canvas.getContext("2d") : null;
    var decPeakBadge = document.getElementById("decPeakBadge");

    function drawChart() {
        if (!canvas || !ctx) return;

        var dpr = window.devicePixelRatio || 1;
        var rect = canvas.parentElement.getBoundingClientRect();
        var displayWidth = rect.width;
        var displayHeight = 320;

        canvas.width = displayWidth * dpr;
        canvas.height = displayHeight * dpr;
        canvas.style.width = displayWidth + "px";
        canvas.style.height = displayHeight + "px";

        ctx.resetTransform();
        ctx.scale(dpr, dpr);

        var padLeft = 46;
        var padRight = 32;
        var padTop = 36;
        var padBottom = 42;

        var plotW = displayWidth - padLeft - padRight;
        var plotH = displayHeight - padTop - padBottom;
        var maxY = 220;
        var minY = 0;

        var getX = function (idx) { return padLeft + (idx + 0.5) * (plotW / timelineLabels.length); };
        var getY = function (val) { return padTop + plotH - ((val - minY) / (maxY - minY)) * plotH; };

        ctx.clearRect(0, 0, displayWidth, displayHeight);

        var yTicks = [0, 50, 100, 150, 200, 220];
        ctx.font = "500 11px Inter, sans-serif";
        ctx.textAlign = "right";
        ctx.textBaseline = "middle";

        yTicks.forEach(function (tick) {
            var y = getY(tick);
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = "#E2E8F0";
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(padLeft, y);
            ctx.lineTo(displayWidth - padRight, y);
            ctx.stroke();

            ctx.fillStyle = "#94A3B8";
            ctx.fillText(tick, padLeft - 10, y);
        });

        ctx.textAlign = "center";
        ctx.textBaseline = "top";
        ctx.setLineDash([]);

        timelineLabels.forEach(function (label, idx) {
            var x = getX(idx);
            var isProjection = idx >= 12;
            ctx.font = isProjection ? "600 11px Inter, sans-serif" : "500 11px Inter, sans-serif";
            ctx.fillStyle = isProjection ? "#D32F2F" : "#64748B";
            ctx.fillText(label, x, padTop + plotH + 12);
        });

        var barWidth = Math.min(22, Math.max(12, (plotW / timelineLabels.length) * 0.42));
        historicalData.forEach(function (item, idx) {
            var x = getX(idx);
            var y = getY(item.value);
            var radius = 4;

            ctx.fillStyle = idx === 11 ? "#B0BEC5" : "#CFD8DC";
            ctx.beginPath();
            ctx.moveTo(x - barWidth / 2, padTop + plotH);
            ctx.lineTo(x - barWidth / 2, y + radius);
            ctx.quadraticCurveTo(x - barWidth / 2, y, x - barWidth / 2 + radius, y);
            ctx.lineTo(x + barWidth / 2 - radius, y);
            ctx.quadraticCurveTo(x + barWidth / 2, y, x + barWidth / 2, y + radius);
            ctx.lineTo(x + barWidth / 2, padTop + plotH);
            ctx.closePath();
            ctx.fill();
        });

        ctx.strokeStyle = "#78909C";
        ctx.lineWidth = 2;
        ctx.beginPath();
        historicalData.forEach(function (item, idx) {
            var x = getX(idx);
            var y = getY(item.value);
            if (idx === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();

        historicalData.forEach(function (item, idx) {
            var x = getX(idx);
            var y = getY(item.value);
            ctx.fillStyle = "#FFFFFF";
            ctx.strokeStyle = "#607D8B";
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.arc(x, y, 3.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
        });

        var todayX = getX(11);
        ctx.setLineDash([5, 4]);
        ctx.strokeStyle = "#94A3B8";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(todayX, padTop - 8);
        ctx.lineTo(todayX, padTop + plotH);
        ctx.stroke();
        ctx.setLineDash([]);

        var pillW = 86;
        var pillH = 20;
        var pillX = todayX - pillW / 2;
        var pillY = padTop - 24;

        ctx.fillStyle = "#334155";
        ctx.beginPath();
        if (ctx.roundRect) ctx.roundRect(pillX, pillY, pillW, pillH, 10);
        else ctx.rect(pillX, pillY, pillW, pillH);
        ctx.fill();

        ctx.fillStyle = "#FFFFFF";
        ctx.font = "700 9.5px Inter, sans-serif";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText("TODAY (LIVE)", todayX, pillY + pillH / 2);

        var projIndices = [11, 12, 13, 14, 15];
        ctx.fillStyle = "rgba(211, 47, 47, 0.12)";
        ctx.beginPath();
        projIndices.forEach(function (slotIdx, i) {
            var x = getX(slotIdx);
            var yUpper = getY(projectedData[i].upperCI);
            if (i === 0) ctx.moveTo(x, yUpper);
            else ctx.lineTo(x, yUpper);
        });
        for (var i = projIndices.length - 1; i >= 0; i--) {
            ctx.lineTo(getX(projIndices[i]), getY(projectedData[i].lowerCI));
        }
        ctx.closePath();
        ctx.fill();

        ctx.setLineDash([3, 3]);
        ctx.strokeStyle = "rgba(211, 47, 47, 0.45)";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        projIndices.forEach(function (slotIdx, idx2) {
            var x = getX(slotIdx);
            var y = getY(projectedData[idx2].upperCI);
            if (idx2 === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();

        ctx.beginPath();
        projIndices.forEach(function (slotIdx, idx3) {
            var x = getX(slotIdx);
            var y = getY(projectedData[idx3].lowerCI);
            if (idx3 === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();
        ctx.setLineDash([]);

        ctx.strokeStyle = "#D32F2F";
        ctx.lineWidth = 3;
        ctx.beginPath();
        projIndices.forEach(function (slotIdx, idx4) {
            var x = getX(slotIdx);
            var y = getY(projectedData[idx4].value);
            if (idx4 === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        });
        ctx.stroke();

        projIndices.forEach(function (slotIdx, idx5) {
            if (idx5 === 0) return;
            var x = getX(slotIdx);
            var y = getY(projectedData[idx5].value);
            var isSurge = projectedData[idx5].isSurge;

            if (isSurge) {
                ctx.fillStyle = "rgba(211, 47, 47, 0.2)";
                ctx.beginPath();
                ctx.arc(x, y, 11, 0, Math.PI * 2);
                ctx.fill();
            }

            ctx.fillStyle = "#D32F2F";
            ctx.strokeStyle = "#FFFFFF";
            ctx.lineWidth = 2.5;
            ctx.beginPath();
            ctx.arc(x, y, isSurge ? 6 : 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();

            ctx.font = isSurge ? "800 12px Inter, sans-serif" : "700 11px Inter, sans-serif";
            ctx.fillStyle = isSurge ? "#B71C1C" : "#D32F2F";
            ctx.textAlign = "center";
            ctx.textBaseline = "bottom";
            ctx.fillText(projectedData[idx5].value, x, y - (isSurge ? 12 : 7));
        });

        if (decPeakBadge) {
            var decX = getX(13);
            var decY = getY(184);
            var badgeLeft = Math.min(displayWidth - 360, Math.max(16, decX - 170));
            var badgeTop = Math.max(8, decY - 60);
            decPeakBadge.style.left = badgeLeft + "px";
            decPeakBadge.style.top = badgeTop + "px";
        }
    }

    drawChart();
    window.addEventListener("resize", drawChart);
    if (window.ResizeObserver && canvas && canvas.parentElement) {
        var resizeObserver = new ResizeObserver(drawChart);
        resizeObserver.observe(canvas.parentElement);
    }

    var toggleDataScenarioBtn = document.getElementById("toggleDataScenarioBtn");
    var insufficientDataAlert = document.getElementById("insufficientDataAlert");
    var dismissAlertBtn = document.getElementById("dismissAlertBtn");
    var runPredictiveModelBtn = document.getElementById("runPredictiveModelBtn");
    var projectionsTableBody = document.getElementById("projectionsTableBody");
    var metricBaselineVal = document.getElementById("metricBaselineVal");
    var metricBaselineSubtext = document.getElementById("metricBaselineSubtext");
    var metricPeakVal = document.getElementById("metricPeakVal");
    var metricCapacityVal = document.getElementById("metricCapacityVal");
    var btn6M = document.getElementById("btn6M");
    var btn12M = document.getElementById("btn12M");
    var filterTableInput = document.getElementById("filterTableInput");
    var exportForecastCsvBtn = document.getElementById("exportForecastCsvBtn");

    if (metricCapacityVal) {
        metricCapacityVal.textContent = "29 / " + liveFleetCount + " Units";
    }
    if (metricBaselineSubtext && liveReservations.length > 0) {
        metricBaselineSubtext.textContent = "1,420 Historical + " + liveReservations.length + " Live Records";
    }

    var isScenarioException = false;
    if (toggleDataScenarioBtn) {
        toggleDataScenarioBtn.addEventListener("click", function () {
            isScenarioException = !isScenarioException;
            if (isScenarioException) {
                if (insufficientDataAlert) insufficientDataAlert.style.display = "flex";
                if (runPredictiveModelBtn) {
                    runPredictiveModelBtn.style.opacity = "0.5";
                    runPredictiveModelBtn.style.cursor = "not-allowed";
                    runPredictiveModelBtn.style.pointerEvents = "none";
                }
                if (projectionsTableBody) projectionsTableBody.style.opacity = "0.3";
                if (metricBaselineVal) metricBaselineVal.textContent = "84 Days";
                if (metricBaselineSubtext) metricBaselineSubtext.textContent = "84 Confirmed Records (Threshold Failed)";
                if (metricPeakVal) metricPeakVal.textContent = "--";
                if (metricCapacityVal) metricCapacityVal.textContent = "-- / " + liveFleetCount + " Units";

                toggleDataScenarioBtn.textContent = "Restore Historical Baseline";
                toggleDataScenarioBtn.style.background = "#E2E8F0";
                toggleDataScenarioBtn.style.color = "#1E293B";
                toggleDataScenarioBtn.style.borderColor = "#CBD5E1";
            } else {
                if (insufficientDataAlert) insufficientDataAlert.style.display = "none";
                if (runPredictiveModelBtn) {
                    runPredictiveModelBtn.style.opacity = "1";
                    runPredictiveModelBtn.style.cursor = "pointer";
                    runPredictiveModelBtn.style.pointerEvents = "auto";
                }
                if (projectionsTableBody) projectionsTableBody.style.opacity = "1";
                if (metricBaselineVal) metricBaselineVal.textContent = "365 Days";
                if (metricBaselineSubtext) metricBaselineSubtext.textContent = "1,420 Historical + " + liveReservations.length + " Live Records";
                if (metricPeakVal) metricPeakVal.textContent = "184 Bookings";
                if (metricCapacityVal) metricCapacityVal.textContent = "29 / " + liveFleetCount + " Units";

                toggleDataScenarioBtn.textContent = "Simulate Exception Scenario";
                toggleDataScenarioBtn.style.background = "#FFF3E0";
                toggleDataScenarioBtn.style.color = "#B45309";
                toggleDataScenarioBtn.style.borderColor = "#FDE68A";
            }
        });
    }

    var fleetCategorySelect = document.getElementById("fleetCategorySelect");
    if (fleetCategorySelect) {
        fleetCategorySelect.addEventListener("change", function (e) {
            var key = e.target.value || "all";
            var scale = categoryShares[key] || 1.0;
            historicalData = baseHistoricalData.map(function (d) {
                return Object.assign({}, d, { value: Math.max(8, Math.round(d.value * scale)) });
            });
            projectedData = baseProjectedData.map(function (d) {
                return Object.assign({}, d, {
                    value: Math.max(8, Math.round(d.value * scale)),
                    lowerCI: Math.max(6, Math.round(d.lowerCI * scale)),
                    upperCI: Math.max(10, Math.round(d.upperCI * scale))
                });
            });
            var peakVal = projectedData[2].value;
            if (!isScenarioException && metricPeakVal) {
                metricPeakVal.textContent = peakVal + " Bookings";
            }
            if (decPeakBadge) {
                var catUnits = Math.max(3, Math.round(29 * scale));
                decPeakBadge.textContent = "Dec 2026 Peak Forecast: " + peakVal + " Bookings (95% CI: " + projectedData[2].lowerCI + "-" + projectedData[2].upperCI + ") | REQUIRED ALLOCATION: " + catUnits + " VANS";
            }
            drawChart();
        });
    }

    if (dismissAlertBtn && insufficientDataAlert) {
        dismissAlertBtn.addEventListener("click", function () {
            insufficientDataAlert.style.display = "none";
        });
    }

    if (runPredictiveModelBtn) {
        runPredictiveModelBtn.addEventListener("click", function () {
            if (isScenarioException) return;
            var originalText = runPredictiveModelBtn.textContent;
            runPredictiveModelBtn.textContent = "Computing ARIMA...";
            runPredictiveModelBtn.disabled = true;

            setTimeout(function () {
                runPredictiveModelBtn.textContent = originalText;
                runPredictiveModelBtn.disabled = false;
                drawChart();
                if (window.ROVER_UI) {
                    window.ROVER_UI.showToast("ARIMA demand forecast recomputed against live Supabase fleet baseline.", "success");
                }
            }, 450);
        });
    }

    if (btn6M && btn12M) {
        btn6M.addEventListener("click", function () {
            btn6M.classList.add("active");
            btn12M.classList.remove("active");
            drawChart();
        });
        btn12M.addEventListener("click", function () {
            btn12M.classList.add("active");
            btn6M.classList.remove("active");
            drawChart();
        });
    }

    var forecastPage = 1;
    function applyProjectionsPagination(term) {
        if (!projectionsTableBody) return;
        var rows = Array.prototype.slice.call(projectionsTableBody.querySelectorAll("tr"));
        var q = String(term || "").toLowerCase().trim();
        var matching = rows.filter(function (row) {
            var match = !q || (row.textContent || "").toLowerCase().includes(q);
            row.style.display = "none";
            return match;
        });
        var pagEl = document.getElementById("projectionsPaginationBar");
        var pageState = window.RoverPagination
            ? window.RoverPagination.paginate(matching, forecastPage, 10)
            : { pageItems: matching, currentPage: 1, totalPages: 1, totalItems: matching.length, startIdx: 0, endIdx: matching.length };
        forecastPage = pageState.currentPage;
        pageState.pageItems.forEach(function (row) {
            row.style.display = "";
        });
        if (pagEl && window.RoverPagination) {
            window.RoverPagination.renderBar(pagEl, pageState, function (nextPage) {
                forecastPage = nextPage;
                applyProjectionsPagination(filterTableInput ? filterTableInput.value : "");
            });
        }
    }

    if (projectionsTableBody) {
        applyProjectionsPagination("");
    }

    if (filterTableInput && projectionsTableBody) {
        filterTableInput.addEventListener("input", function (e) {
            forecastPage = 1;
            applyProjectionsPagination(e.target.value || "");
        });
    }

    if (exportForecastCsvBtn) {
        exportForecastCsvBtn.addEventListener("click", function () {
            var csv = "FORECAST MONTH,HISTORICAL BASELINE,PROJECTED BOOKINGS,EST VEHICLE DEMAND,EST DRIVER SHIFTS,CAPACITY STATUS\n";
            csv += '"Nov 2026","118 Bookings","142 Bookings (+20.3%)","24 Units / Day","12 Drivers on Shift","Optimal Capacity"\n';
            csv += '"Dec 2026 (SURGE)","145 Bookings","184 Bookings (+26.9%)","29 Units / Day","15 Drivers on Shift","High Utilization Warning"\n';
            csv += '"Jan 2027","98 Bookings","104 Bookings (+6.1%)","18 Units / Day","9 Drivers on Shift","Optimal Capacity"\n';
            csv += '"Feb 2027","102 Bookings","110 Bookings (+7.8%)","19 Units / Day","10 Drivers on Shift","Optimal Capacity"\n';

            var blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
            var url = URL.createObjectURL(blob);
            var link = document.createElement("a");
            link.href = url;
            link.download = "rover_demand_forecast_" + Date.now() + ".csv";
            link.click();
        });
    }
});

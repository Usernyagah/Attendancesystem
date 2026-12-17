(() => {
  const STORAGE_KEY = "wotc_attendance_gh_pages_v1";

  const todayStr = () => new Date().toISOString().slice(0, 10);

  function defaultState() {
    const today = todayStr();
    return {
      activeEmployeeId: 1,
      serverUrl: "",
      policy: {
        enforceGeofence: false,
        enforceIp: false,
      },
      shifts: [
        {
          id: 1,
          name: "Standard Campus Shift (08:00 - 17:00)",
          code: "WOT-DAY",
          startTime: "08:00",
          endTime: "17:00",
          graceMinutes: 10,
        },
      ],
      locations: [
        {
          id: 1,
          name: "Main Campus - Maai Mahiu",
          code: "WOT-HQ",
          latitude: -0.985400,
          longitude: 36.583500,
          radiusMeters: 250,
        },
      ],
      employees: [
        { id: 1, name: "Dennis Nyagah", department: "Administration", shiftId: 1, badge: "WOT-101", bioUid: "BIO-101", qrToken: "WOT-QR-101", role: "Administrator" },
        { id: 2, name: "Grace Muthoni", department: "Theology & Ministry", shiftId: 1, badge: "WOT-102", bioUid: "BIO-102", qrToken: "WOT-QR-102", role: "Instructor" },
        { id: 3, name: "Brian Otieno", department: "ICT & Computing", shiftId: 1, badge: "WOT-103", bioUid: "BIO-103", qrToken: "WOT-QR-103", role: "Instructor" },
        { id: 4, name: "Alice Wanjiku", department: "Hospitality & Catering", shiftId: 1, badge: "WOT-104", bioUid: "BIO-104", qrToken: "WOT-QR-104", role: "Staff" },
      ],
      attendances: [
        { id: 1, employeeId: 2, date: today, checkIn: "07:56", checkOut: "", source: "qr_code", locationId: 1 },
        { id: 2, employeeId: 3, date: today, checkIn: "08:24", checkOut: "", source: "biometric", locationId: 1 },
      ],
      regularizations: [
        {
          id: 1,
          ref: "REG/2026/0001",
          employeeId: 4,
          type: "missed_checkin",
          date: today,
          checkIn: "08:05",
          checkOut: "17:00",
          locationId: 1,
          reason: "Badge left at Maai Mahiu reception desk.",
          status: "submitted",
        },
      ],
      devices: [
        { id: 1, name: "Maai Mahiu Main Gate Terminal", code: "ZK-WOT-01", token: "demo-device-token" },
      ],
      bioLogs: [
        { id: 1, deviceName: "Maai Mahiu Main Gate Terminal", identifier: "BIO-103", punchTime: `${today} 08:24`, punchType: "in", status: "processed" },
      ],
    };
  }

  let state = loadState();
  let cameraStream = null;
  let scanTimer = null;

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // ignore storage errors
    }
    return defaultState();
  }

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      // ignore storage errors
    }
  }

  function toast(msg) {
    const el = document.createElement("div");
    el.className = "toast";
    el.textContent = msg;
    document.getElementById("toastContainer").appendChild(el);
    setTimeout(() => el.remove(), 3500);
  }

  function toMinutes(hhmm) {
    if (!hhmm) return null;
    const [h, m] = hhmm.split(":").map(Number);
    return h * 60 + m;
  }

  function currentHHMM() {
    const now = new Date();
    return `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  }

  function haversineMeters(lat1, lon1, lat2, lon2) {
    const R = 6371000;
    const p1 = (lat1 * Math.PI) / 180;
    const p2 = (lat2 * Math.PI) / 180;
    const dp = ((lat2 - lat1) * Math.PI) / 180;
    const dl = ((lon2 - lon1) * Math.PI) / 180;
    const a = Math.sin(dp / 2) ** 2 + Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function getBrowserCoords() {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve(null);
        return;
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => resolve({ lat: pos.coords.latitude, lon: pos.coords.longitude }),
        () => resolve(null),
        { timeout: 4500 }
      );
    });
  }

  function evaluateRecord(att, shift) {
    if (!att) {
      return { status: "absent", lateMinutes: 0, earlyMinutes: 0, workedHours: 0 };
    }
    const inMin = toMinutes(att.checkIn);
    const outMin = toMinutes(att.checkOut);
    const shiftStart = toMinutes(shift?.startTime || "08:00");
    const shiftEnd = toMinutes(shift?.endTime || "17:00");
    const grace = Number(shift?.graceMinutes || 10);

    const lateMinutes = inMin !== null && inMin - shiftStart > grace ? inMin - shiftStart : 0;
    const earlyMinutes = outMin !== null && shiftEnd - outMin > grace ? shiftEnd - outMin : 0;

    let workedHours = 0;
    if (inMin !== null && outMin !== null && outMin > inMin) {
      workedHours = Number(((outMin - inMin) / 60).toFixed(2));
    }

    let status = "on_time";
    if (!att.checkOut) {
      status = lateMinutes > 0 ? "late" : "checked_in";
    } else if (lateMinutes > 0 && earlyMinutes > 0) {
      status = "late_and_early";
    } else if (lateMinutes > 0) {
      status = "late";
    } else if (earlyMinutes > 0) {
      status = "early_leave";
    }
    return { status, lateMinutes, earlyMinutes, workedHours };
  }

  function statusLabel(status) {
    const map = {
      checked_in: "Checked In",
      on_time: "On Time",
      late: "Late",
      early_leave: "Early Leave",
      late_and_early: "Late & Early",
      absent: "Absent",
    };
    return map[status] || status;
  }

  function statusPill(status) {
    const cls = {
      checked_in: "pill-info",
      on_time: "pill-success",
      late: "pill-warning",
      early_leave: "pill-warning",
      late_and_early: "pill-danger",
      absent: "pill-danger",
    }[status] || "pill-muted";
    return `<span class="pill ${cls}">${statusLabel(status)}</span>`;
  }

  function renderQrMatrixHtml(seed) {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    let cells = "";
    for (let r = 0; r < 7; r++) {
      for (let c = 0; c < 7; c++) {
        const borderCorner = (r < 2 && c < 2) || (r < 2 && c > 4) || (r > 4 && c < 2);
        const bit = ((hash >> ((r * 7 + c) % 31)) & 1) === 1;
        cells += `<span class="qr-cell ${borderCorner || bit ? "on" : ""}"></span>`;
      }
    }
    return `<div class="qr-box" aria-label="QR Code">${cells}</div>`;
  }

  async function punchEmployee(emp, source, forcedType = "auto") {
    const today = todayStr();
    let matchedLocationId = state.locations[0]?.id || null;

    if (state.policy.enforceGeofence && state.locations.length && source !== "biometric") {
      const coords = await getBrowserCoords();
      if (!coords) {
        throw new Error("Geofencing enabled: allow browser GPS access to check in/out.");
      }
      let nearest = null;
      let within = null;
      for (const loc of state.locations) {
        const d = haversineMeters(loc.latitude, loc.longitude, coords.lat, coords.lon);
        if (!nearest || d < nearest.d) nearest = { loc, d };
        if (d <= loc.radiusMeters && (!within || d < within.d)) within = { loc, d };
      }
      if (!within) {
        throw new Error(`Outside geofence: ${Math.round(nearest.d)}m from ${nearest.loc.name} (max ${nearest.loc.radiusMeters}m).`);
      }
      matchedLocationId = within.loc.id;
    }

    const openAtt = state.attendances.find((a) => a.employeeId === emp.id && a.date === today && !a.checkOut);
    const nowTime = currentHHMM();
    const action = forcedType === "auto" ? (openAtt ? "out" : "in") : forcedType;

    if (action === "in") {
      if (openAtt) throw new Error(`${emp.name} is already checked in.`);
      state.attendances.push({
        id: Date.now(),
        employeeId: emp.id,
        date: today,
        checkIn: nowTime,
        checkOut: "",
        source,
        locationId: matchedLocationId,
      });
      saveState();
      return { action: "in", time: nowTime };
    } else {
      if (!openAtt) throw new Error(`${emp.name} has no open check-in today.`);
      openAtt.checkOut = nowTime;
      saveState();
      return { action: "out", time: nowTime };
    }
  }

  function buildSummaryRows(dateFrom, dateTo) {
    const rows = [];
    const cur = new Date(`${dateFrom}T00:00:00`);
    const end = new Date(`${dateTo}T00:00:00`);
    while (cur <= end) {
      const dStr = cur.toISOString().slice(0, 10);
      for (const emp of state.employees) {
        const shift = state.shifts.find((s) => s.id === emp.shiftId) || state.shifts[0];
        const dayAtts = state.attendances.filter((a) => a.employeeId === emp.id && a.date === dStr);
        const first = dayAtts[0] || null;
        const last = dayAtts[dayAtts.length - 1] || null;
        const metrics = evaluateRecord(first ? { checkIn: first.checkIn, checkOut: last.checkOut } : null, shift);
        rows.push({
          date: dStr,
          employeeId: emp.id,
          employeeName: emp.name,
          department: emp.department,
          shiftName: shift?.name || "Standard",
          checkIn: first?.checkIn || "-",
          checkOut: last?.checkOut || "-",
          workedHours: dayAtts.reduce((acc, a) => acc + evaluateRecord(a, shift).workedHours, 0),
          lateMinutes: metrics.lateMinutes,
          earlyMinutes: metrics.earlyMinutes,
          source: first?.source || "-",
          status: metrics.status,
        });
      }
      cur.setDate(cur.getDate() + 1);
    }
    return rows;
  }

  function exportCsv(dateFrom, dateTo) {
    const rows = buildSummaryRows(dateFrom, dateTo);
    const header = ["Date", "Employee", "Department", "Shift", "Check-In", "Check-Out", "Worked Hours", "Late (Min)", "Early (Min)", "Source", "Status"];
    const lines = [
      header.join(","),
      ...rows.map((r) => [
        r.date,
        `"${r.employeeName}"`,
        `"${r.department}"`,
        `"${r.shiftName}"`,
        r.checkIn,
        r.checkOut,
        r.workedHours.toFixed(2),
        r.lateMinutes,
        r.earlyMinutes,
        r.source,
        r.status,
      ].join(",")),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `attendance_summary_${dateFrom}_${dateTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast("CSV report exported.");
  }

  function renderAll() {
    const today = todayStr();
    const activeEmp = state.employees.find((e) => e.id === Number(state.activeEmployeeId)) || state.employees[0];
    state.activeEmployeeId = activeEmp.id;

    // Topbar employee selector
    const empSelect = document.getElementById("activeEmployeeSelect");
    empSelect.innerHTML = state.employees.map((e) =>
      `<option value="${e.id}" ${e.id === activeEmp.id ? "selected" : ""}>${e.name} (${e.role})</option>`
    ).join("");

    // Mode banner
    document.getElementById("modeBadge").textContent = state.serverUrl ? "Server Linked" : "Browser Demo Mode";
    document.getElementById("modeText").innerHTML = state.serverUrl
      ? `Linked to Word Of Truth Odoo server <code>${state.serverUrl}</code> for biometric pushes.`
      : `Word Of Truth Technical &amp; Vocational Centre · Motto: <em>Equipping Professional Equippers</em>. Connect your Odoo 19 server under <strong>Biometric &amp; Server</strong>.`;

    // Hero
    const filterDateEl = document.getElementById("filterDate");
    if (!filterDateEl.value) filterDateEl.value = today;
    const selectedDate = filterDateEl.value;

    const activeShift = state.shifts.find((s) => s.id === activeEmp.shiftId) || state.shifts[0];
    const openAtt = state.attendances.find((a) => a.employeeId === activeEmp.id && a.date === today && !a.checkOut);
    document.getElementById("heroTitle").textContent = `Welcome, ${activeEmp.name}`;
    document.getElementById("heroSubtitle").textContent = `Department: ${activeEmp.department} · Shift: ${activeShift?.name || "Standard"} · Status: ${openAtt ? `Checked in at ${openAtt.checkIn}` : "Checked out"}`;

    const punchBtn = document.getElementById("quickPunchBtn");
    punchBtn.textContent = openAtt ? "Check Out" : "Check In";
    punchBtn.className = `btn btn-lg ${openAtt ? "btn-warning" : "btn-success"}`;

    document.getElementById("heroGeoPill").textContent = state.policy.enforceGeofence ? "Geofencing Active" : "Geofencing Off";
    document.getElementById("heroIpPill").textContent = state.policy.enforceIp ? "IP Whitelist Active" : "IP Check Off";

    // Department filter
    const deptSet = [...new Set(state.employees.map((e) => e.department))];
    const filterDeptEl = document.getElementById("filterDept");
    const prevDept = filterDeptEl.value;
    filterDeptEl.innerHTML = `<option value="">All Departments</option>` + deptSet.map((d) => `<option value="${d}" ${prevDept === d ? "selected" : ""}>${d}</option>`).join("");

    // Summary rows for selectedDate
    const dayRows = buildSummaryRows(selectedDate, selectedDate);
    const pendingRegs = state.regularizations.filter((r) => r.status === "submitted");

    const kpis = [
      { label: "Staff / Members", value: state.employees.length, color: "#5C055B" },
      { label: "Checked In", value: dayRows.filter((r) => r.status === "checked_in").length, color: "#922791" },
      { label: "On Time", value: dayRows.filter((r) => r.status === "on_time" || r.status === "checked_in").length, color: "#15803d" },
      { label: "Late", value: dayRows.filter((r) => r.status === "late" || r.status === "late_and_early").length, color: "#b45309" },
      { label: "Absent", value: dayRows.filter((r) => r.status === "absent").length, color: "#b91c1c" },
      { label: "Regularizations", value: pendingRegs.length, color: "#9E169C" },
    ];
    document.getElementById("kpiGrid").innerHTML = kpis.map((k) =>
      `<div class="kpi-card"><div class="kpi-label">${k.label}</div><div class="kpi-value" style="color:${k.color}">${k.value}</div></div>`
    ).join("");

    const deptFilter = filterDeptEl.value;
    const statusFilter = document.getElementById("filterStatus").value;
    const visibleRows = dayRows.filter((r) => (!deptFilter || r.department === deptFilter) && (!statusFilter || r.status === statusFilter));
    document.getElementById("attendanceTableBody").innerHTML = visibleRows.length
      ? visibleRows.map((r) => `
        <tr>
          <td><strong>${r.employeeName}</strong></td>
          <td class="muted">${r.department}</td>
          <td>${r.shiftName}</td>
          <td>${r.checkIn}</td>
          <td>${r.checkOut}</td>
          <td>${r.workedHours.toFixed(2)}h</td>
          <td>${r.lateMinutes > 0 ? `<span style="color:#b91c1c;font-weight:600">${r.lateMinutes}m</span>` : "-"}</td>
          <td>${statusPill(r.status)}</td>
        </tr>`).join("")
      : `<tr><td colspan="8" class="muted">No attendance records match the filter.</td></tr>`;

    // Pending regularizations panel
    document.getElementById("pendingRegList").innerHTML = pendingRegs.length
      ? pendingRegs.map((r) => {
          const emp = state.employees.find((e) => e.id === r.employeeId);
          return `
            <div class="item-card">
              <div class="item-head">
                <div><strong>${emp?.name || "Employee"}</strong><div class="muted">${r.ref} · ${r.date} (${r.checkIn}-${r.checkOut})</div></div>
                <span class="pill pill-warning">${r.type}</span>
              </div>
              <div class="muted mt-2">${r.reason}</div>
              <div class="inline-form mt-2">
                <button class="btn btn-sm btn-success" data-reg-action="approve" data-reg-id="${r.id}">Approve</button>
                <button class="btn btn-sm btn-danger" data-reg-action="reject" data-reg-id="${r.id}">Reject</button>
              </div>
            </div>`;
        }).join("")
      : `<div class="muted">No pending regularization requests.</div>`;

    // Active badge preview
    document.getElementById("activeBadgeCard").innerHTML = `
      ${renderQrMatrixHtml(activeEmp.qrToken)}
      <div><strong>${activeEmp.name}</strong></div>
      <div class="muted"><code>${activeEmp.qrToken}</code> · <code>${activeEmp.badge}</code></div>
    `;

    // QR Tab employee badges
    document.getElementById("employeeBadgesGrid").innerHTML = state.employees.map((e) => `
      <div class="badge-card" data-scan-code="${e.qrToken}">
        ${renderQrMatrixHtml(e.qrToken)}
        <div><strong>${e.name}</strong></div>
        <div class="muted">${e.badge} · ${e.bioUid}</div>
      </div>`).join("");

    // Regularizations tab
    document.getElementById("regEmployee").innerHTML = state.employees.map((e) =>
      `<option value="${e.id}" ${e.id === activeEmp.id ? "selected" : ""}>${e.name}</option>`
    ).join("");
    document.getElementById("regLocation").innerHTML = state.locations.map((l) =>
      `<option value="${l.id}">${l.name}</option>`
    ).join("");
    if (!document.getElementById("regDate").value) document.getElementById("regDate").value = today;

    document.getElementById("allRegList").innerHTML = state.regularizations.map((r) => {
      const emp = state.employees.find((e) => e.id === r.employeeId);
      const pillCls = r.status === "approved" ? "pill-success" : r.status === "rejected" ? "pill-danger" : "pill-warning";
      return `
        <div class="item-card">
          <div class="item-head">
            <div><strong>${emp?.name || "Employee"}</strong> · ${r.ref}<div class="muted">${r.date} (${r.checkIn}–${r.checkOut}) · ${r.type}</div></div>
            <span class="pill ${pillCls}">${r.status}</span>
          </div>
          <div class="muted mt-2">${r.reason}</div>
          ${r.status === "submitted" ? `
            <div class="inline-form mt-2">
              <button class="btn btn-sm btn-success" data-reg-action="approve" data-reg-id="${r.id}">Approve</button>
              <button class="btn btn-sm btn-danger" data-reg-action="reject" data-reg-id="${r.id}">Reject</button>
            </div>` : ""}
        </div>`;
    }).join("");

    // Reports tab
    const repFrom = document.getElementById("reportDateFrom");
    const repTo = document.getElementById("reportDateTo");
    if (!repFrom.value) repFrom.value = today;
    if (!repTo.value) repTo.value = today;
    const reportRows = buildSummaryRows(repFrom.value, repTo.value);
    document.getElementById("reportTableBody").innerHTML = reportRows.map((r) => `
      <tr>
        <td>${r.date}</td>
        <td><strong>${r.employeeName}</strong></td>
        <td>${r.department}</td>
        <td>${r.shiftName}</td>
        <td>${r.checkIn}</td>
        <td>${r.checkOut}</td>
        <td>${r.workedHours.toFixed(2)}h</td>
        <td>${r.lateMinutes}</td>
        <td>${r.earlyMinutes}</td>
        <td>${r.source}</td>
        <td>${statusPill(r.status)}</td>
      </tr>`).join("");

    // Config tab
    document.getElementById("toggleEnforceGeo").checked = state.policy.enforceGeofence;
    document.getElementById("toggleEnforceIp").checked = state.policy.enforceIp;

    document.getElementById("shiftsList").innerHTML = state.shifts.map((s) => `
      <div class="item-card">
        <div class="item-head">
          <div><strong>${s.name}</strong><div class="muted">Code: ${s.code} · Grace: ${s.graceMinutes} min</div></div>
          <span class="pill pill-info">${s.startTime}–${s.endTime}</span>
        </div>
      </div>`).join("");

    document.getElementById("locationsList").innerHTML = state.locations.map((l) => `
      <div class="item-card">
        <div class="item-head">
          <div><strong>${l.name}</strong><div class="muted">GPS: ${l.latitude.toFixed(5)}, ${l.longitude.toFixed(5)}</div></div>
          <span class="pill pill-accent">${l.radiusMeters}m</span>
        </div>
      </div>`).join("");

    // Biometric & Server tab
    document.getElementById("bioDeviceSelect").innerHTML = state.devices.map((d) =>
      `<option value="${d.id}">${d.name} (${d.code})</option>`
    ).join("");
    document.getElementById("bioLogsList").innerHTML = state.bioLogs.slice(0, 8).map((log) => `
      <div class="item-card">
        <div class="item-head">
          <div><strong>${log.identifier}</strong> · ${log.deviceName}<div class="muted">${log.punchTime} (${log.punchType})</div></div>
          <span class="pill ${log.status === "processed" ? "pill-success" : "pill-danger"}">${log.status}</span>
        </div>
      </div>`).join("");
    document.getElementById("serverUrlInput").value = state.serverUrl || "";
  }

  function switchTab(tabName) {
    document.querySelectorAll(".nav-btn").forEach((b) => b.classList.toggle("active", b.dataset.tab === tabName));
    document.querySelectorAll(".tab-panel").forEach((p) => p.classList.toggle("active", p.id === `tab-${tabName}`));
  }

  function handleRegularizationAction(id, action) {
    const reg = state.regularizations.find((r) => r.id === Number(id));
    if (!reg || reg.status !== "submitted") return;
    if (action === "approve") {
      reg.status = "approved";
      const existing = state.attendances.find((a) => a.employeeId === reg.employeeId && a.date === reg.date);
      if (existing) {
        existing.checkIn = reg.checkIn;
        existing.checkOut = reg.checkOut;
        existing.source = "regularization";
      } else {
        state.attendances.push({
          id: Date.now(),
          employeeId: reg.employeeId,
          date: reg.date,
          checkIn: reg.checkIn,
          checkOut: reg.checkOut,
          source: "regularization",
          locationId: reg.locationId,
        });
      }
      toast(`Approved ${reg.ref} and updated attendance.`);
    } else {
      reg.status = "rejected";
      toast(`Rejected ${reg.ref}.`);
    }
    saveState();
    renderAll();
  }

  async function processQrCode(rawCode) {
    const code = rawCode.trim().replace(/^ODOO-ATT:/, "");
    const emp = state.employees.find(
      (e) => e.qrToken === code || e.badge === code || e.bioUid === code
    );
    const box = document.getElementById("qrScanResult");
    box.classList.remove("hidden", "alert-success", "alert-danger");
    if (!emp) {
      box.classList.add("alert-danger");
      box.textContent = `No employee found matching "${rawCode}".`;
      return;
    }
    try {
      const res = await punchEmployee(emp, "qr_code");
      box.classList.add("alert-success");
      box.innerHTML = `<strong>${emp.name}</strong> ${res.action === "in" ? "Checked In" : "Checked Out"} at ${res.time} via QR/Badge.`;
      document.getElementById("qrCodeInput").value = "";
      renderAll();
      toast(`${emp.name}: ${res.action === "in" ? "Checked In" : "Checked Out"}`);
    } catch (err) {
      box.classList.add("alert-danger");
      box.textContent = err.message;
    }
  }

  function stopCamera() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    if (cameraStream) {
      cameraStream.getTracks().forEach((t) => t.stop());
      cameraStream = null;
    }
    document.getElementById("cameraBox").classList.add("hidden");
    document.getElementById("toggleCameraBtn").textContent = "Use Camera";
  }

  // Event wiring
  document.querySelectorAll(".nav-btn").forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.tab))
  );
  document.querySelectorAll("[data-jump]").forEach((btn) =>
    btn.addEventListener("click", () => switchTab(btn.dataset.jump))
  );

  document.getElementById("activeEmployeeSelect").addEventListener("change", (ev) => {
    state.activeEmployeeId = Number(ev.target.value);
    saveState();
    renderAll();
  });

  document.getElementById("resetDemoBtn").addEventListener("click", () => {
    state = defaultState();
    saveState();
    renderAll();
    toast("Demo data reset.");
  });

  document.getElementById("quickPunchBtn").addEventListener("click", async () => {
    const emp = state.employees.find((e) => e.id === state.activeEmployeeId);
    try {
      const res = await punchEmployee(emp, "systray");
      renderAll();
      toast(`${emp.name} ${res.action === "in" ? "checked in" : "checked out"} at ${res.time}.`);
    } catch (err) {
      toast(err.message);
    }
  });

  ["filterDate", "filterDept", "filterStatus", "reportDateFrom", "reportDateTo"].forEach((id) => {
    document.getElementById(id).addEventListener("change", renderAll);
  });

  document.getElementById("heroExportBtn").addEventListener("click", () => {
    const d = document.getElementById("filterDate").value || todayStr();
    exportCsv(d, d);
  });

  document.getElementById("exportReportCsvBtn").addEventListener("click", () => {
    const dFrom = document.getElementById("reportDateFrom").value || todayStr();
    const dTo = document.getElementById("reportDateTo").value || todayStr();
    exportCsv(dFrom, dTo);
  });

  document.body.addEventListener("click", (ev) => {
    const regBtn = ev.target.closest("[data-reg-action]");
    if (regBtn) {
      handleRegularizationAction(regBtn.dataset.regId, regBtn.dataset.regAction);
      return;
    }
    const badgeCard = ev.target.closest("[data-scan-code]");
    if (badgeCard) {
      processQrCode(badgeCard.dataset.scanCode);
    }
  });

  document.getElementById("qrScanForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    processQrCode(document.getElementById("qrCodeInput").value);
  });

  document.getElementById("toggleCameraBtn").addEventListener("click", async () => {
    if (cameraStream) {
      stopCamera();
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("Camera API unavailable in this browser.");
      return;
    }
    try {
      cameraStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      const video = document.getElementById("qrVideo");
      video.srcObject = cameraStream;
      document.getElementById("cameraBox").classList.remove("hidden");
      document.getElementById("toggleCameraBtn").textContent = "Stop Camera";
      if ("BarcodeDetector" in window) {
        const detector = new window.BarcodeDetector({ formats: ["qr_code", "code_128", "ean_13"] });
        scanTimer = setInterval(async () => {
          if (video.readyState < 2) return;
          try {
            const found = await detector.detect(video);
            if (found.length) {
              document.getElementById("qrCodeInput").value = found[0].rawValue;
              await processQrCode(found[0].rawValue);
            }
          } catch {
            // ignore transient frame read errors
          }
        }, 900);
      }
    } catch (err) {
      toast(`Camera error: ${err.message}`);
    }
  });

  document.getElementById("regForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const num = String(state.regularizations.length + 1).padStart(4, "0");
    state.regularizations.unshift({
      id: Date.now(),
      ref: `REG/2026/${num}`,
      employeeId: Number(document.getElementById("regEmployee").value),
      type: document.getElementById("regType").value,
      date: document.getElementById("regDate").value,
      locationId: Number(document.getElementById("regLocation").value),
      checkIn: document.getElementById("regCheckIn").value,
      checkOut: document.getElementById("regCheckOut").value,
      reason: document.getElementById("regReason").value.trim(),
      status: "submitted",
    });
    document.getElementById("regReason").value = "";
    saveState();
    renderAll();
    toast("Regularization request submitted.");
  });

  document.getElementById("toggleEnforceGeo").addEventListener("change", (ev) => {
    state.policy.enforceGeofence = ev.target.checked;
    saveState();
    renderAll();
  });

  document.getElementById("toggleEnforceIp").addEventListener("change", (ev) => {
    state.policy.enforceIp = ev.target.checked;
    saveState();
    renderAll();
  });

  document.getElementById("shiftForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    state.shifts.push({
      id: Date.now(),
      name: document.getElementById("shiftName").value.trim(),
      code: document.getElementById("shiftCode").value.trim(),
      startTime: document.getElementById("shiftStart").value,
      endTime: document.getElementById("shiftEnd").value,
      graceMinutes: Number(document.getElementById("shiftGrace").value || 0),
    });
    ev.target.reset();
    saveState();
    renderAll();
    toast("Shift saved.");
  });

  document.getElementById("useCurrentCoordsBtn").addEventListener("click", async () => {
    const coords = await getBrowserCoords();
    if (!coords) {
      toast("Unable to get browser GPS coordinates.");
      return;
    }
    document.getElementById("locLat").value = coords.lat.toFixed(6);
    document.getElementById("locLon").value = coords.lon.toFixed(6);
    toast("GPS coordinates populated.");
  });

  document.getElementById("locationForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    state.locations.push({
      id: Date.now(),
      name: document.getElementById("locName").value.trim(),
      code: `LOC-${state.locations.length + 1}`,
      radiusMeters: Number(document.getElementById("locRadius").value || 250),
      latitude: Number(document.getElementById("locLat").value),
      longitude: Number(document.getElementById("locLon").value),
    });
    ev.target.reset();
    saveState();
    renderAll();
    toast("Location added.");
  });

  document.getElementById("bioPushForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const ident = document.getElementById("bioEmpIdent").value.trim();
    const punchType = document.getElementById("bioPunchType").value;
    const device = state.devices.find((d) => d.id === Number(document.getElementById("bioDeviceSelect").value)) || state.devices[0];
    const box = document.getElementById("bioResult");
    box.classList.remove("hidden", "alert-success", "alert-danger", "alert-info");

    if (state.serverUrl) {
      try {
        const resp = await fetch(`${state.serverUrl.replace(/\/$/, "")}/attendance_system/biometric/push`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Device-Token": device.token,
          },
          body: JSON.stringify({ employee_identifier: ident, punch_type: punchType }),
        });
        const json = await resp.json();
        box.classList.add(resp.ok ? "alert-success" : "alert-danger");
        box.textContent = `Server response (${resp.status}): ${JSON.stringify(json)}`;
      } catch (err) {
        box.classList.add("alert-danger");
        box.textContent = `Could not reach Odoo server: ${err.message}`;
      }
      return;
    }

    const emp = state.employees.find((e) => e.bioUid === ident || e.badge === ident || e.qrToken === ident);
    if (!emp) {
      state.bioLogs.unshift({ id: Date.now(), deviceName: device.name, identifier: ident, punchTime: `${todayStr()} ${currentHHMM()}`, punchType, status: "error" });
      box.classList.add("alert-danger");
      box.textContent = `No employee matched identifier "${ident}".`;
    } else {
      try {
        const res = await punchEmployee(emp, "biometric", punchType);
        state.bioLogs.unshift({ id: Date.now(), deviceName: device.name, identifier: ident, punchTime: `${todayStr()} ${res.time}`, punchType: res.action, status: "processed" });
        box.classList.add("alert-success");
        box.textContent = `Processed ${emp.name} (${res.action}) at ${res.time}.`;
      } catch (err) {
        state.bioLogs.unshift({ id: Date.now(), deviceName: device.name, identifier: ident, punchTime: `${todayStr()} ${currentHHMM()}`, punchType, status: "error" });
        box.classList.add("alert-danger");
        box.textContent = err.message;
      }
    }
    saveState();
    renderAll();
  });

  document.getElementById("serverConfigForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    state.serverUrl = document.getElementById("serverUrlInput").value.trim();
    saveState();
    renderAll();
    toast("Server URL updated.");
  });

  document.getElementById("clearServerUrlBtn").addEventListener("click", () => {
    state.serverUrl = "";
    saveState();
    renderAll();
    toast("Switched to Browser Demo Mode.");
  });

  setInterval(() => {
    document.getElementById("liveClock").textContent = new Date().toLocaleString();
  }, 1000);
  document.getElementById("liveClock").textContent = new Date().toLocaleString();

  renderAll();
})();

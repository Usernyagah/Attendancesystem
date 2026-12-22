(() => {
  const STORAGE_KEY = "wotc_attendance_live_v1";
  const PAGE_SIZE = 25;

  const todayStr = () => new Date().toISOString().slice(0, 10);

  function defaultState() {
    return {
      activeEmployeeId: null,
      serverUrl: "",
      serverToken: "",
      policy: {
        enforceGeofence: false,
        enforceIp: false,
      },
      shifts: [
        {
          id: 1,
          name: "Learner Class Shift (08:00 - 16:00)",
          code: "WOT-LRN",
          startTime: "08:00",
          endTime: "16:00",
          graceMinutes: 15,
        },
        {
          id: 2,
          name: "Teaching Staff Shift (07:30 - 17:00)",
          code: "WOT-TCH",
          startTime: "07:30",
          endTime: "17:00",
          graceMinutes: 10,
        },
        {
          id: 3,
          name: "Non-Teaching Staff Shift (08:00 - 17:00)",
          code: "WOT-NTS",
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
      employees: [],
      attendances: [],
      regularizations: [],
      devices: [],
      bioLogs: [],
    };
  }

  let state = loadState();
  let cameraStream = null;
  let scanTimer = null;
  let dashCategory = "";
  let dashPage = 1;
  let dirCategory = "";
  let dirPage = 1;
  let reportPage = 1;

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

  function getShiftForMember(emp) {
    return state.shifts.find((s) => s.id === emp.shiftId)
      || (emp.memberType === "learner" ? state.shifts[0] : emp.memberType === "teaching_staff" ? state.shifts[1] : state.shifts[2])
      || state.shifts[0];
  }

  function categoryLabel(mtype) {
    return {
      learner: "Learner",
      teaching_staff: "Teaching Staff",
      non_teaching_staff: "Non-Teaching Staff",
    }[mtype] || mtype;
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

  function renderPagination(containerId, totalCount, page, onPageFnName) {
    const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
    const el = document.getElementById(containerId);
    if (totalPages <= 1) {
      el.innerHTML = `<span>Showing ${totalCount} record(s)</span>`;
      return;
    }
    const shown = Math.min(PAGE_SIZE, totalCount - (page - 1) * PAGE_SIZE);
    el.innerHTML = `
      <span>Showing ${shown} of ${totalCount} records (Page ${page} of ${totalPages})</span>
      <div class="inline-form">
        <button class="btn btn-sm btn-outline" data-page-target="${onPageFnName}" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""}>Prev</button>
        <button class="btn btn-sm btn-outline" data-page-target="${onPageFnName}" data-page="${page + 1}" ${page >= totalPages ? "disabled" : ""}>Next</button>
      </div>
    `;
  }

  function isServerLinked() {
    return Boolean(state.serverUrl && state.serverToken);
  }

  async function syncFromServer(dateStr = null) {
    if (!isServerLinked()) return false;
    const base = state.serverUrl.replace(/\/$/, "");
    const targetDate = dateStr || document.getElementById("filterDate").value || todayStr();
    const resp = await fetch(`${base}/attendance_system/api/overview`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${state.serverToken}`,
      },
      body: JSON.stringify({ date_str: targetDate }),
    });
    const data = await resp.json();
    if (!resp.ok || data.status !== "ok") {
      throw new Error(data.message || `Server returned ${resp.status}`);
    }
    state.policy.enforceGeofence = Boolean(data.company?.enforce_geofence);
    state.policy.enforceIp = Boolean(data.company?.enforce_ip);
    state.shifts = data.shifts || [];
    state.locations = data.locations || [];
    state.employees = data.employees || [];
    state.attendances = data.attendances || [];
    state.regularizations = data.regularizations || [];
    state.devices = data.devices || [];
    state.bioLogs = data.bioLogs || [];
    if (!state.employees.some((e) => e.id === Number(state.activeEmployeeId))) {
      state.activeEmployeeId = state.employees[0]?.id || null;
    }
    saveState();
    renderAll();
    return true;
  }

  async function punchEmployee(emp, source, forcedType = "auto") {
    if (!emp) throw new Error("No learner or staff member selected.");

    if (isServerLinked() && source !== "biometric") {
      const coords = await getBrowserCoords();
      const base = state.serverUrl.replace(/\/$/, "");
      const resp = await fetch(`${base}/attendance_system/api/punch`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${state.serverToken}`,
        },
        body: JSON.stringify({
          employee_id: emp.id,
          latitude: coords?.lat || false,
          longitude: coords?.lon || false,
          source,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || data.status !== "ok") {
        throw new Error(data.message || `Punch failed (${resp.status})`);
      }
      await syncFromServer();
      return {
        action: data.attendance_state === "checked_in" ? "in" : "out",
        time: currentHHMM(),
      };
    }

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

  function buildSummaryRows(dateFrom, dateTo, memberTypeFilter = "") {
    const rows = [];
    const cur = new Date(`${dateFrom}T00:00:00`);
    const end = new Date(`${dateTo}T00:00:00`);
    while (cur <= end) {
      const dStr = cur.toISOString().slice(0, 10);
      for (const emp of state.employees) {
        if (memberTypeFilter && emp.memberType !== memberTypeFilter) continue;
        const shift = getShiftForMember(emp);
        const dayAtts = state.attendances.filter((a) => a.employeeId === emp.id && a.date === dStr);
        const first = dayAtts[0] || null;
        const last = dayAtts[dayAtts.length - 1] || null;
        const metrics = evaluateRecord(first ? { checkIn: first.checkIn, checkOut: last.checkOut } : null, shift);
        rows.push({
          date: dStr,
          employeeId: emp.id,
          employeeName: emp.name,
          memberType: emp.memberType,
          memberTypeLabel: categoryLabel(emp.memberType),
          admissionNo: emp.admissionNo || emp.badge,
          department: emp.department,
          courseProgram: emp.courseProgram || emp.role || "",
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

  function exportCsv(dateFrom, dateTo, memberType = "") {
    const rows = buildSummaryRows(dateFrom, dateTo, memberType);
    const header = ["Date", "Category", "ID", "Name", "Department", "Course / Role", "Shift", "Check-In", "Check-Out", "Worked Hours", "Late (Min)", "Early (Min)", "Source", "Status"];
    const lines = [
      header.join(","),
      ...rows.map((r) => [
        r.date,
        `"${r.memberTypeLabel}"`,
        `"${r.admissionNo}"`,
        `"${r.employeeName}"`,
        `"${r.department}"`,
        `"${r.courseProgram}"`,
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
    a.download = `wotc_attendance_${dateFrom}_${dateTo}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast("CSV report exported.");
  }

  function renderAll() {
    const today = todayStr();
    const activeEmp = state.employees.find((e) => e.id === Number(state.activeEmployeeId)) || state.employees[0] || null;
    state.activeEmployeeId = activeEmp ? activeEmp.id : null;

    // Topbar selector
    const empSelect = document.getElementById("activeEmployeeSelect");
    empSelect.innerHTML = state.employees.length
      ? state.employees.map((e) =>
          `<option value="${e.id}" ${e.id === activeEmp.id ? "selected" : ""}>${e.name} (${categoryLabel(e.memberType)})</option>`
        ).join("")
      : `<option value="">No records loaded</option>`;

    document.getElementById("syncServerBtn").classList.toggle("hidden", !isServerLinked());

    const learnersCount = state.employees.filter((e) => e.memberType === "learner").length;
    const teachingCount = state.employees.filter((e) => e.memberType === "teaching_staff").length;
    const nonTeachingCount = state.employees.filter((e) => e.memberType === "non_teaching_staff").length;

    document.getElementById("modeBadge").textContent = isServerLinked() ? "Live Odoo 19 Connected" : "Local Data Mode";
    document.getElementById("modeText").innerHTML = isServerLinked()
      ? `Synced with Odoo 19 at <code>${state.serverUrl}</code> · Roster: <strong>${learnersCount} Learners</strong>, <strong>${teachingCount} Teaching</strong>, <strong>${nonTeachingCount} Non-Teaching</strong>.`
      : `Word Of Truth Technical &amp; Vocational Centre · Roster: <strong>${learnersCount} Learners</strong>, <strong>${teachingCount} Teaching Staff</strong>, <strong>${nonTeachingCount} Non-Teaching Staff</strong>. Add/import records or connect your Odoo 19 server.`;

    // Hero
    const filterDateEl = document.getElementById("filterDate");
    if (!filterDateEl.value) filterDateEl.value = today;
    const selectedDate = filterDateEl.value;

    const punchBtn = document.getElementById("quickPunchBtn");
    if (activeEmp) {
      const activeShift = getShiftForMember(activeEmp);
      const openAtt = state.attendances.find((a) => a.employeeId === activeEmp.id && a.date === today && !a.checkOut);
      document.getElementById("heroTitle").textContent = `Welcome, ${activeEmp.name}`;
      document.getElementById("heroSubtitle").textContent = `${categoryLabel(activeEmp.memberType)} (${activeEmp.admissionNo}) · ${activeEmp.department} · Shift: ${activeShift?.name || "Standard"} · Status: ${openAtt ? `Checked in at ${openAtt.checkIn}` : "Checked out"}`;
      punchBtn.disabled = false;
      punchBtn.textContent = openAtt ? "Check Out" : "Check In";
      punchBtn.className = `btn btn-lg ${openAtt ? "btn-warning" : "btn-success"}`;
    } else {
      document.getElementById("heroTitle").textContent = "Word of Truth Attendance System";
      document.getElementById("heroSubtitle").textContent = "No learners or staff loaded yet. Add or CSV-import your roster under Learners & Staff, or connect your Odoo 19 server under Biometric & Server.";
      punchBtn.disabled = true;
      punchBtn.textContent = "Check In";
      punchBtn.className = "btn btn-lg btn-success";
    }

    document.getElementById("heroGeoPill").textContent = state.policy.enforceGeofence ? "Geofencing Active" : "Geofencing Off";
    document.getElementById("heroIpPill").textContent = state.policy.enforceIp ? "IP Whitelist Active" : "IP Check Off";

    // Department filter
    const deptSet = [...new Set(state.employees.map((e) => e.department).filter(Boolean))];
    const filterDeptEl = document.getElementById("filterDept");
    const prevDept = filterDeptEl.value;
    filterDeptEl.innerHTML = `<option value="">All Departments</option>` + deptSet.map((d) => `<option value="${d}" ${prevDept === d ? "selected" : ""}>${d}</option>`).join("");

    // Summary rows for selectedDate
    const allDayRows = buildSummaryRows(selectedDate, selectedDate, "");
    const groups = [
      { key: "learner", label: "Learners (Students)", color: "#5C055B" },
      { key: "teaching_staff", label: "Teaching Staff", color: "#15803d" },
      { key: "non_teaching_staff", label: "Non-Teaching Staff", color: "#922791" },
    ];
    document.getElementById("groupBreakdownGrid").innerHTML = groups.map((g) => {
      const subset = allDayRows.filter((r) => r.memberType === g.key);
      const checkedIn = subset.filter((r) => r.status === "checked_in" || r.status === "on_time" || r.status === "late").length;
      const late = subset.filter((r) => r.status === "late" || r.status === "late_and_early").length;
      const absent = subset.filter((r) => r.status === "absent").length;
      return `
        <div class="group-card ${dashCategory === g.key ? "active" : ""}" data-cat-card="${g.key}">
          <div class="item-head">
            <strong style="color:${g.color}">${g.label}</strong>
            <span class="pill pill-info">${subset.length}</span>
          </div>
          <div class="group-stats">
            <span>Present/In: <strong>${checkedIn}</strong></span>
            <span>Late: <strong style="color:#b45309">${late}</strong></span>
            <span>Absent: <strong style="color:#b91c1c">${absent}</strong></span>
          </div>
        </div>`;
    }).join("");

    document.querySelectorAll("#dashCategoryTabs .cat-tab").forEach((b) =>
      b.classList.toggle("active", b.dataset.cat === dashCategory)
    );

    const catRows = dashCategory ? allDayRows.filter((r) => r.memberType === dashCategory) : allDayRows;
    const pendingRegs = state.regularizations.filter((r) => r.status === "submitted");

    const kpis = [
      { label: "Total Shown", value: catRows.length, color: "#5C055B" },
      { label: "Checked In", value: catRows.filter((r) => r.status === "checked_in").length, color: "#922791" },
      { label: "On Time", value: catRows.filter((r) => r.status === "on_time" || r.status === "checked_in").length, color: "#15803d" },
      { label: "Late", value: catRows.filter((r) => r.status === "late" || r.status === "late_and_early").length, color: "#b45309" },
      { label: "Absent", value: catRows.filter((r) => r.status === "absent").length, color: "#b91c1c" },
      { label: "Regularizations", value: pendingRegs.length, color: "#9E169C" },
    ];
    document.getElementById("kpiGrid").innerHTML = kpis.map((k) =>
      `<div class="kpi-card"><div class="kpi-label">${k.label}</div><div class="kpi-value" style="color:${k.color}">${k.value}</div></div>`
    ).join("");

    const searchQ = (document.getElementById("filterSearch").value || "").trim().toLowerCase();
    const deptFilter = filterDeptEl.value;
    const statusFilter = document.getElementById("filterStatus").value;
    const visibleRows = catRows.filter((r) => {
      if (deptFilter && r.department !== deptFilter) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (searchQ && !`${r.employeeName} ${r.admissionNo} ${r.courseProgram} ${r.department}`.toLowerCase().includes(searchQ)) return false;
      return true;
    });

    const dashTotalPages = Math.max(1, Math.ceil(visibleRows.length / PAGE_SIZE));
    if (dashPage > dashTotalPages) dashPage = dashTotalPages;
    const pagedDash = visibleRows.slice((dashPage - 1) * PAGE_SIZE, dashPage * PAGE_SIZE);

    document.getElementById("attendanceTableBody").innerHTML = pagedDash.length
      ? pagedDash.map((r) => `
        <tr>
          <td><strong>${r.employeeName}</strong><div class="muted">${r.courseProgram}</div></td>
          <td><span class="pill pill-muted">${r.memberTypeLabel}</span></td>
          <td class="muted">${r.admissionNo}</td>
          <td class="muted">${r.department}</td>
          <td>${r.checkIn}</td>
          <td>${r.checkOut}</td>
          <td>${r.workedHours.toFixed(2)}h</td>
          <td>${r.lateMinutes > 0 ? `<span style="color:#b91c1c;font-weight:600">${r.lateMinutes}m</span>` : "-"}</td>
          <td>${statusPill(r.status)}</td>
        </tr>`).join("")
      : `<tr><td colspan="9" class="muted">No attendance records yet. Add/import your roster under Learners &amp; Staff or connect your Odoo 19 server.</td></tr>`;
    renderPagination("dashPagination", visibleRows.length, dashPage, "dash");

    // Directory tab
    document.querySelectorAll("#dirCategoryTabs .cat-tab").forEach((b) =>
      b.classList.toggle("active", b.dataset.dirCat === dirCategory)
    );
    const dirQ = (document.getElementById("dirSearch").value || "").trim().toLowerCase();
    const dirMembers = state.employees.filter((e) => {
      if (dirCategory && e.memberType !== dirCategory) return false;
      if (dirQ && !`${e.name} ${e.admissionNo} ${e.department} ${e.courseProgram} ${e.bioUid}`.toLowerCase().includes(dirQ)) return false;
      return true;
    });
    const dirTotalPages = Math.max(1, Math.ceil(dirMembers.length / PAGE_SIZE));
    if (dirPage > dirTotalPages) dirPage = dirTotalPages;
    const pagedDir = dirMembers.slice((dirPage - 1) * PAGE_SIZE, dirPage * PAGE_SIZE);
    document.getElementById("directoryTableBody").innerHTML = pagedDir.length
      ? pagedDir.map((e) => `
        <tr>
          <td><code>${e.admissionNo}</code></td>
          <td><strong>${e.name}</strong></td>
          <td><span class="pill pill-info">${categoryLabel(e.memberType)}</span></td>
          <td class="muted">${e.department}</td>
          <td class="muted">${e.courseProgram || e.role}</td>
          <td class="muted"><code>${e.bioUid || "-"}</code> · <code>${e.badge || "-"}</code></td>
        </tr>`).join("")
      : `<tr><td colspan="6" class="muted">No learners or staff in directory yet. Use the form or CSV Import on the right.</td></tr>`;
    renderPagination("dirPagination", dirMembers.length, dirPage, "dir");

    // Pending regularizations panel
    document.getElementById("pendingRegList").innerHTML = pendingRegs.length
      ? pendingRegs.map((r) => {
          const emp = state.employees.find((e) => e.id === r.employeeId);
          return `
            <div class="item-card">
              <div class="item-head">
                <div><strong>${emp?.name || "Member"}</strong><div class="muted">${r.ref} · ${r.date} (${r.checkIn}-${r.checkOut})</div></div>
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
    document.getElementById("activeBadgeCard").innerHTML = activeEmp
      ? `
        ${renderQrMatrixHtml(activeEmp.qrToken || activeEmp.admissionNo)}
        <div><strong>${activeEmp.name}</strong></div>
        <div class="muted">${categoryLabel(activeEmp.memberType)} · <code>${activeEmp.admissionNo}</code> · <code>${activeEmp.bioUid || "-"}</code></div>
      `
      : `<div class="muted">Select or add a learner/staff member to preview their QR badge.</div>`;

    // QR Tab badges
    const badgeQ = (document.getElementById("badgeSearch").value || "").trim().toLowerCase();
    const matchedBadges = state.employees.filter((e) =>
      !badgeQ || `${e.name} ${e.admissionNo} ${e.bioUid} ${e.qrToken}`.toLowerCase().includes(badgeQ)
    ).slice(0, 18);
    document.getElementById("employeeBadgesGrid").innerHTML = matchedBadges.length
      ? matchedBadges.map((e) => `
        <div class="badge-card" data-scan-code="${e.qrToken || e.admissionNo}">
          ${renderQrMatrixHtml(e.qrToken || e.admissionNo)}
          <div><strong>${e.name}</strong></div>
          <div class="muted">${categoryLabel(e.memberType)}</div>
          <div class="muted"><code>${e.admissionNo}</code> · <code>${e.bioUid || "-"}</code></div>
        </div>`).join("")
      : `<div class="muted">No badges available yet. Add or import members first.</div>`;

    // Regularizations tab
    document.getElementById("regEmployee").innerHTML = state.employees.length
      ? state.employees.map((e) =>
          `<option value="${e.id}" ${activeEmp && e.id === activeEmp.id ? "selected" : ""}>${e.name} (${e.admissionNo})</option>`
        ).join("")
      : `<option value="">-- Add members first --</option>`;
    document.getElementById("regLocation").innerHTML = state.locations.map((l) =>
      `<option value="${l.id}">${l.name}</option>`
    ).join("");
    if (!document.getElementById("regDate").value) document.getElementById("regDate").value = today;

    document.getElementById("allRegList").innerHTML = state.regularizations.length
      ? state.regularizations.map((r) => {
          const emp = state.employees.find((e) => e.id === r.employeeId);
          const pillCls = r.status === "approved" ? "pill-success" : r.status === "rejected" ? "pill-danger" : "pill-warning";
          return `
            <div class="item-card">
              <div class="item-head">
                <div><strong>${emp?.name || "Member"}</strong> · ${r.ref}<div class="muted">${r.date} (${r.checkIn}–${r.checkOut}) · ${r.type}</div></div>
                <span class="pill ${pillCls}">${r.status}</span>
              </div>
              <div class="muted mt-2">${r.reason}</div>
              ${r.status === "submitted" ? `
                <div class="inline-form mt-2">
                  <button class="btn btn-sm btn-success" data-reg-action="approve" data-reg-id="${r.id}">Approve</button>
                  <button class="btn btn-sm btn-danger" data-reg-action="reject" data-reg-id="${r.id}">Reject</button>
                </div>` : ""}
            </div>`;
        }).join("")
      : `<div class="muted">No regularization requests recorded yet.</div>`;

    // Reports tab
    const repFrom = document.getElementById("reportDateFrom");
    const repTo = document.getElementById("reportDateTo");
    const repCat = document.getElementById("reportCategory").value;
    if (!repFrom.value) repFrom.value = today;
    if (!repTo.value) repTo.value = today;
    const reportRows = buildSummaryRows(repFrom.value, repTo.value, repCat);
    const repTotalPages = Math.max(1, Math.ceil(reportRows.length / PAGE_SIZE));
    if (reportPage > repTotalPages) reportPage = repTotalPages;
    const pagedReport = reportRows.slice((reportPage - 1) * PAGE_SIZE, reportPage * PAGE_SIZE);
    document.getElementById("reportTableBody").innerHTML = pagedReport.length
      ? pagedReport.map((r) => `
        <tr>
          <td>${r.date}</td>
          <td><span class="pill pill-muted">${r.memberTypeLabel}</span></td>
          <td><code>${r.admissionNo}</code></td>
          <td><strong>${r.employeeName}</strong></td>
          <td>${r.department}</td>
          <td>${r.shiftName}</td>
          <td>${r.checkIn}</td>
          <td>${r.checkOut}</td>
          <td>${r.workedHours.toFixed(2)}h</td>
          <td>${r.lateMinutes}</td>
          <td>${statusPill(r.status)}</td>
        </tr>`).join("")
      : `<tr><td colspan="11" class="muted">No summary records for this date range.</td></tr>`;
    renderPagination("reportPagination", reportRows.length, reportPage, "report");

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
    document.getElementById("bioDeviceSelect").innerHTML = state.devices.length
      ? state.devices.map((d) => `<option value="${d.id}">${d.name} (${d.code})</option>`).join("")
      : `<option value="">-- Register a biometric device below --</option>`;
    document.getElementById("bioLogsList").innerHTML = state.bioLogs.length
      ? state.bioLogs.slice(0, 8).map((log) => `
        <div class="item-card">
          <div class="item-head">
            <div><strong>${log.identifier}</strong> · ${log.deviceName}<div class="muted">${log.punchTime} (${log.punchType})</div></div>
            <span class="pill ${log.status === "processed" ? "pill-success" : "pill-danger"}">${log.status}</span>
          </div>
        </div>`).join("")
      : `<div class="muted">No biometric device logs recorded yet.</div>`;
    document.getElementById("serverUrlInput").value = state.serverUrl || "";
    document.getElementById("serverTokenInput").value = state.serverToken || "";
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
    const box = document.getElementById("qrScanResult");
    box.classList.remove("hidden", "alert-success", "alert-danger");

    if (isServerLinked()) {
      try {
        const coords = await getBrowserCoords();
        const base = state.serverUrl.replace(/\/$/, "");
        const resp = await fetch(`${base}/attendance_system/api/punch`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${state.serverToken}`,
          },
          body: JSON.stringify({
            code,
            latitude: coords?.lat || false,
            longitude: coords?.lon || false,
            source: "qr_code",
          }),
        });
        const data = await resp.json();
        if (!resp.ok || data.status !== "ok") {
          throw new Error(data.message || `Scan failed (${resp.status})`);
        }
        box.classList.add("alert-success");
        box.innerHTML = `<strong>${data.employee_name}</strong> (${categoryLabel(data.member_type)}) ${data.attendance_state === "checked_in" ? "Checked In" : "Checked Out"} (${data.attendance_status}).`;
        document.getElementById("qrCodeInput").value = "";
        await syncFromServer();
        toast(`${data.employee_name}: ${data.attendance_state === "checked_in" ? "Checked In" : "Checked Out"}`);
      } catch (err) {
        box.classList.add("alert-danger");
        box.textContent = err.message;
      }
      return;
    }

    const emp = state.employees.find(
      (e) => e.qrToken === code || e.badge === code || e.bioUid === code || e.admissionNo === code
    );
    if (!emp) {
      box.classList.add("alert-danger");
      box.textContent = `No learner or staff member found matching "${rawCode}".`;
      return;
    }
    try {
      const res = await punchEmployee(emp, "qr_code");
      box.classList.add("alert-success");
      box.innerHTML = `<strong>${emp.name}</strong> (${categoryLabel(emp.memberType)}) ${res.action === "in" ? "Checked In" : "Checked Out"} at ${res.time} via QR/Badge.`;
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
    state.activeEmployeeId = Number(ev.target.value) || null;
    saveState();
    renderAll();
  });

  document.getElementById("syncServerBtn").addEventListener("click", async () => {
    try {
      await syncFromServer();
      toast("Synced live records from Odoo 19.");
    } catch (err) {
      toast(`Sync failed: ${err.message}`);
    }
  });

  document.getElementById("resetDataBtn").addEventListener("click", () => {
    state = defaultState();
    dashCategory = "";
    dashPage = 1;
    dirCategory = "";
    dirPage = 1;
    reportPage = 1;
    saveState();
    renderAll();
    toast("Local browser records cleared.");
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

  ["filterDate", "filterDept", "filterStatus", "reportDateFrom", "reportDateTo", "reportCategory"].forEach((id) => {
    document.getElementById(id).addEventListener("change", async () => {
      dashPage = 1;
      reportPage = 1;
      if (id === "filterDate" && isServerLinked()) {
        try {
          await syncFromServer(document.getElementById("filterDate").value);
          return;
        } catch (err) {
          toast(`Sync failed: ${err.message}`);
        }
      }
      renderAll();
    });
  });

  document.getElementById("filterSearch").addEventListener("input", () => {
    dashPage = 1;
    renderAll();
  });
  document.getElementById("dirSearch").addEventListener("input", () => {
    dirPage = 1;
    renderAll();
  });
  document.getElementById("badgeSearch").addEventListener("input", renderAll);

  document.getElementById("heroExportBtn").addEventListener("click", () => {
    const d = document.getElementById("filterDate").value || todayStr();
    exportCsv(d, d, dashCategory);
  });

  document.getElementById("exportReportCsvBtn").addEventListener("click", () => {
    const dFrom = document.getElementById("reportDateFrom").value || todayStr();
    const dTo = document.getElementById("reportDateTo").value || todayStr();
    const cat = document.getElementById("reportCategory").value;
    exportCsv(dFrom, dTo, cat);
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
      return;
    }
    const catCard = ev.target.closest("[data-cat-card]");
    if (catCard) {
      dashCategory = dashCategory === catCard.dataset.catCard ? "" : catCard.dataset.catCard;
      dashPage = 1;
      renderAll();
      return;
    }
    const dashTab = ev.target.closest("[data-cat]");
    if (dashTab) {
      dashCategory = dashTab.dataset.cat;
      dashPage = 1;
      renderAll();
      return;
    }
    const dirTab = ev.target.closest("[data-dir-cat]");
    if (dirTab) {
      dirCategory = dirTab.dataset.dirCat;
      dirPage = 1;
      renderAll();
      return;
    }
    const pageBtn = ev.target.closest("[data-page-target]");
    if (pageBtn && !pageBtn.disabled) {
      const target = pageBtn.dataset.pageTarget;
      const p = Number(pageBtn.dataset.page);
      if (target === "dash") dashPage = p;
      else if (target === "dir") dirPage = p;
      else if (target === "report") reportPage = p;
      renderAll();
    }
  });

  document.getElementById("addMemberForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    const name = document.getElementById("newMemberName").value.trim();
    const memberType = document.getElementById("newMemberType").value;
    const admId = document.getElementById("newMemberId").value.trim();
    const dept = document.getElementById("newMemberDept").value.trim();
    const course = document.getElementById("newMemberCourse").value.trim();
    const shiftId = memberType === "learner" ? 1 : memberType === "teaching_staff" ? 2 : 3;
    const newId = Date.now();
    state.employees.push({
      id: newId,
      name,
      memberType,
      admissionNo: admId,
      department: dept,
      courseProgram: course,
      shiftId,
      badge: admId,
      bioUid: `BIO-${admId}`,
      qrToken: `WOT-QR-${admId}`,
      role: categoryLabel(memberType),
    });
    if (!state.activeEmployeeId) state.activeEmployeeId = newId;
    ev.target.reset();
    saveState();
    renderAll();
    toast(`Added ${name} (${categoryLabel(memberType)}) to directory.`);
  });

  document.getElementById("downloadCsvTemplateBtn").addEventListener("click", () => {
    const csvContent = "name,member_type,admission_number,department,course_program,biometric_uid";
    const blob = new Blob([csvContent + "\n"], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "wotc_roster_template.csv";
    a.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("csvImportInput").addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    if (lines.length < 2) {
      toast("CSV file has no data rows.");
      return;
    }
    const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
    let added = 0;
    for (let i = 1; i < lines.length; i++) {
      const cols = lines[i].split(",").map((c) => c.trim().replace(/^"|"$/g, ""));
      const row = {};
      headers.forEach((h, idx) => { row[h] = cols[idx] || ""; });
      if (!row.name) continue;
      const mtype = ["learner", "teaching_staff", "non_teaching_staff"].includes(row.member_type) ? row.member_type : "learner";
      const adm = row.admission_number || `WOT-${Date.now()}-${i}`;
      state.employees.push({
        id: Date.now() + i,
        name: row.name,
        memberType: mtype,
        admissionNo: adm,
        department: row.department || "General",
        courseProgram: row.course_program || "",
        shiftId: mtype === "learner" ? 1 : mtype === "teaching_staff" ? 2 : 3,
        badge: adm,
        bioUid: row.biometric_uid || `BIO-${adm}`,
        qrToken: `WOT-QR-${adm}`,
        role: categoryLabel(mtype),
      });
      added++;
    }
    if (!state.activeEmployeeId && state.employees.length) {
      state.activeEmployeeId = state.employees[0].id;
    }
    ev.target.value = "";
    saveState();
    renderAll();
    toast(`Imported ${added} records from CSV.`);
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
    const empId = Number(document.getElementById("regEmployee").value);
    if (!empId) {
      toast("Please add a learner or staff member first.");
      return;
    }
    const num = String(state.regularizations.length + 1).padStart(4, "0");
    state.regularizations.unshift({
      id: Date.now(),
      ref: `REG/2026/${num}`,
      employeeId: empId,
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

  document.getElementById("addDeviceForm").addEventListener("submit", (ev) => {
    ev.preventDefault();
    state.devices.push({
      id: Date.now(),
      name: document.getElementById("bioDevName").value.trim(),
      code: document.getElementById("bioDevCode").value.trim(),
      token: document.getElementById("bioDevToken").value.trim(),
    });
    ev.target.reset();
    saveState();
    renderAll();
    toast("Biometric device registered.");
  });

  document.getElementById("bioPushForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const ident = document.getElementById("bioEmpIdent").value.trim();
    const punchType = document.getElementById("bioPunchType").value;
    const device = state.devices.find((d) => d.id === Number(document.getElementById("bioDeviceSelect").value)) || state.devices[0];
    const box = document.getElementById("bioResult");
    box.classList.remove("hidden", "alert-success", "alert-danger", "alert-info");

    const pushToken = device?.token || state.serverToken;
    if (state.serverUrl && pushToken) {
      try {
        const resp = await fetch(`${state.serverUrl.replace(/\/$/, "")}/attendance_system/biometric/push`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Authorization": `Bearer ${pushToken}`,
          },
          body: JSON.stringify({ employee_identifier: ident, punch_type: punchType }),
        });
        const json = await resp.json();
        box.classList.add(resp.ok ? "alert-success" : "alert-danger");
        box.textContent = `Server response (${resp.status}): ${JSON.stringify(json)}`;
        if (resp.ok && isServerLinked()) {
          await syncFromServer();
        }
      } catch (err) {
        box.classList.add("alert-danger");
        box.textContent = `Could not reach Odoo server: ${err.message}`;
      }
      return;
    }

    if (!device) {
      box.classList.add("alert-danger");
      box.textContent = "Register a biometric device or connect an Odoo 19 server first.";
      return;
    }

    const emp = state.employees.find((e) => e.bioUid === ident || e.badge === ident || e.qrToken === ident || e.admissionNo === ident);
    if (!emp) {
      state.bioLogs.unshift({ id: Date.now(), deviceName: device.name, identifier: ident, punchTime: `${todayStr()} ${currentHHMM()}`, punchType, status: "error" });
      box.classList.add("alert-danger");
      box.textContent = `No learner or staff matched identifier "${ident}".`;
    } else {
      try {
        const res = await punchEmployee(emp, "biometric", punchType);
        state.bioLogs.unshift({ id: Date.now(), deviceName: device.name, identifier: ident, punchTime: `${todayStr()} ${res.time}`, punchType: res.action, status: "processed" });
        box.classList.add("alert-success");
        box.textContent = `Processed ${emp.name} (${categoryLabel(emp.memberType)}, ${res.action}) at ${res.time}.`;
      } catch (err) {
        state.bioLogs.unshift({ id: Date.now(), deviceName: device.name, identifier: ident, punchTime: `${todayStr()} ${currentHHMM()}`, punchType, status: "error" });
        box.classList.add("alert-danger");
        box.textContent = err.message;
      }
    }
    saveState();
    renderAll();
  });

  document.getElementById("serverConfigForm").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    state.serverUrl = document.getElementById("serverUrlInput").value.trim();
    state.serverToken = document.getElementById("serverTokenInput").value.trim();
    saveState();
    if (isServerLinked()) {
      try {
        await syncFromServer();
        toast("Connected and synced with live Odoo 19 server.");
      } catch (err) {
        renderAll();
        toast(`Saved URL, but sync failed: ${err.message}`);
      }
    } else {
      renderAll();
      toast("Provide both Server URL and Device API Token to sync live data.");
    }
  });

  document.getElementById("clearServerUrlBtn").addEventListener("click", () => {
    state.serverUrl = "";
    state.serverToken = "";
    saveState();
    renderAll();
    toast("Disconnected from Odoo server.");
  });

  setInterval(() => {
    document.getElementById("liveClock").textContent = new Date().toLocaleString();
  }, 1000);
  document.getElementById("liveClock").textContent = new Date().toLocaleString();

  renderAll();
  if (isServerLinked()) {
    syncFromServer().catch(() => {});
  }
})();

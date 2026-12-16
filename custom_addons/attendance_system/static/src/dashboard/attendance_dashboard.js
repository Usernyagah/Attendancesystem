import { Component, onWillStart, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { rpc } from "@web/core/network/rpc";
import { useService } from "@web/core/utils/hooks";

export class AttendanceDashboard extends Component {
    static template = "attendance_system.Dashboard";
    static props = ["*"];

    setup() {
        this.actionService = useService("action");
        this.notification = useService("notification");

        const today = new Date().toISOString().slice(0, 10);
        this.state = useState({
            loading: true,
            punching: false,
            date: today,
            departmentId: "",
            statusFilter: "",
            data: {},
        });

        onWillStart(async () => {
            await this.loadData();
        });
    }

    async loadData() {
        this.state.loading = true;
        try {
            const data = await rpc("/attendance_system/dashboard/data", {
                date_str: this.state.date,
                department_id: this.state.departmentId || false,
            });
            this.state.data = data;
        } finally {
            this.state.loading = false;
        }
    }

    get filteredRows() {
        const rows = this.state.data.rows || [];
        if (!this.state.statusFilter) {
            return rows;
        }
        return rows.filter((r) => r.status === this.state.statusFilter);
    }

    formatHours(val) {
        const num = Number(val || 0);
        const h = Math.floor(num);
        const m = Math.round((num - h) * 60);
        return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    }

    statusLabel(status) {
        const labels = {
            on_time: "On Time",
            checked_in: "Checked In",
            late: "Late",
            early_leave: "Early Leave",
            late_and_early: "Late & Early",
            absent: "Absent",
            off_day: "Off Day",
        };
        return labels[status] || status;
    }

    statusBadgeClass(status) {
        const classes = {
            on_time: "bg-success-subtle text-success",
            checked_in: "bg-info-subtle text-info",
            late: "bg-warning-subtle text-warning",
            early_leave: "bg-warning-subtle text-warning",
            late_and_early: "bg-danger-subtle text-danger",
            absent: "bg-danger-subtle text-danger",
            off_day: "bg-light text-muted",
        };
        return classes[status] || "bg-light text-dark";
    }

    async onDateChange(ev) {
        this.state.date = ev.target.value;
        await this.loadData();
    }

    async onDepartmentChange(ev) {
        this.state.departmentId = ev.target.value;
        await this.loadData();
    }

    onStatusFilterChange(ev) {
        this.state.statusFilter = ev.target.value;
    }

    _getBrowserCoords() {
        return new Promise((resolve) => {
            if (!navigator.geolocation) {
                resolve({ latitude: false, longitude: false });
                return;
            }
            navigator.geolocation.getCurrentPosition(
                (pos) => resolve({
                    latitude: pos.coords.latitude,
                    longitude: pos.coords.longitude,
                }),
                () => resolve({ latitude: false, longitude: false }),
                { timeout: 5000 }
            );
        });
    }

    async onQuickPunch() {
        this.state.punching = true;
        try {
            const coords = await this._getBrowserCoords();
            const res = await rpc("/attendance_system/dashboard/quick_punch", coords);
            this.notification.add(
                res.attendance_state === "checked_in"
                    ? "Checked in successfully."
                    : "Checked out successfully.",
                { type: "success" }
            );
            await this.loadData();
        } catch (err) {
            this.notification.add(err.data?.message || err.message || "Punch failed.", {
                type: "danger",
                sticky: true,
            });
        } finally {
            this.state.punching = false;
        }
    }

    async onRegularizationAction(regId, action) {
        try {
            await rpc("/attendance_system/dashboard/regularization_action", {
                reg_id: regId,
                action,
            });
            this.notification.add(
                action === "approve" ? "Regularization approved." : "Regularization rejected.",
                { type: "success" }
            );
            await this.loadData();
        } catch (err) {
            this.notification.add(err.data?.message || err.message || "Action failed.", {
                type: "danger",
            });
        }
    }

    openQrScanner() {
        this.actionService.doAction("attendance_system.action_attendance_system_qr_scanner");
    }

    openNewRegularization() {
        this.actionService.doAction({
            type: "ir.actions.act_window",
            name: "New Regularization Request",
            res_model: "attendance.regularization",
            views: [[false, "form"]],
            target: "current",
        });
    }

    openAllRegularizations() {
        this.actionService.doAction("attendance_system.action_attendance_regularization");
    }

    exportCsv() {
        window.location.href = `/attendance_system/export/summary?date_from=${this.state.date}&date_to=${this.state.date}`;
    }
}

registry.category("actions").add("attendance_system.dashboard", AttendanceDashboard);

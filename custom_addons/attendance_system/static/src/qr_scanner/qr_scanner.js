import { Component, onWillUnmount, useRef, useState } from "@odoo/owl";
import { registry } from "@web/core/registry";
import { rpc } from "@web/core/network/rpc";
import { useService } from "@web/core/utils/hooks";

export class AttendanceQrScanner extends Component {
    static template = "attendance_system.QrScanner";
    static props = ["*"];

    setup() {
        this.notification = useService("notification");
        this.videoRef = useRef("video");
        this.stream = null;
        this.scanInterval = null;

        this.state = useState({
            code: "",
            scanning: false,
            cameraActive: false,
            result: null,
        });

        onWillUnmount(() => {
            this.stopCamera();
        });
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
                { timeout: 4000 }
            );
        });
    }

    async submitCode(rawCode) {
        const code = (rawCode || "").trim();
        if (!code || this.state.scanning) {
            return;
        }
        this.state.scanning = true;
        try {
            const coords = await this._getBrowserCoords();
            const res = await rpc("/attendance_system/qr/scan", {
                code,
                ...coords,
            });
            this.state.result = res;
            if (res.status === "success") {
                this.state.code = "";
                this.notification.add(
                    `${res.employee_name}: ${res.attendance_state === "checked_in" ? "Checked In" : "Checked Out"}`,
                    { type: "success" }
                );
            }
        } catch (err) {
            this.state.result = {
                status: "error",
                message: err.data?.message || err.message || "Scan failed.",
            };
        } finally {
            this.state.scanning = false;
        }
    }

    async onSubmitCode() {
        await this.submitCode(this.state.code);
    }

    async toggleCamera() {
        if (this.state.cameraActive) {
            this.stopCamera();
            return;
        }
        if (!navigator.mediaDevices?.getUserMedia) {
            this.notification.add("Camera API is not available in this browser.", { type: "warning" });
            return;
        }
        try {
            this.stream = await navigator.mediaDevices.getUserMedia({
                video: { facingMode: "environment" },
            });
            this.state.cameraActive = true;
            setTimeout(() => {
                if (this.videoRef.el) {
                    this.videoRef.el.srcObject = this.stream;
                }
                this._startBarcodeLoop();
            }, 150);
        } catch (err) {
            this.notification.add(`Could not access camera: ${err.message}`, { type: "danger" });
        }
    }

    _startBarcodeLoop() {
        if (!("BarcodeDetector" in window)) {
            this.notification.add(
                "Live camera QR decoding is unsupported in this browser; please use a handheld scanner or enter the code manually.",
                { type: "info" }
            );
            return;
        }
        const detector = new window.BarcodeDetector({ formats: ["qr_code", "code_128", "ean_13"] });
        this.scanInterval = setInterval(async () => {
            if (!this.videoRef.el || this.videoRef.el.readyState < 2 || this.state.scanning) {
                return;
            }
            try {
                const barcodes = await detector.detect(this.videoRef.el);
                if (barcodes.length) {
                    const detected = barcodes[0].rawValue;
                    this.state.code = detected;
                    await this.submitCode(detected);
                }
            } catch {
                // ignore transient frame read errors
            }
        }, 800);
    }

    stopCamera() {
        if (this.scanInterval) {
            clearInterval(this.scanInterval);
            this.scanInterval = null;
        }
        if (this.stream) {
            this.stream.getTracks().forEach((t) => t.stop());
            this.stream = null;
        }
        this.state.cameraActive = false;
    }
}

registry.category("actions").add("attendance_system.qr_scanner", AttendanceQrScanner);

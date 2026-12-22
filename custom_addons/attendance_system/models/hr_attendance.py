import pytz

from odoo import api, fields, models


class HrAttendance(models.Model):
    _inherit = 'hr.attendance'

    member_type = fields.Selection(
        related='employee_id.member_type',
        string='Category',
        store=True,
        readonly=True,
    )
    shift_id = fields.Many2one(
        'attendance.shift',
        string='Shift',
        compute='_compute_shift_id',
        store=True,
        readonly=False,
    )
    late_minutes = fields.Integer(
        string='Late (Min)',
        compute='_compute_shift_metrics',
        store=True,
    )
    early_leave_minutes = fields.Integer(
        string='Early Leave (Min)',
        compute='_compute_shift_metrics',
        store=True,
    )
    attendance_status = fields.Selection(
        [
            ('on_time', 'On Time'),
            ('late', 'Late'),
            ('early_leave', 'Early Leave'),
            ('late_and_early', 'Late & Early'),
        ],
        string='Punctuality',
        compute='_compute_shift_metrics',
        store=True,
    )
    sync_source = fields.Selection(
        [
            ('manual', 'Manual'),
            ('systray', 'Web Check-In'),
            ('kiosk', 'Kiosk / Badge'),
            ('qr_code', 'QR Code'),
            ('biometric', 'Biometric Device'),
            ('regularization', 'Regularization'),
        ],
        string='Source',
        default='manual',
        tracking=True,
    )
    location_id = fields.Many2one('attendance.location', string='Verified Location', tracking=True)
    distance_meters = fields.Float(string='Distance (m)', digits=(10, 2), readonly=True)
    location_verified = fields.Boolean(string='Location Verified', default=False, readonly=True)
    device_id = fields.Many2one('attendance.biometric.device', string='Biometric Device', readonly=True)
    regularization_id = fields.Many2one('attendance.regularization', string='Regularization', readonly=True)

    @api.depends(
        'employee_id',
        'employee_id.member_type',
        'employee_id.attendance_shift_id',
        'employee_id.company_id.default_attendance_shift_id',
        'employee_id.company_id.learner_shift_id',
        'employee_id.company_id.teaching_shift_id',
        'employee_id.company_id.non_teaching_shift_id',
    )
    def _compute_shift_id(self):
        for att in self:
            if not att.shift_id and att.employee_id:
                att.shift_id = att.employee_id._get_effective_shift()

    @api.depends('check_in', 'check_out', 'shift_id', 'employee_id')
    def _compute_shift_metrics(self):
        for att in self:
            shift = att.shift_id or (att.employee_id._get_effective_shift() if att.employee_id else False)
            if not shift or not att.check_in or not att.employee_id:
                att.late_minutes = 0
                att.early_leave_minutes = 0
                att.attendance_status = 'on_time'
                continue

            tz_name = att.employee_id._get_tz() or 'UTC'
            tz = pytz.timezone(tz_name)
            local_in_date = pytz.utc.localize(att.check_in).astimezone(tz).date()
            shift_start_utc, shift_end_utc = shift.get_shift_bounds_utc(local_in_date, tz_name=tz_name)

            late_min = 0
            if att.check_in > shift_start_utc:
                diff_min = int((att.check_in - shift_start_utc).total_seconds() // 60)
                if diff_min > (shift.grace_late_minutes or 0):
                    late_min = diff_min

            early_min = 0
            if att.check_out and att.check_out < shift_end_utc:
                diff_min = int((shift_end_utc - att.check_out).total_seconds() // 60)
                if diff_min > (shift.grace_early_minutes or 0):
                    early_min = diff_min

            att.late_minutes = late_min
            att.early_leave_minutes = early_min
            if late_min > 0 and early_min > 0:
                att.attendance_status = 'late_and_early'
            elif late_min > 0:
                att.attendance_status = 'late'
            elif early_min > 0:
                att.attendance_status = 'early_leave'
            else:
                att.attendance_status = 'on_time'

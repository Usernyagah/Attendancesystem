from odoo import fields, models


class ResCompany(models.Model):
    _inherit = 'res.company'

    default_attendance_shift_id = fields.Many2one(
        'attendance.shift',
        string='Default Work Shift',
    )
    attendance_enforce_geofence = fields.Boolean(
        string='Enforce GPS Geofencing',
        default=False,
    )
    attendance_enforce_ip = fields.Boolean(
        string='Enforce IP Whitelist',
        default=False,
    )
    attendance_system_brand_name = fields.Char(
        string='System Brand Name',
        default='Word of Truth Attendance System',
    )
    attendance_focus_mode = fields.Boolean(
        string='Focused Attendance UI',
        default=True,
        help='Hide unrelated Odoo apps from the main navigation so users focus on the Attendance System.',
    )

    def write(self, vals):
        res = super().write(vals)
        if 'attendance_focus_mode' in vals:
            self.env.registry.clear_cache()
        return res

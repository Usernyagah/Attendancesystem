import base64

from odoo import api, fields, models
from odoo.tools import file_open


class ResCompany(models.Model):
    _inherit = 'res.company'

    default_attendance_shift_id = fields.Many2one(
        'attendance.shift',
        string='Default Work Shift',
    )
    learner_shift_id = fields.Many2one(
        'attendance.shift',
        string='Default Learner Shift',
    )
    teaching_shift_id = fields.Many2one(
        'attendance.shift',
        string='Default Teaching Staff Shift',
    )
    non_teaching_shift_id = fields.Many2one(
        'attendance.shift',
        string='Default Non-Teaching Staff Shift',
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

    @api.model
    def _apply_wotc_branding(self):
        company = self.env.ref('base.main_company', raise_if_not_found=False)
        if not company:
            return
        vals = {
            'name': 'Word Of Truth Technical & Vocational Centre',
            'street': 'Maai Mahiu Town, Muthaiga Estate',
            'city': 'Maai Mahiu, Naivasha',
            'email': 'info@wordoftruthcentre.co.ke',
            'phone': '+254 705 379 234',
            'website': 'https://wordoftruthcentre.co.ke',
            'attendance_system_brand_name': 'Word of Truth Attendance System',
            'attendance_from_systray': True,
            'attendance_device_tracking': True,
            'absence_management': True,
            'attendance_focus_mode': True,
        }
        shift_lrn = self.env.ref('attendance_system.shift_learner', raise_if_not_found=False)
        shift_tch = self.env.ref('attendance_system.shift_teaching_staff', raise_if_not_found=False)
        shift_nts = self.env.ref('attendance_system.shift_non_teaching_staff', raise_if_not_found=False)
        if shift_lrn:
            vals['learner_shift_id'] = shift_lrn.id
        if shift_tch:
            vals['teaching_shift_id'] = shift_tch.id
        if shift_nts:
            vals['non_teaching_shift_id'] = shift_nts.id
        try:
            with file_open('attendance_system/static/src/img/wotc-emblem.png', 'rb') as fp:
                vals['logo'] = base64.b64encode(fp.read())
        except FileNotFoundError:
            pass
        company.sudo().write(vals)

    def write(self, vals):
        res = super().write(vals)
        if 'attendance_focus_mode' in vals:
            self.env.registry.clear_cache()
        return res

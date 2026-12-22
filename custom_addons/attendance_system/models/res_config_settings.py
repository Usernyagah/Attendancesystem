from odoo import fields, models


class ResConfigSettings(models.TransientModel):
    _inherit = 'res.config.settings'

    default_attendance_shift_id = fields.Many2one(
        related='company_id.default_attendance_shift_id',
        readonly=False,
    )
    learner_shift_id = fields.Many2one(
        related='company_id.learner_shift_id',
        readonly=False,
    )
    teaching_shift_id = fields.Many2one(
        related='company_id.teaching_shift_id',
        readonly=False,
    )
    non_teaching_shift_id = fields.Many2one(
        related='company_id.non_teaching_shift_id',
        readonly=False,
    )
    attendance_enforce_geofence = fields.Boolean(
        related='company_id.attendance_enforce_geofence',
        readonly=False,
    )
    attendance_enforce_ip = fields.Boolean(
        related='company_id.attendance_enforce_ip',
        readonly=False,
    )
    attendance_system_brand_name = fields.Char(
        related='company_id.attendance_system_brand_name',
        readonly=False,
    )
    attendance_focus_mode = fields.Boolean(
        related='company_id.attendance_focus_mode',
        readonly=False,
    )

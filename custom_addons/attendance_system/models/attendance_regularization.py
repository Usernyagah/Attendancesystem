from odoo import api, fields, models, _
from odoo.exceptions import AccessError, UserError, ValidationError


class AttendanceRegularization(models.Model):
    _name = 'attendance.regularization'
    _description = 'Attendance Regularization Request'
    _inherit = ['mail.thread', 'mail.activity.mixin']
    _order = 'create_date desc, id desc'

    name = fields.Char(
        string='Reference',
        required=True,
        copy=False,
        readonly=True,
        default=lambda self: _('New'),
    )
    employee_id = fields.Many2one(
        'hr.employee',
        string='Employee',
        required=True,
        default=lambda self: self.env.user.employee_id,
        tracking=True,
    )
    department_id = fields.Many2one(
        'hr.department',
        related='employee_id.department_id',
        store=True,
        readonly=True,
    )
    company_id = fields.Many2one(
        'res.company',
        related='employee_id.company_id',
        store=True,
        readonly=True,
    )
    manager_id = fields.Many2one(
        'res.users',
        string='Approver',
        compute='_compute_manager_id',
        store=True,
        readonly=False,
        tracking=True,
    )
    request_type = fields.Selection(
        [
            ('missed_checkin', 'Missed Check-In'),
            ('missed_checkout', 'Missed Check-Out'),
            ('missed_both', 'Missed Full Day Punch'),
            ('time_correction', 'Time Correction'),
        ],
        string='Request Type',
        required=True,
        default='missed_checkout',
        tracking=True,
    )
    attendance_id = fields.Many2one(
        'hr.attendance',
        string='Existing Attendance',
        domain="[('employee_id', '=', employee_id)]",
        help='Optional existing attendance record to correct or close.',
    )
    date = fields.Date(
        string='Attendance Date',
        required=True,
        default=fields.Date.context_today,
        tracking=True,
    )
    requested_check_in = fields.Datetime(
        string='Requested Check-In',
        required=True,
        tracking=True,
    )
    requested_check_out = fields.Datetime(
        string='Requested Check-Out',
        required=True,
        tracking=True,
    )
    location_id = fields.Many2one(
        'attendance.location',
        string='Work Location',
    )
    reason = fields.Text(string='Reason', required=True, tracking=True)
    rejection_reason = fields.Text(string='Rejection Reason', tracking=True)
    state = fields.Selection(
        [
            ('draft', 'Draft'),
            ('submitted', 'Pending Approval'),
            ('approved', 'Approved'),
            ('rejected', 'Rejected'),
            ('cancelled', 'Cancelled'),
        ],
        string='Status',
        default='draft',
        required=True,
        tracking=True,
    )
    approved_by_id = fields.Many2one('res.users', string='Reviewed By', readonly=True)
    approved_date = fields.Datetime(string='Reviewed On', readonly=True)
    created_attendance_id = fields.Many2one('hr.attendance', string='Applied Attendance', readonly=True)

    @api.depends('employee_id')
    def _compute_manager_id(self):
        for rec in self:
            rec.manager_id = (
                rec.employee_id.attendance_manager_id
                or rec.employee_id.parent_id.user_id
                or False
            )

    @api.onchange('attendance_id')
    def _onchange_attendance_id(self):
        for rec in self:
            if rec.attendance_id:
                rec.requested_check_in = rec.attendance_id.check_in
                if rec.attendance_id.check_out:
                    rec.requested_check_out = rec.attendance_id.check_out
                rec.date = rec.attendance_id.date

    @api.constrains('requested_check_in', 'requested_check_out')
    def _check_times(self):
        for rec in self:
            if rec.requested_check_in and rec.requested_check_out and rec.requested_check_out <= rec.requested_check_in:
                raise ValidationError(_('Requested Check-Out must be after Requested Check-In.'))

    @api.model_create_multi
    def create(self, vals_list):
        for vals in vals_list:
            if vals.get('name', _('New')) == _('New'):
                vals['name'] = self.env['ir.sequence'].next_by_code('attendance.regularization') or _('New')
        return super().create(vals_list)

    def _check_approver_rights(self):
        if self.env.user.has_group('hr_attendance.group_hr_attendance_user'):
            return
        is_officer = self.env.user.has_group('hr_attendance.group_hr_attendance_officer')
        for rec in self:
            if not (is_officer and (rec.manager_id == self.env.user or rec.employee_id.attendance_manager_id == self.env.user)):
                raise AccessError(_('Only an Attendance Officer or Administrator can approve or reject regularization requests.'))

    def action_submit(self):
        for rec in self:
            if rec.state != 'draft':
                raise UserError(_('Only draft requests can be submitted.'))
            rec.state = 'submitted'
            if rec.manager_id:
                rec.activity_schedule(
                    'mail.mail_activity_data_todo',
                    user_id=rec.manager_id.id,
                    summary=_('Approve Attendance Regularization %s', rec.name),
                )

    def action_approve(self):
        self._check_approver_rights()
        for rec in self:
            if rec.state != 'submitted':
                raise UserError(_('Only submitted requests can be approved.'))
            vals = {
                'employee_id': rec.employee_id.id,
                'check_in': rec.requested_check_in,
                'check_out': rec.requested_check_out,
                'sync_source': 'regularization',
                'regularization_id': rec.id,
            }
            if rec.location_id:
                vals['location_id'] = rec.location_id.id
                vals['location_verified'] = True
            target = rec.attendance_id
            if target and target.exists():
                target.sudo().write({
                    'check_in': rec.requested_check_in,
                    'check_out': rec.requested_check_out,
                    'sync_source': 'regularization',
                    'regularization_id': rec.id,
                })
                applied = target
            else:
                applied = self.env['hr.attendance'].sudo().create(vals)
            rec.write({
                'state': 'approved',
                'approved_by_id': self.env.user.id,
                'approved_date': fields.Datetime.now(),
                'created_attendance_id': applied.id,
                'rejection_reason': False,
            })
            rec.activity_feedback(['mail.mail_activity_data_todo'])

    def action_reject(self):
        self._check_approver_rights()
        for rec in self:
            if rec.state != 'submitted':
                raise UserError(_('Only submitted requests can be rejected.'))
            rec.write({
                'state': 'rejected',
                'approved_by_id': self.env.user.id,
                'approved_date': fields.Datetime.now(),
            })
            rec.activity_feedback(['mail.mail_activity_data_todo'])

    def action_reset_draft(self):
        for rec in self:
            if rec.state in ('approved',):
                raise UserError(_('Approved requests cannot be reset to draft.'))
            rec.state = 'draft'

    def action_cancel(self):
        for rec in self:
            if rec.state == 'approved':
                raise UserError(_('Approved requests cannot be cancelled.'))
            rec.state = 'cancelled'

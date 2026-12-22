import uuid

from odoo import api, fields, models, _
from odoo.exceptions import UserError


class AttendanceBiometricDevice(models.Model):
    _name = 'attendance.biometric.device'
    _description = 'Biometric / Badge Attendance Device'
    _order = 'name'

    name = fields.Char(string='Device Name', required=True)
    code = fields.Char(string='Device Serial / Code', required=True)
    active = fields.Boolean(default=True)
    company_id = fields.Many2one(
        'res.company',
        string='Company',
        default=lambda self: self.env.company,
        required=True,
    )
    device_type = fields.Selection(
        [
            ('zkteco', 'ZKTeco Push / ADMS'),
            ('hikvision', 'Hikvision / ISAPI'),
            ('rfid_qr', 'RFID / QR Terminal'),
            ('generic_webhook', 'Generic Webhook / API'),
        ],
        string='Device Type',
        default='generic_webhook',
        required=True,
    )
    ip_address = fields.Char(string='Device IP Address')
    port = fields.Integer(string='Port', default=4370)
    location_id = fields.Many2one('attendance.location', string='Location')
    api_token = fields.Char(
        string='Device API Token',
        default=lambda self: uuid.uuid4().hex,
        copy=False,
        required=True,
    )
    webhook_url = fields.Char(string='Webhook Endpoint', compute='_compute_webhook_url')
    last_sync = fields.Datetime(string='Last Sync', readonly=True)
    log_ids = fields.One2many('attendance.biometric.log', 'device_id', string='Sync Logs')
    log_count = fields.Integer(compute='_compute_log_count')

    @api.depends('code')
    def _compute_webhook_url(self):
        base = self.env['res.company'].get_base_url()
        for device in self:
            device.webhook_url = f'{base}/attendance_system/biometric/push'

    def _compute_log_count(self):
        counts = dict(
            self.env['attendance.biometric.log']._read_group(
                domain=[('device_id', 'in', self.ids)],
                groupby=['device_id'],
                aggregates=['__count'],
            )
        )
        for device in self:
            device.log_count = counts.get(device, 0)

    def action_regenerate_token(self):
        for device in self:
            device.api_token = uuid.uuid4().hex

    def action_process_pending_logs(self):
        pending = self.env['attendance.biometric.log'].search([
            ('device_id', 'in', self.ids),
            ('state', 'in', ('pending', 'error')),
        ], order='punch_time asc, id asc')
        pending.action_process_log()
        self.write({'last_sync': fields.Datetime.now()})

    def action_view_logs(self):
        self.ensure_one()
        return {
            'type': 'ir.actions.act_window',
            'name': _('Device Logs - %s', self.name),
            'res_model': 'attendance.biometric.log',
            'view_mode': 'list,form',
            'domain': [('device_id', '=', self.id)],
            'context': {'default_device_id': self.id},
        }


class AttendanceBiometricLog(models.Model):
    _name = 'attendance.biometric.log'
    _description = 'Biometric / Device Punch Log'
    _order = 'punch_time desc, id desc'

    device_id = fields.Many2one('attendance.biometric.device', string='Device', ondelete='set null')
    employee_identifier = fields.Char(string='Employee ID / Badge / PIN', required=True, index=True)
    employee_id = fields.Many2one('hr.employee', string='Matched Employee', index=True)
    punch_time = fields.Datetime(string='Punch Timestamp', required=True, default=fields.Datetime.now, index=True)
    punch_type = fields.Selection(
        [
            ('auto', 'Auto Toggle (In/Out)'),
            ('in', 'Check In'),
            ('out', 'Check Out'),
        ],
        string='Punch Type',
        default='auto',
        required=True,
    )
    state = fields.Selection(
        [
            ('pending', 'Pending'),
            ('processed', 'Processed'),
            ('error', 'Error'),
        ],
        string='Sync Status',
        default='pending',
        required=True,
        index=True,
    )
    attendance_id = fields.Many2one('hr.attendance', string='Attendance Record', readonly=True)
    error_message = fields.Char(string='Message', readonly=True)
    raw_payload = fields.Text(string='Raw Payload')

    def _resolve_employee(self):
        self.ensure_one()
        if self.employee_id:
            return self.employee_id
        ident = (self.employee_identifier or '').strip()
        if not ident:
            return self.env['hr.employee']
        domain = ['|', '|', '|', ('biometric_uid', '=', ident), ('barcode', '=', ident), ('qr_token', '=', ident), ('admission_number', '=', ident)]
        if self.device_id and self.device_id.company_id:
            domain = ['&', ('company_id', '=', self.device_id.company_id.id)] + domain
        return self.env['hr.employee'].sudo().search(domain, limit=1)

    def action_process_log(self):
        Attendance = self.env['hr.attendance'].sudo()
        for log in self.sorted(key=lambda r: (r.punch_time or fields.Datetime.now(), r.id)):
            if log.state == 'processed':
                continue
            employee = log._resolve_employee()
            if not employee:
                log.write({
                    'state': 'error',
                    'error_message': _('No employee matched identifier "%s".', log.employee_identifier),
                })
                continue
            log.employee_id = employee.id
            try:
                open_att = Attendance.search([
                    ('employee_id', '=', employee.id),
                    ('check_out', '=', False),
                ], order='check_in desc', limit=1)

                punch_type = log.punch_type
                if punch_type == 'auto':
                    punch_type = 'out' if open_att else 'in'

                location = log.device_id.location_id if log.device_id else False
                if punch_type == 'in':
                    if open_att:
                        raise UserError(_('Employee %s already has an open check-in.', employee.name))
                    att = Attendance.create({
                        'employee_id': employee.id,
                        'check_in': log.punch_time,
                        'in_mode': 'kiosk',
                        'sync_source': 'biometric',
                        'device_id': log.device_id.id if log.device_id else False,
                        'location_id': location.id if location else False,
                        'location_verified': bool(location),
                        'in_location': location.name if location else (log.device_id.name if log.device_id else False),
                        'in_ip_address': log.device_id.ip_address if log.device_id else False,
                    })
                else:
                    if not open_att:
                        raise UserError(_('Employee %s has no open check-in to check out.', employee.name))
                    open_att.write({
                        'check_out': log.punch_time,
                        'out_mode': 'kiosk',
                        'sync_source': 'biometric',
                        'out_location': location.name if location else (log.device_id.name if log.device_id else False),
                        'out_ip_address': log.device_id.ip_address if log.device_id else False,
                    })
                    att = open_att

                log.write({
                    'state': 'processed',
                    'attendance_id': att.id,
                    'error_message': False,
                })
                if log.device_id:
                    log.device_id.last_sync = fields.Datetime.now()
            except Exception as exc:
                log.write({
                    'state': 'error',
                    'error_message': str(exc),
                })

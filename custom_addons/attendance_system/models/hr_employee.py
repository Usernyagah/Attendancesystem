import base64
import io
import uuid

import qrcode

from odoo import api, fields, models, _
from odoo.exceptions import UserError
from odoo.http import request


MEMBER_TYPE_SELECTION = [
    ('learner', 'Learner'),
    ('teaching_staff', 'Teaching Staff'),
    ('non_teaching_staff', 'Non-Teaching Staff'),
]


class HrEmployee(models.Model):
    _inherit = 'hr.employee'

    member_type = fields.Selection(
        MEMBER_TYPE_SELECTION,
        string='Category',
        default='teaching_staff',
        required=True,
        index=True,
        help='Distinguishes Learners (Students), Teaching Staff, and Non-Teaching Staff.',
    )
    admission_number = fields.Char(
        string='Admission / Staff ID',
        copy=False,
        index=True,
        help='Student admission number or staff identification code.',
    )
    course_program = fields.Char(
        string='Course / Program',
        help='Course or trade enrolled in (for Learners) or subject specialization.',
    )
    intake_cohort = fields.Char(
        string='Intake / Cohort',
        help='Academic term or intake batch (e.g. Jan 2026, Sep 2026).',
    )
    guardian_phone = fields.Char(
        string='Guardian / Emergency Phone',
        help='Parent, guardian, or emergency contact phone number.',
    )
    attendance_shift_id = fields.Many2one(
        'attendance.shift',
        string='Work / Class Shift',
        help='Shift schedule used to evaluate late arrival, early departure, and absence.',
    )
    allowed_location_ids = fields.Many2many(
        'attendance.location',
        string='Allowed Geofence Locations',
        help='If set, check-in/out must match one of these locations when geofencing or IP restriction is enabled.',
    )
    biometric_uid = fields.Char(
        string='Biometric Device ID',
        copy=False,
        index=True,
        help='User ID / PIN configured on external fingerprint, biometric, or RFID terminals.',
    )
    qr_token = fields.Char(
        string='QR Check-In Token',
        default=lambda self: uuid.uuid4().hex,
        copy=False,
        index=True,
    )
    qr_code_image = fields.Binary(
        string='Attendance QR Badge',
        compute='_compute_qr_code_image',
    )

    def _get_effective_shift(self):
        self.ensure_one()
        if self.attendance_shift_id:
            return self.attendance_shift_id
        company = self.company_id or self.env.company
        if self.member_type == 'learner' and company.learner_shift_id:
            return company.learner_shift_id
        if self.member_type == 'teaching_staff' and company.teaching_shift_id:
            return company.teaching_shift_id
        if self.member_type == 'non_teaching_staff' and company.non_teaching_shift_id:
            return company.non_teaching_shift_id
        return company.default_attendance_shift_id

    @api.depends('qr_token')
    def _compute_qr_code_image(self):
        for employee in self:
            if not employee.qr_token:
                employee.qr_code_image = False
                continue
            qr = qrcode.QRCode(version=1, box_size=8, border=2)
            qr.add_data(f'ODOO-ATT:{employee.qr_token}')
            qr.make(fit=True)
            img = qr.make_image(fill_color='#5C055B', back_color='white')
            buf = io.BytesIO()
            img.save(buf, format='PNG')
            employee.qr_code_image = base64.b64encode(buf.getvalue())

    def action_regenerate_qr_token(self):
        for employee in self:
            employee.qr_token = uuid.uuid4().hex

    def _validate_location_and_ip(self, geo_information=None):
        """Validate GPS coordinates and IP against configured attendance locations."""
        self.ensure_one()
        company = self.company_id or self.env.company
        enforce_geo = company.attendance_enforce_geofence
        enforce_ip = company.attendance_enforce_ip

        geo_information = geo_information or {}
        mode = geo_information.get('mode', 'manual')
        if mode in ('technical', 'biometric', 'regularization'):
            return False, None, True

        locations = self.allowed_location_ids.filtered('active')
        if not locations:
            locations = self.env['attendance.location'].sudo().search([
                ('company_id', '=', company.id),
                ('active', '=', True),
            ])

        if not locations or (not enforce_geo and not enforce_ip):
            return False, None, True

        latitude = geo_information.get('latitude')
        longitude = geo_information.get('longitude')
        ip_address = geo_information.get('ip_address')
        if not ip_address and request:
            ip_address = request.geoip.ip or request.httprequest.remote_addr

        best_location = False
        best_distance = None

        ip_candidates = locations
        if enforce_ip:
            ip_enforcing = locations.filtered(lambda l: l.enforce_ip and l.allowed_ips)
            if ip_enforcing:
                matched_ip_locs = ip_enforcing.filtered(lambda l: l.check_ip_allowed(ip_address))
                if not matched_ip_locs:
                    raise UserError(_(
                        'Check-in/out denied: Your IP address (%(ip)s) is not in the authorized campus network.',
                        ip=ip_address or _('Unknown'),
                    ))
                ip_candidates = matched_ip_locs

        if enforce_geo:
            geo_enforcing = ip_candidates.filtered(lambda l: l.enforce_geofence)
            if geo_enforcing:
                if latitude in (False, None) or longitude in (False, None):
                    raise UserError(_(
                        'Check-in/out denied: Location access is required by geofencing policy. '
                        'Please enable GPS/Location permission in your browser or use an authorized kiosk/QR terminal.'
                    ))
                within_locations = []
                min_dist = None
                nearest_name = ''
                for loc in geo_enforcing:
                    dist = loc.distance_to(latitude, longitude)
                    if dist is None:
                        continue
                    if min_dist is None or dist < min_dist:
                        min_dist = dist
                        nearest_name = loc.name
                    if dist <= loc.radius_meters:
                        within_locations.append((dist, loc))
                if not within_locations:
                    raise UserError(_(
                        'Check-in/out denied: You are %(dist).0f m away from the nearest authorized campus location (%(loc)s).',
                        dist=min_dist or 0.0,
                        loc=nearest_name,
                    ))
                within_locations.sort(key=lambda item: item[0])
                best_distance, best_location = within_locations[0]
        elif ip_candidates:
            best_location = ip_candidates[0]

        return best_location, best_distance, True

    def _attendance_action_change(self, geo_information=None):
        self.ensure_one()
        matched_location, distance_meters, verified = self._validate_location_and_ip(geo_information)
        clean_geo = dict(geo_information) if geo_information else {}
        sync_source = clean_geo.pop('sync_source', None)
        qr_location = clean_geo.pop('location_id', None)
        device_id = clean_geo.pop('device_id', None)
        allowed_keys = {'latitude', 'longitude', 'location', 'ip_address', 'browser', 'mode'}
        super_geo = {k: v for k, v in clean_geo.items() if k in allowed_keys} or None

        was_checked_in = self.attendance_state == 'checked_in'
        attendance = super()._attendance_action_change(super_geo)

        if attendance:
            extra_vals = {}
            loc_id = matched_location.id if matched_location else qr_location
            if not was_checked_in:
                if loc_id:
                    extra_vals['location_id'] = loc_id
                if distance_meters is not None:
                    extra_vals['distance_meters'] = round(distance_meters, 2)
                extra_vals['location_verified'] = bool(verified)
                if sync_source:
                    extra_vals['sync_source'] = sync_source
                elif super_geo and super_geo.get('mode') in ('kiosk', 'systray', 'manual'):
                    extra_vals['sync_source'] = super_geo['mode']
                if device_id:
                    extra_vals['device_id'] = device_id
            if extra_vals:
                attendance.sudo().write(extra_vals)
        return attendance

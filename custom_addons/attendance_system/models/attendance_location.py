import ipaddress
import math

from odoo import api, fields, models, _
from odoo.exceptions import ValidationError


class AttendanceLocation(models.Model):
    _name = 'attendance.location'
    _description = 'Attendance Check-In Location & Geofence'
    _order = 'name'

    name = fields.Char(string='Location Name', required=True)
    code = fields.Char(string='Code', required=True)
    active = fields.Boolean(default=True)
    company_id = fields.Many2one(
        'res.company',
        string='Company',
        default=lambda self: self.env.company,
        required=True,
    )
    address = fields.Char(string='Address')
    enforce_geofence = fields.Boolean(
        string='Enforce GPS Geofence',
        default=True,
        help='Require employee GPS coordinates to fall within the radius below.',
    )
    latitude = fields.Float(string='Latitude', digits=(10, 7))
    longitude = fields.Float(string='Longitude', digits=(10, 7))
    radius_meters = fields.Integer(
        string='Allowed Radius (m)',
        default=200,
        help='Maximum allowed distance in meters from this location.',
    )
    enforce_ip = fields.Boolean(
        string='Enforce IP Whitelist',
        default=False,
        help='Require check-in/out IP address to match one of the allowed IPs or CIDR ranges.',
    )
    allowed_ips = fields.Char(
        string='Allowed IPs / CIDRs',
        help='Comma-separated list of IPv4/IPv6 addresses or CIDR networks (e.g. 192.168.1.0/24, 10.0.0.5).',
    )

    @api.constrains('radius_meters', 'allowed_ips')
    def _check_config(self):
        for loc in self:
            if loc.radius_meters <= 0:
                raise ValidationError(_('Allowed radius must be greater than 0 meters.'))
            if loc.allowed_ips:
                for raw in loc.allowed_ips.split(','):
                    token = raw.strip()
                    if not token:
                        continue
                    try:
                        ipaddress.ip_network(token, strict=False)
                    except ValueError as exc:
                        raise ValidationError(_('Invalid IP or CIDR entry "%(entry)s": %(err)s', entry=token, err=exc))

    @staticmethod
    def haversine_meters(lat1, lon1, lat2, lon2):
        radius_earth = 6371000.0
        phi1 = math.radians(lat1)
        phi2 = math.radians(lat2)
        d_phi = math.radians(lat2 - lat1)
        d_lam = math.radians(lon2 - lon1)
        a = math.sin(d_phi / 2.0) ** 2 + math.cos(phi1) * math.cos(phi2) * (math.sin(d_lam / 2.0) ** 2)
        c = 2.0 * math.atan2(math.sqrt(a), math.sqrt(1.0 - a))
        return radius_earth * c

    def check_ip_allowed(self, ip_str):
        self.ensure_one()
        if not self.enforce_ip or not self.allowed_ips:
            return True
        if not ip_str:
            return False
        try:
            addr = ipaddress.ip_address(ip_str.strip())
        except ValueError:
            return False
        for raw in self.allowed_ips.split(','):
            token = raw.strip()
            if not token:
                continue
            try:
                if addr in ipaddress.ip_network(token, strict=False):
                    return True
            except ValueError:
                continue
        return False

    def distance_to(self, latitude, longitude):
        self.ensure_one()
        if latitude in (False, None) or longitude in (False, None):
            return None
        return self.haversine_meters(self.latitude, self.longitude, float(latitude), float(longitude))

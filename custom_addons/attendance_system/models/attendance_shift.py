from datetime import datetime, time, timedelta
import pytz

from odoo import api, fields, models, _
from odoo.exceptions import ValidationError


class AttendanceShift(models.Model):
    _name = 'attendance.shift'
    _description = 'Work Shift Schedule'
    _order = 'sequence, name'

    name = fields.Char(string='Shift Name', required=True)
    code = fields.Char(string='Code', required=True)
    sequence = fields.Integer(default=10)
    active = fields.Boolean(default=True)
    company_id = fields.Many2one(
        'res.company',
        string='Company',
        default=lambda self: self.env.company,
        required=True,
    )
    start_hour = fields.Float(
        string='Start Time',
        default=8.0,
        required=True,
        help='Shift start time in 24h decimal format (e.g., 8.5 = 08:30).',
    )
    end_hour = fields.Float(
        string='End Time',
        default=17.0,
        required=True,
        help='Shift end time in 24h decimal format (e.g., 17.0 = 17:00).',
    )
    grace_late_minutes = fields.Integer(
        string='Late Grace (Minutes)',
        default=10,
        help='Minutes after shift start before an employee is marked Late.',
    )
    grace_early_minutes = fields.Integer(
        string='Early Leave Grace (Minutes)',
        default=10,
        help='Minutes before shift end allowed before marking Early Departure.',
    )
    expected_hours = fields.Float(
        string='Expected Hours',
        compute='_compute_expected_hours',
        store=True,
    )
    lunch_hours = fields.Float(
        string='Break / Lunch (Hours)',
        default=1.0,
    )
    work_mon = fields.Boolean(string='Mon', default=True)
    work_tue = fields.Boolean(string='Tue', default=True)
    work_wed = fields.Boolean(string='Wed', default=True)
    work_thu = fields.Boolean(string='Thu', default=True)
    work_fri = fields.Boolean(string='Fri', default=True)
    work_sat = fields.Boolean(string='Sat', default=False)
    work_sun = fields.Boolean(string='Sun', default=False)
    employee_count = fields.Integer(compute='_compute_employee_count')

    @api.depends('start_hour', 'end_hour', 'lunch_hours')
    def _compute_expected_hours(self):
        for shift in self:
            span = shift.end_hour - shift.start_hour
            if span < 0:
                span += 24.0
            shift.expected_hours = max(0.0, span - (shift.lunch_hours or 0.0))

    def _compute_employee_count(self):
        counts = dict(
            self.env['hr.employee']._read_group(
                domain=[('attendance_shift_id', 'in', self.ids)],
                groupby=['attendance_shift_id'],
                aggregates=['__count'],
            )
        )
        for shift in self:
            shift.employee_count = counts.get(shift, 0)

    @api.constrains('start_hour', 'end_hour', 'grace_late_minutes', 'grace_early_minutes', 'lunch_hours')
    def _check_hours(self):
        for shift in self:
            if not (0.0 <= shift.start_hour < 24.0) or not (0.0 <= shift.end_hour <= 24.0):
                raise ValidationError(_('Shift start and end hours must be between 00:00 and 24:00.'))
            if shift.grace_late_minutes < 0 or shift.grace_early_minutes < 0:
                raise ValidationError(_('Grace minutes cannot be negative.'))
            if shift.lunch_hours < 0:
                raise ValidationError(_('Break hours cannot be negative.'))

    def is_working_day(self, target_date):
        self.ensure_one()
        weekday = target_date.weekday()
        day_flags = (
            self.work_mon,
            self.work_tue,
            self.work_wed,
            self.work_thu,
            self.work_fri,
            self.work_sat,
            self.work_sun,
        )
        return day_flags[weekday]

    @staticmethod
    def _float_to_time(hour_float):
        total_minutes = int(round((hour_float % 24.0) * 60))
        hours, minutes = divmod(total_minutes, 60)
        hours = hours % 24
        return time(hour=hours, minute=minutes)

    def get_shift_bounds_utc(self, target_date, tz_name='UTC'):
        """Return (start_utc_naive, end_utc_naive) for target_date in tz_name."""
        self.ensure_one()
        tz = pytz.timezone(tz_name or 'UTC')
        start_local = tz.localize(datetime.combine(target_date, self._float_to_time(self.start_hour)))
        end_date = target_date if self.end_hour >= self.start_hour else (target_date + timedelta(days=1))
        end_local = tz.localize(datetime.combine(end_date, self._float_to_time(self.end_hour)))
        return (
            start_local.astimezone(pytz.UTC).replace(tzinfo=None),
            end_local.astimezone(pytz.UTC).replace(tzinfo=None),
        )

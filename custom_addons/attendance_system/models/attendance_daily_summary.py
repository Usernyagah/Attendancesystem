from datetime import datetime, timedelta
import pytz

from odoo import api, fields, models, _


class AttendanceDailySummary(models.Model):
    _name = 'attendance.daily.summary'
    _description = 'Daily Attendance Summary'
    _order = 'date desc, employee_id'
    _rec_name = 'employee_id'

    date = fields.Date(string='Date', required=True, index=True)
    employee_id = fields.Many2one('hr.employee', string='Person', required=True, ondelete='cascade', index=True)
    member_type = fields.Selection(related='employee_id.member_type', string='Category', store=True, readonly=True)
    admission_number = fields.Char(related='employee_id.admission_number', string='Admission / Staff ID', store=True, readonly=True)
    course_program = fields.Char(related='employee_id.course_program', string='Course / Program', store=True, readonly=True)
    department_id = fields.Many2one('hr.department', related='employee_id.department_id', store=True, readonly=True)
    company_id = fields.Many2one('res.company', related='employee_id.company_id', store=True, readonly=True)
    shift_id = fields.Many2one('attendance.shift', string='Shift')
    first_check_in = fields.Datetime(string='First Check-In')
    last_check_out = fields.Datetime(string='Last Check-Out')
    worked_hours = fields.Float(string='Worked Hours')
    expected_hours = fields.Float(string='Expected Hours')
    overtime_hours = fields.Float(string='Overtime Hours')
    late_minutes = fields.Integer(string='Late (Min)')
    early_leave_minutes = fields.Integer(string='Early Leave (Min)')
    status = fields.Selection(
        [
            ('on_time', 'On Time'),
            ('late', 'Late'),
            ('early_leave', 'Early Leave'),
            ('late_and_early', 'Late & Early'),
            ('absent', 'Absent'),
            ('checked_in', 'Checked In'),
            ('off_day', 'Off / Weekend'),
        ],
        string='Status',
        required=True,
        default='absent',
        index=True,
    )
    punch_count = fields.Integer(string='Punches', default=0)

    _unique_employee_date = models.Constraint(
        'UNIQUE (employee_id, date)',
        'Only one daily summary per employee and date is allowed.',
    )

    @api.model
    def generate_summaries(self, date_from=None, date_to=None, company_id=None):
        today = fields.Date.context_today(self)
        date_from = date_from or today
        date_to = date_to or today
        if date_from > date_to:
            date_from, date_to = date_to, date_from

        emp_domain = [('active', '=', True)]
        if company_id:
            emp_domain.append(('company_id', '=', company_id))
        employees = self.env['hr.employee'].sudo().search(emp_domain)
        if not employees:
            return self.browse()

        start_dt = datetime.combine(date_from, datetime.min.time()) - timedelta(days=1)
        end_dt = datetime.combine(date_to, datetime.max.time()) + timedelta(days=1)
        attendances = self.env['hr.attendance'].sudo().search([
            ('employee_id', 'in', employees.ids),
            ('check_in', '>=', start_dt),
            ('check_in', '<=', end_dt),
        ], order='check_in asc')

        att_by_emp_date = {}
        for att in attendances:
            att_date = att.date
            att_by_emp_date.setdefault((att.employee_id.id, att_date), self.env['hr.attendance'])
            att_by_emp_date[(att.employee_id.id, att_date)] |= att

        existing = {
            (rec.employee_id.id, rec.date): rec
            for rec in self.sudo().search([
                ('employee_id', 'in', employees.ids),
                ('date', '>=', date_from),
                ('date', '<=', date_to),
            ])
        }

        created_or_updated = self.env['attendance.daily.summary']
        cur = date_from
        while cur <= date_to:
            for emp in employees:
                shift = emp._get_effective_shift()
                day_atts = att_by_emp_date.get((emp.id, cur), self.env['hr.attendance'])

                expected_hours = shift.expected_hours if (shift and shift.is_working_day(cur)) else (8.0 if cur.weekday() < 5 else 0.0)
                if not day_atts:
                    is_working = shift.is_working_day(cur) if shift else (cur.weekday() < 5)
                    vals = {
                        'date': cur,
                        'employee_id': emp.id,
                        'shift_id': shift.id if shift else False,
                        'first_check_in': False,
                        'last_check_out': False,
                        'worked_hours': 0.0,
                        'expected_hours': expected_hours,
                        'overtime_hours': 0.0,
                        'late_minutes': 0,
                        'early_leave_minutes': 0,
                        'status': 'absent' if is_working else 'off_day',
                        'punch_count': 0,
                    }
                else:
                    first_att = day_atts[0]
                    last_att = day_atts[-1]
                    total_worked = sum(day_atts.mapped('worked_hours'))
                    total_ot = sum(day_atts.mapped('overtime_hours'))
                    late_min = first_att.late_minutes or 0
                    early_min = last_att.early_leave_minutes or 0
                    if not last_att.check_out and cur == today:
                        status = 'late' if late_min > 0 else 'checked_in'
                    elif late_min > 0 and early_min > 0:
                        status = 'late_and_early'
                    elif late_min > 0:
                        status = 'late'
                    elif early_min > 0:
                        status = 'early_leave'
                    else:
                        status = 'on_time'
                    vals = {
                        'date': cur,
                        'employee_id': emp.id,
                        'shift_id': (first_att.shift_id or shift).id if (first_att.shift_id or shift) else False,
                        'first_check_in': first_att.check_in,
                        'last_check_out': last_att.check_out,
                        'worked_hours': total_worked,
                        'expected_hours': expected_hours,
                        'overtime_hours': total_ot,
                        'late_minutes': late_min,
                        'early_leave_minutes': early_min,
                        'status': status,
                        'punch_count': len(day_atts),
                    }

                rec = existing.get((emp.id, cur))
                if rec:
                    rec.write(vals)
                else:
                    rec = self.sudo().create(vals)
                created_or_updated |= rec
            cur += timedelta(days=1)

        return created_or_updated

    @api.model
    def _cron_generate_daily_summaries(self):
        today = fields.Date.context_today(self)
        yesterday = today - timedelta(days=1)
        self.generate_summaries(date_from=yesterday, date_to=today)


class AttendanceSummaryWizard(models.TransientModel):
    _name = 'attendance.summary.wizard'
    _description = 'Generate & Export Attendance Summary'

    date_from = fields.Date(
        string='From Date',
        required=True,
        default=lambda self: fields.Date.context_today(self).replace(day=1),
    )
    date_to = fields.Date(
        string='To Date',
        required=True,
        default=fields.Date.context_today,
    )

    def action_generate_and_open(self):
        self.ensure_one()
        self.env['attendance.daily.summary'].generate_summaries(
            date_from=self.date_from,
            date_to=self.date_to,
            company_id=self.env.company.id,
        )
        return {
            'type': 'ir.actions.act_window',
            'name': _('Attendance Summary (%s to %s)', self.date_from, self.date_to),
            'res_model': 'attendance.daily.summary',
            'view_mode': 'list,pivot,graph',
            'domain': [
                ('date', '>=', self.date_from),
                ('date', '<=', self.date_to),
            ],
        }

    def action_export_csv(self):
        self.ensure_one()
        self.env['attendance.daily.summary'].generate_summaries(
            date_from=self.date_from,
            date_to=self.date_to,
            company_id=self.env.company.id,
        )
        return {
            'type': 'ir.actions.act_url',
            'url': f'/attendance_system/export/summary?date_from={self.date_from}&date_to={self.date_to}',
            'target': 'self',
        }

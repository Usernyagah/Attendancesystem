import base64
import csv
import io

from odoo import fields, models, _
from odoo.exceptions import UserError


class AttendanceMemberImportWizard(models.TransientModel):
    _name = 'attendance.member.import.wizard'
    _description = 'Bulk Import Learners & Staff Roster (CSV)'

    default_member_type = fields.Selection(
        [
            ('learner', 'Learner'),
            ('teaching_staff', 'Teaching Staff'),
            ('non_teaching_staff', 'Non-Teaching Staff'),
        ],
        string='Default Category',
        default='learner',
        required=True,
        help='Used when a CSV row does not specify member_type.',
    )
    csv_file = fields.Binary(string='CSV File', required=True)
    filename = fields.Char(string='Filename')
    update_existing = fields.Boolean(
        string='Update Existing Records',
        default=True,
        help='Update matching records found by Admission/Staff ID, Biometric ID, or Name.',
    )

    def action_import_roster(self):
        self.ensure_one()
        if not self.csv_file:
            raise UserError(_('Please upload a CSV file to import.'))

        raw = base64.b64decode(self.csv_file).decode('utf-8-sig', errors='replace')
        reader = csv.DictReader(io.StringIO(raw))
        if not reader.fieldnames:
            raise UserError(_('The uploaded CSV file is empty or missing a header row.'))

        Employee = self.env['hr.employee']
        Department = self.env['hr.department']
        Shift = self.env['attendance.shift']

        created_count = 0
        updated_count = 0
        type_map = {
            'learner': 'learner',
            'student': 'learner',
            'teaching': 'teaching_staff',
            'teaching_staff': 'teaching_staff',
            'teacher': 'teaching_staff',
            'instructor': 'teaching_staff',
            'non_teaching': 'non_teaching_staff',
            'non_teaching_staff': 'non_teaching_staff',
            'staff': 'non_teaching_staff',
        }

        for row in reader:
            norm = {str(k).strip().lower(): (v or '').strip() for k, v in row.items() if k}
            name = norm.get('name') or norm.get('full_name')
            if not name:
                continue

            raw_type = norm.get('member_type') or norm.get('category') or ''
            member_type = type_map.get(raw_type.lower().replace('-', '_').replace(' ', '_'), self.default_member_type)
            admission_no = norm.get('admission_number') or norm.get('admission_no') or norm.get('staff_id') or False
            biometric_uid = norm.get('biometric_uid') or norm.get('biometric_id') or False
            barcode = norm.get('barcode') or norm.get('badge') or False
            course_program = norm.get('course_program') or norm.get('course') or False
            intake_cohort = norm.get('intake_cohort') or norm.get('intake') or False
            guardian_phone = norm.get('guardian_phone') or norm.get('emergency_phone') or False
            work_phone = norm.get('phone') or norm.get('work_phone') or False
            work_email = norm.get('email') or norm.get('work_email') or False

            dept_name = norm.get('department')
            department = False
            if dept_name:
                department = Department.search([
                    ('name', '=ilike', dept_name),
                    ('company_id', '=', self.env.company.id),
                ], limit=1)
                if not department:
                    department = Department.create({'name': dept_name, 'company_id': self.env.company.id})

            shift_code = norm.get('shift_code') or norm.get('shift')
            shift = False
            if shift_code:
                shift = Shift.search([
                    '|', ('code', '=ilike', shift_code), ('name', '=ilike', shift_code),
                ], limit=1)

            vals = {
                'name': name,
                'member_type': member_type,
                'company_id': self.env.company.id,
            }
            if admission_no:
                vals['admission_number'] = admission_no
            if biometric_uid:
                vals['biometric_uid'] = biometric_uid
            if barcode:
                vals['barcode'] = barcode
            if course_program:
                vals['course_program'] = course_program
            if intake_cohort:
                vals['intake_cohort'] = intake_cohort
            if guardian_phone:
                vals['guardian_phone'] = guardian_phone
            if work_phone:
                vals['work_phone'] = work_phone
            if work_email:
                vals['work_email'] = work_email
            if department:
                vals['department_id'] = department.id
            if shift:
                vals['attendance_shift_id'] = shift.id

            existing = Employee.browse()
            if admission_no:
                existing = Employee.search([('admission_number', '=', admission_no)], limit=1)
            if not existing and biometric_uid:
                existing = Employee.search([('biometric_uid', '=', biometric_uid)], limit=1)
            if not existing:
                existing = Employee.search([('name', '=', name), ('member_type', '=', member_type)], limit=1)

            if existing:
                if self.update_existing:
                    existing.write(vals)
                    updated_count += 1
            else:
                Employee.create(vals)
                created_count += 1

        return {
            'type': 'ir.actions.client',
            'tag': 'display_notification',
            'params': {
                'title': _('Roster Import Complete'),
                'message': _('Created %(created)d and updated %(updated)d records.', created=created_count, updated=updated_count),
                'type': 'success',
                'sticky': False,
                'next': {'type': 'ir.actions.act_window_close'},
            },
        }

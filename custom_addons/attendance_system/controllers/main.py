import base64
import csv
from datetime import datetime
import io
import json

from odoo import fields, http, _
from odoo.exceptions import UserError
from odoo.http import request
from odoo.tools import float_round
from odoo.addons.hr_attendance.controllers.main import HrAttendance as BaseHrAttendance


class HrAttendanceExtended(BaseHrAttendance):
    @staticmethod
    def _get_geoip_response(mode, latitude=False, longitude=False, device_tracking_enabled=True):
        company = request.env.company
        need_geo = bool(
            device_tracking_enabled
            or (company and (company.attendance_enforce_geofence or company.attendance_enforce_ip))
        )
        res = BaseHrAttendance._get_geoip_response(
            mode,
            latitude=latitude,
            longitude=longitude,
            device_tracking_enabled=need_geo,
        )
        if need_geo and not res.get('ip_address'):
            res['ip_address'] = request.geoip.ip or request.httprequest.remote_addr
        return res


class AttendanceSystemController(http.Controller):

    @http.route('/attendance_system/dashboard/data', type='jsonrpc', auth='user')
    def dashboard_data(self, date_str=None, department_id=False, member_type=False):
        env = request.env
        today = fields.Date.context_today(env.user)
        target_date = fields.Date.from_string(date_str) if date_str else today
        company = env.company

        # Refresh daily summary for target_date so counts are up-to-date
        env['attendance.daily.summary'].sudo().generate_summaries(
            date_from=target_date,
            date_to=target_date,
            company_id=company.id,
        )

        is_officer = env.user.has_group('hr_attendance.group_hr_attendance_officer')
        is_admin = env.user.has_group('hr_attendance.group_hr_attendance_user')
        base_emp_domain = [('active', '=', True), ('company_id', '=', company.id)]
        if department_id:
            base_emp_domain.append(('department_id', '=', int(department_id)))
        if not is_admin:
            if is_officer:
                base_emp_domain = ['&'] + base_emp_domain + ['|', ('attendance_manager_id', '=', env.user.id), ('user_id', '=', env.user.id)]
            else:
                base_emp_domain.append(('user_id', '=', env.user.id))

        all_employees = env['hr.employee'].sudo().search(base_emp_domain)
        all_summaries = env['attendance.daily.summary'].sudo().search([
            ('date', '=', target_date),
            ('employee_id', 'in', all_employees.ids),
        ], order='status asc, employee_id asc')

        def _empty_group_stats():
            return {'total': 0, 'checked_in': 0, 'on_time': 0, 'late': 0, 'early_leave': 0, 'absent': 0}

        group_breakdown = {
            'learner': _empty_group_stats(),
            'teaching_staff': _empty_group_stats(),
            'non_teaching_staff': _empty_group_stats(),
        }
        for emp in all_employees:
            key = emp.member_type or 'teaching_staff'
            if key in group_breakdown:
                group_breakdown[key]['total'] += 1
                if emp.attendance_state == 'checked_in':
                    group_breakdown[key]['checked_in'] += 1

        counts = {
            'total_employees': 0,
            'checked_in_now': 0,
            'on_time': 0,
            'late': 0,
            'early_leave': 0,
            'absent': 0,
        }
        filtered_employees = all_employees.filtered(lambda e: not member_type or e.member_type == member_type)
        counts['total_employees'] = len(filtered_employees)
        counts['checked_in_now'] = len(filtered_employees.filtered(lambda e: e.attendance_state == 'checked_in'))

        member_labels = {
            'learner': 'Learner',
            'teaching_staff': 'Teaching Staff',
            'non_teaching_staff': 'Non-Teaching Staff',
        }
        rows = []
        for s in all_summaries:
            mtype = s.member_type or s.employee_id.member_type or 'teaching_staff'
            if mtype in group_breakdown:
                if s.status in ('on_time', 'checked_in'):
                    group_breakdown[mtype]['on_time'] += 1
                elif s.status == 'late':
                    group_breakdown[mtype]['late'] += 1
                elif s.status in ('early_leave', 'late_and_early'):
                    group_breakdown[mtype]['early_leave'] += 1
                elif s.status == 'absent':
                    group_breakdown[mtype]['absent'] += 1

            if member_type and mtype != member_type:
                continue

            if s.status in ('on_time', 'checked_in'):
                counts['on_time'] += 1
            elif s.status == 'late':
                counts['late'] += 1
            elif s.status in ('early_leave', 'late_and_early'):
                counts['early_leave'] += 1
            elif s.status == 'absent':
                counts['absent'] += 1

            rows.append({
                'id': s.id,
                'employee_id': s.employee_id.id,
                'employee_name': s.employee_id.name,
                'member_type': mtype,
                'member_type_label': member_labels.get(mtype, mtype),
                'admission_number': s.admission_number or s.employee_id.admission_number or '-',
                'course_program': s.course_program or s.employee_id.course_program or '-',
                'department': s.department_id.name or '-',
                'shift': s.shift_id.name or '-',
                'status': s.status,
                'first_check_in': fields.Datetime.context_timestamp(env.user, s.first_check_in).strftime('%H:%M') if s.first_check_in else '-',
                'last_check_out': fields.Datetime.context_timestamp(env.user, s.last_check_out).strftime('%H:%M') if s.last_check_out else '-',
                'worked_hours': round(s.worked_hours, 2),
                'late_minutes': s.late_minutes,
                'early_leave_minutes': s.early_leave_minutes,
            })

        reg_domain = [('state', '=', 'submitted'), ('company_id', '=', company.id)]
        if not is_admin:
            if is_officer:
                reg_domain = ['&'] + reg_domain + ['|', ('manager_id', '=', env.user.id), ('employee_id.user_id', '=', env.user.id)]
            else:
                reg_domain.append(('employee_id.user_id', '=', env.user.id))

        pending_regs = env['attendance.regularization'].sudo().search(reg_domain, limit=15, order='create_date desc')
        reg_rows = [{
            'id': r.id,
            'name': r.name,
            'employee_name': r.employee_id.name,
            'request_type': r.request_type,
            'date': str(r.date),
            'reason': r.reason,
            'can_approve': is_admin or (is_officer and (r.manager_id == env.user or r.employee_id.attendance_manager_id == env.user)),
        } for r in pending_regs]

        departments = env['hr.department'].sudo().search_read(
            [('company_id', '=', company.id)],
            ['id', 'name'],
            order='name',
        )

        my_emp = env.user.employee_id
        my_shift = my_emp._get_effective_shift() if my_emp else company.default_attendance_shift_id
        my_state = {
            'has_employee': bool(my_emp),
            'employee_name': my_emp.name if my_emp else env.user.name,
            'attendance_state': my_emp.attendance_state if my_emp else 'checked_out',
            'hours_today': round(my_emp.hours_today, 2) if my_emp else 0.0,
            'shift_name': my_shift.name if my_shift else 'Standard',
            'qr_token': my_emp.qr_token if my_emp else False,
            'employee_id': my_emp.id if my_emp else False,
        }

        return {
            'date': str(target_date),
            'brand_name': company.attendance_system_brand_name or 'Word of Truth Attendance System',
            'company_name': company.name,
            'company_address': f"{company.street or 'Maai Mahiu Town, Muthaiga Estate'}, {company.city or 'Naivasha, Kenya'}",
            'company_phone': company.phone or '+254 705 379 234',
            'company_email': company.email or 'info@wordoftruthcentre.co.ke',
            'company_website': company.website or 'https://wordoftruthcentre.co.ke',
            'is_officer': is_officer,
            'is_admin': is_admin,
            'enforce_geofence': company.attendance_enforce_geofence,
            'enforce_ip': company.attendance_enforce_ip,
            'counts': counts,
            'group_breakdown': group_breakdown,
            'rows': rows,
            'pending_regularizations': reg_rows,
            'pending_reg_count': len(reg_rows),
            'departments': departments,
            'my_state': my_state,
            'kiosk_url': company.attendance_kiosk_url,
        }

    @http.route('/attendance_system/dashboard/quick_punch', type='jsonrpc', auth='user')
    def quick_punch(self, latitude=False, longitude=False):
        employee = request.env.user.employee_id
        if not employee:
            raise UserError(_('Your user account is not linked to an Employee record.'))
        geo_info = HrAttendanceExtended._get_geoip_response(
            mode='systray',
            latitude=latitude,
            longitude=longitude,
            device_tracking_enabled=True,
        )
        geo_info['sync_source'] = 'systray'
        employee._attendance_action_change(geo_info)
        return {
            'attendance_state': employee.attendance_state,
            'hours_today': float_round(employee.hours_today, precision_digits=2),
        }

    @http.route('/attendance_system/dashboard/regularization_action', type='jsonrpc', auth='user')
    def regularization_action(self, reg_id, action):
        reg = request.env['attendance.regularization'].browse(int(reg_id))
        if not reg.exists():
            raise UserError(_('Regularization request not found.'))
        if action == 'approve':
            reg.action_approve()
        elif action == 'reject':
            reg.action_reject()
        else:
            raise UserError(_('Invalid regularization action.'))
        return {'status': 'ok', 'state': reg.state}

    @http.route('/attendance_system/qr/scan', type='jsonrpc', auth='user')
    def qr_scan(self, code, latitude=False, longitude=False):
        if not code:
            raise UserError(_('Empty QR or badge code.'))
        token = code.strip()
        if token.startswith('ODOO-ATT:'):
            token = token[len('ODOO-ATT:'):].strip()

        employee = request.env['hr.employee'].sudo().search([
            '|', '|', '|',
            ('qr_token', '=', token),
            ('barcode', '=', token),
            ('biometric_uid', '=', token),
            ('admission_number', '=', token),
        ], limit=1)
        if not employee:
            return {'status': 'error', 'message': _('No employee found for code "%s".', code)}

        geo_info = HrAttendanceExtended._get_geoip_response(
            mode='kiosk',
            latitude=latitude,
            longitude=longitude,
            device_tracking_enabled=True,
        )
        geo_info['sync_source'] = 'qr_code'
        att = employee._attendance_action_change(geo_info)
        return {
            'status': 'success',
            'employee_name': employee.name,
            'attendance_state': employee.attendance_state,
            'attendance_status': att.attendance_status if att else 'on_time',
            'late_minutes': att.late_minutes if att else 0,
            'hours_today': round(employee.hours_today, 2),
        }

    @http.route('/attendance_system/qr/badge/<int:employee_id>', type='http', auth='user')
    def download_qr_badge(self, employee_id):
        employee = request.env['hr.employee'].browse(employee_id)
        if not employee.exists():
            return request.not_found()
        if not request.env.user.has_group('hr_attendance.group_hr_attendance_officer') and employee.user_id != request.env.user:
            return request.not_found()
        if not employee.qr_token:
            employee.sudo().action_regenerate_qr_token()
        img_bytes = base64.b64decode(employee.qr_code_image)
        headers = [
            ('Content-Type', 'image/png'),
            ('Content-Disposition', f'inline; filename="qr-badge-{employee.id}.png"'),
        ]
        return request.make_response(img_bytes, headers=headers)

    @staticmethod
    def _extract_device_from_request(payload=None):
        payload = payload or {}
        auth_header = request.httprequest.headers.get('Authorization', '')
        bearer = auth_header[7:].strip() if auth_header.lower().startswith('bearer ') else ''
        token = (
            bearer
            or request.httprequest.headers.get('X-Device-Token')
            or request.httprequest.args.get('device_token')
            or payload.get('device_token')
        )
        if not token:
            return None, ('Missing device token (use Authorization: Bearer <token> or X-Device-Token)', 401)
        device = request.env['attendance.biometric.device'].sudo().search([
            ('api_token', '=', token),
            ('active', '=', True),
        ], limit=1)
        if not device:
            return None, ('Invalid or inactive device token', 403)
        return device, None

    @http.route('/attendance_system/biometric/push', type='http', auth='none', methods=['POST', 'OPTIONS'], csrf=False, cors='*')
    def biometric_push(self, **kwargs):
        try:
            raw_body = request.httprequest.get_data(as_text=True) or '{}'
            payload = json.loads(raw_body)
        except ValueError:
            return request.make_json_response({'status': 'error', 'message': 'Invalid JSON payload'}, status=400)

        device, err = self._extract_device_from_request(payload)
        if err:
            msg, status_code = err
            return request.make_json_response({'status': 'error', 'message': msg}, status=status_code)

        events = payload.get('punches') or payload.get('records') or [payload]
        if not isinstance(events, list):
            events = [events]

        created_logs = request.env['attendance.biometric.log'].sudo()
        for item in events:
            ident = str(item.get('employee_identifier') or item.get('biometric_uid') or item.get('badge') or item.get('pin') or '').strip()
            ts_raw = item.get('timestamp') or item.get('punch_time')
            punch_dt = fields.Datetime.now()
            if ts_raw:
                try:
                    punch_dt = datetime.fromisoformat(str(ts_raw).replace('Z', '+00:00')).replace(tzinfo=None)
                except ValueError:
                    pass
            punch_type = item.get('punch_type') or 'auto'
            if punch_type not in ('auto', 'in', 'out'):
                punch_type = 'auto'
            if not ident:
                continue
            created_logs |= request.env['attendance.biometric.log'].sudo().create({
                'device_id': device.id,
                'employee_identifier': ident,
                'punch_time': punch_dt,
                'punch_type': punch_type,
                'raw_payload': json.dumps(item),
            })

        created_logs.action_process_log()
        results = [{
            'log_id': log.id,
            'employee_identifier': log.employee_identifier,
            'state': log.state,
            'error': log.error_message or None,
        } for log in created_logs]
        return request.make_json_response({'status': 'ok', 'processed': len(results), 'results': results})

    @http.route('/attendance_system/api/overview', type='http', auth='none', methods=['GET', 'POST', 'OPTIONS'], csrf=False, cors='*')
    def api_overview(self, date_str=None, **kwargs):
        payload = {}
        if request.httprequest.method == 'POST':
            try:
                payload = json.loads(request.httprequest.get_data(as_text=True) or '{}')
            except ValueError:
                return request.make_json_response({'status': 'error', 'message': 'Invalid JSON'}, status=400)
        device, err = self._extract_device_from_request(payload)
        if err:
            msg, status_code = err
            return request.make_json_response({'status': 'error', 'message': msg}, status=status_code)

        env = request.env
        company = device.company_id or env.company
        today = fields.Date.context_today(company)
        target_date = fields.Date.from_string(date_str or payload.get('date_str')) if (date_str or payload.get('date_str')) else today

        env['attendance.daily.summary'].sudo().generate_summaries(
            date_from=target_date,
            date_to=target_date,
            company_id=company.id,
        )

        employees = env['hr.employee'].sudo().search([
            ('active', '=', True),
            ('company_id', '=', company.id),
        ], order='name asc')
        shifts = env['attendance.shift'].sudo().search([
            ('active', '=', True),
            ('company_id', '=', company.id),
        ], order='sequence, name')
        locations = env['attendance.location'].sudo().search([
            ('active', '=', True),
            ('company_id', '=', company.id),
        ], order='name')
        attendances = env['hr.attendance'].sudo().search([
            ('employee_id', 'in', employees.ids),
            ('date', '=', target_date),
        ], order='check_in asc')
        regs = env['attendance.regularization'].sudo().search([
            ('company_id', '=', company.id),
        ], order='create_date desc', limit=50)
        devices = env['attendance.biometric.device'].sudo().search([
            ('company_id', '=', company.id),
            ('active', '=', True),
        ], order='name')
        logs = env['attendance.biometric.log'].sudo().search([
            ('device_id', 'in', devices.ids),
        ], order='punch_time desc, id desc', limit=30)

        def _fmt_hhmm(dt):
            if not dt:
                return ''
            return fields.Datetime.context_timestamp(company, dt).strftime('%H:%M')

        return request.make_json_response({
            'status': 'ok',
            'date': str(target_date),
            'company': {
                'name': company.name,
                'brand_name': company.attendance_system_brand_name or 'Word of Truth Attendance System',
                'enforce_geofence': bool(company.attendance_enforce_geofence),
                'enforce_ip': bool(company.attendance_enforce_ip),
            },
            'shifts': [{
                'id': s.id,
                'name': s.name,
                'code': s.code,
                'startTime': f"{int(s.start_hour):02d}:{int(round((s.start_hour % 1) * 60)):02d}",
                'endTime': f"{int(s.end_hour):02d}:{int(round((s.end_hour % 1) * 60)):02d}",
                'graceMinutes': s.grace_late_minutes,
            } for s in shifts],
            'locations': [{
                'id': l.id,
                'name': l.name,
                'code': l.code,
                'latitude': l.latitude,
                'longitude': l.longitude,
                'radiusMeters': l.radius_meters,
            } for l in locations],
            'employees': [{
                'id': e.id,
                'name': e.name,
                'memberType': e.member_type or 'teaching_staff',
                'admissionNo': e.admission_number or e.barcode or f'ID-{e.id}',
                'department': e.department_id.name or 'General',
                'courseProgram': e.course_program or e.job_title or '',
                'shiftId': (e._get_effective_shift().id if e._get_effective_shift() else False),
                'badge': e.barcode or '',
                'bioUid': e.biometric_uid or '',
                'qrToken': e.qr_token or '',
                'role': dict(e._fields['member_type'].selection).get(e.member_type, 'Staff'),
            } for e in employees],
            'attendances': [{
                'id': a.id,
                'employeeId': a.employee_id.id,
                'date': str(a.date),
                'checkIn': _fmt_hhmm(a.check_in),
                'checkOut': _fmt_hhmm(a.check_out),
                'source': a.sync_source or a.in_mode or 'manual',
                'locationId': a.location_id.id if a.location_id else False,
            } for a in attendances],
            'regularizations': [{
                'id': r.id,
                'ref': r.name,
                'employeeId': r.employee_id.id,
                'type': r.request_type,
                'date': str(r.date),
                'checkIn': _fmt_hhmm(r.requested_check_in),
                'checkOut': _fmt_hhmm(r.requested_check_out),
                'locationId': r.location_id.id if r.location_id else False,
                'reason': r.reason,
                'status': r.state,
            } for r in regs],
            'devices': [{
                'id': d.id,
                'name': d.name,
                'code': d.code,
            } for d in devices],
            'bioLogs': [{
                'id': lg.id,
                'deviceName': lg.device_id.name if lg.device_id else 'Terminal',
                'identifier': lg.employee_identifier,
                'punchTime': str(lg.punch_time),
                'punchType': lg.punch_type,
                'status': lg.state,
            } for lg in logs],
        })

    @http.route('/attendance_system/api/punch', type='http', auth='none', methods=['POST', 'OPTIONS'], csrf=False, cors='*')
    def api_punch(self, **kwargs):
        try:
            payload = json.loads(request.httprequest.get_data(as_text=True) or '{}')
        except ValueError:
            return request.make_json_response({'status': 'error', 'message': 'Invalid JSON'}, status=400)
        device, err = self._extract_device_from_request(payload)
        if err:
            msg, status_code = err
            return request.make_json_response({'status': 'error', 'message': msg}, status=status_code)

        emp_id = payload.get('employee_id')
        code = (payload.get('code') or '').strip()
        if code.startswith('ODOO-ATT:'):
            code = code[len('ODOO-ATT:'):].strip()

        Employee = request.env['hr.employee'].sudo()
        if emp_id:
            employee = Employee.browse(int(emp_id)).exists()
        elif code:
            employee = Employee.search([
                ('company_id', '=', device.company_id.id),
                '|', '|', '|',
                ('qr_token', '=', code),
                ('barcode', '=', code),
                ('biometric_uid', '=', code),
                ('admission_number', '=', code),
            ], limit=1)
        else:
            employee = Employee.browse()

        if not employee:
            return request.make_json_response({'status': 'error', 'message': 'Employee or learner not found'}, status=404)

        try:
            geo_info = HrAttendanceExtended._get_geoip_response(
                mode='kiosk',
                latitude=payload.get('latitude') or False,
                longitude=payload.get('longitude') or False,
                device_tracking_enabled=True,
            )
            geo_info['sync_source'] = payload.get('source') or 'qr_code'
            geo_info['device_id'] = device.id
            att = employee._attendance_action_change(geo_info)
            return request.make_json_response({
                'status': 'ok',
                'employee_name': employee.name,
                'member_type': employee.member_type,
                'attendance_state': employee.attendance_state,
                'attendance_status': att.attendance_status if att else 'on_time',
                'late_minutes': att.late_minutes if att else 0,
            })
        except UserError as exc:
            return request.make_json_response({'status': 'error', 'message': str(exc)}, status=400)

    @http.route('/attendance_system/export/summary', type='http', auth='user')
    def export_summary_csv(self, date_from=None, date_to=None, member_type=None):
        if not request.env.user.has_group('hr_attendance.group_hr_attendance_officer'):
            return request.not_found()
        today = fields.Date.context_today(request.env.user)
        d_from = fields.Date.from_string(date_from) if date_from else today.replace(day=1)
        d_to = fields.Date.from_string(date_to) if date_to else today

        domain = [('date', '>=', d_from), ('date', '<=', d_to)]
        if member_type:
            domain.append(('member_type', '=', member_type))

        summaries = request.env['attendance.daily.summary'].search(domain, order='date desc, employee_id asc')

        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow([
            'Date', 'Category', 'ID / Admission No', 'Name', 'Department', 'Course / Program', 'Shift', 'Status',
            'First Check-In', 'Last Check-Out', 'Worked Hours',
            'Expected Hours', 'Overtime Hours', 'Late (Min)', 'Early Leave (Min)', 'Punches',
        ])
        for s in summaries:
            writer.writerow([
                s.date,
                s.member_type or '',
                s.admission_number or '',
                s.employee_id.name,
                s.department_id.name or '',
                s.course_program or '',
                s.shift_id.name or '',
                s.status,
                s.first_check_in or '',
                s.last_check_out or '',
                round(s.worked_hours, 2),
                round(s.expected_hours, 2),
                round(s.overtime_hours, 2),
                s.late_minutes,
                s.early_leave_minutes,
                s.punch_count,
            ])

        headers = [
            ('Content-Type', 'text/csv; charset=utf-8'),
            ('Content-Disposition', f'attachment; filename="attendance_summary_{d_from}_{d_to}.csv"'),
        ]
        return request.make_response(output.getvalue().encode('utf-8'), headers=headers)

    @http.route('/attendance_system/import/template', type='http', auth='user')
    def download_import_template(self):
        output = io.StringIO()
        writer = csv.writer(output)
        writer.writerow(['name', 'member_type', 'admission_number', 'department', 'course_program', 'intake_cohort', 'biometric_uid', 'barcode', 'phone', 'guardian_phone', 'email'])
        headers = [
            ('Content-Type', 'text/csv; charset=utf-8'),
            ('Content-Disposition', 'attachment; filename="wotc_roster_template.csv"'),
        ]
        return request.make_response(output.getvalue().encode('utf-8'), headers=headers)

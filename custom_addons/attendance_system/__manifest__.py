{
    'name': 'Word of Truth Attendance System',
    'version': '19.0.1.0.0',
    'category': 'Human Resources/Attendances',
    'sequence': 1,
    'summary': 'Word Of Truth Technical & Vocational Centre Attendance Management System',
    'description': """
Attendance System for Odoo 19
=============================
Transforms Odoo into a focused Attendance Management System featuring:
- Work shifts, grace periods, late arrival, early departure, and absence tracking
- Location geofencing (GPS radius) and IP/CIDR check-in/out restrictions
- Missed punch regularization and manager approval workflow
- QR code badges, barcode scanner, and biometric device webhook/log sync
- Live Attendance Dashboard, Daily/Monthly summaries, and CSV export
- Custom Attendance System branding and focused UI navigation
    """,
    'author': 'Usernyagah',
    'license': 'LGPL-3',
    'depends': [
        'hr_attendance',
        'mail',
        'web',
    ],
    'data': [
        'security/attendance_system_security.xml',
        'security/ir.model.access.csv',
        'data/attendance_system_data.xml',
        'data/wotc_branding_data.xml',
        'views/attendance_shift_views.xml',
        'views/attendance_location_views.xml',
        'views/attendance_regularization_views.xml',
        'views/attendance_biometric_views.xml',
        'views/attendance_daily_summary_views.xml',
        'views/attendance_member_import_views.xml',
        'views/hr_attendance_views.xml',
        'views/hr_employee_views.xml',
        'views/res_config_settings_views.xml',
        'views/webclient_templates.xml',
        'views/menus.xml',
    ],
    'assets': {
        'web.assets_backend': [
            'attendance_system/static/src/branding/title_patch.js',
            'attendance_system/static/src/branding/attendance_theme.scss',
            'attendance_system/static/src/dashboard/attendance_dashboard.scss',
            'attendance_system/static/src/dashboard/attendance_dashboard.xml',
            'attendance_system/static/src/dashboard/attendance_dashboard.js',
            'attendance_system/static/src/qr_scanner/qr_scanner.xml',
            'attendance_system/static/src/qr_scanner/qr_scanner.js',
        ],
    },
    'installable': True,
    'application': True,
    'auto_install': False,
}

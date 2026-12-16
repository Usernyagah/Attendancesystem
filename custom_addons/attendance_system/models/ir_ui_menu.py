from odoo import models


class IrUiMenu(models.Model):
    _inherit = 'ir.ui.menu'

    def _load_menus_blacklist(self):
        blacklist = super()._load_menus_blacklist()
        company = self.env.company
        if not company or not company.attendance_focus_mode:
            return blacklist

        allowed_xmlids = ['hr_attendance.menu_hr_attendance_root']
        if self.env.user.has_group('hr.group_hr_user') or self.env.user.has_group('hr_attendance.group_hr_attendance_officer'):
            allowed_xmlids.append('hr.menu_hr_root')
        if self.env.user.has_group('base.group_system'):
            allowed_xmlids.append('base.menu_administration')

        allowed_ids = set()
        for xmlid in allowed_xmlids:
            menu = self.env.ref(xmlid, raise_if_not_found=False)
            if menu:
                allowed_ids.add(menu.id)

        other_roots = self.sudo().search([('parent_id', '=', False), ('id', 'not in', list(allowed_ids))])
        return list(set(blacklist) | set(other_roots.ids))

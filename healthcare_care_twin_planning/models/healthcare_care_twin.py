# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import api, models

# How the twin draws a role. The codes are the same in every database
# (healthcare.staff.role.code); the category decides for the rest.
FAMILY_BY_CODE = {
    'entretien': 'housekeeping',
    'lingerie': 'housekeeping',
    'maintenance': 'technical',
    'cuisine': 'kitchen',
    'commis_cuisine': 'kitchen',
    'accueil': 'reception',
    'animateur': 'activity',
    'educateur': 'activity',
}
FAMILY_BY_CATEGORY = {
    'nurse': 'nurse',
    'head_nurse': 'nurse',
    'care_assistant': 'care',
    'paramedical': 'paramedical',
    'physician': 'physician',
    'administrative': 'office',
}


class HealthcareCareTwin(models.AbstractModel):
    _inherit = 'healthcare.care.twin'

    @api.model
    def _twin_staff(self, start_utc, end_utc, tz):
        staff = super()._twin_staff(start_utc, end_utc, tz)
        Slot = self.env['healthcare.planning.slot']
        if not Slot.has_access('read'):
            return staff
        slots = Slot.search([
            ('state', '=', 'confirmed'),
            ('start_datetime', '<', end_utc),
            ('end_datetime', '>', start_utc),
        ], order='start_datetime, id')
        # The user may read the shifts; the names and logins of the staff on
        # them come from the employee records, which a carer may not read.
        for slot in slots.sudo():
            role = slot.role_id
            staff.append({
                'id': 'slot-%d' % slot.id,
                'name': slot.employee_id.name or '',
                'user_id': slot.employee_id.user_id.id or False,
                'role': role.display_name or '',
                'family': (FAMILY_BY_CODE.get(role.code)
                           or FAMILY_BY_CATEGORY.get(role.category) or 'other'),
                'start': self._twin_hour(slot.start_datetime, start_utc, tz),
                'end': self._twin_hour(slot.end_datetime, start_utc, tz),
                'sector_id': slot.sector_id.id or False,
                'open': not slot.employee_id,
                'model': slot._name,
                'res_id': slot.id,
            })
        return staff

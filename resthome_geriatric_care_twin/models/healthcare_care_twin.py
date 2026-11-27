# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from datetime import timedelta

from odoo import api, models

# The « Falls » layer looks back this far.
FALL_DAYS = 30


class HealthcareCareTwin(models.AbstractModel):
    _inherit = 'healthcare.care.twin'

    @api.model
    def _twin_events(self, residents, start_utc, end_utc, tz):
        events = super()._twin_events(residents, start_utc, end_utc, tz)
        Fall = self.env['resthome.registry.fall']
        if not Fall.has_access('read'):
            return events
        falls = Fall.search([
            ('entry_type', '=', 'incident'),
            ('resident_id', 'in', residents.ids),
            ('incident_datetime', '>=', start_utc - timedelta(days=FALL_DAYS)),
            ('incident_datetime', '<', end_utc),
        ])
        injuries = dict(Fall._fields['injury']._description_selection(self.env))
        for fall in falls:
            events.append({
                'kind': 'fall',
                'id': fall.id,
                'model': fall._name,
                'resident_id': fall.resident_id.id,
                'time': self._twin_hour(fall.incident_datetime, start_utc, tz),
                'label': injuries.get(fall.injury) or '',
            })
        return events

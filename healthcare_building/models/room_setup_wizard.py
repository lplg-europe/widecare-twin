# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import fields, models

from .healthcare_building import level_name


class HealthcareRoomSetupWizard(models.TransientModel):
    _inherit = 'healthcare.room.setup.wizard'

    # « Buildings and floors » setting: the rooms go on the floors of this
    # building, each floor made when missing.
    building_id = fields.Many2one(
        'healthcare.building', string="Building", check_company=True)
    company_id = fields.Many2one(
        'res.company', string="Company", default=lambda self: self.env.company)

    def _floor_label(self, floor):
        return level_name(self.env, floor)

    def _building_name(self):
        return (self.building_id.name or super()._building_name() or "").strip()

    def _get_floor(self, level):
        """The floor of the chosen building at this level, made when missing."""
        Floor = self.env['healthcare.floor'].with_context(active_test=False)
        floor = Floor.search([('building_id', '=', self.building_id.id),
                              ('level', '=', level)], limit=1)
        return floor or Floor.create({'building_id': self.building_id.id,
                                      'level': level})

    def _room_values(self, floor, name, sector):
        values = super()._room_values(floor, name, sector)
        if self.building_id:
            place = self._get_floor(floor)
            values.update(floor_id=place.id, floor=place.name)
        return values

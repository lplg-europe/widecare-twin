# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import api, fields, models


class HealthcareRoom(models.Model):
    _inherit = 'healthcare.room'

    # The floor the room is on, in a building of the house (« Buildings and
    # floors » setting). The two texts mirror it, so every reader of `floor`
    # and `building` (lists, pharmacy files, synchronisation) keeps working;
    # a room filed on no floor keeps the texts typed on it.
    floor_id = fields.Many2one(
        'healthcare.floor', string="Floor", index=True, ondelete='restrict',
        check_company=True, tracking=True,
        help="Building and floor the room is on.")
    building_id = fields.Many2one(
        related='floor_id.building_id', store=True, index=True, string="Building")
    floor = fields.Char(
        string="Floor name", compute='_compute_place_names', store=True,
        readonly=False)
    building = fields.Char(
        string="Building name", compute='_compute_place_names', store=True,
        readonly=False)

    @api.depends('floor_id.name', 'floor_id.building_id.name')
    def _compute_place_names(self):
        """The floor and building names, copied from the floor the room is
        filed on. A room filed on no floor keeps the texts typed on it."""
        for room in self.filtered('floor_id'):
            room.floor = room.floor_id.name
            room.building = room.floor_id.building_id.name

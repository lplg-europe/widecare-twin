# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
"""Where the Explorer draws each building, each room, the car park and the walkway.

The Explorer lays the house out by itself. Its edit mode lets a manager move a
building or the car park and turn them a quarter at a time, slide the main
walkway, and move rooms along a corridor. What they decide is kept on the
records themselves, as small JSON places only the Explorer reads; an empty
place means « where the Explorer puts it ».
"""
from odoo import fields, models


class HealthcareBuilding(models.Model):
    _inherit = 'healthcare.building'

    # {'x': metres, 'z': metres, 'angle': 0 | 90 | 180 | 270}: where the end
    # with the lift stands, and which way the corridor runs from it.
    twin_plan = fields.Json(string="Place on the Explorer plan", copy=False)


class HealthcareRoom(models.Model):
    _inherit = 'healthcare.room'

    # {'side': -1 | 1, 'slot': 0, 1, 2…}: which side of the corridor, and how
    # many rooms away from the lift.
    twin_plan = fields.Json(string="Place on the Explorer plan", copy=False)


class HealthcareFloor(models.Model):
    _inherit = 'healthcare.floor'

    # {'free': True, 'spaces': [{'type': 'room' | 'area' | 'corridor', 'id',
    # 'x', 'z', 'w', 'd', 'doors': [{'side': 'n' | 'e' | 's' | 'w', 'at'}]}]}:
    # the floor drawn space by space, in metres from the lift end of its
    # building; empty, the Explorer lays its rooms out along a corridor.
    twin_plan = fields.Json(string="Free plan on the Explorer", copy=False)


class ResCompany(models.Model):
    _inherit = 'res.company'

    # {'walkway': z, 'parking': {x, z, angle}, 'other': {x, z, angle}}: the
    # main walkway, the car park, and the block of the rooms filed on no floor.
    twin_site = fields.Json(string="Explorer site plan", copy=False)

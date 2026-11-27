# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import fields, models


class ResConfigSettings(models.TransientModel):
    _inherit = 'res.config.settings'

    group_healthcare_buildings = fields.Boolean(
        string="Buildings and floors",
        implied_group='healthcare_building.group_healthcare_buildings',
    )

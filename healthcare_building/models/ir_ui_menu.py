# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import api, models, tools


class IrUiMenu(models.Model):
    _inherit = 'ir.ui.menu'

    @api.model
    @tools.ormcache('frozenset(self.env.user._get_group_ids())', 'debug', 'self.env.su')
    def _visible_menu_ids(self, debug=False):
        """« Sectors / Floors » gives way to « Sectors » once the house
        models its buildings (« Buildings and floors » setting): the floors
        are then the buildings', and a sector is a care unit."""
        visible = super()._visible_menu_ids(debug=debug)
        group = self.env.ref('healthcare_building.group_healthcare_buildings',
                             raise_if_not_found=False)
        legacy = self.env.ref('healthcare_accommodation.menu_resthome_sectors',
                              raise_if_not_found=False)
        if (not group or not legacy or legacy.id not in visible
                or group.id not in self.env.user._get_group_ids()):
            return visible
        return frozenset(set(visible) - {legacy.id})

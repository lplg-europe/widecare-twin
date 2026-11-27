# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
from odoo import models


class IrHttp(models.AbstractModel):
    _inherit = 'ir.http'

    def session_info(self):
        """The room screens change with the « Buildings and floors » setting,
        and the browser keeps the views it read under this hash: without it,
        the first room form opened after saving the setting would be the old
        one (trap `odoo19_view_cache_registry_hash`)."""
        info = super().session_info()
        group = self.env.ref('healthcare_building.group_healthcare_buildings',
                             raise_if_not_found=False)
        if group and info.get('registry_hash') \
                and group.id in self.env.user._get_group_ids():
            info['registry_hash'] += '-buildings'
        return info

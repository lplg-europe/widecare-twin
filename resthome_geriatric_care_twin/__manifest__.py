# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
{
    # Deployment: COMMUNITY — glue, installed with both modules.
    'name': 'Resthome - Explorer and Geriatric Registers',
    'version': '19.0.0.1.1',
    'category': 'Healthcare/Resthome',
    'summary': 'The falls of the register in the Explorer',
    'description': """
Glue module (auto-installed).

Hands the Explorer the falls of the register: those of the day appear at
their time on the timeline and above the bed, those of the last thirty days
colour the rooms of the « Falls » layer.
    """,
    'author': 'LPLG SRL',
    'website': 'https://github.com/lplg-europe/widecare-twin',
    'license': 'LGPL-3',
    'depends': ['healthcare_care_twin', 'resthome_geriatric'],
    'installable': True,
    'auto_install': True,
    'application': False,
}

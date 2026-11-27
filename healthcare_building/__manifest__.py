# -*- coding: utf-8 -*-
# Part of LPLG SRL. See LICENSE file for full copyright and licensing details.
{
    'name': 'Healthcare - Buildings and Floors',
    'version': '19.0.1.0.0',
    'category': 'Healthcare',
    'summary': "The house's buildings, their floors and common areas; "
               "each room filed on a floor",
    'description': """
Buildings, floors and common areas
==================================

Behind the « Buildings and floors » setting (Settings › Accommodation), the
house describes each building level by level (ground floor, floors,
basements), files its rooms on those floors and lists its common areas
(reception, restaurant, cafeteria, lounge, care room…) with surface and
capacity. Off, the room keeps its free-text floor and building.

The Explorer (healthcare_care_twin) draws the house from these records.
""",
    'author': 'LPLG SRL',
    'website': 'https://github.com/lplg-europe/widecare-twin',
    'license': 'LGPL-3',
    'depends': ['healthcare_accommodation'],
    'data': [
        'security/building_security.xml',
        'security/ir.model.access.csv',
        'views/healthcare_building_views.xml',
        'views/accommodation_views.xml',
    ],
    'installable': True,
    'application': False,
}
